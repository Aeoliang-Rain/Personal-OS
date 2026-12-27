const MS_PER_DAY = 86_400_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type MilestoneInsightInput = Readonly<{
  date: string;
  annual?: boolean;
  repeat?: 'annual' | 'once' | 'none';
}>;

export type HundredDayMilestone = Readonly<{
  milestone: number;
  daysUntil: number;
  targetDate: string;
}>;

export type MilestoneInsight = Readonly<{
  isToday: boolean;
  elapsedDays: number | null;
  daysUntil: number | null;
  nextHundredDay: HundredDayMilestone | null;
  nextAnniversaryNumber: number | null;
  nextAnniversaryDate: string | null;
}>;

// UTC is only a coordinate for date-only components, never elapsed local hours.
function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function diffUtcDays(targetIso: string, baseIso: string): number {
  return Math.round((Date.parse(`${targetIso}T00:00:00Z`) - Date.parse(`${baseIso}T00:00:00Z`)) / MS_PER_DAY);
}

function shiftUtcDate(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

// Consistent with important-dates.ts: a Feb 29 anniversary occurs on Feb 28 in non-leap years.
function anniversaryDateForYear(originIso: string, year: number): string {
  const yearPrefix = String(year).padStart(4, '0');
  const suffix = originIso.slice(4);
  const candidate = `${yearPrefix}${suffix}`;
  if (isValidIsoDate(candidate)) return candidate;
  if (suffix === '-02-29') return `${yearPrefix}-02-28`;
  return '';
}

function nextAnnualAnniversary(
  originIso: string,
  todayIso: string,
): { number: number; date: string } | null {
  const originYear = Number(originIso.slice(0, 4));
  const todayYear = Number(todayIso.slice(0, 4));
  const startYear = Math.max(todayYear, originYear + 1);
  for (let year = startYear; year <= startYear + 1; year++) {
    const candidate = anniversaryDateForYear(originIso, year);
    if (isValidIsoDate(candidate) && candidate >= todayIso) {
      return { number: year - originYear, date: candidate };
    }
  }
  return null;
}

/**
 * Computes date-only UTC milestone insights (elapsed days, next 100-day milestone, and
 * annual anniversary projection). Returns `null` when either date string is invalid.
 */
export function milestoneInsight(
  item: MilestoneInsightInput | null | undefined,
  todayIso: string,
): MilestoneInsight | null {
  if (!item || !isValidIsoDate(item.date) || !isValidIsoDate(todayIso)) {
    return null;
  }

  const deltaFromToday = diffUtcDays(item.date, todayIso);
  if (deltaFromToday > 0) {
    return {
      isToday: false,
      elapsedDays: null,
      daysUntil: deltaFromToday,
      nextHundredDay: null,
      nextAnniversaryNumber: null,
      nextAnniversaryDate: null,
    };
  }

  const elapsedDays = deltaFromToday === 0 ? 0 : -deltaFromToday;
  const isToday = elapsedDays === 0;
  const nextMilestone = (Math.floor(elapsedDays / 100) + 1) * 100;
  const nextHundredDay: HundredDayMilestone = {
    milestone: nextMilestone,
    daysUntil: nextMilestone - elapsedDays,
    targetDate: shiftUtcDate(item.date, nextMilestone),
  };

  const isAnnual = item.annual === true || item.repeat === 'annual';
  const anniversary = isAnnual ? nextAnnualAnniversary(item.date, todayIso) : null;

  return {
    isToday,
    elapsedDays,
    daysUntil: isToday ? 0 : anniversary ? diffUtcDays(anniversary.date, todayIso) : null,
    nextHundredDay,
    nextAnniversaryNumber: anniversary ? anniversary.number : null,
    nextAnniversaryDate: anniversary ? anniversary.date : null,
  };
}

/**
 * Produces concise UI chip labels for a computed milestone insight.
 */
export function formatMilestoneInsightChips(insight: MilestoneInsight | null): string[] {
  if (!insight) return [];
  const chips: string[] = [];
  if (insight.isToday && insight.nextHundredDay) {
    chips.push(`就在今天 · 距第 ${insight.nextHundredDay.milestone} 天还有 ${insight.nextHundredDay.daysUntil} 天`);
  } else if (insight.elapsedDays !== null && insight.elapsedDays > 0 && insight.nextHundredDay) {
    chips.push(`已过 ${insight.elapsedDays} 天 · 距第 ${insight.nextHundredDay.milestone} 天还有 ${insight.nextHundredDay.daysUntil} 天`);
  }
  if (insight.nextAnniversaryNumber !== null) {
    if (!insight.isToday && insight.daysUntil === 0) {
      chips.push(`今天满 ${insight.nextAnniversaryNumber} 周年`);
    } else {
      chips.push(`下次将满 ${insight.nextAnniversaryNumber} 周年`);
    }
  }
  return chips;
}
