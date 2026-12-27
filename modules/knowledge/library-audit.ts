import type {
  KnowledgeDesktopApi,
  KnowledgeFile,
  KnowledgeLocation,
} from './contracts/knowledge-types';
import {
  CURRENT_PARSER_VERSION,
  type DocumentStatus,
} from './contracts/parser/document-types';
import {
  DOCUMENT_CATEGORY_LABELS,
  type DocumentCategory,
  type KnowledgeProfileView,
} from './contracts/analysis/analysis-types';
import {
  CATEGORY_LABELS,
  type ClassificationView,
  type KnowledgeCategory,
} from './contracts/classification/classification-types';
import type { AssignmentSection } from './contracts/assignment/assignment-types';

export const UNASSIGNED_COURSE_NAME = '未归类资料';
export const AUDIT_FILE_CAP = 2000;
export const AUDIT_PAGE_SIZE = 500;

export interface KnowledgeDuplicateGroup {
  hash: string;
  filename: string;
  size: number;
  locationCount: number;
  reclaimableBytes: number;
  locations: KnowledgeLocation[];
}

export interface KnowledgeCourseAudit {
  courseName: string;
  total: number;
  parsedReady: number;
  staleParser: number;
  failed: number;
  pending: number;
  processing: number;
  analyzed: number;
  confirmedAssignments: number;
  readinessRatio: number;
}

export interface KnowledgeLibraryAuditReport {
  uniqueFileCount: number;
  totalLocationCount: number;
  totalUniqueBytes: number;
  duplicateGroups: KnowledgeDuplicateGroup[];
  totalReclaimableBytes: number;
  staleParserCount: number;
  byCourse: KnowledgeCourseAudit[];
}

export interface FormatLibraryCatalogOptions {
  includePaths?: boolean;
  courseFilter?: string;
}

export interface LoadedAuditLibrary {
  files: KnowledgeFile[];
  totalInLibrary: number;
  truncated: boolean;
  cap: number;
}

export interface LoadAuditableFilesOptions {
  cap?: number;
  pageSize?: number;
  signal?: AbortSignal;
}

const zhCollator = new Intl.Collator('zh-CN', {
  numeric: true,
  sensitivity: 'base',
});

const CATEGORY_ORDER: readonly string[] = [
  '课件',
  '课程资料',
  '教材',
  '笔记',
  '作业',
  '答案',
  '试卷',
  '参考资料',
  '其他',
  '未分类',
];

const UNCLASSIFIED_CATEGORY_LABEL = '未分类';

interface ParsedVersion {
  prefix: string;
  version: number;
}

function parseParserVersion(value: string | number): ParsedVersion | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { prefix: '', version: value } : null;
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const version = Number(trimmed);
    return Number.isFinite(version) ? { prefix: '', version } : null;
  }
  const match = /^(.*?)(?:^|[-_.])v(\d+(?:\.\d+)?)$/i.exec(trimmed);
  if (!match) return null;
  const version = Number(match[2]);
  if (!Number.isFinite(version)) return null;
  return { prefix: match[1].toLowerCase(), version };
}

export function isStaleParserVersion(
  documentVersion: string | number | null | undefined,
  currentParserVersion: string | number = CURRENT_PARSER_VERSION,
): boolean {
  const targetVersion =
    typeof currentParserVersion === 'number' &&
    !Number.isFinite(currentParserVersion)
      ? CURRENT_PARSER_VERSION
      : currentParserVersion;
  if (documentVersion === null || documentVersion === undefined) return true;
  const rawDoc = String(documentVersion).trim();
  const rawCurrent = String(targetVersion).trim();
  if (!rawDoc) return true;
  if (rawDoc === rawCurrent) return false;
  const parsedDoc = parseParserVersion(documentVersion);
  const parsedCurrent = parseParserVersion(targetVersion);
  if (parsedDoc && parsedCurrent) {
    if (
      parsedDoc.prefix &&
      parsedCurrent.prefix &&
      parsedDoc.prefix !== parsedCurrent.prefix
    ) {
      return true;
    }
    return parsedDoc.version < parsedCurrent.version;
  }
  return true;
}

function normalizeBytes(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

function locationIdentity(location: KnowledgeLocation): string {
  return `${location.sourceFolderId}\0${location.path}`;
}

function fallbackLocation(file: KnowledgeFile): KnowledgeLocation {
  return {
    path: file.path,
    filename: file.filename,
    extension: file.extension,
    size: normalizeBytes(file.size),
    createdAt: file.createdAt,
    modifiedAt: file.modifiedAt,
    sourceFolderId: file.sourceFolderId,
  };
}

function mergeLocations(
  existing: readonly KnowledgeLocation[],
  incoming: readonly KnowledgeLocation[],
): KnowledgeLocation[] {
  const seen = new Map<string, KnowledgeLocation>();
  for (const item of existing) {
    const key = locationIdentity(item);
    if (!seen.has(key)) seen.set(key, { ...item, size: normalizeBytes(item.size) });
  }
  for (const item of incoming) {
    const key = locationIdentity(item);
    if (!seen.has(key)) seen.set(key, { ...item, size: normalizeBytes(item.size) });
  }
  return [...seen.values()];
}

function mergeDocument(
  existing: DocumentStatus | null | undefined,
  incoming: DocumentStatus | null | undefined,
): DocumentStatus | null | undefined {
  if (!existing) return incoming;
  if (!incoming) return existing;
  if (existing.status !== 'completed' && incoming.status === 'completed') {
    return incoming;
  }
  return existing;
}

function mergeProfile(
  existing: KnowledgeProfileView | undefined,
  incoming: KnowledgeProfileView | undefined,
): KnowledgeProfileView | undefined {
  if (!existing) return incoming;
  if (!incoming) return existing;
  const existingHasInfo = Boolean(
    existing.course?.courseName ||
      existing.category ||
      existing.override ||
      existing.analysis,
  );
  if (!existingHasInfo) return incoming;
  return existing;
}

function mergeClassification(
  existing: ClassificationView | undefined,
  incoming: ClassificationView | undefined,
): ClassificationView | undefined {
  if (!existing) return incoming;
  if (!incoming) return existing;
  const existingHasInfo = Boolean(existing.review || existing.suggestion);
  return existingHasInfo ? existing : incoming;
}

function mergeAssignmentSections(
  existing: readonly AssignmentSection[] | undefined,
  incoming: readonly AssignmentSection[] | undefined,
): AssignmentSection[] | undefined {
  if (!existing?.length && !incoming?.length) {
    return existing ? [] : incoming ? [] : undefined;
  }
  const seen = new Map<string, AssignmentSection>();
  for (const section of existing ?? []) {
    if (!seen.has(section.id)) seen.set(section.id, section);
  }
  for (const section of incoming ?? []) {
    if (!seen.has(section.id)) seen.set(section.id, section);
  }
  return [...seen.values()];
}

function deduplicateFiles(files: readonly KnowledgeFile[]): KnowledgeFile[] {
  const byHash = new Map<string, KnowledgeFile>();
  for (const file of files) {
    const key = file.hash || file.id || `${file.sourceFolderId}\0${file.path}`;
    const incomingLocations = file.locations?.length
      ? file.locations
      : file.path
        ? [fallbackLocation(file)]
        : [];
    const normalizedSize = normalizeBytes(file.size);
    const existing = byHash.get(key);
    if (!existing) {
      byHash.set(key, {
        ...file,
        size: normalizedSize,
        locations: mergeLocations([], incomingLocations),
        assignmentSections: file.assignmentSections
          ? [...file.assignmentSections]
          : undefined,
      });
      continue;
    }
    byHash.set(key, {
      ...existing,
      size: existing.size || normalizedSize,
      locations: mergeLocations(existing.locations, incomingLocations),
      document: mergeDocument(existing.document, file.document),
      profile: mergeProfile(existing.profile, file.profile),
      classification: mergeClassification(
        existing.classification,
        file.classification,
      ),
      assignmentSections: mergeAssignmentSections(
        existing.assignmentSections,
        file.assignmentSections,
      ),
    });
  }
  return [...byHash.values()];
}

function resolveCourseName(file: KnowledgeFile): string {
  const fromCourse = file.profile?.course?.courseName?.trim();
  if (fromCourse) return fromCourse;
  if (file.profile?.override && file.profile.override.courseName !== null) {
    const fromOverride = file.profile.override.courseName.trim();
    return fromOverride || UNASSIGNED_COURSE_NAME;
  }
  if (
    file.profile?.course?.source === 'none' ||
    file.profile?.course?.source === 'user'
  ) {
    return UNASSIGNED_COURSE_NAME;
  }
  const fromAnalysis = file.profile?.analysis?.profile?.courseName?.trim();
  if (fromAnalysis) return fromAnalysis;
  return UNASSIGNED_COURSE_NAME;
}

function resolveCategoryLabel(file: KnowledgeFile): string {
  const profileCategory: DocumentCategory | null | undefined =
    file.profile?.category ??
    file.profile?.override?.category ??
    file.profile?.analysis?.profile?.category;
  if (profileCategory && profileCategory !== 'unknown') {
    const label = DOCUMENT_CATEGORY_LABELS[profileCategory];
    if (label) return label;
  }
  const legacyCategory: KnowledgeCategory | null | undefined =
    file.classification?.review?.category ??
    file.classification?.suggestion?.result?.category;
  if (legacyCategory && legacyCategory !== 'unknown') {
    const label = CATEGORY_LABELS[legacyCategory];
    if (label) return label;
  }
  return UNCLASSIFIED_CATEGORY_LABEL;
}

function countConfirmedAssignments(file: KnowledgeFile): number {
  if (!file.assignmentSections?.length) return 0;
  let count = 0;
  for (const section of file.assignmentSections) {
    if (
      section.status === 'confirmed' &&
      section.sectionType !== 'solution'
    ) {
      count += 1;
    }
  }
  return count;
}

function compareCourseNames(a: string, b: string): number {
  if (a === UNASSIGNED_COURSE_NAME && b !== UNASSIGNED_COURSE_NAME) return 1;
  if (b === UNASSIGNED_COURSE_NAME && a !== UNASSIGNED_COURSE_NAME) return -1;
  return zhCollator.compare(a, b);
}

function compareCategories(a: string, b: string): number {
  const indexA = CATEGORY_ORDER.indexOf(a);
  const indexB = CATEGORY_ORDER.indexOf(b);
  if (indexA !== -1 && indexB !== -1) return indexA - indexB;
  if (indexA !== -1) return -1;
  if (indexB !== -1) return 1;
  return zhCollator.compare(a, b);
}

export function auditKnowledgeLibrary(
  files: readonly KnowledgeFile[],
  currentParserVersion: string | number = CURRENT_PARSER_VERSION,
): KnowledgeLibraryAuditReport {
  const uniqueFiles = deduplicateFiles(files);
  let totalLocationCount = 0;
  let totalUniqueBytes = 0;
  let totalReclaimableBytes = 0;
  let staleParserCount = 0;
  const duplicateGroups: KnowledgeDuplicateGroup[] = [];
  const courseBuckets = new Map<string, KnowledgeCourseAudit>();

  for (const file of uniqueFiles) {
    const locationCount = file.locations.length;
    const size = normalizeBytes(file.size);
    totalLocationCount += locationCount;
    totalUniqueBytes += size;

    if (locationCount > 1) {
      const reclaimableBytes = size * (locationCount - 1);
      totalReclaimableBytes += reclaimableBytes;
      duplicateGroups.push({
        hash: file.hash,
        filename: file.filename,
        size,
        locationCount,
        reclaimableBytes,
        locations: file.locations.map((location) => ({ ...location })),
      });
    }

    const courseName = resolveCourseName(file);
    let bucket = courseBuckets.get(courseName);
    if (!bucket) {
      bucket = {
        courseName,
        total: 0,
        parsedReady: 0,
        staleParser: 0,
        failed: 0,
        pending: 0,
        processing: 0,
        analyzed: 0,
        confirmedAssignments: 0,
        readinessRatio: 0,
      };
      courseBuckets.set(courseName, bucket);
    }

    bucket.total += 1;

    const status = file.document?.status;
    if (status === 'completed') {
      if (isStaleParserVersion(file.document?.parserVersion, currentParserVersion)) {
        bucket.staleParser += 1;
        staleParserCount += 1;
      } else {
        bucket.parsedReady += 1;
      }
    } else if (status === 'failed') {
      bucket.failed += 1;
    } else if (status === 'processing') {
      bucket.processing += 1;
    } else {
      bucket.pending += 1;
    }

    if (file.profile?.analysis?.status === 'completed') {
      bucket.analyzed += 1;
    }
    bucket.confirmedAssignments += countConfirmedAssignments(file);
  }

  duplicateGroups.sort(
    (a, b) =>
      b.reclaimableBytes - a.reclaimableBytes ||
      b.locationCount - a.locationCount ||
      zhCollator.compare(a.filename, b.filename) ||
      a.hash.localeCompare(b.hash),
  );

  const byCourse = [...courseBuckets.values()]
    .map((bucket) => ({
      ...bucket,
      readinessRatio:
        bucket.total === 0
          ? 0
          : Math.min(1, Math.max(0, bucket.parsedReady / bucket.total)),
    }))
    .sort((a, b) => compareCourseNames(a.courseName, b.courseName));

  return {
    uniqueFileCount: uniqueFiles.length,
    totalLocationCount,
    totalUniqueBytes,
    duplicateGroups,
    totalReclaimableBytes,
    staleParserCount,
    byCourse,
  };
}

function escapeMarkdownText(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/([\\`*_{}[\]()#!<|>~])/g, '\\$1');
}

function formatInlineCode(value: string): string {
  const sanitized = value.replace(/[\r\n]+/g, ' ');
  let longestRun = 0;
  for (const match of sanitized.matchAll(/`+/g)) {
    if (match[0].length > longestRun) longestRun = match[0].length;
  }
  const fence = '`'.repeat(longestRun + 1);
  const needsPadding =
    sanitized.startsWith('`') ||
    sanitized.endsWith('`') ||
    sanitized.startsWith(' ') ||
    sanitized.endsWith(' ');
  return needsPadding
    ? `${fence} ${sanitized} ${fence}`
    : `${fence}${sanitized}${fence}`;
}

function resolveFileTypeLabel(file: KnowledgeFile): string {
  const ext = (file.extension || '').replace(/^\./, '').trim().toUpperCase();
  if (ext) return ext;
  const parser = file.document?.parserType?.trim().toUpperCase();
  return parser || '未知类型';
}

export function formatLibraryCatalogMarkdown(
  files: readonly KnowledgeFile[],
  options: FormatLibraryCatalogOptions = {},
): string {
  const includePaths = options.includePaths === true;
  const courseFilter = options.courseFilter?.trim() || '';
  const uniqueFiles = deduplicateFiles(files);
  const filtered = courseFilter
    ? uniqueFiles.filter((file) => resolveCourseName(file) === courseFilter)
    : uniqueFiles;

  const lines: string[] = [
    courseFilter
      ? `# 资料库目录 · ${escapeMarkdownText(courseFilter)}`
      : '# 资料库目录',
    '',
  ];

  if (!filtered.length) {
    lines.push(
      courseFilter
        ? `> 课程「${escapeMarkdownText(courseFilter)}」下暂无可导出的资料记录。`
        : '> 资料库当前为空，暂无可导出的资料记录。',
    );
    return lines.join('\n');
  }

  const courseMap = new Map<string, Map<string, KnowledgeFile[]>>();
  for (const file of filtered) {
    const courseName = resolveCourseName(file);
    const categoryLabel = resolveCategoryLabel(file);
    let categories = courseMap.get(courseName);
    if (!categories) {
      categories = new Map();
      courseMap.set(courseName, categories);
    }
    let items = categories.get(categoryLabel);
    if (!items) {
      items = [];
      categories.set(categoryLabel, items);
    }
    items.push(file);
  }

  const sortedCourses = [...courseMap.keys()].sort(compareCourseNames);
  lines.push(
    `- 统计：共 ${filtered.length} 份独立资料（${sortedCourses.length} 个分组）`,
  );
  lines.push(
    includePaths
      ? '- 路径：已包含本地文件路径（手动开启）'
      : '- 隐私：已脱敏（不包含本地文件路径）',
  );

  for (const courseName of sortedCourses) {
    lines.push('', `## ${escapeMarkdownText(courseName)}`);
    const categories = courseMap.get(courseName)!;
    const sortedCategories = [...categories.keys()].sort(compareCategories);
    for (const categoryLabel of sortedCategories) {
      lines.push('', `### ${escapeMarkdownText(categoryLabel)}`, '');
      const items = [...categories.get(categoryLabel)!].sort(
        (a, b) =>
          zhCollator.compare(a.filename, b.filename) ||
          a.hash.localeCompare(b.hash),
      );
      for (const file of items) {
        const meta: string[] = [escapeMarkdownText(resolveFileTypeLabel(file))];
        if (
          file.document?.status === 'completed' &&
          Number.isInteger(file.document.pageCount) &&
          file.document.pageCount > 0
        ) {
          meta.push(`${file.document.pageCount} 页`);
        }
        if (file.locations.length > 1) {
          meta.push(`${file.locations.length} 处副本`);
        }
        const assignmentTag =
          countConfirmedAssignments(file) > 0 ? ' [含作业]' : '';
        lines.push(
          `- **${escapeMarkdownText(file.filename)}**（${meta.join(' · ')}）${assignmentTag}`,
        );
        if (includePaths) {
          const uniquePaths = [
            ...new Set(
              file.locations
                .map((location) => location.path)
                .filter((value) => typeof value === 'string' && value.length > 0),
            ),
          ];
          const pathList = uniquePaths.length
            ? uniquePaths
            : file.path
              ? [file.path]
              : [];
          for (const itemPath of pathList) {
            lines.push(`  - 本地路径：${formatInlineCode(itemPath)}`);
          }
        }
      }
    }
  }

  return lines.join('\n');
}

export function formatAuditBytes(bytes: number): string {
  const safe = normalizeBytes(bytes);
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / 1024 / 1024).toFixed(1)} MB`;
  return `${(safe / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function createAbortError(): Error {
  const error = new Error('已取消资料库体检加载');
  error.name = 'AbortError';
  return error;
}

export function isAuditAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export async function loadAuditableFiles(
  listFiles: KnowledgeDesktopApi['listFiles'],
  options: LoadAuditableFilesOptions = {},
): Promise<LoadedAuditLibrary> {
  const cap =
    typeof options.cap === 'number' &&
    Number.isInteger(options.cap) &&
    options.cap > 0
      ? options.cap
      : AUDIT_FILE_CAP;
  const pageSize =
    typeof options.pageSize === 'number' &&
    Number.isInteger(options.pageSize) &&
    options.pageSize > 0
      ? Math.min(AUDIT_PAGE_SIZE, options.pageSize)
      : AUDIT_PAGE_SIZE;
  const { signal } = options;

  if (signal?.aborted) throw createAbortError();

  const collected: KnowledgeFile[] = [];
  const seenKeys = new Set<string>();
  const maxRequests = Math.ceil(cap / pageSize) + 2;
  let requests = 0;
  let offset = 0;
  let totalInLibrary = 0;

  while (seenKeys.size < cap && requests < maxRequests) {
    if (signal?.aborted) throw createAbortError();
    const limit = Math.min(pageSize, cap - seenKeys.size);
    requests += 1;
    const page = await listFiles({ limit, offset });
    if (signal?.aborted) throw createAbortError();

    const pageFiles = Array.isArray(page?.files) ? page.files : [];
    if (typeof page?.total === 'number' && Number.isFinite(page.total)) {
      totalInLibrary = Math.max(
        totalInLibrary,
        Math.max(0, Math.floor(page.total)),
      );
    }
    if (!pageFiles.length) break;

    let added = 0;
    for (const file of pageFiles) {
      const key = file.hash || file.id || `${file.sourceFolderId}\0${file.path}`;
      if (seenKeys.has(key)) {
        collected.push(file);
        continue;
      }
      if (seenKeys.size >= cap) break;
      seenKeys.add(key);
      added += 1;
      collected.push(file);
    }

    offset += pageFiles.length;
    if (added === 0) break;
    if (totalInLibrary > 0 && offset >= totalInLibrary) break;
    if (pageFiles.length < limit && totalInLibrary <= offset) break;
  }

  const deduped = deduplicateFiles(collected);
  const resolvedTotal = Math.max(totalInLibrary, deduped.length);
  const truncated = resolvedTotal > cap;

  return {
    files: deduped,
    totalInLibrary: resolvedTotal,
    truncated,
    cap,
  };
}
