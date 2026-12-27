'use client';

import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import type {
  KnowledgeDesktopApi,
  KnowledgeFile,
} from '../contracts/knowledge-types';
import { CURRENT_PARSER_VERSION } from '../contracts/parser/document-types';
import {
  AUDIT_FILE_CAP,
  AUDIT_PAGE_SIZE,
  auditKnowledgeLibrary,
  formatAuditBytes,
  formatLibraryCatalogMarkdown,
  isAuditAbortError,
  loadAuditableFiles,
  type LoadedAuditLibrary,
} from '../library-audit';

const DUPLICATE_PREVIEW_LIMIT = 10;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '读取资料库体检数据失败，请重试';
}

export function KnowledgeLibraryAudit({
  api,
  revision,
}: {
  api: Pick<KnowledgeDesktopApi, 'listFiles'>;
  revision: number;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState<LoadedAuditLibrary | null>(null);
  const [includePaths, setIncludePaths] = useState(false);
  const [courseFilter, setCourseFilter] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [showFallback, setShowFallback] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => {
      if (!active || controller.signal.aborted) return;
      setLoading(true);
      setError('');
      void loadAuditableFiles((query) => api.listFiles(query), {
        cap: AUDIT_FILE_CAP,
        pageSize: AUDIT_PAGE_SIZE,
        signal: controller.signal,
      })
        .then((result) => {
          if (!active || controller.signal.aborted) return;
          setLoaded(result);
        })
        .catch((cause) => {
          if (!active || controller.signal.aborted || isAuditAbortError(cause)) {
            return;
          }
          setError(errorText(cause));
        })
        .finally(() => {
          if (active && !controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, open, revision, refresh]);

  const files: KnowledgeFile[] = loaded?.files ?? [];
  const audit = auditKnowledgeLibrary(files, CURRENT_PARSER_VERSION);
  const effectiveCourseFilter =
    courseFilter &&
    audit.byCourse.some((item) => item.courseName === courseFilter)
      ? courseFilter
      : '';
  const markdown = formatLibraryCatalogMarkdown(files, {
    includePaths,
    courseFilter: effectiveCourseFilter || undefined,
  });

  async function copyCatalog() {
    setCopyStatus('');
    try {
      if (
        typeof navigator === 'undefined' ||
        !navigator.clipboard ||
        typeof navigator.clipboard.writeText !== 'function'
      ) {
        throw new Error('剪贴板不可用');
      }
      await navigator.clipboard.writeText(markdown);
      setCopyStatus(
        includePaths
          ? '已复制含本地路径的 Markdown 目录到剪贴板。'
          : '已复制脱敏 Markdown 目录到剪贴板（不含本地路径）。',
      );
    } catch {
      setShowFallback(true);
      setCopyStatus('无法写入系统剪贴板，请在下方只读文本框中手动复制。');
    }
  }

  return (
    <details
      className="knowledge-library-audit"
      onToggle={(event) => {
        const nextOpen = event.currentTarget.open;
        setOpen(nextOpen);
        if (!nextOpen) {
          setLoading(false);
          setCopyStatus('');
        }
      }}
    >
      <summary>资料库体检与目录导出（只读）</summary>
      {open && (
        <section
          className="knowledge-audit-panel"
          aria-label="资料库只读体检与目录导出"
          aria-busy={loading}
        >
          <div className="knowledge-audit-header">
            <p className="knowledge-help">
              只读体检：按内容散列去重统计解析就绪度与重复副本空间，不删除文件、不修改索引。
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => setRefresh((value) => value + 1)}
            >
              {loading ? '正在统计…' : '刷新统计'}
            </Button>
          </div>

          {error && (
            <p role="alert" className="knowledge-error">
              {error}
            </p>
          )}

          {loading && !loaded && (
            <output className="knowledge-help">正在读取资料库索引…</output>
          )}

          {loaded && (
            <>
              {loaded.truncated && (
                <output className="knowledge-audit-cap-notice">
                  资料库共 {loaded.totalInLibrary} 份独立资料，本次体检已按安全上限读取前{' '}
                  {loaded.cap} 份；以下统计与目录导出仅反映已载入部分。
                </output>
              )}

              <div className="knowledge-audit-metrics">
                <div className="knowledge-audit-metric">
                  <span>独立资料</span>
                  <strong>{audit.uniqueFileCount} 份</strong>
                  <small>
                    {audit.totalLocationCount} 处位置 ·{' '}
                    {formatAuditBytes(audit.totalUniqueBytes)}
                  </small>
                </div>
                <div className="knowledge-audit-metric">
                  <span>可回收重复空间</span>
                  <strong>{formatAuditBytes(audit.totalReclaimableBytes)}</strong>
                  <small>{audit.duplicateGroups.length} 组重复副本（只读核对）</small>
                </div>
                <div className="knowledge-audit-metric">
                  <span>旧版解析需更新</span>
                  <strong>{audit.staleParserCount} 份</strong>
                  <small>当前版本：{CURRENT_PARSER_VERSION}</small>
                </div>
              </div>

              <div className="knowledge-audit-section">
                <h3>各课程解析就绪度</h3>
                {audit.byCourse.length === 0 ? (
                  <p className="knowledge-help">
                    资料库当前为空，添加并扫描资料文件夹后可在此查看体检结果。
                  </p>
                ) : (
                  <ul className="knowledge-audit-courses">
                    {audit.byCourse.map((course) => {
                      const pct = Math.round(course.readinessRatio * 100);
                      return (
                        <li key={course.courseName}>
                          <div className="knowledge-audit-course-row">
                            <strong>{course.courseName}</strong>
                            <span>
                              {course.parsedReady}/{course.total} 已就绪（{pct}%）
                            </span>
                          </div>
                          <progress
                            className="knowledge-audit-progress"
                            value={course.parsedReady}
                            max={Math.max(1, course.total)}
                            aria-label={`${course.courseName} 解析就绪度 ${pct}%`}
                          />
                          <small className="knowledge-help">
                            就绪 {course.parsedReady}
                            {course.staleParser > 0 &&
                              ` · 旧版本 ${course.staleParser}`}
                            {course.pending > 0 && ` · 待解析 ${course.pending}`}
                            {course.processing > 0 &&
                              ` · 解析中 ${course.processing}`}
                            {course.failed > 0 && ` · 失败 ${course.failed}`}
                            {course.analyzed > 0 && ` · 已分析 ${course.analyzed}`}
                            {course.confirmedAssignments > 0 &&
                              ` · 已确认作业 ${course.confirmedAssignments}`}
                          </small>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="knowledge-audit-section">
                <h3>重复副本空间汇总（只读）</h3>
                {audit.duplicateGroups.length === 0 ? (
                  <p className="knowledge-help">未发现内容完全相同的重复副本。</p>
                ) : (
                  <>
                    <p className="knowledge-help">
                      共 {audit.duplicateGroups.length} 组重复内容，合计可回收{' '}
                      {formatAuditBytes(audit.totalReclaimableBytes)}
                      ；此处仅展示核对信息，请按需在系统文件管理器中自行整理。
                    </p>
                    <ul className="knowledge-audit-duplicates">
                      {audit.duplicateGroups
                        .slice(0, DUPLICATE_PREVIEW_LIMIT)
                        .map((group) => (
                          <li key={group.hash}>
                            <div className="knowledge-audit-course-row">
                              <strong>{group.filename}</strong>
                              <span>
                                {group.locationCount} 处副本 · 单份{' '}
                                {formatAuditBytes(group.size)} · 可回收{' '}
                                {formatAuditBytes(group.reclaimableBytes)}
                              </span>
                            </div>
                            <details>
                              <summary>查看 {group.locationCount} 个索引路径</summary>
                              <ul>
                                {group.locations.map((loc) => (
                                  <li
                                    key={`${loc.sourceFolderId}:${loc.path}`}
                                    className="knowledge-path"
                                  >
                                    {loc.path}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          </li>
                        ))}
                    </ul>
                    {audit.duplicateGroups.length > DUPLICATE_PREVIEW_LIMIT && (
                      <p className="knowledge-help">
                        仅显示可回收空间最大的前 {DUPLICATE_PREVIEW_LIMIT} 组（共{' '}
                        {audit.duplicateGroups.length} 组）。
                      </p>
                    )}
                  </>
                )}
              </div>

              <div className="knowledge-audit-section">
                <h3>导出资料目录 (Markdown)</h3>
                <div className="knowledge-audit-export-controls">
                  <label htmlFor={`${id}-course`}>
                    导出范围
                    <select
                      id={`${id}-course`}
                      value={effectiveCourseFilter}
                      onChange={(event) => {
                        setCourseFilter(event.target.value);
                        setCopyStatus('');
                      }}
                    >
                      <option value="">全部课程</option>
                      {audit.byCourse.map((course) => (
                        <option key={course.courseName} value={course.courseName}>
                          {course.courseName}（{course.total}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="knowledge-review-check">
                    <input
                      type="checkbox"
                      checked={includePaths}
                      onChange={(event) => {
                        setIncludePaths(event.target.checked);
                        setCopyStatus('');
                      }}
                    />
                    <span>包含本地文件路径（默认脱敏隐藏）</span>
                  </label>
                </div>
                <div className="knowledge-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={loading}
                    onClick={() => void copyCatalog()}
                  >
                    {includePaths
                      ? '复制含路径目录 (Markdown)'
                      : '复制脱敏目录 (Markdown)'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setShowFallback((value) => !value)}
                  >
                    {showFallback ? '收起文本预览' : '预览 Markdown'}
                  </Button>
                </div>
                {copyStatus && (
                  <output className="knowledge-notice">{copyStatus}</output>
                )}
                {showFallback && (
                  <div className="knowledge-audit-preview">
                    <label htmlFor={`${id}-markdown`}>
                      Markdown 目录（只读，可全选手动复制）
                    </label>
                    <textarea
                      id={`${id}-markdown`}
                      readOnly
                      rows={10}
                      value={markdown}
                      onFocus={(event) => event.currentTarget.select()}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </details>
  );
}
