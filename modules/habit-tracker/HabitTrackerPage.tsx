import { useEffect, useState, useSyncExternalStore, type ChangeEvent, type SyntheticEvent } from 'react';
import {
  Archive,
  ArchiveRestore,
  CheckCircle2,
  ClipboardCopy,
  Download,
  Flame,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  HABIT_CATEGORIES,
  MAX_HABITS,
  addDaysIso,
  computeHabitOverview,
  computeHabitStats,
  formatHabitsMarkdown,
  getBeijingToday,
  validateHabitSnapshot,
  type HabitCategory,
  type HabitRecord,
  type HabitSnapshot,
} from './model';
import { habitTrackerStore } from './store';
import './styles.css';

type CategoryFilter = '全部' | HabitCategory;

function useBeijingToday(): string {
  const [todayIso, setTodayIso] = useState<string>(() => getBeijingToday());

  useEffect(() => {
    const refresh = () => {
      const next = getBeijingToday();
      setTodayIso((prev) => (prev === next ? prev : next));
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return todayIso;
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function HabitTrackerPage() {
  const state = useSyncExternalStore(
    habitTrackerStore.subscribe,
    habitTrackerStore.getState,
    habitTrackerStore.getState,
  );
  const todayIso = useBeijingToday();
  const yesterdayIso = addDaysIso(todayIso, -1);

  const [name, setName] = useState('');
  const [category, setCategory] = useState<HabitCategory>('学习');
  const [weeklyTarget, setWeeklyTarget] = useState<number>(5);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('全部');
  const [showArchived, setShowArchived] = useState(false);

  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [confirmCorruptReset, setConfirmCorruptReset] = useState(false);

  const [notice, setNotice] = useState<{ tone: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  );
  const [showMarkdown, setShowMarkdown] = useState(false);
  const [showJsonExport, setShowJsonExport] = useState(false);
  const [importText, setImportText] = useState('');
  const [importPreview, setImportPreview] = useState<HabitSnapshot | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const overview = computeHabitOverview(state.snapshot.habits, todayIso);
  const totalHabitCount = state.snapshot.habits.length;
  const scopedHabits = state.snapshot.habits.filter((item) => item.archived === showArchived);
  const filteredHabits =
    categoryFilter === '全部'
      ? scopedHabits
      : scopedHabits.filter((item) => item.category === categoryFilter);

  const markdownReport = formatHabitsMarkdown(state.snapshot.habits, todayIso);
  const jsonExportText = JSON.stringify(state.snapshot, null, 2);
  const isCorrupt = state.status === 'corrupt';

  function resetForm() {
    setName('');
    setCategory('学习');
    setWeeklyTarget(5);
    setEditingId(null);
  }

  function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { name, category, weeklyTarget };
    const result = editingId
      ? habitTrackerStore.updateHabit(editingId, input)
      : habitTrackerStore.addHabit(input, todayIso);

    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    setNotice({
      tone: 'success',
      text: editingId ? `已更新习惯「${result.habit?.name ?? ''}」` : `已添加习惯「${result.habit?.name ?? ''}」`,
    });
    resetForm();
  }

  function startEdit(habit: HabitRecord) {
    setEditingId(habit.id);
    setName(habit.name);
    setCategory(habit.category);
    setWeeklyTarget(habit.weeklyTarget);
    setPendingDeleteId(null);
    setNotice({ tone: 'info', text: `正在编辑「${habit.name}」` });
  }

  function handleToggleCheckin(habit: HabitRecord, targetDate: string, label: string) {
    const result = habitTrackerStore.toggleCheckin(habit.id, targetDate, todayIso);
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    setNotice({
      tone: 'success',
      text: result.checked
        ? `已完成「${habit.name}」${label}打卡`
        : `已撤销「${habit.name}」${label}打卡`,
    });
  }

  function handleToggleArchive(habit: HabitRecord) {
    const nextArchived = !habit.archived;
    const result = habitTrackerStore.setArchived(habit.id, nextArchived);
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    if (editingId === habit.id) resetForm();
    setPendingDeleteId(null);
    setNotice({
      tone: 'info',
      text: nextArchived ? `已归档「${habit.name}」` : `已恢复「${habit.name}」`,
    });
  }

  function handleConfirmDelete(habit: HabitRecord) {
    const result = habitTrackerStore.deleteHabit(habit.id);
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    if (editingId === habit.id) resetForm();
    setPendingDeleteId(null);
    setNotice({ tone: 'info', text: `已删除习惯「${habit.name}」` });
  }

  function handleLoadSamples() {
    const result = habitTrackerStore.loadSamples(todayIso);
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    setNotice({ tone: 'success', text: '已载入 3 个示例习惯，可随时编辑或清空' });
  }

  async function handleCopyMarkdown() {
    setShowMarkdown(true);
    const copied = await copyTextWithFallback(markdownReport);
    setNotice({
      tone: copied ? 'success' : 'info',
      text: copied
        ? '已复制 Markdown 打卡报告到剪贴板'
        : '当前环境不支持自动复制，已在下方展开只读文本框供手动复制',
    });
  }

  async function handleCopyJson() {
    setShowJsonExport(true);
    const copied = await copyTextWithFallback(jsonExportText);
    setNotice({
      tone: copied ? 'success' : 'info',
      text: copied
        ? '已复制 JSON 备份到剪贴板'
        : '当前环境不支持自动复制，已在下方展开 JSON 预览供手动复制',
    });
  }

  function handleDownloadJson() {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    const blob = new Blob([jsonExportText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `habit-tracker-backup-${todayIso}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setNotice({ tone: 'success', text: `已导出 habit-tracker-backup-${todayIso}.json` });
  }

  function handlePreviewImport() {
    setImportPreview(null);
    setImportError(null);
    const trimmed = importText.trim();
    if (!trimmed) {
      setImportError('请先粘贴 JSON 备份内容或选择备份文件');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      setImportError('JSON 解析失败，请检查括号与逗号是否完整');
      return;
    }
    const validated = validateHabitSnapshot(parsed);
    if (!validated.ok) {
      setImportError(validated.error);
      return;
    }
    setImportPreview(validated.value);
  }

  function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setImportText(content);
      setImportPreview(null);
      setImportError(null);
    };
    reader.onerror = () => {
      setImportError('读取文件失败，请重试或直接粘贴 JSON 内容');
    };
    reader.readAsText(file, 'utf-8');
    event.target.value = '';
  }

  function handleConfirmImport() {
    if (!importPreview) return;
    const result = habitTrackerStore.importSnapshot(importPreview);
    if (!result.ok) {
      setImportError(result.error);
      return;
    }
    setImportPreview(null);
    setImportError(null);
    setImportText('');
    setConfirmCorruptReset(false);
    setConfirmResetAll(false);
    resetForm();
    setNotice({
      tone: 'success',
      text: `已导入 ${result.state.snapshot.habits.length} 个习惯记录`,
    });
  }

  function handleConfirmResetAll() {
    const result = habitTrackerStore.resetAll();
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    setConfirmResetAll(false);
    setConfirmCorruptReset(false);
    setPendingDeleteId(null);
    resetForm();
    setNotice({ tone: 'info', text: '已清空习惯记录并初始化为空列表' });
  }

  const previewActiveCount = importPreview
    ? importPreview.habits.filter((item) => !item.archived).length
    : 0;
  const previewArchivedCount = importPreview
    ? importPreview.habits.length - previewActiveCount
    : 0;
  const previewTotalCheckins = importPreview
    ? importPreview.habits.reduce((sum, item) => sum + item.checkins.length, 0)
    : 0;

  return (
    <main className="habit-page" aria-label="每日习惯与连续打卡">
      <header className="habit-header">
        <div>
          <h2>每日习惯与连续打卡</h2>
          <p>
            北京时间 {todayIso} · 本地独立存储（最多 {MAX_HABITS} 项，不修改主数据库）
          </p>
        </div>
        <div className="habit-header-actions">
          {!isCorrupt && totalHabitCount === 0 && (
            <button type="button" className="habit-btn" onClick={handleLoadSamples}>
              载入示例习惯
            </button>
          )}
          <button type="button" className="habit-btn" onClick={() => void handleCopyMarkdown()}>
            <ClipboardCopy size={15} aria-hidden="true" />
            复制 Markdown 报告
          </button>
        </div>
      </header>

      {state.storageNotice && (
        <output className="habit-banner habit-banner--warning">{state.storageNotice}</output>
      )}

      {notice && (
        <output className={`habit-banner habit-banner--${notice.tone}`}>{notice.text}</output>
      )}

      {isCorrupt && (
        <section className="habit-banner habit-banner--error" aria-label="损坏数据恢复">
          <strong>检测到本地习惯数据损坏，已停止写入并保留原始记录</strong>
          <span>原因：{state.corruptReason ?? '数据校验未通过'}</span>
          <label className="habit-field">
            原始本地数据（只读备份，请先复制留存）
            <textarea
              className="habit-textarea"
              readOnly
              value={state.rawBackup ?? ''}
              aria-label="损坏的原始 JSON 备份"
            />
          </label>
          <div className="habit-inline-actions">
            {!confirmCorruptReset ? (
              <button
                type="button"
                className="habit-btn habit-btn--danger"
                onClick={() => setConfirmCorruptReset(true)}
              >
                <RotateCcw size={15} aria-hidden="true" />
                清空损坏数据并重建
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="habit-btn habit-btn--danger"
                  onClick={handleConfirmResetAll}
                >
                  确认已备份并清空重建
                </button>
                <button
                  type="button"
                  className="habit-btn"
                  onClick={() => setConfirmCorruptReset(false)}
                >
                  取消
                </button>
              </>
            )}
          </div>
        </section>
      )}

      <section className="habit-kpi-grid" aria-label="习惯统计总览">
        <article className="habit-kpi">
          <span className="habit-kpi-label">今日完成</span>
          <strong className="habit-kpi-value">
            {overview.checkedTodayCount} / {overview.activeCount}
          </strong>
          <span className="habit-kpi-sub">完成率 {overview.todayCompletionRate}%</span>
        </article>
        <article className="habit-kpi">
          <span className="habit-kpi-label">当前最长连续</span>
          <strong className="habit-kpi-value">
            {overview.topActiveStreak ? `${overview.topActiveStreak.currentStreak} 天` : '0 天'}
          </strong>
          <span className="habit-kpi-sub">
            {overview.topActiveStreak ? overview.topActiveStreak.name : '今日打卡开启连续记录'}
          </span>
        </article>
        <article className="habit-kpi">
          <span className="habit-kpi-label">本周达标</span>
          <strong className="habit-kpi-value">
            {overview.weeklyMetCount} / {overview.activeCount}
          </strong>
          <span className="habit-kpi-sub">按周一至周日自然周计算</span>
        </article>
        <article className="habit-kpi">
          <span className="habit-kpi-label">历史最佳连续</span>
          <strong className="habit-kpi-value">{overview.longestOverallStreak} 天</strong>
          <span className="habit-kpi-sub">
            共 {totalHabitCount}/{MAX_HABITS} 项（已归档 {overview.archivedCount} 项）
          </span>
        </article>
      </section>

      <section className="habit-panel" aria-label={editingId ? '编辑习惯' : '新增习惯'}>
        <h3>{editingId ? '编辑习惯' : '添加新习惯'}</h3>
        <form className="habit-form" onSubmit={handleSubmit}>
          <label className="habit-field">
            习惯名称
            <input
              className="habit-input"
              type="text"
              maxLength={40}
              placeholder="例如：晨间阅读 30 分钟"
              value={name}
              disabled={isCorrupt}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="habit-field">
            分类
            <select
              className="habit-select"
              value={category}
              disabled={isCorrupt}
              onChange={(event) => setCategory(event.target.value as HabitCategory)}
            >
              {HABIT_CATEGORIES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <label className="habit-field">
            每周目标天数
            <select
              className="habit-select"
              value={weeklyTarget}
              disabled={isCorrupt}
              onChange={(event) => setWeeklyTarget(Number(event.target.value))}
            >
              {[1, 2, 3, 4, 5, 6, 7].map((days) => (
                <option key={days} value={days}>
                  每周 {days} 天
                </option>
              ))}
            </select>
          </label>
          <div className="habit-form-actions">
            <button
              type="submit"
              className="habit-btn habit-btn--primary"
              disabled={isCorrupt || (!editingId && totalHabitCount >= MAX_HABITS)}
            >
              <Plus size={15} aria-hidden="true" />
              {editingId ? '保存修改' : '添加习惯'}
            </button>
            {editingId && (
              <button type="button" className="habit-btn" onClick={resetForm}>
                取消编辑
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="habit-panel" aria-label="习惯列表与 28 日热力图">
        <div className="habit-filter-bar">
          <fieldset className="habit-filter-group" aria-label="按分类筛选">
            {(['全部', ...HABIT_CATEGORIES] as const).map((item) => {
              const count =
                item === '全部'
                  ? scopedHabits.length
                  : scopedHabits.filter((habit) => habit.category === item).length;
              return (
                <button
                  key={item}
                  type="button"
                  className={`habit-chip ${categoryFilter === item ? 'active' : ''}`}
                  aria-pressed={categoryFilter === item}
                  onClick={() => setCategoryFilter(item)}
                >
                  {item} ({count})
                </button>
              );
            })}
          </fieldset>
          <fieldset className="habit-filter-group" aria-label="查看状态">
            <button
              type="button"
              className={`habit-chip ${!showArchived ? 'active' : ''}`}
              aria-pressed={!showArchived}
              onClick={() => setShowArchived(false)}
            >
              进行中 ({overview.activeCount})
            </button>
            <button
              type="button"
              className={`habit-chip ${showArchived ? 'active' : ''}`}
              aria-pressed={showArchived}
              onClick={() => setShowArchived(true)}
            >
              已归档 ({overview.archivedCount})
            </button>
          </fieldset>
        </div>

        {filteredHabits.length === 0 ? (
          <div className="habit-empty">
            <Flame size={22} aria-hidden="true" />
            <p>
              {showArchived
                ? '当前筛选条件下没有已归档的习惯。'
                : '当前筛选条件下暂无习惯，先在上方添加一个吧。'}
            </p>
          </div>
        ) : (
          <div className="habit-list">
            {filteredHabits.map((habit) => {
              const stats = computeHabitStats(habit, todayIso);
              const confirmingDelete = pendingDeleteId === habit.id;
              return (
                <article
                  key={habit.id}
                  className={`habit-item ${habit.archived ? 'habit-item--archived' : ''}`}
                >
                  <div className="habit-item-top">
                    <div className="habit-item-title">
                      <div className="habit-item-heading">
                        <strong>{habit.name}</strong>
                        <span className="habit-badge">{habit.category}</span>
                        <span
                          className={`habit-badge ${
                            stats.weeklyTargetMet ? 'habit-badge--success' : 'habit-badge--muted'
                          }`}
                        >
                          本周 {stats.thisWeekCount}/{stats.weeklyTarget} 天
                          {stats.weeklyTargetMet ? ' · 已达标' : ''}
                        </span>
                      </div>
                      <div className="habit-metrics-row">
                        <span>
                          当前连续 <b>{stats.currentStreak} 天</b>
                        </span>
                        <span>
                          最长连续 <b>{stats.longestStreak} 天</b>
                        </span>
                        <span>
                          近 7 日 <b>{stats.last7Count}/7（{stats.last7Rate}%）</b>
                        </span>
                        <span>
                          近 28 日 <b>{stats.last28Count}/28（{stats.last28Rate}%）</b>
                        </span>
                      </div>
                    </div>

                    <div className="habit-inline-actions">
                      {!habit.archived && (
                        <>
                          <button
                            type="button"
                            className={`habit-btn ${
                              stats.checkedToday ? 'habit-btn--checked' : 'habit-btn--primary'
                            }`}
                            aria-pressed={stats.checkedToday}
                            disabled={isCorrupt}
                            onClick={() => handleToggleCheckin(habit, todayIso, '今日')}
                          >
                            <CheckCircle2 size={15} aria-hidden="true" />
                            {stats.checkedToday ? '今日已打卡' : '今日打卡'}
                          </button>
                          <button
                            type="button"
                            className={`habit-btn habit-btn--sm ${
                              stats.checkedYesterday ? 'habit-btn--checked' : ''
                            }`}
                            aria-pressed={stats.checkedYesterday}
                            disabled={isCorrupt}
                            onClick={() =>
                              handleToggleCheckin(
                                habit,
                                yesterdayIso,
                                `昨日（${yesterdayIso.slice(5)}）`,
                              )
                            }
                          >
                            {stats.checkedYesterday ? '撤销昨日' : `补打昨日 ${yesterdayIso.slice(5)}`}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="habit-btn habit-btn--sm"
                        disabled={isCorrupt}
                        onClick={() => startEdit(habit)}
                        aria-label={`编辑 ${habit.name}`}
                      >
                        <Pencil size={13} aria-hidden="true" />
                        编辑
                      </button>
                      <button
                        type="button"
                        className="habit-btn habit-btn--sm"
                        disabled={isCorrupt}
                        onClick={() => handleToggleArchive(habit)}
                      >
                        {habit.archived ? (
                          <ArchiveRestore size={13} aria-hidden="true" />
                        ) : (
                          <Archive size={13} aria-hidden="true" />
                        )}
                        {habit.archived ? '恢复' : '归档'}
                      </button>
                      <button
                        type="button"
                        className="habit-btn habit-btn--sm habit-btn--danger"
                        disabled={isCorrupt}
                        onClick={() => setPendingDeleteId(confirmingDelete ? null : habit.id)}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        删除
                      </button>
                    </div>
                  </div>

                  {confirmingDelete && (
                    <div className="habit-confirm-box" role="alert">
                      <span>
                        确认永久删除「{habit.name}」及其 {habit.checkins.length} 条打卡记录？
                      </span>
                      <div className="habit-inline-actions">
                        <button
                          type="button"
                          className="habit-btn habit-btn--sm habit-btn--danger"
                          onClick={() => handleConfirmDelete(habit)}
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          className="habit-btn habit-btn--sm"
                          onClick={() => setPendingDeleteId(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="habit-heatmap-wrap">
                    <div className="habit-heatmap-head">
                      <span>近 28 天打卡热力图（{stats.heatmap28[0]?.date} 至 {todayIso}）</span>
                      <span>创建于 {habit.createdDate}</span>
                    </div>
                    <ol
                      className="habit-heatmap-grid"
                      aria-label={`${habit.name} 近 28 天打卡 ${stats.last28Count} 天`}
                    >
                      {stats.heatmap28.map((cell) => (
                        <li
                          key={cell.date}
                          className={`habit-heatmap-cell ${
                            cell.checked ? 'habit-heatmap-cell--checked' : ''
                          } ${cell.isToday ? 'habit-heatmap-cell--today' : ''}`}
                          title={`${cell.date} · ${cell.checked ? '已打卡' : '未打卡'}`}
                        />
                      ))}
                    </ol>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="habit-panel" aria-label="报告导出与数据管理">
        <h3>报告导出与 JSON 备份</h3>
        <div className="habit-tools-grid">
          <div className="habit-tool-box">
            <h4>Markdown 报告与 JSON 导出</h4>
            <p>
              生成不含内部 ID 的 Markdown 打卡报告，或导出完整 JSON 快照用于备份和迁移。
            </p>
            <div className="habit-inline-actions">
              <button type="button" className="habit-btn habit-btn--sm" onClick={() => void handleCopyMarkdown()}>
                <ClipboardCopy size={14} aria-hidden="true" />
                复制 Markdown
              </button>
              <button
                type="button"
                className="habit-btn habit-btn--sm"
                onClick={() => setShowMarkdown((prev) => !prev)}
              >
                {showMarkdown ? '收起 Markdown' : '预览 Markdown'}
              </button>
              <button type="button" className="habit-btn habit-btn--sm" onClick={() => void handleCopyJson()}>
                <ClipboardCopy size={14} aria-hidden="true" />
                复制 JSON
              </button>
              <button type="button" className="habit-btn habit-btn--sm" onClick={handleDownloadJson}>
                <Download size={14} aria-hidden="true" />
                下载 JSON
              </button>
            </div>

            {showMarkdown && (
              <label className="habit-field">
                Markdown 报告预览（只读，可直接全选复制）
                <textarea
                  className="habit-textarea"
                  readOnly
                  value={markdownReport}
                  aria-label="Markdown 报告预览"
                />
              </label>
            )}

            {showJsonExport && (
              <label className="habit-field">
                JSON 备份预览（只读）
                <textarea
                  className="habit-textarea"
                  readOnly
                  value={jsonExportText}
                  aria-label="JSON 备份预览"
                />
              </label>
            )}
          </div>

          <div className="habit-tool-box">
            <h4>JSON 备份导入（先校验预览，再确认替换）</h4>
            <p>粘贴或选择导出的 JSON 文件，通过结构与日期校验后再由你确认导入。</p>
            <label className="habit-field">
              从文件读取 JSON
              <input
                type="file"
                accept=".json,application/json"
                onChange={handleImportFile}
              />
            </label>
            <label className="habit-field">
              JSON 备份文本
              <textarea
                className="habit-textarea"
                placeholder='{"version":1,"habits":[...]}'
                value={importText}
                onChange={(event) => {
                  setImportText(event.target.value);
                  setImportPreview(null);
                  setImportError(null);
                }}
              />
            </label>
            <div className="habit-inline-actions">
              <button type="button" className="habit-btn habit-btn--sm" onClick={handlePreviewImport}>
                <Upload size={14} aria-hidden="true" />
                校验并预览
              </button>
            </div>

            {importError && (
              <div className="habit-banner habit-banner--error" role="alert">
                {importError}
              </div>
            )}

            {importPreview && (
              <section className="habit-import-preview" aria-live="polite">
                <strong>校验通过，等待确认导入</strong>
                <span>
                  共 {importPreview.habits.length} 个习惯（进行中 {previewActiveCount} 项，已归档{' '}
                  {previewArchivedCount} 项），合计 {previewTotalCheckins} 条打卡记录。确认后将替换当前本地列表。
                </span>
                <div className="habit-inline-actions">
                  <button
                    type="button"
                    className="habit-btn habit-btn--sm habit-btn--primary"
                    onClick={handleConfirmImport}
                  >
                    确认导入并替换
                  </button>
                  <button
                    type="button"
                    className="habit-btn habit-btn--sm"
                    onClick={() => setImportPreview(null)}
                  >
                    取消
                  </button>
                </div>
              </section>
            )}
          </div>
        </div>

        <div className="habit-inline-actions">
          {!confirmResetAll ? (
            <button
              type="button"
              className="habit-btn habit-btn--sm habit-btn--danger"
              disabled={totalHabitCount === 0 && !isCorrupt}
              onClick={() => setConfirmResetAll(true)}
            >
              <RotateCcw size={14} aria-hidden="true" />
              清空全部习惯数据
            </button>
          ) : (
            <div className="habit-confirm-box" role="alert">
              <span>确认清空当前全部 {totalHabitCount} 个习惯与所有打卡记录？建议先导出 JSON 备份。</span>
              <div className="habit-inline-actions">
                <button
                  type="button"
                  className="habit-btn habit-btn--sm habit-btn--danger"
                  onClick={handleConfirmResetAll}
                >
                  确认清空全部
                </button>
                <button
                  type="button"
                  className="habit-btn habit-btn--sm"
                  onClick={() => setConfirmResetAll(false)}
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

export default HabitTrackerPage;
