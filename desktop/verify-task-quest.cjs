const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const {test}=require('node:test');
const {DatabaseSync}=require('node:sqlite');
const {PersonalOsStore}=require('./personal-os-store.cjs');
const {normalizeTaskDraft,readNewTaskGoal}=require('./task-domain.mjs');
const modules=new Map();
function load(filename){if(modules.has(filename))return modules.get(filename).exports;const loaded={exports:{}};modules.set(filename,loaded);const source=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInThisContext(`(function(exports,require,module){${source}\n})`,{filename})(loaded.exports,name=>{if(!name.startsWith('.'))return require(name);const full=path.resolve(path.dirname(filename),name);return path.extname(full)?require(full):load(`${full}.ts`);},loaded);return loaded.exports;}
const {runPlanningAgent,createDesktopContextReader}=load(path.resolve(__dirname,'../lib/agent/index.ts'));
const clock='2030-01-01T10:00:00+08:00';
const action={type:'upsert',title:'半导体物理作业',date:'2030-01-02',startTime:'09:00',endTime:'10:00'};
async function fixture(run){const workspace=path.resolve(__dirname,'../work/task-quest-tests');fs.mkdirSync(workspace,{recursive:true});const root=fs.mkdtempSync(path.join(workspace,'fixture-')),database=path.join(root,'personal.sqlite'),legacy=path.join(root,'legacy.json');let store=await new PersonalOsStore(database).open(legacy,{courses:[],tasks:[],events:[]});
  const context={root,database,get store(){return store;},read:query=>createDesktopContextReader({loadState:async()=>store.readState(),getPersonalModels:async()=>store.listModels()},()=>clock)(query),
    task(changes={}){const task={id:'t1',title:'半导体物理作业',note:'任务内容',source:'半导体物理',status:'inbox',createdAt:clock,...changes};store.savePatch({tasks:[task]});return task;},
    async restart(){store.close();store=await new PersonalOsStore(database).open(legacy,{});}};
  try{await run(context);}finally{store.close();assert.equal(path.dirname(path.resolve(root)),workspace);fs.rmSync(root,{recursive:true,force:true});}}
void test('manual task exists without time; accept/complete retain identity, notes, deadline and completion record',()=>fixture(async ctx=>{const task=ctx.task({dueAt:'2030-01-04T15:59:59Z',project:'项目A',priority:'high'});assert.equal(ctx.store.readState().events.length,0);
  ctx.store.savePatch({tasks:[{...task,status:'in_progress'}]});ctx.store.savePatch({tasks:[{...task,status:'done',completedAt:clock}]});await ctx.restart();const saved=ctx.store.readState().tasks[0];assert.equal(saved.id,task.id);assert.equal(saved.status,'done');assert.equal(saved.completedAt,clock);assert.equal(saved.project,'项目A');assert.equal(ctx.store.readState().events.length,0);}));
void test('existing task natural-language scheduling matches a stable task ID and applies without duplicate task',()=>fixture(async ctx=>{const task=ctx.task();const result=await runPlanningAgent('帮我安排明天半导体物理作业60分钟，09:00-12:00',{now:()=>clock,readContext:ctx.read});assert.equal(result.status,'proposal');assert.equal(result.input.taskId,task.id);assert(!result.input.newTask);
  const proposal=ctx.store.createProposal(result.input.actions,result.input.taskId,new Date(clock));const applied=ctx.store.applyProposal(proposal.id,new Date(clock));assert.equal(applied.tasks.length,1);assert.equal(applied.tasks[0].status,'inbox');assert.equal(applied.events[0].taskId,task.id);assert.equal(ctx.store.listModels().calendarBlocks[0].taskId,task.id);}));
void test('repeat planning uses existing one-schedule model and never creates duplicate task/event',()=>fixture(async ctx=>{ctx.task();const p=ctx.store.createProposal([action],'t1',new Date(clock));ctx.store.applyProposal(p.id,new Date(clock));const result=await runPlanningAgent('帮我安排明天半导体物理作业60分钟，11:00-13:00',{now:()=>clock,readContext:ctx.read});assert.equal(result.status,'clarification');assert.match(result.reply,/已有日程/);assert.equal(ctx.store.readState().tasks.length,1);assert.equal(ctx.store.readState().events.length,1);
  const again=ctx.store.createProposal([{...action,startTime:'11:00',endTime:'12:00'}],'t1',new Date(clock));assert.throws(()=>ctx.store.applyProposal(again.id,new Date(clock)),/已有日程/);}));
void test('same-title ambiguity asks the user instead of choosing a task or writing anything',()=>fixture(async ctx=>{const task=ctx.task();ctx.store.savePatch({tasks:[task,{...task,id:'t2'}]});const result=await runPlanningAgent('帮我安排半导体物理作业60分钟，明天09:00-12:00',{now:()=>clock,readContext:ctx.read});assert.equal(result.status,'clarification');assert.match(result.reply,/多个匹配/);assert.equal(ctx.store.listProposals().length,0);}));
void test('explicit new task separates Friday deadline from tomorrow schedule and is only a draft',()=>fixture(async ctx=>{const result=await runPlanningAgent('新增一个周五截止的实验报告，并帮我安排明天完成60分钟，09:00-12:00',{now:()=>clock,readContext:ctx.read});assert.equal(result.status,'proposal');assert.equal(result.input.newTask.title,'实验报告');assert.equal(result.input.actions[0].date,'2030-01-02');assert.equal(result.input.newTask.dueAt,'2030-01-04T15:59:59.000Z');assert.equal(result.input.taskId,null);assert.equal(ctx.store.readState().tasks.length,0);assert.equal(ctx.store.readState().events.length,0);}));
void test('new task proposal cancellation makes no business writes, including after reopen',()=>fixture(async ctx=>{const p=ctx.store.createProposal([action],null,new Date(clock),{title:'实验报告',dueAt:'2030-01-04T15:59:59Z'});assert.equal(ctx.store.readState().tasks.length,0);assert.equal(ctx.store.getProposal(p.id).newTask.title,'实验报告');ctx.store.rejectProposal(p.id);await ctx.restart();assert.equal(ctx.store.readState().tasks.length,0);assert.equal(ctx.store.readState().events.length,0);}));
void test('new task confirmation atomically creates task/event/FK, retains record on completion and survives restart',()=>fixture(async ctx=>{const p=ctx.store.createProposal([action],null,new Date(clock),{title:'实验报告',note:'正文',project:'实验项目',priority:'high',dueAt:'2030-01-04T15:59:59Z'});const applied=ctx.store.applyProposal(p.id,new Date(clock));assert.equal(applied.tasks.length,1);assert.equal(applied.events.length,1);const task=applied.tasks[0];assert.equal(task.status,'inbox');assert.equal(applied.events[0].taskId,task.id);
  ctx.store.savePatch({tasks:[{...task,status:'done',completedAt:clock}]});await ctx.restart();assert.equal(ctx.store.readState().events[0].taskId,task.id);assert.equal(ctx.store.readState().tasks[0].status,'done');assert.equal(ctx.store.db.prepare('SELECT task_id FROM calendar_blocks').get().task_id,task.id);assert.throws(()=>ctx.store.applyProposal(p.id,new Date(clock)),/已处理/);}));
void test('failed event insertion rolls back new task and keeps pending proposal; retry is atomic',()=>fixture(async ctx=>{const p=ctx.store.createProposal([action],null,new Date(clock),{title:'实验报告'});ctx.store.db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON calendar_blocks BEGIN SELECT RAISE(ABORT,'injected failure'); END");assert.throws(()=>ctx.store.applyProposal(p.id,new Date(clock)),/injected/);assert.equal(ctx.store.readState().tasks.length,0);assert.equal(ctx.store.readState().events.length,0);assert.equal(ctx.store.getProposal(p.id).status,'pending');ctx.store.db.exec('DROP TRIGGER fail_event');assert.equal(ctx.store.applyProposal(p.id,new Date(clock)).tasks.length,1);}));
void test('planning failure preserves existing task and ordinary meeting creates no task',()=>fixture(async ctx=>{const task=ctx.task();const failure=await runPlanningAgent('帮我安排明天半导体物理作业180分钟，09:00-10:00',{now:()=>clock,readContext:ctx.read});assert.equal(failure.status,'no_solution');assert.deepEqual(ctx.store.readState().tasks,[task]);const p=ctx.store.createProposal([{...action,title:'普通会议'}],null,new Date(clock));const applied=ctx.store.applyProposal(p.id,new Date(clock));assert.equal(applied.tasks.length,1);assert.equal(applied.events[0].taskId,undefined);}));
void test('completing calendar does not complete its task; completing task does not complete calendar',()=>fixture(async ctx=>{const task=ctx.task();const applied=ctx.store.applyProposal(ctx.store.createProposal([action],task.id,new Date(clock)).id,new Date(clock));ctx.store.savePatch({events:[{...applied.events[0],completed:true}]});assert.equal(ctx.store.readState().tasks[0].status,'inbox');ctx.store.savePatch({events:[{...applied.events[0],completed:false}],tasks:[{...task,status:'done'}]});assert.equal(ctx.store.readState().events[0].completed,false);}));
void test('new task deadline rechecked at apply, invalid drafts rejected and existing events cannot be rebound',()=>fixture(async ctx=>{assert.throws(()=>normalizeTaskDraft({title:''}));assert.throws(()=>normalizeTaskDraft({title:'x',status:'done'}));assert.throws(()=>normalizeTaskDraft({title:'x',dueAt:'2030-02-31T23:00:00+08:00'}));assert.throws(()=>normalizeTaskDraft({title:'x',priority:'root'}));
  const p=ctx.store.createProposal([action],null,new Date(clock),{title:'实验报告',dueAt:'2030-01-01T15:59:59Z'});assert.throws(()=>ctx.store.applyProposal(p.id,new Date(clock)),/截止/);assert.equal(ctx.store.readState().tasks.length,0);assert.throws(()=>ctx.store.createProposal([{...action,id:'old-event'}],null,new Date(clock),{title:'实验报告'}),/改绑/);
  assert.equal(readNewTaskGoal('创建一个会议，并安排明天60分钟，09:00-12:00',clock),null);}));
void test('legacy scheduledEventId remains visible to planning and cannot cause duplicate scheduling',()=>fixture(async ctx=>{const task=ctx.task({status:'scheduled',scheduledEventId:'old'});ctx.store.savePatch({events:[{...action,id:'old'}]});assert.equal(ctx.store.listModels().calendarBlocks[0].taskId,task.id);const result=await runPlanningAgent('帮我安排明天半导体物理作业60分钟，11:00-13:00',{now:()=>clock,readContext:ctx.read});assert.equal(result.status,'clarification');assert.equal(ctx.store.readState().events.length,1);}));
void test('v4 additive migration backs up and preserves legacy tasks/events/course metadata without replacing tables',()=>fixture(async ctx=>{const task=ctx.task({status:'scheduled'});ctx.store.savePatch({events:[{...action,id:'old',taskId:task.id}]});ctx.store.db.prepare("UPDATE documents SET value=? WHERE key='courses'").run(JSON.stringify([{id:'old-course',name:'半导体物理',teacher:'原教师',day:1,row:1,span:1,time:'08:30–10:05',activeWeeks:[1],location:'原教室',tone:'blue'}]));const before=ctx.store.readState();ctx.store.db.exec("ALTER TABLE plan_proposals DROP COLUMN new_task; UPDATE metadata SET value='4' WHERE key='schema_version'");fs.unlinkSync(`${ctx.database}.pre-v5.sqlite`);await ctx.restart();assert.deepEqual(ctx.store.readState(),before);assert.equal(ctx.store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value,'5');const backup=new DatabaseSync(`${ctx.database}.pre-v5.sqlite`,{readOnly:true});try{assert.equal(backup.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value,'4');assert.equal(backup.prepare('SELECT count(*) AS n FROM tasks').get().n,1);}finally{backup.close();}assert.deepEqual(ctx.store.db.prepare('PRAGMA foreign_key_check').all(),[]);}));

void test('explicit new task supersedes old chat selection without changing existing task',()=>fixture(async ctx=>{const task=ctx.task();const result=await runPlanningAgent('新增一个周五截止的实验报告，并帮我安排明天60分钟，09:00-12:00',{now:()=>clock,readContext:ctx.read,selectedTaskIds:[task.id]});assert.equal(result.status,'proposal');assert.equal(result.input.taskId,null);assert.equal(result.input.newTask.title,'实验报告');assert.deepEqual(ctx.store.readState().tasks,[task]);}));

void test('invalid new task deadline asks for clarification without business writes',()=>fixture(async ctx=>{for(const input of ['新增一个2030-02-31截止的实验报告，并帮我安排明天60分钟，09:00-12:00','新增一个下个月截止的实验报告，并帮我安排明天60分钟，09:00-12:00']){const result=await runPlanningAgent(input,{now:()=>clock,readContext:ctx.read});assert.equal(result.status,'clarification');assert.match(result.reply,/截止/);}assert.equal(ctx.store.readState().tasks.length,0);assert.equal(ctx.store.readState().events.length,0);}));

void test('deleting task preserves its calendar event while clearing the FK and payload link',()=>fixture(async ctx=>{ctx.task();const applied=ctx.store.applyProposal(ctx.store.createProposal([action],'t1',new Date(clock)).id,new Date(clock));ctx.store.savePatch({tasks:[]});await ctx.restart();assert.equal(ctx.store.readState().events[0].id,applied.events[0].id);assert.equal(ctx.store.readState().events[0].taskId,undefined);assert.equal(ctx.store.db.prepare('SELECT task_id FROM calendar_blocks').get().task_id,null);assert.deepEqual(ctx.store.db.prepare('PRAGMA foreign_key_check').all(),[]);}));

void test('backup import preserves quest states and metadata and rejects invalid new fields',()=>{const {validateBackupEntities}=load(path.resolve(__dirname,'../lib/backup-validation.ts'));const task={id:'t',title:'目标',status:'in_progress',project:'实验',dueAt:'2030-01-04T15:59:59Z',priority:'high'};const backup={schema:'qishi.schedule',version:1,events:[],courses:[],milestones:[],picker:[],tasks:[task]};validateBackupEntities(backup);assert.equal(backup.tasks[0].project,'实验');assert.equal(backup.tasks[0].status,'in_progress');for(const patch of [{priority:'root'},{dueAt:'2030-02-31T00:00:00Z'},{project:42}])assert.throws(()=>validateBackupEntities({...backup,tasks:[{...task,...patch}]}),/原数据未修改/);});

void test('matching any full task title reuses saved context even beyond the default 30-task display limit',()=>fixture(async ctx=>{const target=ctx.task({title:'半导体复习'});ctx.store.savePatch({tasks:[...Array.from({length:35},(_,index)=>({...target,id:`other-${index}`,title:`其他目标${index}`})),target]});let reads=0;const result=await runPlanningAgent('帮我安排明天半导体复习60分钟，09:00-12:00',{now:()=>clock,readContext:query=>{reads++;return ctx.read(query);}});assert.equal(result.status,'proposal');assert.equal(result.input.taskId,target.id);assert.equal(reads,2);assert.equal(ctx.store.readState().tasks.length,36);}));

void test('unlinkRemovedSchedule preserves schedule when another linked block remains and clears on the last block',()=>{
  const {unlinkRemovedSchedule}=load(path.resolve(__dirname,'../modules/tasks/index.ts'));
  const base=(extra={})=>({id:'t1',title:'半导体物理作业',note:'',source:'半导体物理',status:'scheduled',createdAt:clock,scheduledEventId:'e1',...extra});
  const unrelated=base({id:'t-other',title:'其他任务',scheduledEventId:'e-other'});
  const e1={id:'e1',taskId:'t1'};
  const e2={id:'e2',taskId:'t1'};
  const e3={id:'e3',taskId:'t1'};

  // (a) Deleting secondary linked block keeps status:'scheduled' and original scheduledEventId.
  const afterSecondary=unlinkRemovedSchedule([base(),unrelated],e2,[e1,{id:'e-other',taskId:'t-other'}]);
  assert.equal(afterSecondary[0].status,'scheduled');
  assert.equal(afterSecondary[0].scheduledEventId,'e1');
  assert.strictEqual(afterSecondary[1],unrelated);

  // Legacy primary block without taskId is also retained when secondary block is deleted.
  const afterSecondaryWithLegacyPrimary=unlinkRemovedSchedule([base()],e2,[{id:'e1',taskId:null}]);
  assert.equal(afterSecondaryWithLegacyPrimary[0].status,'scheduled');
  assert.equal(afterSecondaryWithLegacyPrimary[0].scheduledEventId,'e1');

  // (b) Deleting primary scheduledEventId block while secondary blocks remain keeps status:'scheduled' and switches to first remaining block.
  const afterPrimary=unlinkRemovedSchedule([base()],e1,[e1,e2,e3]);
  assert.equal(afterPrimary[0].status,'scheduled');
  assert.equal(afterPrimary[0].scheduledEventId,'e2');

  // Deleting legacy primary (no taskId on deleted event) while a secondary taskId block remains switches scheduledEventId.
  const afterLegacyPrimary=unlinkRemovedSchedule([base()],{id:'e1'},[e2]);
  assert.equal(afterLegacyPrimary[0].status,'scheduled');
  assert.equal(afterLegacyPrimary[0].scheduledEventId,'e2');

  // (c) Deleting the last linked block clears scheduledEventId and downgrades scheduled -> inbox.
  const afterLast=unlinkRemovedSchedule([base()],e1,[{id:'e-other',taskId:'t-other'}]);
  assert.equal(afterLast[0].status,'inbox');
  assert.equal(afterLast[0].scheduledEventId,undefined);

  // Rebound block owned by a different task must not count as remaining even if ID matched scheduledEventId.
  const afterReboundOnly=unlinkRemovedSchedule([base({scheduledEventId:'e2'})],e1,[{id:'e2',taskId:'t-other'}]);
  assert.equal(afterReboundOnly[0].status,'inbox');
  assert.equal(afterReboundOnly[0].scheduledEventId,undefined);

  // Non-scheduled statuses stay untouched both when another block remains and when the last block is removed.
  for(const status of ['done','cancelled','in_progress']){
    const kept=unlinkRemovedSchedule([base({status})],e1,[e2]);
    assert.equal(kept[0].status,status);
    assert.equal(kept[0].scheduledEventId,'e2');
    const cleared=unlinkRemovedSchedule([base({status})],e1,[]);
    assert.equal(cleared[0].status,status);
    assert.equal(cleared[0].scheduledEventId,undefined);
  }

  // (d) Omitting 3rd argument preserves backward-compatible behavior.
  const legacyCall=unlinkRemovedSchedule([base()],e2);
  assert.equal(legacyCall[0].status,'inbox');
  assert.equal(legacyCall[0].scheduledEventId,undefined);
});

void test('deleteCustomEvent passes remaining events to unlinkRemovedSchedule before committing',async ()=>{
  const {unlinkRemovedSchedule}=load(path.resolve(__dirname,'../modules/tasks/index.ts'));
  const source=fs.readFileSync(path.resolve(__dirname,'../app/page.tsx'),'utf8');
  const start=source.indexOf('  const deleteCustomEvent =');
  const end=source.indexOf('  const refreshMaterials =');
  assert(start>=0 && end>start,'deleteCustomEvent block must exist in app/page.tsx');
  const snippet=source.slice(start,end);
  const runDelete=async (tasks,events,selected)=>{
    let committed=null;
    const scope={
      selectedCustom:selected,
      customEvents:events,
      studyTasks:tasks,
      unlinkRemovedSchedule,
      async commitEventChanges(nextEvents,nextTasks){committed={events:nextEvents,tasks:nextTasks};},
      setModal(){},
      showNotice(){},
    };
    vm.runInNewContext(ts.transpile(`${snippet}\nglobalThis.run = deleteCustomEvent;`),scope);
    await scope.run();
    return committed;
  };
  const task={id:'t1',title:'半导体物理作业',note:'',source:'半导体物理',status:'scheduled',createdAt:clock,scheduledEventId:'e1'};
  const e1={id:'e1',taskId:'t1',title:'块1'};
  const e2={id:'e2',taskId:'t1',title:'块2'};

  const keepPrimary=await runDelete([task],[e1,e2],e2);
  assert.deepEqual(keepPrimary.events,[e1]);
  assert.equal(keepPrimary.tasks[0].status,'scheduled');
  assert.equal(keepPrimary.tasks[0].scheduledEventId,'e1');

  const switchToSecondary=await runDelete([task],[e1,e2],e1);
  assert.deepEqual(switchToSecondary.events,[e2]);
  assert.equal(switchToSecondary.tasks[0].status,'scheduled');
  assert.equal(switchToSecondary.tasks[0].scheduledEventId,'e2');

  const clearLast=await runDelete(switchToSecondary.tasks,switchToSecondary.events,e2);
  assert.deepEqual(clearLast.events,[]);
  assert.equal(clearLast.tasks[0].status,'inbox');
  assert.equal(clearLast.tasks[0].scheduledEventId,undefined);
});

function mountTaskBoard(initialProps) {
  const slots = [];
  const effectSlots = [];
  let hookCursor = 0;
  let effectCursor = 0;
  let pendingEffects = [];
  const Fragment = Symbol.for('react.fragment');
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const depsChanged = (prev, next) =>
    !prev ||
    !next ||
    prev.length !== next.length ||
    prev.some((value, index) => !Object.is(value, next[index]));
  const reactStub = {
    useState(initial) {
      const index = hookCursor++;
      if (!(index in slots)) {
        slots[index] = {
          value: typeof initial === 'function' ? initial() : initial,
        };
      }
      const slot = slots[index];
      const setter = (next) => {
        slot.value = typeof next === 'function' ? next(slot.value) : next;
      };
      return [slot.value, setter];
    },
    useRef(initial) {
      const index = hookCursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useEffect(fn, deps) {
      const index = effectCursor++;
      pendingEffects.push({ index, fn, deps });
    },
    useLayoutEffect(fn, deps) {
      const index = effectCursor++;
      pendingEffects.push({ index, fn, deps });
    },
  };
  const localCache = new Map();
  function loadBoardModule(filename) {
    if (localCache.has(filename)) return localCache.get(filename).exports;
    const loaded = { exports: {} };
    localCache.set(filename, loaded);
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    vm.runInThisContext(`(function(exports,require,module){${source}\n})`, {
      filename,
    })(
      loaded.exports,
      (name) => {
        if (name === 'react') return reactStub;
        if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment };
        if (name === '@/components/ui/button') {
          return { Button: (props) => ({ type: 'button', props }) };
        }
        if (name === './TaskKnowledgeSource') {
          return { TaskKnowledgeSource: () => null };
        }
        if (!name.startsWith('.')) return require(name);
        const resolved = path.resolve(path.dirname(filename), name);
        if (path.extname(resolved)) return require(resolved);
        if (fs.existsSync(`${resolved}.tsx`)) {
          return loadBoardModule(`${resolved}.tsx`);
        }
        return loadBoardModule(`${resolved}.ts`);
      },
      loaded,
    );
    return loaded.exports;
  }
  const { TaskBoard } = loadBoardModule(
    path.resolve(__dirname, '../modules/tasks/components/TaskBoard.tsx'),
  );
  let currentProps = {
    tasks: [],
    events: [],
    courses: [],
    filter: 'unfinished',
    onSave: async () => {},
    onComplete: async () => {},
    onSchedule: () => {},
    onViewEvent: () => {},
    onLibrary: () => {},
    onDelete: async () => {},
    onDirty: () => {},
    onFilterChange: () => {},
    ...initialProps,
  };
  function expand(node) {
    if (node == null || typeof node === 'boolean') return null;
    if (Array.isArray(node)) return node.flatMap((item) => {
      const result = expand(item);
      return result == null ? [] : Array.isArray(result) ? result : [result];
    });
    if (typeof node !== 'object') return node;
    if (typeof node.type === 'function') return expand(node.type(node.props));
    const children = expand(node.props?.children);
    return { ...node, props: { ...node.props, children } };
  }
  function render(patch) {
    if (patch) currentProps = { ...currentProps, ...patch };
    hookCursor = 0;
    effectCursor = 0;
    pendingEffects = [];
    const tree = expand(TaskBoard(currentProps));
    for (const effect of pendingEffects) {
      const previous = effectSlots[effect.index];
      if (!previous || depsChanged(previous.deps, effect.deps)) {
        previous?.cleanup?.();
        const cleanup = effect.fn();
        effectSlots[effect.index] = {
          deps: effect.deps,
          cleanup: typeof cleanup === 'function' ? cleanup : null,
        };
      }
    }
    return tree;
  }
  function unmount() {
    for (const slot of effectSlots) slot?.cleanup?.();
  }
  return { render, unmount };
}

function collectNodes(node, predicate, out = []) {
  if (node == null || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  collectNodes(node.props?.children, predicate, out);
  return out;
}

function nodeText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  return nodeText(node.props?.children);
}

const mockTrigger = () => ({
  closest: () => null,
  focus: () => {},
  isConnected: true,
});

const flushAsync = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

void test('TaskBoard ref lock prevents rapid double-create duplicates and double-complete error overwrites', async () => {
  const saved = [];
  let resolveSave;
  const dirtyEvents = [];
  const createBoard = mountTaskBoard({
    tasks: [],
    filter: 'unfinished',
    onDirty: (dirty) => dirtyEvents.push(dirty),
    onSave: (task) => {
      saved.push(task);
      return new Promise((resolve) => {
        resolveSave = resolve;
      });
    },
  });
  try {
    let tree = createBoard.render();
    const addButton = collectNodes(
      tree,
      (node) => node.type === 'button' && nodeText(node).trim() === '添加任务',
    )[0];
    assert(addButton);
    addButton.props.onClick({ currentTarget: mockTrigger() });
    tree = createBoard.render();
    const titleInput = collectNodes(
      tree,
      (node) => node.type === 'input' && node.props['aria-label'] === '任务标题',
    )[0];
    titleInput.props.onChange({ target: { value: '防重复提交任务' } });
    tree = createBoard.render();
    const form = collectNodes(tree, (node) => node.type === 'form')[0];
    assert(form);
    // Rapid double-submit before React re-renders with busy=true.
    form.props.onSubmit({ preventDefault() {} });
    form.props.onSubmit({ preventDefault() {} });
    assert.equal(
      saved.length,
      1,
      'rapid double-submit must invoke onSave only once',
    );
    resolveSave();
    await flushAsync();
    tree = createBoard.render();
    assert.equal(collectNodes(tree, (node) => node.type === 'form').length, 0);
    assert.equal(dirtyEvents.at(-1), false);
    const feedback = collectNodes(
      tree,
      (node) => node.props?.className === 'quest-feedback',
    )[0];
    assert.match(nodeText(feedback), /任务已记录/);
  } finally {
    createBoard.unmount();
  }

  // Rapid double-click on 完成任务 and .task-check must not hit host lock error.
  const activeTask = {
    id: 'task-lock',
    title: '进行中的合成任务',
    note: '',
    source: '个人任务',
    status: 'in_progress',
    priority: 'normal',
    createdAt: clock,
  };
  let inFlight = false;
  let releaseComplete;
  const completeCalls = [];
  const completeBoard = mountTaskBoard({
    tasks: [activeTask],
    filter: 'unfinished',
    onComplete: (id) => {
      completeCalls.push(id);
      if (inFlight) {
        return Promise.reject(
          new Error('当前修改正在保存或尚未可靠保存，请稍后重试'),
        );
      }
      inFlight = true;
      return new Promise((resolve) => {
        releaseComplete = () => {
          inFlight = false;
          resolve();
        };
      });
    },
  });
  try {
    let tree = completeBoard.render();
    const completeBtn = collectNodes(
      tree,
      (node) => node.type === 'button' && nodeText(node).trim() === '完成任务',
    )[0];
    assert(completeBtn);
    completeBtn.props.onClick();
    completeBtn.props.onClick();
    assert.equal(
      completeCalls.length,
      1,
      'rapid double-click on 完成任务 must invoke onComplete only once',
    );
    releaseComplete();
    await flushAsync();
    tree = completeBoard.render();
    const errors = collectNodes(
      tree,
      (node) => node.props?.className === 'quest-error',
    );
    assert.equal(
      errors.length,
      0,
      'second click must not overwrite success feedback with an error alert',
    );
    const feedback = collectNodes(
      tree,
      (node) => node.props?.className === 'quest-feedback',
    )[0];
    assert.match(nodeText(feedback), /任务完成/);

    // Same guard on .task-check button.
    const checkBtn = collectNodes(
      tree,
      (node) =>
        node.type === 'button' && node.props?.className === 'task-check',
    )[0];
    assert(checkBtn);
    checkBtn.props.onClick();
    checkBtn.props.onClick();
    assert.equal(completeCalls.length, 2);
    releaseComplete();
    await flushAsync();
    tree = completeBoard.render();
    assert.equal(
      collectNodes(tree, (node) => node.props?.className === 'quest-error')
        .length,
      0,
    );

    // Lock must release cleanly after a failed operation so retry works.
    let failOnce = true;
    tree = completeBoard.render({
      onComplete: async (id) => {
        completeCalls.push(id);
        if (failOnce) {
          failOnce = false;
          throw new Error('模拟写入失败');
        }
      },
    });
    const retryBtn = collectNodes(
      tree,
      (node) => node.type === 'button' && nodeText(node).trim() === '完成任务',
    )[0];
    retryBtn.props.onClick();
    await flushAsync();
    tree = completeBoard.render();
    assert.match(
      nodeText(
        collectNodes(
          tree,
          (node) => node.props?.className === 'quest-error',
        )[0],
      ),
      /模拟写入失败/,
    );
    const retryBtnAfter = collectNodes(
      tree,
      (node) => node.type === 'button' && nodeText(node).trim() === '完成任务',
    )[0];
    retryBtnAfter.props.onClick();
    await flushAsync();
    tree = completeBoard.render();
    assert.equal(completeCalls.length, 4);
    assert.equal(
      collectNodes(tree, (node) => node.props?.className === 'quest-error')
        .length,
      0,
    );
  } finally {
    completeBoard.unmount();
  }
});

void test('TaskBoard keeps edit form and cancel reachable when the edited task leaves the visible list', () => {
  const taskA = {
    id: 'task-a',
    title: '正在编辑的任务',
    note: '原有备注',
    source: '个人任务',
    status: 'in_progress',
    priority: 'normal',
    createdAt: clock,
  };
  const taskB = {
    id: 'task-b',
    title: '另一项待办',
    note: '',
    source: '个人任务',
    status: 'inbox',
    priority: 'normal',
    createdAt: clock,
  };
  const dirtyEvents = [];
  const board = mountTaskBoard({
    tasks: [taskA, taskB],
    filter: 'unfinished',
    onDirty: (dirty) => dirtyEvents.push(dirty),
  });
  try {
    // 1. Open inline editor on taskA and modify draft.
    let tree = board.render();
    const cardA = collectNodes(
      tree,
      (node) =>
        node.type === 'article' && node.props['data-task-id'] === 'task-a',
    )[0];
    const editBtn = collectNodes(
      cardA,
      (node) => node.type === 'button' && nodeText(node).trim() === '编辑任务',
    )[0];
    editBtn.props.onClick({ currentTarget: mockTrigger() });
    tree = board.render();
    assert.equal(collectNodes(tree, (node) => node.type === 'form').length, 1);
    const cardAEditing = collectNodes(
      tree,
      (node) =>
        node.type === 'article' && node.props['data-task-id'] === 'task-a',
    )[0];
    assert.equal(
      collectNodes(cardAEditing, (node) => node.type === 'form').length,
      1,
      'visible edited task renders its form inline inside its card',
    );
    const titleInput = collectNodes(
      tree,
      (node) => node.type === 'input' && node.props['aria-label'] === '任务标题',
    )[0];
    titleInput.props.onChange({ target: { value: '未保存草稿标题' } });
    tree = board.render();
    assert.equal(dirtyEvents.at(-1), true);

    // 2. External completion moves taskA out of the unfinished visible list.
    tree = board.render({
      tasks: [{ ...taskA, status: 'done', completedAt: clock }, taskB],
      filter: 'unfinished',
    });
    const formsAfterComplete = collectNodes(
      tree,
      (node) => node.type === 'form' && node.props['aria-label'] === '编辑任务',
    );
    assert.equal(
      formsAfterComplete.length,
      1,
      'edit form must stay mounted when edited task disappears from visible list',
    );
    const questList = collectNodes(
      tree,
      (node) => node.props?.className === 'quest-list',
    )[0];
    const listDirectChildren = Array.isArray(questList.props.children)
      ? questList.props.children
      : [questList.props.children];
    assert.equal(
      listDirectChildren.some(
        (child) =>
          child?.type === 'form' && child.props?.['aria-label'] === '编辑任务',
      ),
      true,
      'hidden editing form must render at top of .quest-list',
    );
    assert.match(nodeText(formsAfterComplete[0]), /不在当前筛选列表/);
    const keptTitle = collectNodes(
      formsAfterComplete[0],
      (node) => node.type === 'input' && node.props['aria-label'] === '任务标题',
    )[0];
    assert.equal(keptTitle.props.value, '未保存草稿标题');

    // 3. Cancel recovers cleanly from deadlock and resets onDirty(false).
    const cancelBtn = collectNodes(
      formsAfterComplete[0],
      (node) => node.type === 'button' && nodeText(node).trim() === '取消编辑',
    )[0];
    assert(cancelBtn && !cancelBtn.props.disabled);
    cancelBtn.props.onClick();
    tree = board.render();
    assert.equal(collectNodes(tree, (node) => node.type === 'form').length, 0);
    assert.equal(dirtyEvents.at(-1), false);
    const addBtnUnlocked = collectNodes(
      tree,
      (node) => node.type === 'button' && nodeText(node).trim() === '添加任务',
    )[0];
    assert.equal(addBtnUnlocked.props.disabled, false);
    const filtersUnlocked = collectNodes(
      tree,
      (node) => node.type === 'fieldset',
    )[0];
    assert.equal(filtersUnlocked.props.disabled, false);

    // 4. External deletion of edited task also keeps form + notice + cancel reachable.
    const cardB = collectNodes(
      tree,
      (node) =>
        node.type === 'article' && node.props['data-task-id'] === 'task-b',
    )[0];
    collectNodes(
      cardB,
      (node) => node.type === 'button' && nodeText(node).trim() === '编辑任务',
    )[0].props.onClick({ currentTarget: mockTrigger() });
    tree = board.render();
    tree = board.render({ tasks: [], filter: 'unfinished' });
    const formsAfterDelete = collectNodes(
      tree,
      (node) => node.type === 'form' && node.props['aria-label'] === '编辑任务',
    );
    assert.equal(formsAfterDelete.length, 1);
    assert.match(nodeText(formsAfterDelete[0]), /不在任务列表/);
    collectNodes(
      formsAfterDelete[0],
      (node) => node.type === 'button' && nodeText(node).trim() === '取消编辑',
    )[0].props.onClick();
    tree = board.render();
    assert.equal(collectNodes(tree, (node) => node.type === 'form').length, 0);
    assert.equal(dirtyEvents.at(-1), false);

    // 5. External filter prop change hides edited task while preserving form & recovery.
    tree = board.render({ tasks: [taskA], filter: 'unfinished' });
    collectNodes(
      tree,
      (node) => node.type === 'button' && nodeText(node).trim() === '编辑任务',
    )[0].props.onClick({ currentTarget: mockTrigger() });
    tree = board.render();
    tree = board.render({ tasks: [taskA], filter: 'done' });
    assert.equal(collectNodes(tree, (node) => node.type === 'form').length, 1);
  } finally {
    board.unmount();
  }
});

void test('TaskBoard safely handles malformed and out-of-range dueAt in render, edit, and submit', async () => {
  const invalidDueValues = [
    'not-a-date',
    '2026-02-31T00:00:00Z',
    '9999-12-31T16:00:00Z',
    '+010000-01-01T00:00:00Z',
    '+275760-09-13T00:00:00Z',
    '0000-12-31T15:59:59Z',
    '-000001-01-01T00:00:00Z',
  ];
  const saved = [];
  const malformedTasks = invalidDueValues.map((dueAt, index) => ({
    id: `bad-due-${index}`,
    title: `异常截止任务 ${index}`,
    note: '',
    source: '个人任务',
    status: 'inbox',
    priority: 'normal',
    dueAt,
    createdAt: clock,
  }));
  const validBoundaryTasks = [
    {
      id: 'valid-normal',
      title: '正常截止任务',
      note: '',
      source: '个人任务',
      status: 'inbox',
      priority: 'normal',
      dueAt: '2026-05-01T16:00:00.000Z',
      createdAt: clock,
    },
    {
      id: 'valid-min',
      title: '最早年份边界',
      note: '',
      source: '个人任务',
      status: 'inbox',
      priority: 'normal',
      dueAt: '0001-01-01T00:00:00+08:00',
      createdAt: clock,
    },
    {
      id: 'valid-max',
      title: '最大年份边界',
      note: '',
      source: '个人任务',
      status: 'inbox',
      priority: 'normal',
      dueAt: '9999-12-31T15:59:59Z',
      createdAt: clock,
    },
  ];
  const board = mountTaskBoard({
    tasks: [...malformedTasks, ...validBoundaryTasks],
    filter: 'all',
    onSave: async (task) => {
      saved.push(task);
    },
  });
  try {
    let tree = board.render();
    for (const task of malformedTasks) {
      const card = collectNodes(
        tree,
        (node) =>
          node.type === 'article' && node.props['data-task-id'] === task.id,
      )[0];
      const editBtn = collectNodes(
        card,
        (node) => node.type === 'button' && nodeText(node).trim() === '编辑任务',
      )[0];
      assert.doesNotThrow(
        () => editBtn.props.onClick({ currentTarget: mockTrigger() }),
        `opening editor for dueAt=${task.dueAt} must not throw`,
      );
      tree = board.render();
      const dueInput = collectNodes(
        tree,
        (node) => node.type === 'input' && node.props['aria-label'] === '截止日期',
      )[0];
      assert.equal(
        dueInput.props.value,
        '',
        `malformed/out-of-range dueAt=${task.dueAt} must fall back to empty date input`,
      );
      // Submit with a newly chosen valid date (must not crash comparing against editing.dueAt).
      dueInput.props.onChange({ target: { value: '2026-06-15' } });
      tree = board.render();
      const form = collectNodes(tree, (node) => node.type === 'form')[0];
      assert.doesNotThrow(() => form.props.onSubmit({ preventDefault() {} }));
      await flushAsync();
      tree = board.render();
      assert.equal(
        collectNodes(tree, (node) => node.props?.className === 'quest-error')
          .length,
        0,
      );
      assert.equal(saved.at(-1).id, task.id);
      assert.equal(saved.at(-1).dueAt, '2026-06-15T15:59:59.000Z');
      assert.match(
        nodeText(
          collectNodes(
            tree,
            (node) =>
              node.type === 'article' && node.props['data-task-id'] === task.id,
          )[0],
        ),
        /截止时间无效/,
      );
    }
    assert.doesNotMatch(
      nodeText(tree),
      /Invalid Date/,
      'cards must not render raw Invalid Date text',
    );

    // Also verify submitting a malformed task with empty due clears dueAt to null cleanly.
    const firstMalformedCard = collectNodes(
      tree,
      (node) =>
        node.type === 'article' && node.props['data-task-id'] === 'bad-due-0',
    )[0];
    collectNodes(
      firstMalformedCard,
      (node) => node.type === 'button' && nodeText(node).trim() === '编辑任务',
    )[0].props.onClick({ currentTarget: mockTrigger() });
    tree = board.render();
    collectNodes(tree, (node) => node.type === 'form')[0].props.onSubmit({
      preventDefault() {},
    });
    await flushAsync();
    tree = board.render();
    assert.equal(saved.at(-1).id, 'bad-due-0');
    assert.equal(saved.at(-1).dueAt, null);

    // Valid UTC+8 boundaries and preserving original exact timestamp on unchanged due date.
    for (const [id, expectedInput] of [
      ['valid-normal', '2026-05-02'],
      ['valid-min', '0001-01-01'],
      ['valid-max', '9999-12-31'],
    ]) {
      const card = collectNodes(
        tree,
        (node) => node.type === 'article' && node.props['data-task-id'] === id,
      )[0];
      collectNodes(
        card,
        (node) => node.type === 'button' && nodeText(node).trim() === '编辑任务',
      )[0].props.onClick({ currentTarget: mockTrigger() });
      tree = board.render();
      const dueInput = collectNodes(
        tree,
        (node) => node.type === 'input' && node.props['aria-label'] === '截止日期',
      )[0];
      assert.equal(dueInput.props.value, expectedInput);
      if (id === 'valid-normal') {
        collectNodes(tree, (node) => node.type === 'form')[0].props.onSubmit({
          preventDefault() {},
        });
        await flushAsync();
        tree = board.render();
        assert.equal(saved.at(-1).dueAt, '2026-05-01T16:00:00.000Z');
      } else {
        collectNodes(
          tree,
          (node) =>
            node.type === 'button' && nodeText(node).trim() === '取消编辑',
        )[0].props.onClick();
        tree = board.render();
      }
    }
  } finally {
    board.unmount();
  }
});

void test('task-board-state helpers enforce UTC+8 4-digit year bounds and form placement transitions', () => {
  const {
    formatDueDateInput,
    formatDueDateDisplay,
    resolveSubmittedDueAt,
    resolveTaskFormPlacement,
  } = load(
    path.resolve(__dirname, '../modules/tasks/components/task-board-state.ts'),
  );
  assert.equal(formatDueDateInput(null), '');
  assert.equal(formatDueDateInput(undefined), '');
  assert.equal(formatDueDateInput(''), '');
  assert.equal(formatDueDateInput('2024-02-29T10:00:00Z'), '2024-02-29');
  assert.equal(formatDueDateInput('2026-02-29T10:00:00Z'), '');
  assert.equal(formatDueDateInput('0000-12-31T23:59:59Z'), '0001-01-01');
  assert.equal(formatDueDateInput('0000-12-31T15:59:59Z'), '');
  assert.equal(formatDueDateInput('9999-12-31T15:59:59.999Z'), '9999-12-31');
  assert.equal(formatDueDateInput('9999-12-31T16:00:00.000Z'), '');
  assert.equal(formatDueDateDisplay(null), '未设置');
  assert.equal(formatDueDateDisplay(''), '未设置');
  assert.equal(formatDueDateDisplay('bad'), '截止时间无效');
  assert.equal(resolveSubmittedDueAt('', '2026-05-01T16:00:00Z'), null);
  assert.equal(
    resolveSubmittedDueAt('2026-05-01', '2026-05-01'),
    '2026-05-01T23:59:59+08:00',
  );
  assert.equal(
    resolveSubmittedDueAt('2026-05-02', '2026-05-01T16:00:00.000Z'),
    '2026-05-01T16:00:00.000Z',
  );
  assert.equal(
    resolveSubmittedDueAt('2026-05-03', '2026-05-01T16:00:00.000Z'),
    '2026-05-03T23:59:59+08:00',
  );
  assert.deepEqual(resolveTaskFormPlacement(false, null, [], []), {
    location: 'none',
    hiddenEditing: false,
    deletedEditing: false,
  });
  assert.deepEqual(resolveTaskFormPlacement(true, null, [], []), {
    location: 'top',
    hiddenEditing: false,
    deletedEditing: false,
  });
  assert.deepEqual(
    resolveTaskFormPlacement(true, { id: 'a' }, [{ id: 'a' }], [{ id: 'a' }]),
    { location: 'inline', hiddenEditing: false, deletedEditing: false },
  );
  assert.deepEqual(
    resolveTaskFormPlacement(true, { id: 'a' }, [{ id: 'b' }], [{ id: 'a' }, { id: 'b' }]),
    { location: 'top', hiddenEditing: true, deletedEditing: false },
  );
  assert.deepEqual(
    resolveTaskFormPlacement(true, { id: 'a' }, [{ id: 'b' }], [{ id: 'b' }]),
    { location: 'top', hiddenEditing: true, deletedEditing: true },
  );
});

void test('listTasks rejects nonexistent calendar dates and malformed dueBefore while preserving valid leap-year and normal filtering',()=>{
  const {listTasks}=load(path.resolve(__dirname,'../modules/tasks/read.ts'));
  const makeTask=(id,dueAt,status='inbox')=>({id,title:id,note:'',source:'个人任务',status,dueAt,createdAt:clock});
  const snap={revision:7,tasks:[
    makeTask('leap-before','2024-02-28T23:59:59+08:00'),
    makeTask('leap-exact','2024-02-29T04:00:00.000Z'),
    makeTask('leap-after','2024-02-29T12:00:01+08:00'),
    makeTask('mar1','2026-03-01T00:00:00+08:00','inbox'),
    makeTask('mar2','2026-03-02T00:00:00+08:00','in_progress'),
    makeTask('may1','2026-05-01T00:00:00+08:00','inbox'),
    makeTask('no-due',null,'inbox'),
    makeTask('bad-due','2026-02-30T00:00:00+08:00','inbox'),
    makeTask('zoneless-due','2026-03-01','inbox'),
  ]};
  for(const bad of [
    '2026-02-30T00:00:00+08:00',
    '2026-02-29T12:00:00+08:00',
    '2026-04-31T23:59:59+08:00',
    '1900-02-29T00:00:00Z',
    '2026-06-31T12:00:00+08:00',
    '0000-01-01T00:00:00+08:00',
    '2026-03-01',
    '2026-03-01T12:00:00',
    '2026-03-01T24:00:00Z',
    'not-a-date',
    '',
    null,
  ]){
    assert.throws(()=>listTasks(snap,{dueBefore:bad}),/^Error: 截止时间无效$/,`expected dueBefore=${String(bad)} to fail`);
  }
  const leap=listTasks(snap,{dueBefore:'2024-02-29T12:00:00+08:00'});
  assert.equal(leap.revision,7);
  assert.deepEqual(leap.tasks.map(item=>item.id),['leap-before','leap-exact']);
  assert.deepEqual(listTasks(snap,{dueBefore:'2000-02-29T00:00:00Z'}).tasks,[]);
  assert.deepEqual(listTasks(snap,{dueBefore:'2026-03-01T00:00:00+08:00'}).tasks.map(item=>item.id),['leap-before','leap-exact','leap-after','mar1']);
  assert.deepEqual(listTasks(snap,{dueBefore:'2026-03-01T16:00:00Z'}).tasks.map(item=>item.id),['leap-before','leap-exact','leap-after','mar1','mar2']);
  assert.deepEqual(listTasks(snap,{status:'in_progress',dueBefore:'2026-03-02T00:00:00+08:00'}).tasks.map(item=>item.id),['mar2']);
  assert.deepEqual(listTasks(snap,{id:'mar1',dueBefore:'2026-03-02T00:00:00+08:00'}).tasks.map(item=>item.id),['mar1']);
  assert.deepEqual(listTasks(snap,{dueBefore:'2026-03-05T00:00:00+08:00'}).tasks.map(item=>item.id),['leap-before','leap-exact','leap-after','mar1','mar2']);
  assert.equal(listTasks(snap).tasks.length,snap.tasks.length);
});
