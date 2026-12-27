import { hasControlText, isDocumentCategory, type CourseAssociation, type CourseAssociationSource, type KnowledgeCourse } from '../contracts/analysis/analysis-types';
import { MAX_FRAGMENT_CHARACTERS, type KnowledgeCitation, type KnowledgeCitationSource } from '../contracts/citation/citation-types';
import type { KnowledgeFolder } from '../contracts/knowledge-types';
import type { KnowledgeContextRequest, KnowledgeContextResult, KnowledgeToolRequest, KnowledgeToolResult } from '../contracts/retrieval';
import type { KnowledgeSearchHit } from '../contracts/search/search-types';
import { contentFingerprint, createLocator, isCitationSource } from './citation/citation-fragment';
import type { KnowledgeCitationResolver } from './citation/knowledge-citation-resolver';
import { explorerView } from './explorer/explorer-view';
import type { KnowledgeDatabase } from './knowledge-database';
import { pathKey, resolveKnowledgeFolder } from './knowledge-indexer';
import { normalizeSearchQuery } from './search/search-query';
import type { SearchService } from './search/search-service';

function invalid(): never { throw new Error('资料工具参数无效'); }

function keys(value: unknown, allowed: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !allowed.includes(key))) invalid();
}

function limit(value: unknown, fallback: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) invalid();
  return value;
}

function filter(value: unknown) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 100 || !value.trim() || hasControlText(value)) invalid();
  return value.trim();
}

function label(value: string | null, fallback: string) {
  if (!value?.trim() || /[\\/]|[a-f0-9]{64}/i.test(value) || hasControlText(value)) return fallback;
  return value.trim().slice(0, 100);
}

type RetrievalResult = Omit<KnowledgeToolResult, 'accessRevision'>;
type Entry = { title: string; course: string; category: string; searchable: boolean };

const COURSE_SOURCE_PRIORITY: Record<CourseAssociationSource, number> = {
  user: 7,
  existing: 6,
  folder: 4,
  filename: 3,
  content: 2,
  ai: 1,
  none: 0,
};

function courseAttributionRank(course: CourseAssociation, attributedName: string): number {
  if (course.source !== 'user' && !attributedName) return 0;
  if (course.source === 'existing' && course.match) return COURSE_SOURCE_PRIORITY.existing - 1;
  return COURSE_SOURCE_PRIORITY[course.source];
}

function selectFiles(db: KnowledgeDatabase, folders: KnowledgeFolder[], courses: KnowledgeCourse[], args: KnowledgeToolRequest['args']) {
  const course = filter(args.course), keyword = filter(args.keyword).toLowerCase();
  if (args.category !== undefined && !isDocumentCategory(args.category)) invalid();
  const ranked = new Map<string, { entry: Entry; rank: number }>();
  // One content identity can appear under several enabled source directories;
  // rank active copies by course attribution priority (preserving first-seen order on ties).
  for (const folder of folders) for (const node of db.explorer.snapshot(folder.id, true)) {
    if (node.kind !== 'file' || node.missing || !node.hash) continue;
    const file = explorerView(node, [folder], courses);
    const attributed = label(file.course.courseName, '');
    const name = attributed || '待确认';
    if ((course && name !== course) || (args.category && file.category !== args.category)) continue;
    const filename = label(node.name, '未命名资料');
    const title = label(node.documentTitle, filename);
    if (keyword && !title.toLowerCase().includes(keyword) && !filename.toLowerCase().includes(keyword)) continue;
    const rank = courseAttributionRank(file.course, attributed);
    const current = ranked.get(node.hash);
    if (!current || rank > current.rank) {
      ranked.set(node.hash, { entry: { title, course: name, category: file.category, searchable: file.status === 'ready' }, rank });
    }
  }
  const files = new Map<string, Entry>();
  for (const [hash, { entry }] of ranked) files.set(hash, entry);
  return files;
}

function catalog(entries: Entry[], args: KnowledgeToolRequest['args']): RetrievalResult {
  const max = limit(args.limit, 5, 10);
  const counts = (key: 'course' | 'category') => {
    const groups = new Map<string, number>();
    for (const item of entries) groups.set(item[key], (groups.get(item[key]) ?? 0) + 1);
    return [...groups].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN')).slice(0, 10);
  };
  const data = {
    total: entries.length, searchable: entries.filter(file => file.searchable).length,
    courses: counts('course'), categories: counts('category'),
    ...(Object.keys(args).length ? { documents: entries.slice(0, max) } : {}),
  };
  return { data, evidence: [] };
}

async function search(service: SearchService, resolver: KnowledgeCitationResolver, folderIds: string[],
  args: KnowledgeToolRequest['args'], files?: Map<string, Entry>): Promise<RetrievalResult> {
  const topK = limit(args.topK, 5, 8);
  if (!Array.isArray(args.queries) || args.queries.length < 1 || args.queries.length > 3) invalid();
  const queries = new Set<string>();
  for (const query of args.queries) {
    if (typeof query !== 'string' || !query.trim()) invalid();
    queries.add(normalizeSearchQuery({ query }).query);
  }
  const hashes = files && [...files].filter(([, item]) => item.searchable).map(([hash]) => hash);
  const groups: KnowledgeSearchHit[][] = [];
  if (folderIds.length && hashes?.length !== 0) {
    for (const query of queries) {
      const result = await service.search({ query, limit: topK }, { folderIds, fileHashes: hashes });
      groups.push(result.hits);
    }
  }
  // Interleave ranks so one frequent phrase cannot displace every other query.
  const selected: KnowledgeSearchHit[] = [];
  for (let rank = 0; rank < topK; rank++) {
    for (const group of groups) {
      const hit = group[rank];
      if (!hit || selected.length >= topK) continue;
      const range = hit.source.locator;
      if (!selected.some(other => other.fileHash === hit.fileHash && other.pageNumber === hit.pageNumber
        && other.source.locator.startOffset < range.endOffset && range.startOffset < other.source.locator.endOffset)) selected.push(hit);
    }
  }
  const checked = await resolver.resolveSources(selected.map(hit => hit.source));
  const evidence: KnowledgeToolResult['evidence'] = [];
  for (const [index, hit] of selected.entries()) {
    const current = checked[index];
    if (!current.valid || !current.fragment || !current.file) continue;
    evidence.push({ source: hit.source, text: current.fragment.text, title: files?.get(hit.fileHash)?.title ?? label(current.file.filename, '未命名资料') });
  }
  if (selected.length && !evidence.length) throw new Error('命中资料已失效，请重新扫描');
  return { data: { count: evidence.length }, evidence };
}

async function read(db: KnowledgeDatabase, resolver: KnowledgeCitationResolver,
  source: KnowledgeCitationSource | undefined, args: KnowledgeToolRequest['args']): Promise<RetrievalResult> {
  const { direction = 'around' } = args;
  const size = limit(args.maxCharacters, 720, 1200);
  if (!isCitationSource(source) || (direction !== 'around' && direction !== 'before' && direction !== 'after')) invalid();
  const resolved = await resolver.resolveSource(source);
  if (!resolved.valid || !resolved.sourceType || !resolved.file) throw new Error('引用来源已停用或失效，请重新检索');
  const window = db.citations.readWindow(source, direction, size);
  const chars = Array.from(window.text);
  const { fileHash, documentId, parserVersion, pageNumber } = source;
  const evidence: KnowledgeToolResult['evidence'] = [];
  let line = window.line;
  for (let i = 0; i < chars.length; i += MAX_FRAGMENT_CHARACTERS) {
    const text = chars.slice(i, i + MAX_FRAGMENT_CHARACTERS).join('');
    const locator = createLocator(resolved.sourceType, window.start + i, text, line);
    evidence.push({
      source: { fileHash, documentId, parserVersion, pageNumber, locator, contentFingerprint: contentFingerprint(text) },
      text, title: label(resolved.file.filename, '未命名资料'),
    });
    if (locator.kind === 'line_range') line = locator.endLine;
  }
  return { data: { count: evidence.length, before: window.before, after: window.after }, evidence };
}

/** Separate from model tools: only the host can revalidate a batch of local anchors. */
export async function checkKnowledgeContext(input: KnowledgeContextRequest, db: KnowledgeDatabase,
  resolver: KnowledgeCitationResolver): Promise<Omit<KnowledgeContextResult, 'accessRevision'>> {
  keys(input, ['citationIds', 'sources']);
  const { citationIds, sources } = input;
  if (!Array.isArray(citationIds) || citationIds.length > 24 || !Array.isArray(sources) || sources.length > 24) invalid();
  const saved: KnowledgeCitation[] = [];
  for (const id of new Set(citationIds)) {
    try {
      const citation = db.citations.get(id);
      if (citation) saved.push(citation);
    } catch { /* An unreadable history entry does not invalidate other sources. */ }
  }

  const checked = await resolver.resolveSources([...saved, ...sources]);
  const validCitations = saved.flatMap(({ citationId }, i) => {
    const result = checked[i];
    return result.valid && result.fragment && result.file
      ? [{ citationId, title: label(result.file.filename, '未命名资料'), text: result.fragment.text }] : [];
  });
  const sourceTitles = checked.slice(saved.length).map(result =>
    result.valid && result.file ? label(result.file.filename, '未命名资料') : null);
  return { validCitations, sourceTitles };
}

export async function runKnowledgeTool(request: KnowledgeToolRequest, db: KnowledgeDatabase, service: SearchService,
  resolver: KnowledgeCitationResolver, getCourses: () => Promise<KnowledgeCourse[]>): Promise<RetrievalResult> {
  keys(request, ['name', 'args', 'source']);
  const { name, args, source } = request;
  if (name === 'knowledge_read') {
    keys(args, ['direction', 'maxCharacters']);
    return read(db, resolver, source, args);
  }
  if (source !== undefined || (name !== 'knowledge_catalog' && name !== 'knowledge_search')) invalid();
  keys(args, name === 'knowledge_catalog' ? ['course', 'category', 'keyword', 'limit']
    : ['queries', 'course', 'category', 'topK']);
  const roots = db.listFolders().filter(folder => folder.enabled && folder.lastScanTime);
  const folders: KnowledgeFolder[] = [];
  for (const folder of roots) {
    const current = await resolveKnowledgeFolder(folder.path).catch(() => null);
    if (current && pathKey(current) === pathKey(folder.path)) folders.push(folder);
  }
  if (name === 'knowledge_catalog') {
    return catalog([...selectFiles(db, folders, await getCourses(), args).values()], args);
  }
  const files = args.course !== undefined || args.category !== undefined
    ? selectFiles(db, folders, await getCourses(), args) : undefined;
  return search(service, resolver, folders.map(folder => folder.id), args, files);
}
