export type RandomSource = () => number;
export type ShuffleMode = 'order' | 'multi' | 'groups';

function randomIndex(bound: number, random: RandomSource): number {
  const raw = random();
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  if (raw >= 1) return bound - 1;
  return Math.floor(raw * bound);
}

/**
 * Returns a new array containing all elements of `options` in Fisher-Yates shuffled order.
 * Never mutates the input array.
 */
export function shuffleOptions<T>(options: readonly T[], random: RandomSource = Math.random): T[] {
  const result = options.slice();
  for (let index = result.length - 1; index > 0; index--) {
    const swapIndex = randomIndex(index + 1, random);
    const current = result[index];
    result[index] = result[swapIndex];
    result[swapIndex] = current;
  }
  return result;
}

/**
 * Draws `count` distinct options (without replacement) in draw order.
 * Validates that `count` is an integer satisfying `1 <= count <= options.length`.
 */
export function drawMultiple<T>(options: readonly T[], count: number, random: RandomSource = Math.random): T[] {
  if (options.length < 1) {
    throw new RangeError('至少需要 1 个候选项才能抽取');
  }
  if (!Number.isInteger(count) || count < 1 || count > options.length) {
    throw new RangeError(`抽取数量须为 1–${options.length} 的整数`);
  }
  return shuffleOptions(options, random).slice(0, count);
}

/**
 * Shuffles `options` and splits them into `groupCount` balanced groups whose sizes differ by at most 1.
 * Validates that `groupCount` is an integer satisfying `2 <= groupCount <= options.length`.
 */
export function splitIntoGroups<T>(options: readonly T[], groupCount: number, random: RandomSource = Math.random): T[][] {
  if (options.length < 2) {
    throw new RangeError('至少需要 2 个候选项才能分组');
  }
  if (!Number.isInteger(groupCount) || groupCount < 2 || groupCount > options.length) {
    throw new RangeError(`分组数量须为 2–${options.length} 的整数`);
  }
  const shuffled = shuffleOptions(options, random);
  const baseSize = Math.floor(shuffled.length / groupCount);
  const remainder = shuffled.length % groupCount;
  const groups: T[][] = [];
  let cursor = 0;
  for (let groupIndex = 0; groupIndex < groupCount; groupIndex++) {
    const size = baseSize + (groupIndex < remainder ? 1 : 0);
    groups.push(shuffled.slice(cursor, cursor + size));
    cursor += size;
  }
  return groups;
}

/**
 * Formats an ephemeral shuffle, multi-draw, or grouping result into clean text for one-click copy.
 */
export function formatShuffleResult(mode: 'order' | 'multi', title: string, payload: readonly string[]): string;
export function formatShuffleResult(mode: 'groups', title: string, payload: readonly (readonly string[])[]): string;
export function formatShuffleResult(
  mode: ShuffleMode,
  title: string,
  payload: readonly string[] | readonly (readonly string[])[],
): string {
  const heading = title.trim() || '随机抽取';
  if (mode === 'groups') {
    const groups = payload as readonly (readonly string[])[];
    const header = groups.length > 0 ? `${heading} · 随机分组（${groups.length} 组）` : `${heading} · 随机分组`;
    if (groups.length === 0) return header;
    const lines = groups.map((group, index) => `第 ${index + 1} 组：${group.join('、')}`);
    return [header, ...lines].join('\n');
  }
  const items = payload as readonly string[];
  const label = mode === 'multi'
    ? (items.length > 0 ? `多选抽取（${items.length} 项）` : '多选抽取')
    : '顺序抽签';
  const header = `${heading} · ${label}`;
  if (items.length === 0) return header;
  const lines = items.map((item, index) => `${index + 1}. ${item}`);
  return [header, ...lines].join('\n');
}
