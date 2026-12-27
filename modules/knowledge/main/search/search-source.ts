import path from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import type { KnowledgeFile, KnowledgeFolder } from '../../contracts/knowledge-types';
import { pathKey } from '../knowledge-indexer';
import type { KnowledgeSourceInfo, KnowledgeSourceStatus } from '../../contracts/search/search-types';

/** Metadata-only check. Never opens a document in another application or reads its contents. */
export async function checkSearchSource(hash: string, file: KnowledgeFile | null, folders: KnowledgeFolder[], folderId = ''): Promise<KnowledgeSourceInfo> {
  const activeFolders = new Map(folders.filter(folder => folder.enabled).map(folder => [folder.id, folder.path]));
  const locations = file?.locations.filter(item => activeFolders.has(item.sourceFolderId) && (!folderId || item.sourceFolderId === folderId)) ?? [];
  if (!locations.length) return { fileHash: hash, status: 'not_indexed', path: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inspect = async (): Promise<KnowledgeSourceInfo> => {
    let fallback: KnowledgeSourceInfo = { fileHash: hash, status: 'missing', path: locations[0].path };
    for (const item of locations.slice(0, 32)) {
      let status: KnowledgeSourceStatus = 'unavailable';
      try {
        const root = activeFolders.get(item.sourceFolderId);
        if (!root) continue;
        const relative = path.relative(root, item.path);
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) status = 'redirected';
        else {
          const [actualRoot, actualPath, stat] = await Promise.all([realpath(root), realpath(item.path), lstat(item.path)]);
          if (pathKey(actualRoot) !== pathKey(root) || pathKey(actualPath) !== pathKey(item.path) || stat.isSymbolicLink()) status = 'redirected';
          else if (!stat.isFile()) status = 'missing';
          else if (stat.size !== item.size || stat.mtime.toISOString() !== item.modifiedAt) status = 'changed';
          else return { fileHash: hash, status: 'available', path: item.path };
        }
      } catch (error) {
        status = ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') ? 'missing' : 'unavailable';
      }
      if (fallback.status === 'missing' || status === 'changed') fallback = { fileHash: hash, status, path: item.path };
    }
    if (locations.length > 32 && fallback.status === 'missing') fallback.status = 'unavailable';
    return fallback;
  };
  try {
    return await Promise.race([inspect(), new Promise<KnowledgeSourceInfo>(resolve => {
      timer = setTimeout(() => resolve({ fileHash: hash, status: 'unavailable', path: locations[0].path }), 2000);
    })]);
  } finally { clearTimeout(timer); }
}
