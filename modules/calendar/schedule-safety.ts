export const slotTimes = [
  { label: '08:30', range: '08:30–10:05', section: '第 1–2 节' },
  { label: '10:20', range: '10:20–11:55', section: '第 3–4 节' },
  { label: '14:30', range: '14:30–16:05', section: '第 5–6 节' },
  { label: '16:20', range: '16:20–17:55', section: '第 7–8 节' },
  { label: '19:30', range: '19:30–21:05', section: '第 9–10 节' },
  { label: '21:10', range: '21:10–21:55', section: '第 11 节' },
];

export function slotRange(row: number, span = 1) {
  const start = Math.max(0, Math.min(slotTimes.length - 1, Number.isFinite(row) ? Math.trunc(row) - 1 : 0));
  const end = Math.min(slotTimes.length - 1, start + (Number.isFinite(span) ? Math.max(1, Math.trunc(span)) : 1) - 1);
  return `${slotTimes[start].range.slice(0, 5)}–${slotTimes[end].range.slice(-5)}`;
}

export function nearestSlot(time: string) {
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  return slotTimes.reduce((best, slot, index) => Math.abs(minutes(slot.label) - minutes(time)) < Math.abs(minutes(slotTimes[best].label) - minutes(time)) ? index : best, 0) + 1;
}

export function endMinutes(start: number, end?: string) {
  if (!end || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end)) return start + 60;
  const minutes = Number(end.slice(0, 2)) * 60 + Number(end.slice(3));
  return minutes === 0 && start >= 0 ? 1440 : minutes;
}

const SEMESTER_START_MS = Date.UTC(2026, 7, 31);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function shiftIsoDate(date: string, days: number): string | undefined {
  if (!ISO_DATE.test(date) || !Number.isFinite(days)) return undefined;
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return undefined;
  const shifted = new Date(ms + days * 86400000);
  return Number.isNaN(shifted.getTime()) ? undefined : shifted.toISOString().slice(0, 10);
}

function dateForPosition(week: number, day: number): string | undefined {
  if (!Number.isFinite(week) || !Number.isFinite(day)) return undefined;
  const shifted = new Date(SEMESTER_START_MS + ((week - 1) * 7 + day - 1) * 86400000);
  return Number.isNaN(shifted.getTime()) ? undefined : shifted.toISOString().slice(0, 10);
}

type TimedEvent = { date?: string; endDate?: string; week: number; day: number; row: number; startTime?: string; endTime?: string; completed?: boolean };

function effectiveEndDate(item: TimedEvent, date: string | undefined, startTime: string, endTime: string): string | undefined {
  if (item.endDate) return item.endDate;
  if (!date) return undefined;
  return endTime === '00:00' && startTime !== '00:00' ? (shiftIsoDate(date, 1) ?? date) : date;
}

export function resetCompletionOnReschedule<T extends TimedEvent>(previous: T | undefined, next: T): T {
  if (!previous) return next;
  const previousStart = previous.startTime ?? slotRange(previous.row).slice(0, 5);
  const previousEnd = previous.endTime ?? slotRange(previous.row).slice(-5);
  const nextStart = next.startTime ?? slotRange(next.row).slice(0, 5);
  const nextEnd = next.endTime ?? slotRange(next.row).slice(-5);
  const previousDate = previous.date || dateForPosition(previous.week, previous.day);
  const nextDate = next.date || dateForPosition(next.week, next.day);
  const moved = effectiveEndDate(previous, previousDate, previousStart, previousEnd) !== effectiveEndDate(next, nextDate, nextStart, nextEnd) ||
    previousDate !== nextDate || previous.week !== next.week || previous.day !== next.day ||
    previousStart !== nextStart || previousEnd !== nextEnd;
  return moved ? { ...next, completed: false } : next;
}

export function remainingSeconds(deadline: number, now: number) {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}
