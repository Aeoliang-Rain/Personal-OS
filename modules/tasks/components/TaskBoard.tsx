'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { StudyTask } from '../domain.mjs';
import { normalizeTaskDraft } from '../domain.mjs';
import { TaskKnowledgeSource } from './TaskKnowledgeSource';
import type { AssignmentTaskApi } from '@/modules/knowledge';
import { TASK_FILTERS, taskMatchesFilter } from './task-board-filter';
import type { TaskBoardFilter } from './task-board-filter';
import {
  TASK_BOARD_GROUPS,
  TASK_BOARD_SORTS,
  formatTasksMarkdown,
  groupTasks,
  sortTasks,
  summarizeTaskBoard,
  type TaskBoardGroupBy,
  type TaskBoardSort,
} from '../board-view';
import {
  formatDueDateDisplay,
  formatDueDateInput,
  resolveSubmittedDueAt,
  resolveTaskFormPlacement,
} from './task-board-state';
export type { TaskBoardFilter } from './task-board-filter';

type LinkedEvent = {
  id: string;
  taskId?: string | null;
  title: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  completed?: boolean;
};
type Props = {
  tasks: StudyTask[];
  events: LinkedEvent[];
  courses: { key: string; name: string }[];
  onSave: (task: StudyTask) => Promise<void>;
  onComplete: (id: string) => Promise<void>;
  onSchedule: (task: StudyTask) => void;
  onViewEvent: (id: string) => void;
  onLibrary: (task: StudyTask) => void;
  onDelete: (task: StudyTask) => Promise<void>;
  onDirty: (dirty: boolean) => void;
  sourceApi?: AssignmentTaskApi;
  focusedTaskId?: string | null;
  filter: TaskBoardFilter;
  onFilterChange: (filter: TaskBoardFilter) => void;
};
const labels: Record<StudyTask['status'], string> = {
  inbox: '待接取',
  ready: '待接取',
  scheduled: '待接取',
  in_progress: '进行中',
  blocked: '受阻',
  done: '已完成',
  cancelled: '已取消',
};

function formatDurationBadge(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

export function TaskBoard({
  tasks,
  events,
  courses,
  onSave,
  onComplete,
  onSchedule,
  onViewEvent,
  onLibrary,
  onDelete,
  onDirty,
  sourceApi,
  focusedTaskId,
  filter,
  onFilterChange,
}: Props) {
  useEffect(() => () => onDirty(false), [onDirty]);
  useEffect(() => {
    if (focusedTaskId)
      document
        .querySelector(`[data-task-id="${CSS.escape(focusedTaskId)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
  }, [focusedTaskId]);
  const [editing, setEditing] = useState<StudyTask | null>(null),
    [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState(''),
    [note, setNote] = useState(''),
    [courseKey, setCourseKey] = useState(''),
    [project, setProject] = useState(''),
    [homework, setHomework] = useState(false),
    [due, setDue] = useState(''),
    [priority, setPriority] = useState<'low' | 'normal' | 'high'>('normal');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [feedback, setFeedback] = useState('');
  const [sort, setSort] = useState<TaskBoardSort>('default'),
    [groupBy, setGroupBy] = useState<TaskBoardGroupBy>('none'),
    [clockIso, setClockIso] = useState(() => new Date().toISOString()),
    [markdownPreviewOpen, setMarkdownPreviewOpen] = useState(false),
    [copyNotice, setCopyNotice] = useState('');
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const timer = window.setInterval(() => {
      setClockIso(new Date().toISOString());
    }, 60000);
    return () => window.clearInterval(timer);
  }, []);
  const scrollRef = useRef<HTMLDivElement>(null),
    editTrigger = useRef<HTMLButtonElement | null>(null),
    editAnchor = useRef<{ card: HTMLElement; offset: number } | null>(null),
    runLock = useRef(false);
  const visible = tasks.filter((task) => taskMatchesFilter(task, filter));
  const formPlacement = resolveTaskFormPlacement(
    formOpen,
    editing,
    visible,
    tasks,
  );
  useEffect(() => {
    if (formPlacement.hiddenEditing) {
      scrollRef.current?.scrollTo?.({ top: 0 });
    }
  }, [formPlacement.hiddenEditing]);
  useLayoutEffect(() => {
    if (formOpen) return;
    if (editTrigger.current && editTrigger.current.isConnected !== false) {
      editTrigger.current.focus({ preventScroll: true });
    }
    const anchor = editAnchor.current,
      scroller = scrollRef.current;
    if (anchor && scroller?.contains(anchor.card)) {
      // Folding a form must keep its card at the same place after scrolling within the editor.
      const delta =
        anchor.card.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        anchor.offset;
      if (Math.abs(delta) > 0.5)
        scroller.scrollBy({ top: delta, behavior: 'instant' });
    }
    editAnchor.current = null;
  }, [formOpen]);
  const change = () => onDirty(true);
  function edit(trigger: HTMLButtonElement, task?: StudyTask) {
    if (runLock.current || formOpen) return;
    editTrigger.current = trigger;
    const card = trigger.closest<HTMLElement>('.quest-card'),
      scroller = scrollRef.current;
    editAnchor.current =
      card && scroller
        ? {
            card,
            offset:
              card.getBoundingClientRect().top -
              scroller.getBoundingClientRect().top,
          }
        : null;
    setEditing(task ?? null);
    setFormOpen(true);
    setTitle(task?.title ?? '');
    setNote(task?.note ?? '');
    setCourseKey(task?.courseKey ?? '');
    setProject(task?.project ?? '');
    setHomework(task?.source === '课程作业');
    setDue(formatDueDateInput(task?.dueAt));
    setPriority(task?.priority ?? 'normal');
    setError('');
    setFeedback('');
    if (!task) scrollRef.current?.scrollTo?.({ top: 0 });
  }
  function closeForm() {
    setFormOpen(false);
    setEditing(null);
    setError('');
    onDirty(false);
  }
  async function run(operation: () => Promise<void>, message: string) {
    if (runLock.current) return;
    runLock.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await operation();
      setFeedback(message);
    } catch (error) {
      setError(error instanceof Error ? error.message : '任务保存失败，请重试');
    } finally {
      runLock.current = false;
      setBusy(false);
    }
  }
  const ordered = sortTasks(visible, sort, events, clockIso);
  const groups = groupTasks(ordered, groupBy, courses, clockIso);
  const summary = summarizeTaskBoard(visible, events, clockIso);
  const exportedTasks =
    groupBy === 'none' ? ordered : groups.flatMap((group) => group.tasks);
  const markdownPreview = markdownPreviewOpen
    ? formatTasksMarkdown(exportedTasks, courses)
    : '';
  async function copyMarkdownChecklist() {
    const markdown = formatTasksMarkdown(exportedTasks, courses);
    const clipboard =
      typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(markdown);
        setMarkdownPreviewOpen(false);
        setCopyNotice(
          exportedTasks.length
            ? `已复制 ${exportedTasks.length} 项任务的 Markdown 清单。`
            : '已复制空任务清单模板。',
        );
        return;
      } catch {
        // Fall through to read-only copyable preview without disturbing any active edit draft.
      }
    }
    setMarkdownPreviewOpen(true);
    setCopyNotice('无法直接写入剪贴板，已展开只读 Markdown 预览供手动复制。');
  }
  const form = (
    <form
      className="quest-form"
      aria-label={editing ? '编辑任务' : '新建任务'}
      onSubmit={(event) => {
        event.preventDefault();
        void run(
          async () => {
            const course = courses.find((item) => item.key === courseKey);
            const draft = normalizeTaskDraft({
              title,
              note,
              courseKey,
              project,
              source:
                homework
                  ? '课程作业'
                  : course?.name ||
                    project ||
                    (editing?.source !== '课程作业' ? editing?.source : '') ||
                    '个人任务',
              dueAt: resolveSubmittedDueAt(due, editing?.dueAt),
              priority,
              estimatedMinutes: editing?.estimatedMinutes ?? null,
            });
            await onSave({
              ...editing,
              ...draft,
              id: editing?.id ?? `task_${crypto.randomUUID()}`,
              status: editing?.status ?? 'inbox',
              createdAt: editing?.createdAt ?? new Date().toISOString(),
            });
            closeForm();
          },
          editing ? '任务已更新。' : '任务已记录，等待接取。',
        );
      }}
    >
      {formPlacement.hiddenEditing && (
        <output className="quest-meta">
          {formPlacement.deletedEditing
            ? '当前编辑的任务已不在任务列表中，未保存草稿已保留；可继续保存或点击“取消编辑”返回列表。'
            : '当前编辑的任务已不在当前筛选列表中，未保存草稿已保留；可继续保存或点击“取消编辑”返回列表。'}
        </output>
      )}
      <label>
        任务标题
        <input
          aria-label="任务标题"
          required
          maxLength={500}
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            change();
          }}
        />
      </label>
      <label>
        任务描述
        <textarea
          aria-label="任务描述"
          maxLength={10000}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
            change();
          }}
        />
      </label>
      <div className="quest-form-fields">
        <label>
          所属课程
          <select
            aria-label="所属课程"
            value={courseKey}
            onChange={(event) => {
              setCourseKey(event.target.value);
              change();
            }}
          >
            <option value="">不关联课程</option>
            {courses.map((course) => (
              <option key={course.key} value={course.key}>
                {course.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          项目
          <input
            aria-label="项目"
            maxLength={160}
            value={project}
            onChange={(event) => {
              setProject(event.target.value);
              change();
            }}
          />
        </label>
        <label>
          截止日期
          <input
            aria-label="截止日期"
            type="date"
            value={due}
            onChange={(event) => {
              setDue(event.target.value);
              change();
            }}
          />
        </label>
        <label>
          优先级
          <select
            aria-label="优先级"
            value={priority}
            onChange={(event) => {
              setPriority(event.target.value as typeof priority);
              change();
            }}
          >
            <option value="low">低</option>
            <option value="normal">普通</option>
            <option value="high">高</option>
          </select>
        </label>
      </div>
      <label className="quest-homework-mark"><input type="checkbox" checked={homework} onChange={event => { setHomework(event.target.checked); change(); }} />将此任务标记为课程作业</label>
      <p>标题含“作业”或已确认的资料库作业也会进入主页截止提醒。截止日期是最后期限；执行时间另行安排。</p>
      {error && (
        <p className="quest-error" role="alert">
          {error}
        </p>
      )}
      <div className="quest-actions">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => {
            if (!runLock.current) closeForm();
          }}
        >
          取消编辑
        </Button>
        <Button type="submit" disabled={busy}>
          {editing ? '保存任务' : '创建任务'}
        </Button>
      </div>
    </form>
  );
  function renderTaskCard(task: StudyTask) {
    const linked = events.filter(
      (event) =>
        event.taskId === task.id ||
        (!event.taskId && event.id === task.scheduledEventId),
    );
    return (
      <article
        key={task.id}
        className={`quest-card ${task.status}`}
        data-task-id={task.id}
      >
        <header>
          <button
            type="button"
            className="task-check"
            aria-label={`${task.status === 'done' ? '重新接取' : '完成'}任务：${task.title}`}
            disabled={
              busy ||
              formOpen ||
              !['in_progress', 'done'].includes(task.status)
            }
            onClick={() =>
              void run(
                () => onComplete(task.id),
                task.status === 'done'
                  ? '已重新接取任务。'
                  : '✓ 任务完成！完成记录已保留。',
              )
            }
          >
            {task.status === 'done' ? '✓' : '○'}
          </button>
          <h3>{task.title}</h3>
          <span className="quest-status">
            {labels[task.status] ?? '待接取'}
          </span>
        </header>
        <p className="quest-meta">
          {courses.find((course) => course.key === task.courseKey)?.name ||
            task.knowledgeSource?.courseName ||
            task.source ||
            '个人任务'}
          {task.source === '课程作业' && task.courseKey && ' · 课程作业'}
          {task.project &&
            task.project !== task.source &&
            ` · 项目：${task.project}`}{' '}
          ·{' '}
          {task.priority === 'high'
            ? '高优先级'
            : task.priority === 'low'
              ? '低优先级'
              : '普通优先级'}
        </p>
        {task.note && <p className="quest-description">{task.note}</p>}
        <p className="quest-meta">
          截止：{formatDueDateDisplay(task.dueAt)} ·{' '}
          {linked.length ? `已有 ${linked.length} 项日程` : '尚未安排时间'}
        </p>
        {linked.map((event) => (
          <button
            key={event.id}
            type="button"
            className="quest-linked-event"
            onClick={() => onViewEvent(event.id)}
          >
            查看关联日程：{event.date} {event.startTime}–{event.endTime}
            {event.completed ? '（日程已完成）' : ''}
          </button>
        ))}
        {task.knowledgeSource && (
          <TaskKnowledgeSource task={task} api={sourceApi} />
        )}
        <div className="quest-actions">
          {['inbox', 'ready', 'scheduled', 'blocked'].includes(task.status) && (
            <Button
              size="sm"
              disabled={busy || formOpen}
              onClick={() =>
                void run(
                  () => onSave({ ...task, status: 'in_progress' }),
                  '已接取任务，开始推进。',
                )
              }
            >
              接取任务
            </Button>
          )}
          {task.status === 'in_progress' && (
            <Button
              size="sm"
              disabled={busy || formOpen}
              onClick={() =>
                void run(
                  () => onComplete(task.id),
                  '✓ 任务完成！完成记录已保留。',
                )
              }
            >
              完成任务
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || formOpen}
            onClick={(event) => edit(event.currentTarget, task)}
          >
            编辑任务
          </Button>
          {!['done', 'cancelled', 'blocked'].includes(task.status) && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || formOpen}
              onClick={() => {
                if (!runLock.current && !formOpen) onSchedule(task);
              }}
            >
              安排时间 / AI 排期
            </Button>
          )}
          {(task.courseKey ||
            courses.some((course) => course.name === task.source)) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onLibrary(task)}
            >
              资料
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || formOpen}
            onClick={() =>
              void run(() => onDelete(task), '任务已删除。关联日程保留。')
            }
          >
            删除任务
          </Button>
        </div>
        {formPlacement.location === 'inline' && editing?.id === task.id && form}
      </article>
    );
  }
  return (
    <section className="quest-board" aria-label="任务板">
      <div className="quest-board-controls">
        <div className="quest-board-toolbar">
          <span>
            已完成 {tasks.filter((task) => task.status === 'done').length} /{' '}
            {tasks.length} 项目标
          </span>
          <div className="quest-board-toolbar-actions">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void copyMarkdownChecklist()}
            >
              复制 Markdown 清单
            </Button>
            <Button
              type="button"
              disabled={busy || formOpen}
              onClick={(event) => edit(event.currentTarget)}
            >
              添加任务
            </Button>
          </div>
        </div>
        <fieldset
          className="quest-filters"
          aria-label="任务状态筛选"
          disabled={busy || formOpen}
        >
          {TASK_FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => {
                if (!runLock.current && !formOpen) onFilterChange(value);
              }}
            >
              {label}
            </button>
          ))}
        </fieldset>
        <div className="quest-view-controls">
          <fieldset
            className="quest-control-group"
            aria-label="任务排序方式"
            disabled={busy || formOpen}
          >
            <span className="quest-control-label">排序</span>
            {TASK_BOARD_SORTS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={sort === value}
                onClick={() => {
                  if (!runLock.current && !formOpen) setSort(value);
                }}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <fieldset
            className="quest-control-group"
            aria-label="任务分组方式"
            disabled={busy || formOpen}
          >
            <span className="quest-control-label">分组</span>
            {TASK_BOARD_GROUPS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={groupBy === value}
                onClick={() => {
                  if (!runLock.current && !formOpen) setGroupBy(value);
                }}
              >
                {label}
              </button>
            ))}
          </fieldset>
        </div>
        <div className="quest-summary-strip" aria-label="任务工作量摘要">
          <span className="quest-summary-chip">当前 {summary.total} 项</span>
          <span
            className={`quest-summary-chip${summary.overdue > 0 ? ' is-overdue' : ''}`}
          >
            已逾期 {summary.overdue}
          </span>
          <span
            className={`quest-summary-chip${summary.dueWithin72h > 0 ? ' is-urgent' : ''}`}
          >
            72小时内 {summary.dueWithin72h}
          </span>
          <span className="quest-summary-chip">
            未排期 {summary.unscheduled}
          </span>
          <span className="quest-summary-chip">
            高优先级 {summary.highPriority}
          </span>
          {summary.estimatedTaskCount > 0 ? (
            <span className="quest-summary-chip">
              预计 {formatDurationBadge(summary.estimatedMinutesTotal)}（
              {summary.estimatedTaskCount} 项已估时）
            </span>
          ) : (
            summary.total > 0 && (
              <span className="quest-summary-chip">估时未填</span>
            )
          )}
        </div>
        {markdownPreviewOpen && (
          <div className="quest-markdown-preview">
            <div className="quest-markdown-preview-header">
              <span>Markdown 清单预览（只读，可手动复制）</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setMarkdownPreviewOpen(false);
                  setCopyNotice('');
                }}
              >
                收起预览
              </Button>
            </div>
            <textarea
              readOnly
              aria-label="Markdown 清单预览"
              value={markdownPreview}
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
        )}
        <div className="quest-board-message" aria-live="polite">
          {feedback && <output className="quest-feedback">{feedback}</output>}
          {copyNotice && (
            <output className="quest-copy-notice">{copyNotice}</output>
          )}
          {error && !formOpen && (
            <p className="quest-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
      <div className="quest-scroll" ref={scrollRef} aria-label="任务列表">
        <div className="quest-list">
          {formPlacement.location === 'top' && form}
          {groupBy === 'none'
            ? ordered.map(renderTaskCard)
            : groups.map((group) => (
                <section
                  key={group.key}
                  className="quest-group-section"
                  aria-label={`任务分组：${group.label}`}
                >
                  <header
                    className={`quest-group-heading${group.key === 'overdue' ? ' is-overdue' : ''}`}
                  >
                    <strong>{group.label}</strong>
                    <span className="quest-group-count">
                      {group.tasks.length}
                    </span>
                  </header>
                  {group.tasks.map(renderTaskCard)}
                </section>
              ))}
          {!visible.length && (
            <p className="quest-empty">
              这里还没有任务。可以先记录目标，稍后再安排时间。
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
