import { shanghaiClock } from '../../shared/time/clock';

export const FLASHCARDS_SCHEMA_VERSION = 1 as const;
export const FLASHCARDS_EXPORT_FORMAT = 'qishi-flashcards-backup' as const;

export const MAX_FLASHCARDS = 500;
export const MAX_DECK_LENGTH = 60;
export const MAX_FRONT_LENGTH = 600;
export const MAX_BACK_LENGTH = 2000;
export const MAX_HINT_LENGTH = 300;
export const MAX_TAG_LENGTH = 60;
export const MAX_ID_LENGTH = 80;

export const DEFAULT_EASE_FACTOR = 2.5;
export const MIN_EASE_FACTOR = 1.3;
export const MAX_EASE_FACTOR = 3.5;
export const MAX_INTERVAL_DAYS = 3650;
export const MAX_REPETITIONS = 9999;
export const MAX_REVIEW_COUNT = 100000;

export const MASTERED_MIN_REPETITIONS = 3;
export const MASTERED_MIN_INTERVAL_DAYS = 14;

export const FLASHCARD_CATEGORIES = ['概念', '公式', '词汇', '错题'] as const;
export type FlashcardCategory = (typeof FLASHCARD_CATEGORIES)[number];

export const REVIEW_RATINGS = ['again', 'hard', 'good', 'easy'] as const;
export type ReviewRating = (typeof REVIEW_RATINGS)[number];

export const REVIEW_RATING_LABELS: Readonly<Record<ReviewRating, string>> = {
  again: '重来',
  hard: '困难',
  good: '良好',
  easy: '简单',
};

export type CardMasteryStatus = 'new' | 'learning' | 'mastered';

export const MASTERY_LABELS: Readonly<Record<CardMasteryStatus, string>> = {
  new: '新卡',
  learning: '学习中',
  mastered: '已掌握',
};

export type Flashcard = Readonly<{
  id: string;
  deck: string;
  category: FlashcardCategory;
  front: string;
  back: string;
  hint: string;
  tag: string;
  createdDate: string;
  repetitions: number;
  intervalDays: number;
  easeFactor: number;
  nextReviewDate: string;
  lastReviewedDate: string | null;
  reviewCount: number;
  lapses: number;
}>;

export type FlashcardsState = Readonly<{
  schemaVersion: typeof FLASHCARDS_SCHEMA_VERSION;
  cards: readonly Flashcard[];
  updatedAt: string;
}>;

export type FlashcardDraftInput = Readonly<{
  deck: unknown;
  category: unknown;
  front: unknown;
  back: unknown;
  hint?: unknown;
  tag?: unknown;
}>;

export type NormalizedFlashcardDraft = Readonly<{
  deck: string;
  category: FlashcardCategory;
  front: string;
  back: string;
  hint: string;
  tag: string;
}>;

export type ValidationResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; error: string; errors: readonly string[] }>;

export type StateTransitionResult =
  | Readonly<{ ok: true; state: FlashcardsState; affectedCard?: Flashcard }>
  | Readonly<{ ok: false; error: string }>;

export type ReviewIntervalPreview = Readonly<{
  rating: ReviewRating;
  label: string;
  intervalDays: number;
  intervalText: string;
  nextReviewDate: string;
  nextEaseFactor: number;
}>;

export type DeckSummary = Readonly<{
  deck: string;
  totalCards: number;
  dueCount: number;
  overdueCount: number;
  newCount: number;
  learningCount: number;
  masteredCount: number;
  masteryRate: number;
  retentionRate: number;
  nextDueDate: string | null;
}>;

export type FlashcardsSummary = Readonly<{
  todayDate: string;
  totalCards: number;
  dueCount: number;
  overdueCount: number;
  reviewedTodayCount: number;
  newCount: number;
  learningCount: number;
  masteredCount: number;
  totalReviews: number;
  totalLapses: number;
  masteryRate: number;
  retentionRate: number;
  averageEase: number;
  decks: readonly DeckSummary[];
  categoryCounts: Readonly<Record<FlashcardCategory, number>>;
  nextDueDate: string | null;
}>;

export type BulkParseError = Readonly<{
  lineNumber: number;
  rawLine: string;
  message: string;
}>;

export type BulkParseResult = Readonly<{
  valid: readonly NormalizedFlashcardDraft[];
  errors: readonly BulkParseError[];
  totalLines: number;
  ignoredBlankLines: number;
  truncatedByCapacity: number;
}>;

export type FlashcardsImportPreview = Readonly<{
  state: FlashcardsState;
  summary: FlashcardsSummary;
  cardCount: number;
  deckCount: number;
}>;

export type FlashcardsImportPreviewResult =
  | Readonly<{ ok: true; preview: FlashcardsImportPreview }>
  | Readonly<{ ok: false; error: string; errors: readonly string[] }>;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;
const SAFE_ID_RE = /^[A-Za-z0-9._:-]+$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) {
      out += input[i];
    }
  }
  return out;
}

export function getTodayBeijingDate(now: Date = new Date()): string {
  return shanghaiClock(now).date;
}

export function isValidDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1970 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

export function parseDateToUtcMs(dateStr: string): number {
  if (!isValidDateString(dateStr)) {
    throw new Error(`无效日期格式：${String(dateStr)}`);
  }
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  return Date.UTC(year, month - 1, day);
}

export function addDaysToDate(dateStr: string, days: number): string {
  if (!Number.isFinite(days) || !Number.isInteger(days)) {
    throw new Error(`无效天数偏移：${String(days)}`);
  }
  const baseMs = parseDateToUtcMs(dateStr);
  const shifted = new Date(baseMs + days * MS_PER_DAY);
  if (!Number.isFinite(shifted.getTime())) {
    throw new Error(`日期偏移超出有效范围：${dateStr} + ${days}`);
  }
  const year = shifted.getUTCFullYear();
  if (year < 1970 || year > 9999) {
    throw new Error(`日期偏移超出有效年份：${year}`);
  }
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${String(year).padStart(4, '0')}-${month}-${day}`;
}

export function diffCalendarDays(fromDate: string, toDate: string): number {
  return Math.round((parseDateToUtcMs(toDate) - parseDateToUtcMs(fromDate)) / MS_PER_DAY);
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function clampEaseFactor(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_EASE_FACTOR;
  }
  const clamped = Math.min(MAX_EASE_FACTOR, Math.max(MIN_EASE_FACTOR, value));
  return round2(clamped);
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function isFlashcardCategory(value: unknown): value is FlashcardCategory {
  return typeof value === 'string' && (FLASHCARD_CATEGORIES as readonly string[]).includes(value);
}

export function isReviewRating(value: unknown): value is ReviewRating {
  return typeof value === 'string' && (REVIEW_RATINGS as readonly string[]).includes(value);
}

function normalizeText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return stripControlChars(value).replace(/\r\n?/g, '\n').trim();
}

function normalizeSingleLine(value: unknown): string {
  return normalizeText(value).replace(/\s+/g, ' ');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

export function getCardMastery(card: Flashcard): CardMasteryStatus {
  const reviewCount = clampInt(card.reviewCount, 0, MAX_REVIEW_COUNT, 0);
  if (reviewCount === 0) return 'new';
  const reps = clampInt(card.repetitions, 0, MAX_REPETITIONS, 0);
  const interval = clampInt(card.intervalDays, 0, MAX_INTERVAL_DAYS, 0);
  if (reps >= MASTERED_MIN_REPETITIONS && interval >= MASTERED_MIN_INTERVAL_DAYS) {
    return 'mastered';
  }
  return 'learning';
}

export function formatIntervalLabel(intervalDays: number): string {
  const days = clampInt(intervalDays, 0, MAX_INTERVAL_DAYS, 0);
  if (days === 0) return '今日再练';
  if (days === 1) return '1 天后';
  if (days < 60) return `${days} 天后`;
  if (days < 365) {
    const months = Math.max(2, Math.round(days / 30));
    return `${days} 天（约 ${months} 个月）`;
  }
  const years = (days / 365).toFixed(1).replace(/\.0$/, '');
  return `${days} 天（约 ${years} 年）`;
}

export function reviewCard(
  card: Flashcard,
  rating: ReviewRating,
  todayDate: string = getTodayBeijingDate(),
): Flashcard {
  if (!isValidDateString(todayDate)) {
    throw new Error(`无效复习日期：${String(todayDate)}`);
  }
  if (!isReviewRating(rating)) {
    throw new Error(`无效复习评分：${String(rating)}`);
  }

  const baseEase = clampEaseFactor(card.easeFactor);
  const prevReps = clampInt(card.repetitions, 0, MAX_REPETITIONS, 0);
  const prevInterval = clampInt(card.intervalDays, 0, MAX_INTERVAL_DAYS, 0);
  const prevReviews = clampInt(card.reviewCount, 0, MAX_REVIEW_COUNT, 0);
  const prevLapses = clampInt(card.lapses, 0, MAX_REVIEW_COUNT, 0);

  let nextEase = baseEase;
  let nextReps = prevReps;
  let nextInterval = prevInterval;
  let nextLapses = prevLapses;

  if (rating === 'again') {
    nextEase = clampEaseFactor(baseEase - 0.2);
    nextReps = 0;
    nextInterval = 0;
    nextLapses = Math.min(MAX_REVIEW_COUNT, prevLapses + 1);
  } else if (rating === 'hard') {
    nextEase = clampEaseFactor(baseEase - 0.14);
    nextReps = Math.min(MAX_REPETITIONS, prevReps + 1);
    if (prevReps === 0) {
      nextInterval = 1;
    } else if (prevReps === 1) {
      nextInterval = 3;
    } else {
      const scaled = Math.round(prevInterval * 1.2);
      nextInterval = clampInt(Math.max(prevInterval + 1, scaled), 1, MAX_INTERVAL_DAYS, 1);
    }
  } else if (rating === 'good') {
    nextEase = baseEase;
    nextReps = Math.min(MAX_REPETITIONS, prevReps + 1);
    if (prevReps === 0) {
      nextInterval = 1;
    } else if (prevReps === 1) {
      nextInterval = 6;
    } else {
      const scaled = Math.round(prevInterval * baseEase);
      nextInterval = clampInt(Math.max(prevInterval + 1, scaled), 1, MAX_INTERVAL_DAYS, 1);
    }
  } else {
    nextEase = clampEaseFactor(baseEase + 0.15);
    nextReps = Math.min(MAX_REPETITIONS, prevReps + 1);
    if (prevReps === 0) {
      nextInterval = 4;
    } else if (prevReps === 1) {
      nextInterval = 8;
    } else {
      const goodDays = Math.max(prevInterval + 1, Math.round(prevInterval * baseEase));
      const easyDays = Math.round(prevInterval * nextEase * 1.3);
      nextInterval = clampInt(Math.max(goodDays + 1, easyDays), 1, MAX_INTERVAL_DAYS, 4);
    }
  }

  const nextReviewDate = addDaysToDate(todayDate, nextInterval);

  return {
    ...card,
    repetitions: nextReps,
    intervalDays: nextInterval,
    easeFactor: nextEase,
    nextReviewDate,
    lastReviewedDate: todayDate,
    reviewCount: Math.min(MAX_REVIEW_COUNT, prevReviews + 1),
    lapses: nextLapses,
  };
}

export function previewReviewIntervals(
  card: Flashcard,
  todayDate: string = getTodayBeijingDate(),
): Readonly<Record<ReviewRating, ReviewIntervalPreview>> {
  const build = (rating: ReviewRating): ReviewIntervalPreview => {
    const next = reviewCard(card, rating, todayDate);
    return {
      rating,
      label: REVIEW_RATING_LABELS[rating],
      intervalDays: next.intervalDays,
      intervalText: formatIntervalLabel(next.intervalDays),
      nextReviewDate: next.nextReviewDate,
      nextEaseFactor: next.easeFactor,
    };
  };

  return {
    again: build('again'),
    hard: build('hard'),
    good: build('good'),
    easy: build('easy'),
  };
}

export function createEmptyState(todayDate: string = getTodayBeijingDate()): FlashcardsState {
  const safeDate = isValidDateString(todayDate) ? todayDate : getTodayBeijingDate();
  return {
    schemaVersion: FLASHCARDS_SCHEMA_VERSION,
    cards: [],
    updatedAt: safeDate,
  };
}

export function validateCardDraft(
  input: FlashcardDraftInput,
): ValidationResult<NormalizedFlashcardDraft> {
  const errors: string[] = [];
  const deck = normalizeSingleLine(input.deck);
  const front = normalizeText(input.front);
  const back = normalizeText(input.back);
  const hint = normalizeText(input.hint ?? '');
  const tag = normalizeSingleLine(input.tag ?? '');

  if (!deck) {
    errors.push('请输入所属课程或卡组名称');
  } else if (deck.length > MAX_DECK_LENGTH) {
    errors.push(`卡组名称不能超过 ${MAX_DECK_LENGTH} 个字符`);
  }

  if (!isFlashcardCategory(input.category)) {
    errors.push(`卡片分类无效，仅支持：${FLASHCARD_CATEGORIES.join(' / ')}`);
  }

  if (!front) {
    errors.push('请输入正面问题内容');
  } else if (front.length > MAX_FRONT_LENGTH) {
    errors.push(`正面问题不能超过 ${MAX_FRONT_LENGTH} 个字符`);
  }

  if (!back) {
    errors.push('请输入背面答案内容');
  } else if (back.length > MAX_BACK_LENGTH) {
    errors.push(`背面答案不能超过 ${MAX_BACK_LENGTH} 个字符`);
  }

  if (hint.length > MAX_HINT_LENGTH) {
    errors.push(`记忆提示不能超过 ${MAX_HINT_LENGTH} 个字符`);
  }

  if (tag.length > MAX_TAG_LENGTH) {
    errors.push(`标签不能超过 ${MAX_TAG_LENGTH} 个字符`);
  }

  if (errors.length > 0 || !isFlashcardCategory(input.category)) {
    return { ok: false, error: errors[0] ?? '闪卡信息校验失败', errors };
  }

  return {
    ok: true,
    value: {
      deck,
      category: input.category,
      front,
      back,
      hint,
      tag,
    },
  };
}

export function generateCardId(
  existingIds: ReadonlySet<string>,
  seedDate: string = getTodayBeijingDate(),
): string {
  const compactDate = seedDate.replace(/-/g, '');
  let seq = existingIds.size + 1;
  while (seq < 1000000) {
    const candidate = `fc-${compactDate}-${String(seq).padStart(4, '0')}`;
    if (!existingIds.has(candidate)) return candidate;
    seq += 1;
  }
  return `fc-${compactDate}-${Date.now().toString(36)}`;
}

export function createFlashcard(
  draft: NormalizedFlashcardDraft,
  todayDate: string,
  id: string,
): Flashcard {
  if (!isValidDateString(todayDate)) {
    throw new Error(`无效创建日期：${String(todayDate)}`);
  }
  return {
    id,
    deck: draft.deck,
    category: draft.category,
    front: draft.front,
    back: draft.back,
    hint: draft.hint,
    tag: draft.tag,
    createdDate: todayDate,
    repetitions: 0,
    intervalDays: 0,
    easeFactor: DEFAULT_EASE_FACTOR,
    nextReviewDate: todayDate,
    lastReviewedDate: null,
    reviewCount: 0,
    lapses: 0,
  };
}

export function addFlashcard(
  state: FlashcardsState,
  input: FlashcardDraftInput,
  todayDate: string = getTodayBeijingDate(),
): StateTransitionResult {
  if (!isValidDateString(todayDate)) {
    return { ok: false, error: '当前日期无效，无法新增闪卡' };
  }
  if (state.cards.length >= MAX_FLASHCARDS) {
    return { ok: false, error: `闪卡数量已达上限（最多 ${MAX_FLASHCARDS} 张）` };
  }
  const checked = validateCardDraft(input);
  if (!checked.ok) {
    return { ok: false, error: checked.error };
  }
  const existingIds = new Set(state.cards.map((card) => card.id));
  const card = createFlashcard(checked.value, todayDate, generateCardId(existingIds, todayDate));
  return {
    ok: true,
    affectedCard: card,
    state: {
      schemaVersion: FLASHCARDS_SCHEMA_VERSION,
      cards: [card, ...state.cards],
      updatedAt: todayDate,
    },
  };
}

export function updateFlashcard(
  state: FlashcardsState,
  id: string,
  input: FlashcardDraftInput,
  todayDate: string = getTodayBeijingDate(),
): StateTransitionResult {
  if (!isValidDateString(todayDate)) {
    return { ok: false, error: '当前日期无效，无法更新闪卡' };
  }
  const targetIndex = state.cards.findIndex((card) => card.id === id);
  if (targetIndex < 0) {
    return { ok: false, error: '未找到要编辑的闪卡' };
  }
  const checked = validateCardDraft(input);
  if (!checked.ok) {
    return { ok: false, error: checked.error };
  }
  const current = state.cards[targetIndex];
  const updated: Flashcard = {
    ...current,
    deck: checked.value.deck,
    category: checked.value.category,
    front: checked.value.front,
    back: checked.value.back,
    hint: checked.value.hint,
    tag: checked.value.tag,
  };
  const nextCards = state.cards.map((card, index) => (index === targetIndex ? updated : card));
  return {
    ok: true,
    affectedCard: updated,
    state: {
      schemaVersion: FLASHCARDS_SCHEMA_VERSION,
      cards: nextCards,
      updatedAt: todayDate,
    },
  };
}

export function deleteFlashcard(
  state: FlashcardsState,
  id: string,
  todayDate: string = getTodayBeijingDate(),
): StateTransitionResult {
  if (!isValidDateString(todayDate)) {
    return { ok: false, error: '当前日期无效，无法删除闪卡' };
  }
  const target = state.cards.find((card) => card.id === id);
  if (!target) {
    return { ok: false, error: '未找到要删除的闪卡' };
  }
  return {
    ok: true,
    affectedCard: target,
    state: {
      schemaVersion: FLASHCARDS_SCHEMA_VERSION,
      cards: state.cards.filter((card) => card.id !== id),
      updatedAt: todayDate,
    },
  };
}

export function applyCardReview(
  state: FlashcardsState,
  id: string,
  rating: ReviewRating,
  todayDate: string = getTodayBeijingDate(),
): StateTransitionResult {
  if (!isValidDateString(todayDate)) {
    return { ok: false, error: '当前日期无效，无法记录复习' };
  }
  if (!isReviewRating(rating)) {
    return { ok: false, error: '复习评分无效' };
  }
  const targetIndex = state.cards.findIndex((card) => card.id === id);
  if (targetIndex < 0) {
    return { ok: false, error: '未找到要复习的闪卡' };
  }
  const reviewed = reviewCard(state.cards[targetIndex], rating, todayDate);
  const nextCards = state.cards.map((card, index) => (index === targetIndex ? reviewed : card));
  return {
    ok: true,
    affectedCard: reviewed,
    state: {
      schemaVersion: FLASHCARDS_SCHEMA_VERSION,
      cards: nextCards,
      updatedAt: todayDate,
    },
  };
}

export function selectDueCards(
  cards: readonly Flashcard[],
  todayDate: string = getTodayBeijingDate(),
  deck?: string,
): Flashcard[] {
  if (!isValidDateString(todayDate)) {
    throw new Error(`无效查询日期：${String(todayDate)}`);
  }
  const trimmedDeck = typeof deck === 'string' ? normalizeSingleLine(deck) : '';
  const due = cards.filter((card) => {
    if (trimmedDeck && card.deck !== trimmedDeck) return false;
    return isValidDateString(card.nextReviewDate) && card.nextReviewDate <= todayDate;
  });

  return due.sort((left, right) => {
    const leftRetriedToday = left.lastReviewedDate === todayDate ? 1 : 0;
    const rightRetriedToday = right.lastReviewedDate === todayDate ? 1 : 0;
    if (leftRetriedToday !== rightRetriedToday) {
      return leftRetriedToday - rightRetriedToday;
    }
    if (left.nextReviewDate !== right.nextReviewDate) {
      return left.nextReviewDate.localeCompare(right.nextReviewDate);
    }
    if (left.intervalDays !== right.intervalDays) {
      return left.intervalDays - right.intervalDays;
    }
    const deckCmp = left.deck.localeCompare(right.deck, 'zh-CN');
    if (deckCmp !== 0) return deckCmp;
    if (left.createdDate !== right.createdDate) {
      return left.createdDate.localeCompare(right.createdDate);
    }
    return left.id.localeCompare(right.id);
  });
}

function computePercent(numerator: number, denominator: number): number {
  if (denominator <= 0 || !Number.isFinite(numerator) || !Number.isFinite(denominator)) {
    return 0;
  }
  const raw = Math.round((numerator / denominator) * 100);
  return Math.min(100, Math.max(0, raw));
}

export function summarizeFlashcards(
  cards: readonly Flashcard[],
  todayDate: string = getTodayBeijingDate(),
): FlashcardsSummary {
  if (!isValidDateString(todayDate)) {
    throw new Error(`无效统计日期：${String(todayDate)}`);
  }

  let dueCount = 0;
  let overdueCount = 0;
  let reviewedTodayCount = 0;
  let newCount = 0;
  let learningCount = 0;
  let masteredCount = 0;
  let totalReviews = 0;
  let totalLapses = 0;
  let easeSum = 0;
  let nextDueDate: string | null = null;

  const categoryCounts: Record<FlashcardCategory, number> = {
    概念: 0,
    公式: 0,
    词汇: 0,
    错题: 0,
  };

  type MutableDeckAcc = {
    deck: string;
    totalCards: number;
    dueCount: number;
    overdueCount: number;
    newCount: number;
    learningCount: number;
    masteredCount: number;
    totalReviews: number;
    totalLapses: number;
    nextDueDate: string | null;
  };

  const deckMap = new Map<string, MutableDeckAcc>();

  for (const card of cards) {
    const mastery = getCardMastery(card);
    const isDue = card.nextReviewDate <= todayDate;
    const isOverdue = card.nextReviewDate < todayDate;
    const reviews = clampInt(card.reviewCount, 0, MAX_REVIEW_COUNT, 0);
    const lapses = Math.min(reviews, clampInt(card.lapses, 0, MAX_REVIEW_COUNT, 0));
    const ease = clampEaseFactor(card.easeFactor);

    if (isDue) dueCount += 1;
    if (isOverdue) overdueCount += 1;
    if (card.lastReviewedDate === todayDate) reviewedTodayCount += 1;
    if (mastery === 'new') newCount += 1;
    else if (mastery === 'mastered') masteredCount += 1;
    else learningCount += 1;

    totalReviews += reviews;
    totalLapses += lapses;
    easeSum += ease;
    categoryCounts[card.category] += 1;

    if (nextDueDate === null || card.nextReviewDate < nextDueDate) {
      nextDueDate = card.nextReviewDate;
    }

    let acc = deckMap.get(card.deck);
    if (!acc) {
      acc = {
        deck: card.deck,
        totalCards: 0,
        dueCount: 0,
        overdueCount: 0,
        newCount: 0,
        learningCount: 0,
        masteredCount: 0,
        totalReviews: 0,
        totalLapses: 0,
        nextDueDate: null,
      };
      deckMap.set(card.deck, acc);
    }

    acc.totalCards += 1;
    if (isDue) acc.dueCount += 1;
    if (isOverdue) acc.overdueCount += 1;
    if (mastery === 'new') acc.newCount += 1;
    else if (mastery === 'mastered') acc.masteredCount += 1;
    else acc.learningCount += 1;
    acc.totalReviews += reviews;
    acc.totalLapses += lapses;
    if (acc.nextDueDate === null || card.nextReviewDate < acc.nextDueDate) {
      acc.nextDueDate = card.nextReviewDate;
    }
  }

  const decks: DeckSummary[] = Array.from(deckMap.values())
    .map((acc) => ({
      deck: acc.deck,
      totalCards: acc.totalCards,
      dueCount: acc.dueCount,
      overdueCount: acc.overdueCount,
      newCount: acc.newCount,
      learningCount: acc.learningCount,
      masteredCount: acc.masteredCount,
      masteryRate: computePercent(acc.masteredCount, acc.totalCards),
      retentionRate: computePercent(Math.max(0, acc.totalReviews - acc.totalLapses), acc.totalReviews),
      nextDueDate: acc.nextDueDate,
    }))
    .sort((left, right) => {
      if (right.dueCount !== left.dueCount) return right.dueCount - left.dueCount;
      if (right.totalCards !== left.totalCards) return right.totalCards - left.totalCards;
      return left.deck.localeCompare(right.deck, 'zh-CN');
    });

  const totalCards = cards.length;
  const averageEase = totalCards === 0 ? DEFAULT_EASE_FACTOR : round2(easeSum / totalCards);

  return {
    todayDate,
    totalCards,
    dueCount,
    overdueCount,
    reviewedTodayCount,
    newCount,
    learningCount,
    masteredCount,
    totalReviews,
    totalLapses,
    masteryRate: computePercent(masteredCount, totalCards),
    retentionRate: computePercent(Math.max(0, totalReviews - totalLapses), totalReviews),
    averageEase,
    decks,
    categoryCounts,
    nextDueDate,
  };
}

function splitBulkLine(line: string): readonly string[] | null {
  if (line.includes('\t')) {
    return line.split('\t');
  }
  if (/\s+::\s+/.test(line)) {
    return line.split(/\s+::\s+/);
  }
  if (line.includes('::')) {
    return line.split('::');
  }
  return null;
}

export function parseBulkFlashcards(
  raw: string,
  deck: string,
  category: FlashcardCategory,
  existingCount: number = 0,
): BulkParseResult {
  const safeExisting = clampInt(existingCount, 0, MAX_FLASHCARDS, 0);
  const remainingCapacity = Math.max(0, MAX_FLASHCARDS - safeExisting);
  const normalizedDeck = normalizeSingleLine(deck);
  const valid: NormalizedFlashcardDraft[] = [];
  const errors: BulkParseError[] = [];

  if (typeof raw !== 'string' || raw.trim() === '') {
    return {
      valid: [],
      errors: [],
      totalLines: 0,
      ignoredBlankLines: 0,
      truncatedByCapacity: 0,
    };
  }

  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  let ignoredBlankLines = 0;
  let truncatedByCapacity = 0;

  if (!normalizedDeck) {
    errors.push({
      lineNumber: 0,
      rawLine: '',
      message: '请先填写目标课程或卡组名称',
    });
  } else if (normalizedDeck.length > MAX_DECK_LENGTH) {
    errors.push({
      lineNumber: 0,
      rawLine: '',
      message: `卡组名称不能超过 ${MAX_DECK_LENGTH} 个字符`,
    });
  }

  if (!isFlashcardCategory(category)) {
    errors.push({
      lineNumber: 0,
      rawLine: '',
      message: `卡片分类无效，仅支持：${FLASHCARD_CATEGORIES.join(' / ')}`,
    });
  }

  const seenFronts = new Set<string>();

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    const lineNumber = index + 1;
    if (rawLine.trim() === '') {
      ignoredBlankLines += 1;
      continue;
    }

    const parts = splitBulkLine(rawLine);
    if (!parts || parts.length < 2) {
      errors.push({
        lineNumber,
        rawLine,
        message: `第 ${lineNumber} 行格式无效：请使用 Tab 分隔或 "问题 :: 答案"`,
      });
      continue;
    }

    if (parts.length > 4) {
      errors.push({
        lineNumber,
        rawLine,
        message: `第 ${lineNumber} 行列数过多：最多支持 4 列（问题、答案、可选提示、可选标签）`,
      });
      continue;
    }

    if (!normalizedDeck || normalizedDeck.length > MAX_DECK_LENGTH || !isFlashcardCategory(category)) {
      continue;
    }

    const checked = validateCardDraft({
      deck: normalizedDeck,
      category,
      front: parts[0],
      back: parts[1],
      hint: parts[2] ?? '',
      tag: parts[3] ?? '',
    });

    if (!checked.ok) {
      errors.push({
        lineNumber,
        rawLine,
        message: `第 ${lineNumber} 行无效：${checked.error}`,
      });
      continue;
    }

    const dedupeKey = `${checked.value.deck}\u0000${checked.value.front}`;
    if (seenFronts.has(dedupeKey)) {
      errors.push({
        lineNumber,
        rawLine,
        message: `第 ${lineNumber} 行与本批次前文重复（同卡组正面问题相同）`,
      });
      continue;
    }

    if (valid.length >= remainingCapacity) {
      truncatedByCapacity += 1;
      errors.push({
        lineNumber,
        rawLine,
        message: `第 ${lineNumber} 行超出总容量上限（最多 ${MAX_FLASHCARDS} 张，当前剩余额度 ${remainingCapacity} 张）`,
      });
      continue;
    }

    seenFronts.add(dedupeKey);
    valid.push(checked.value);
  }

  return {
    valid,
    errors,
    totalLines: lines.length,
    ignoredBlankLines,
    truncatedByCapacity,
  };
}

export function applyBulkFlashcards(
  state: FlashcardsState,
  drafts: readonly NormalizedFlashcardDraft[],
  todayDate: string = getTodayBeijingDate(),
): StateTransitionResult {
  if (!isValidDateString(todayDate)) {
    return { ok: false, error: '当前日期无效，无法批量导入闪卡' };
  }
  if (!Array.isArray(drafts) || drafts.length === 0) {
    return { ok: false, error: '没有可导入的有效闪卡条目' };
  }
  if (state.cards.length + drafts.length > MAX_FLASHCARDS) {
    return {
      ok: false,
      error: `批量导入后将超过上限（最多 ${MAX_FLASHCARDS} 张，当前已有 ${state.cards.length} 张）`,
    };
  }

  const existingIds = new Set(state.cards.map((card) => card.id));
  const created: Flashcard[] = [];

  for (let i = 0; i < drafts.length; i += 1) {
    const checked = validateCardDraft(drafts[i]);
    if (!checked.ok) {
      return { ok: false, error: `第 ${i + 1} 条待导入闪卡校验失败：${checked.error}` };
    }
    const id = generateCardId(existingIds, todayDate);
    existingIds.add(id);
    created.push(createFlashcard(checked.value, todayDate, id));
  }

  return {
    ok: true,
    state: {
      schemaVersion: FLASHCARDS_SCHEMA_VERSION,
      cards: [...created, ...state.cards],
      updatedAt: todayDate,
    },
  };
}

function validateCardRecord(
  raw: unknown,
  index: number,
  seenIds: Set<string>,
): ValidationResult<Flashcard> {
  const prefix = `第 ${index + 1} 张闪卡`;
  if (!isPlainRecord(raw)) {
    return { ok: false, error: `${prefix}不是有效的对象`, errors: [`${prefix}不是有效的对象`] };
  }

  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return {
        ok: false,
        error: `${prefix}包含非法字段名：${key}`,
        errors: [`${prefix}包含非法字段名：${key}`],
      };
    }
  }

  const errors: string[] = [];
  const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!rawId || rawId.length > MAX_ID_LENGTH || !SAFE_ID_RE.test(rawId)) {
    errors.push(`${prefix}缺少合法 ID`);
  } else if (seenIds.has(rawId)) {
    errors.push(`${prefix} ID 重复`);
  }

  const draftCheck = validateCardDraft({
    deck: raw.deck,
    category: raw.category,
    front: raw.front,
    back: raw.back,
    hint: raw.hint ?? '',
    tag: raw.tag ?? '',
  });
  if (!draftCheck.ok) {
    for (const msg of draftCheck.errors) {
      errors.push(`${prefix}：${msg}`);
    }
  }

  if (!isValidDateString(raw.createdDate)) {
    errors.push(`${prefix}创建日期无效`);
  }
  if (!isValidDateString(raw.nextReviewDate)) {
    errors.push(`${prefix}下次复习日期无效`);
  }
  if (raw.lastReviewedDate !== null && !isValidDateString(raw.lastReviewedDate)) {
    errors.push(`${prefix}上次复习日期无效`);
  }

  const repetitions = raw.repetitions;
  if (
    typeof repetitions !== 'number' ||
    !Number.isInteger(repetitions) ||
    repetitions < 0 ||
    repetitions > MAX_REPETITIONS
  ) {
    errors.push(`${prefix}连续记忆次数无效`);
  }

  const intervalDays = raw.intervalDays;
  if (
    typeof intervalDays !== 'number' ||
    !Number.isInteger(intervalDays) ||
    intervalDays < 0 ||
    intervalDays > MAX_INTERVAL_DAYS
  ) {
    errors.push(`${prefix}复习间隔天数无效`);
  }

  const easeFactor = raw.easeFactor;
  if (
    typeof easeFactor !== 'number' ||
    !Number.isFinite(easeFactor) ||
    easeFactor < MIN_EASE_FACTOR ||
    easeFactor > MAX_EASE_FACTOR
  ) {
    errors.push(`${prefix}熟悉度系数超出允许范围（${MIN_EASE_FACTOR}–${MAX_EASE_FACTOR}）`);
  }

  const reviewCount = raw.reviewCount;
  if (
    typeof reviewCount !== 'number' ||
    !Number.isInteger(reviewCount) ||
    reviewCount < 0 ||
    reviewCount > MAX_REVIEW_COUNT
  ) {
    errors.push(`${prefix}累计复习次数无效`);
  }

  const lapses = raw.lapses;
  if (
    typeof lapses !== 'number' ||
    !Number.isInteger(lapses) ||
    lapses < 0 ||
    lapses > MAX_REVIEW_COUNT
  ) {
    errors.push(`${prefix}重来次数无效`);
  }

  if (
    typeof reviewCount === 'number' &&
    typeof lapses === 'number' &&
    Number.isInteger(reviewCount) &&
    Number.isInteger(lapses) &&
    lapses > reviewCount
  ) {
    errors.push(`${prefix}重来次数不能大于累计复习次数`);
  }

  if (errors.length > 0 || !draftCheck.ok) {
    return { ok: false, error: errors[0] ?? `${prefix}格式无效`, errors };
  }

  seenIds.add(rawId);

  return {
    ok: true,
    value: {
      id: rawId,
      deck: draftCheck.value.deck,
      category: draftCheck.value.category,
      front: draftCheck.value.front,
      back: draftCheck.value.back,
      hint: draftCheck.value.hint,
      tag: draftCheck.value.tag,
      createdDate: raw.createdDate as string,
      repetitions: repetitions as number,
      intervalDays: intervalDays as number,
      easeFactor: clampEaseFactor(easeFactor as number),
      nextReviewDate: raw.nextReviewDate as string,
      lastReviewedDate: raw.lastReviewedDate as string | null,
      reviewCount: reviewCount as number,
      lapses: lapses as number,
    },
  };
}

export function validateFlashcardsState(
  raw: unknown,
  fallbackTodayDate: string = getTodayBeijingDate(),
): ValidationResult<FlashcardsState> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: '数据结构无效：根节点必须为 JSON 对象', errors: ['根节点必须为 JSON 对象'] };
  }

  if (raw.format !== undefined && raw.format !== FLASHCARDS_EXPORT_FORMAT) {
    return {
      ok: false,
      error: '备份格式标识不匹配，不是课程闪卡数据文件',
      errors: ['备份格式标识不匹配'],
    };
  }

  if (raw.schemaVersion !== FLASHCARDS_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `不支持的数据版本（仅支持 schemaVersion=${FLASHCARDS_SCHEMA_VERSION}）`,
      errors: [`不支持的数据版本：${String(raw.schemaVersion)}`],
    };
  }

  if (!Array.isArray(raw.cards)) {
    return { ok: false, error: '数据结构无效：缺少 cards 数组', errors: ['缺少 cards 数组'] };
  }

  if (raw.cards.length > MAX_FLASHCARDS) {
    return {
      ok: false,
      error: `闪卡数量超出上限（最多 ${MAX_FLASHCARDS} 张，当前 ${raw.cards.length} 张）`,
      errors: [`闪卡数量超出上限（最多 ${MAX_FLASHCARDS} 张）`],
    };
  }

  const updatedAt = raw.updatedAt === undefined ? fallbackTodayDate : raw.updatedAt;
  if (!isValidDateString(updatedAt)) {
    return { ok: false, error: '数据更新时间格式无效', errors: ['updatedAt 格式无效'] };
  }

  const seenIds = new Set<string>();
  const validatedCards: Flashcard[] = [];
  const errors: string[] = [];

  for (let i = 0; i < raw.cards.length; i += 1) {
    const check = validateCardRecord(raw.cards[i], i, seenIds);
    if (!check.ok) {
      errors.push(...check.errors);
      if (errors.length >= 20) break;
    } else {
      validatedCards.push(check.value);
    }
  }

  if (errors.length > 0) {
    return { ok: false, error: errors[0], errors };
  }

  return {
    ok: true,
    value: {
      schemaVersion: FLASHCARDS_SCHEMA_VERSION,
      cards: validatedCards,
      updatedAt,
    },
  };
}

export function serializeFlashcardsJson(state: FlashcardsState): string {
  return JSON.stringify(
    {
      format: FLASHCARDS_EXPORT_FORMAT,
      schemaVersion: FLASHCARDS_SCHEMA_VERSION,
      updatedAt: state.updatedAt,
      cards: state.cards,
    },
    null,
    2,
  );
}

export function parseFlashcardsJson(
  raw: string,
  todayDate: string = getTodayBeijingDate(),
): FlashcardsImportPreviewResult {
  if (!isValidDateString(todayDate)) {
    return { ok: false, error: '参考日期无效', errors: ['参考日期无效'] };
  }
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, error: '请先粘贴或选择 JSON 备份内容', errors: ['JSON 内容为空'] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'JSON 语法解析失败，请检查括号与引号', errors: ['JSON 语法无效'] };
  }

  const validated = validateFlashcardsState(parsed, todayDate);
  if (!validated.ok) {
    return { ok: false, error: validated.error, errors: validated.errors };
  }

  const summary = summarizeFlashcards(validated.value.cards, todayDate);
  return {
    ok: true,
    preview: {
      state: validated.value,
      summary,
      cardCount: summary.totalCards,
      deckCount: summary.decks.length,
    },
  };
}

function inlineMarkdown(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\n+/g, ' / ').trim();
}

export function formatFlashcardsMarkdown(
  state: FlashcardsState,
  todayDate: string = getTodayBeijingDate(),
  options?: Readonly<{ deck?: string }>,
): string {
  const safeToday = isValidDateString(todayDate) ? todayDate : getTodayBeijingDate();
  const deckFilter = options?.deck ? normalizeSingleLine(options.deck) : '';
  const scopedCards = deckFilter
    ? state.cards.filter((card) => card.deck === deckFilter)
    : state.cards;
  const summary = summarizeFlashcards(scopedCards, safeToday);

  const lines: string[] = [];
  lines.push(deckFilter ? `# 课程闪卡学习讲义 · ${deckFilter}` : '# 课程闪卡学习讲义');
  lines.push('');
  lines.push(`- 统计日期（北京时间）：${summary.todayDate}`);
  lines.push(
    `- 总计：${summary.totalCards} 张（新卡 ${summary.newCount} · 学习中 ${summary.learningCount} · 已掌握 ${summary.masteredCount}）`,
  );
  lines.push(
    `- 今日待复习：${summary.dueCount} 张${summary.overdueCount > 0 ? `（含逾期 ${summary.overdueCount} 张）` : ''} · 掌握率 ${summary.masteryRate}% · 记忆保持率 ${summary.retentionRate}%`,
  );

  if (scopedCards.length === 0) {
    lines.push('');
    lines.push('> 当前筛选范围内暂无闪卡记录。');
    return lines.join('\n');
  }

  const byDeck = new Map<string, Flashcard[]>();
  for (const card of scopedCards) {
    const list = byDeck.get(card.deck) ?? [];
    list.push(card);
    byDeck.set(card.deck, list);
  }

  for (const deckSummary of summary.decks) {
    const deckCards = byDeck.get(deckSummary.deck) ?? [];
    lines.push('');
    lines.push(
      `## ${deckSummary.deck}（${deckSummary.totalCards} 张 · 待复习 ${deckSummary.dueCount} · 掌握率 ${deckSummary.masteryRate}%）`,
    );
    lines.push('');

    deckCards.forEach((card, index) => {
      const mastery = MASTERY_LABELS[getCardMastery(card)];
      const tagSuffix = card.tag ? ` · #${inlineMarkdown(card.tag)}` : '';
      lines.push(
        `${index + 1}. **[${card.category}] ${inlineMarkdown(card.front)}**（${mastery} · 下次复习 ${card.nextReviewDate}${tagSuffix}）`,
      );
      lines.push(`   - 答案：${inlineMarkdown(card.back)}`);
      if (card.hint) {
        lines.push(`   - 提示：${inlineMarkdown(card.hint)}`);
      }
    });
  }

  return lines.join('\n');
}

function truncateText(text: string, maxChars: number): string {
  const clean = inlineMarkdown(text);
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function formatFlashcardsAiSummary(
  state: FlashcardsState,
  todayDate: string = getTodayBeijingDate(),
): string {
  const safeToday = isValidDateString(todayDate) ? todayDate : getTodayBeijingDate();
  const summary = summarizeFlashcards(state.cards, safeToday);

  if (summary.totalCards === 0) {
    return `课程闪卡记忆本（${summary.todayDate}）：当前暂无闪卡，可前往「闪卡」页新建或批量导入课程知识点。`;
  }

  const dueCards = selectDueCards(state.cards, safeToday);
  const parts: string[] = [
    `课程闪卡记忆本（${summary.todayDate}）：共 ${summary.totalCards} 张（新卡 ${summary.newCount}、学习中 ${summary.learningCount}、已掌握 ${summary.masteredCount}），掌握率 ${summary.masteryRate}%，保持率 ${summary.retentionRate}%。`,
    `今日待复习 ${summary.dueCount} 张${summary.overdueCount > 0 ? `（含逾期 ${summary.overdueCount} 张）` : ''}，今日已复习 ${summary.reviewedTodayCount} 张。`,
  ];

  const topDecks = summary.decks
    .slice(0, 4)
    .map((deck) => `${deck.deck}（待复习 ${deck.dueCount}/${deck.totalCards}，掌握率 ${deck.masteryRate}%）`);
  if (topDecks.length > 0) {
    parts.push(`主要卡组：${topDecks.join('；')}。`);
  }

  if (dueCards.length > 0) {
    const sampleTopics = dueCards
      .slice(0, 3)
      .map((card) => `「${card.deck}·${card.category}」${truncateText(card.front, 32)}`);
    parts.push(`待复习重点：${sampleTopics.join('；')}。`);
  } else if (summary.nextDueDate) {
    parts.push(`今日复习已清空，下一次预定复习日期：${summary.nextDueDate}。`);
  }

  return parts.join('\n');
}
