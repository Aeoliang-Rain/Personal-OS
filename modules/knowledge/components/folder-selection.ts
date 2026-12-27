import type { KnowledgeFolder } from '../contracts/knowledge-types';
import type {
  KnowledgeSearchQuery,
  SearchCategory,
} from '../contracts/search/search-types';

export function resolveAnalysisFolderId(
  folders: readonly Pick<KnowledgeFolder, 'id' | 'enabled'>[],
  selectedFolderId: string,
): string {
  if (!selectedFolderId) return '';
  return folders.some(
    (folder) => folder.enabled && folder.id === selectedFolderId,
  )
    ? selectedFolderId
    : '';
}

export function resolveSearchFolderId(
  folders: readonly Pick<KnowledgeFolder, 'id'>[],
  selectedFolderId: string,
): string {
  if (!selectedFolderId) return '';
  return folders.some((folder) => folder.id === selectedFolderId)
    ? selectedFolderId
    : '';
}

export function resolveSearchRequest(
  folders: readonly Pick<KnowledgeFolder, 'id'>[],
  request: KnowledgeSearchQuery | null,
): KnowledgeSearchQuery | null {
  if (!request) return null;
  if (!request.folderId) return request;
  return resolveSearchFolderId(folders, request.folderId) ? request : null;
}

export function canSubmitKnowledgeSearch(
  query: string,
  category: SearchCategory,
  effectiveFolderId: string,
): boolean {
  return Boolean(query.trim() || category !== 'all' || effectiveFolderId);
}
