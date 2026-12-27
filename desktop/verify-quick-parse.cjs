const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');
const { interval } = require('./calendar-domain.mjs');
const scope = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../modules/calendar/quick-parse.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, scope);
const parseQuickEvent = scope.exports.parseQuickEvent;
const parseQuickDuration = scope.exports.parseQuickDuration;
const today = '2026-09-20'; // 周日

// 用户核心场景：相对日期 + 时段 + 中文钟点 + 标题。
const r1 = parseQuickEvent('明天下午三点开会', today);
assert.equal(r1.date, '2026-09-21');
assert.equal(r1.startTime, '15:00');
assert.equal(r1.endTime, '16:00');
assert.equal(r1.title, '开会');
assert.equal(r1.matched.date, '明天');
assert.equal(r1.matched.time, '下午三点');

// 相对日 + 中文分钟 + 显式时长。
const r2 = parseQuickEvent('后天上午十点半晨跑，40分钟', today);
assert.equal(r2.date, '2026-09-22');
assert.equal(r2.startTime, '10:30');
assert.equal(r2.endTime, '11:10');
assert.equal(r2.title, '晨跑');

// “晚上”时段 + 一个半小时（90 分钟）。
const r3 = parseQuickEvent('今天晚上八点复习半导体，一个半小时', today);
assert.equal(r3.date, '2026-09-20');
assert.equal(r3.startTime, '20:00');
assert.equal(r3.endTime, '21:30');
assert.equal(r3.title, '复习半导体');

// 周几：周日说“周五”指本周五（已过则下周，这里未过）。
const r4 = parseQuickEvent('周五下午两点半交报告', today);
assert.equal(r4.date, '2026-09-25');
assert.equal(r4.startTime, '14:30');
assert.equal(r4.endTime, '15:30');
assert.equal(r4.title, '交报告');

// 下周X按自然周理解：周日所说的“下周三”是三天后。
const r5 = parseQuickEvent('下周三9:00体检', today);
assert.equal(r5.date, '2026-09-23');
assert.equal(r5.startTime, '09:00');
assert.equal(r5.endTime, '10:00');
assert.equal(r5.title, '体检');

// 月日：默认今年，未过不顺延；无时间时 startTime 保持 undefined。
const r6 = parseQuickEvent('10月3号回家', today);
assert.equal(r6.date, '2026-10-03');
assert.equal(r6.startTime, undefined);
assert.equal(r6.title, '回家');

// 时间范围：结尾“五点”继承“下午”。
const r7 = parseQuickEvent('下午三点到五点小组讨论', today);
assert.equal(r7.date, undefined);
assert.equal(r7.startTime, '15:00');
assert.equal(r7.endTime, '17:00');
assert.equal(r7.title, '小组讨论');

// 今晚/明晚没写钟点 → 默认 19:00。
const r8 = parseQuickEvent('明晚班会', today);
assert.equal(r8.date, '2026-09-21');
assert.equal(r8.startTime, '19:00');
assert.equal(r8.endTime, '20:00');
assert.equal(r8.title, '班会');

// “今晚八点”：时段词随日期片段带走后仍按晚上理解。
const r9 = parseQuickEvent('今晚八点复盘', today);
assert.equal(r9.date, '2026-09-20');
assert.equal(r9.startTime, '20:00');
assert.equal(r9.title, '复盘');

// “三点三楼”：裸中文分钟被门牌排除词挡住，“三楼”留在标题里。
const r10 = parseQuickEvent('三点三楼开会', today);
assert.equal(r10.startTime, '03:00');
assert.equal(r10.title, '三楼开会');

// 跨午夜截断为 23:59；“半小时”识别为时长。
const r11 = parseQuickEvent('晚上11点半睡觉，半小时', today);
assert.equal(r11.startTime, '23:30');
assert.equal(r11.endTime, '23:59');
assert.equal(r11.title, '睡觉');

// “十分钟”是时长不是分钟位；门牌“3号楼”不是日期。
const r12 = parseQuickEvent('提醒一下周五 3号楼 自习十分钟', today);
assert.equal(r12.date, '2026-09-25');
assert.equal(r12.title, '3号楼 自习');
assert.equal(r12.endTime, undefined);

// 只有标题也可预填；空输入返回 null。
const r13 = parseQuickEvent('随便写写', today);
assert.equal(r13.title, '随便写写');
assert.equal(r13.date, undefined);
assert.equal(parseQuickEvent('', today), null);
assert.equal(parseQuickEvent('明天开会', '2026-9-20'), null);

// 周中说“下周一”不得多跳一周。
assert.equal(parseQuickEvent('下周一9点开会', '2026-09-22').date, '2026-09-28');

// “今晚”携带的晚上时段也要传给范围结束时间。
const eveningRange = parseQuickEvent('今晚八点到九点复习', '2026-09-22');
assert.equal(eveningRange.startTime, '20:00');
assert.equal(eveningRange.endTime, '21:00');

// 非法完整日期返回可展示错误，不得抛出 RangeError。
const invalidDate = parseQuickEvent('2026年13月1日开会', '2026-09-22');
assert.match(invalidDate.error, /日期无效/);

// 月日顺延：2月29日跨越非闰年与世纪非闰年（2100），且不得产出 2029-02-29 这类非法日期。
const leapAfter = parseQuickEvent('2月29日 体检', '2028-03-01');
assert.equal(leapAfter.error, undefined);
assert.equal(leapAfter.date, '2032-02-29');
assert.equal(leapAfter.title, '体检');

const leapFromNonLeap = parseQuickEvent('2月29日 体检', '2027-06-01');
assert.equal(leapFromNonLeap.error, undefined);
assert.equal(leapFromNonLeap.date, '2028-02-29');
assert.equal(leapFromNonLeap.title, '体检');

assert.equal(parseQuickEvent('2月29日 体检', '2028-02-29').date, '2028-02-29');
assert.equal(parseQuickEvent('2-29 体检', '2028-01-15').date, '2028-02-29');
assert.equal(parseQuickEvent('2月29日 体检', '2096-03-01').date, '2104-02-29');
assert.equal(parseQuickEvent('3月5日 复查', '2026-09-20').date, '2027-03-05');

// 永远不可能存在的月日继续报错。
for (const bad of ['2月30日 开会', '4月31日 开会', '13月1日 开会', '0月5日 开会', '5月0日 开会']) {
  assert.match(parseQuickEvent(bad, today).error, /日期无效/);
}

// X号 / X日顺延：目标日期在当前月或下月不存在时，持续顺延到下一个含该日的有效月份。
const dayRollSkipFeb = parseQuickEvent('30号 交报告', '2026-01-31');
assert.equal(dayRollSkipFeb.date, '2026-03-30');
assert.equal(dayRollSkipFeb.title, '交报告');

const dayRollFromFeb = parseQuickEvent('31号 开会', '2026-02-10');
assert.equal(dayRollFromFeb.date, '2026-03-31');
assert.equal(dayRollFromFeb.title, '开会');

assert.equal(parseQuickEvent('31日 复盘', '2026-04-10').date, '2026-05-31');
assert.equal(parseQuickEvent('29号 体检', '2026-02-10').date, '2026-03-29');
assert.equal(parseQuickEvent('29号 体检', '2028-02-10').date, '2028-02-29');
assert.equal(parseQuickEvent('30号 开会', '2026-12-31').date, '2027-01-30');
assert.equal(parseQuickEvent('31号 总结', '2026-01-31').date, '2026-01-31');

// 无效日号（0号/32号）不作为日期解析。
assert.equal(parseQuickEvent('0号 开会', today).date, undefined);
assert.equal(parseQuickEvent('32号 开会', today).date, undefined);
assert.equal(parseQuickEvent('明天 32号 开会', today).date, '2026-09-21');

// 1. 复合时长“X小时Y分钟”在 parseQuickDuration 与 parseQuickEvent 中整体识别，冲突时长仍报错。
assert.equal(parseQuickDuration('1小时30分钟'), 90);
assert.equal(parseQuickDuration('2小时15分钟'), 135);
assert.equal(parseQuickDuration('一小时三十分钟'), 90);
assert.equal(parseQuickDuration('两小时零五分钟'), 125);
assert.equal(parseQuickDuration('1个小时20分'), 80);
assert.throws(() => parseQuickDuration('1小时或者30分钟'), /多个预计时长/);
assert.throws(() => parseQuickDuration('1小时30分钟或者2小时'), /多个预计时长/);
assert.throws(() => parseQuickDuration('1.5小时30分钟'), /多个预计时长/);
assert.throws(() => parseQuickDuration('1小时90分钟'), /多个预计时长/);
assert.throws(() => parseQuickDuration('-1小时30分钟'), /预计需要多久/);
const compoundEvent = parseQuickEvent('明天下午3点写作业1小时30分钟', today);
assert.equal(compoundEvent.date, '2026-09-21');
assert.equal(compoundEvent.startTime, '15:00');
assert.equal(compoundEvent.endTime, '16:30');
assert.equal(compoundEvent.title, '写作业');
assert.equal(compoundEvent.matched.duration, '1小时30分钟');
const compoundCnEvent = parseQuickEvent('明天下午3点写作业一小时三十分钟', today);
assert.equal(compoundCnEvent.startTime, '15:00');
assert.equal(compoundCnEvent.endTime, '16:30');
assert.equal(compoundCnEvent.title, '写作业');
const adverbEvent = parseQuickEvent('明天下午3点复习1小时十分重要', today);
assert.equal(adverbEvent.startTime, '15:00');
assert.equal(adverbEvent.endTime, '16:00');
assert.equal(adverbEvent.title, '复习 十分重要');

// 2. 23:59 开始且跨午夜的事件不得产出零时长 23:59–23:59，应产出次日零点 00:00 并通过 interval() 校验。
const lateNight = parseQuickEvent('明天23:59交作业', today);
assert.equal(lateNight.date, '2026-09-21');
assert.equal(lateNight.startTime, '23:59');
assert.equal(lateNight.endTime, '00:00');
assert.equal(lateNight.title, '交作业');
const lateSlot = interval(lateNight);
assert.equal(lateSlot.endDate, '2026-09-22');
assert(lateSlot.end > lateSlot.start);
const lateNightCn = parseQuickEvent('明天晚上11点59分交作业', today);
assert.equal(lateNightCn.startTime, '23:59');
assert.equal(lateNightCn.endTime, '00:00');
assert(interval(lateNightCn).end > interval(lateNightCn).start);

// 3. “中午”时段后接 24 小时制结束钟点（13..23）不得丢弃结束时间或泄漏进标题。
const noon24 = parseQuickEvent('明天中午12点到14点开会', today);
assert.equal(noon24.date, '2026-09-21');
assert.equal(noon24.startTime, '12:00');
assert.equal(noon24.endTime, '14:00');
assert.equal(noon24.title, '开会');
assert(interval(noon24).end > interval(noon24).start);
const noonHalf = parseQuickEvent('明天中午11点半到13点半午休', today);
assert.equal(noonHalf.startTime, '11:30');
assert.equal(noonHalf.endTime, '13:30');
assert.equal(noonHalf.title, '午休');
const noon12h = parseQuickEvent('明天中午12点到2点开会', today);
assert.equal(noon12h.startTime, '12:00');
assert.equal(noon12h.endTime, '14:00');
assert.equal(noon12h.title, '开会');
const noon11 = parseQuickEvent('明天中午11点到12点吃饭', today);
assert.equal(noon11.startTime, '11:00');
assert.equal(noon11.endTime, '12:00');
assert.equal(noon11.title, '吃饭');

// 4. 跨午间未写结束时段时自动顺延至下午；真正倒挂或相等的区间返回可展示错误，零点 00:00 仍作为有效次日午夜。
const crossNoon = parseQuickEvent('明天上午10点到2点开会', today);
assert.equal(crossNoon.date, '2026-09-21');
assert.equal(crossNoon.startTime, '10:00');
assert.equal(crossNoon.endTime, '14:00');
assert.equal(crossNoon.title, '开会');
assert(interval(crossNoon).end > interval(crossNoon).start);
const crossNoonHalf = parseQuickEvent('明天上午10点半到两点半开会', today);
assert.equal(crossNoonHalf.startTime, '10:30');
assert.equal(crossNoonHalf.endTime, '14:30');
assert.equal(crossNoonHalf.title, '开会');
const crossNoonBare = parseQuickEvent('明天10点到2点开会', today);
assert.equal(crossNoonBare.startTime, '10:00');
assert.equal(crossNoonBare.endTime, '14:00');
assert.equal(crossNoonBare.title, '开会');
const toMidnight = parseQuickEvent('明天晚上8点到12点复习', today);
assert.equal(toMidnight.startTime, '20:00');
assert.equal(toMidnight.endTime, '00:00');
assert.equal(interval(toMidnight).endDate, '2026-09-22');
const toZeroZero = parseQuickEvent('明天晚上8点到00:00复习', today);
assert.equal(toZeroZero.startTime, '20:00');
assert.equal(toZeroZero.endTime, '00:00');
assert.equal(interval(toZeroZero).endDate, '2026-09-22');
for (const badRange of [
  '明天下午5点到3点开会',
  '明天下午3点到上午10点开会',
  '明天15:00到13:00开会',
  '明天15:00到09:00开会',
  '明天09:00到08:00开会',
  '明天上午10点半到10点开会',
  '明天上午10点到10点开会',
  '明天中午12点到11点开会',
  '明天0点到0点开会',
  '明天23点到1点开会',
]) {
  const inverted = parseQuickEvent(badRange, today);
  assert.match(inverted?.error ?? '', /结束时间需要晚于开始时间/, badRange);
}

// 界面接线：解析器已接入“安排一段时间”表单。
const source = fs.readFileSync(path.join(__dirname, '../app/page.tsx'), 'utf8');
const editor = fs.readFileSync(path.join(__dirname, '../modules/calendar/components/EventEditor.tsx'), 'utf8');
assert(source.includes('parseQuickEvent(raw, todayIso)'));
assert(source.includes('applyQuickParse={applyQuickParse}'));
assert(editor.includes('quick-parse-row') && editor.includes('onClick={applyQuickParse}'));
console.log('PASS: quick event parsing (relative/weekday/date literals, periods, ranges, duration, title cleanup) and add-modal wiring');
