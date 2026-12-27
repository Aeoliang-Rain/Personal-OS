import { useState, useSyncExternalStore, type SubmitEvent } from 'react';
import {
  BUDGET_CATEGORIES,
  MAX_EXPENSES,
  clampDayForMonth,
  countTemplateApplicationsInMonth,
  formatCents,
  formatMonthLabel,
  formatStudyBudgetMarkdown,
  getBeijingCurrentMonth,
  getBeijingToday,
  getBudgetStatusLabel,
  getDefaultDateForMonth,
  getMonthlyBudgetPlan,
  isValidMonthKey,
  listMonthExpenses,
  parseAmountToCents,
  parseStudyBudgetImportJson,
  shiftMonth,
  summarizeMonthlyBudget,
  type BudgetCategory,
  type CategoryBudgets,
  type ExpenseEntry,
  type RecurringTemplate,
  type StudyBudgetImportPreview,
  type StudyBudgetSnapshot,
} from './model';
import { studyBudgetStore } from './store';
import './styles.css';

type FeedbackTone = 'info' | 'success' | 'error';

type BudgetDraft = Readonly<{
  totalYuan: string;
  categories: Readonly<Record<BudgetCategory, string>>;
}>;

type ExpenseFormState = Readonly<{
  editingId: string | null;
  date: string;
  category: BudgetCategory;
  amountYuan: string;
  title: string;
  note: string;
}>;

type TemplateFormState = Readonly<{
  editingId: string | null;
  title: string;
  category: BudgetCategory;
  amountYuan: string;
  dayOfMonth: string;
  note: string;
}>;

type PendingImport = Readonly<{
  snapshot: StudyBudgetSnapshot;
  preview: StudyBudgetImportPreview;
}>;

function createBudgetDraftFromPlan(
  snapshot: StudyBudgetSnapshot,
  month: string,
): BudgetDraft {
  const plan = getMonthlyBudgetPlan(snapshot, month);
  const categories: Record<BudgetCategory, string> = {
    餐饮: formatCents(plan.categoryBudgets['餐饮'], { prefix: '' }),
    教材与学习: formatCents(plan.categoryBudgets['教材与学习'], { prefix: '' }),
    考试与报名: formatCents(plan.categoryBudgets['考试与报名'], { prefix: '' }),
    交通出行: formatCents(plan.categoryBudgets['交通出行'], { prefix: '' }),
    日用生活: formatCents(plan.categoryBudgets['日用生活'], { prefix: '' }),
    其他: formatCents(plan.categoryBudgets['其他'], { prefix: '' }),
  };
  return {
    totalYuan: formatCents(plan.totalBudgetCents, { prefix: '' }),
    categories,
  };
}

function createInitialExpenseForm(
  month: string,
  todayIso: string,
): ExpenseFormState {
  return {
    editingId: null,
    date: getDefaultDateForMonth(month, todayIso),
    category: '餐饮',
    amountYuan: '',
    title: '',
    note: '',
  };
}

function createInitialTemplateForm(): TemplateFormState {
  return {
    editingId: null,
    title: '',
    category: '日用生活',
    amountYuan: '',
    dayOfMonth: '1',
    note: '',
  };
}

async function copyTextSafe(text: string): Promise<boolean> {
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

export function StudyBudgetPage() {
  const state = useSyncExternalStore(
    studyBudgetStore.subscribe,
    studyBudgetStore.getState,
    studyBudgetStore.getState,
  );

  const todayIso = getBeijingToday();
  const currentMonth = getBeijingCurrentMonth();

  const [activeMonth, setActiveMonth] = useState<string>(currentMonth);
  const [categoryFilter, setCategoryFilter] = useState<BudgetCategory | 'all'>(
    'all',
  );
  const [feedback, setFeedback] = useState<Readonly<{
    tone: FeedbackTone;
    message: string;
  }> | null>(null);

  const [budgetEditorOpen, setBudgetEditorOpen] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState<BudgetDraft>(() =>
    createBudgetDraftFromPlan(state.snapshot, currentMonth),
  );

  const [expenseForm, setExpenseForm] = useState<ExpenseFormState>(() =>
    createInitialExpenseForm(currentMonth, todayIso),
  );
  const [confirmDeleteExpenseId, setConfirmDeleteExpenseId] = useState<
    string | null
  >(null);

  const [templateEditorOpen, setTemplateEditorOpen] = useState(false);
  const [templateForm, setTemplateForm] = useState<TemplateFormState>(
    createInitialTemplateForm,
  );
  const [confirmDeleteTemplateId, setConfirmDeleteTemplateId] = useState<
    string | null
  >(null);

  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [confirmLoadSamples, setConfirmLoadSamples] = useState(false);

  const [markdownPreviewOpen, setMarkdownPreviewOpen] = useState(false);
  const [exportJsonOpen, setExportJsonOpen] = useState(false);
  const [importPanelOpen, setImportPanelOpen] = useState(false);
  const [importRawText, setImportRawText] = useState('');
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(
    null,
  );

  const summary = summarizeMonthlyBudget(state.snapshot, activeMonth, todayIso);
  const monthExpenses = listMonthExpenses(
    state.snapshot,
    activeMonth,
    categoryFilter,
  );
  const filteredSubtotalCents = monthExpenses.reduce(
    (acc, item) => acc + item.amountCents,
    0,
  );
  const previousMonth = shiftMonth(activeMonth, -1);
  const hasPreviousMonthPlan = Object.hasOwn(
    state.snapshot.monthlyPlans,
    previousMonth,
  );
  const markdownReport = formatStudyBudgetMarkdown(
    state.snapshot,
    activeMonth,
    todayIso,
  );
  const exportedJson = studyBudgetStore.exportJson();
  const hasAnyData =
    Object.keys(state.snapshot.monthlyPlans).length > 0 ||
    state.snapshot.expenses.length > 0 ||
    state.snapshot.templates.length > 0;

  function showFeedback(tone: FeedbackTone, message: string) {
    setFeedback({ tone, message });
  }

  function handleSelectMonth(nextMonth: string) {
    if (!isValidMonthKey(nextMonth)) return;
    setActiveMonth(nextMonth);
    setBudgetEditorOpen(false);
    setBudgetDraft(createBudgetDraftFromPlan(state.snapshot, nextMonth));
    setConfirmDeleteExpenseId(null);
    if (!expenseForm.editingId) {
      setExpenseForm((prev) => ({
        ...prev,
        date: getDefaultDateForMonth(nextMonth, todayIso),
      }));
    }
  }

  function handleOpenBudgetEditor() {
    setBudgetDraft(createBudgetDraftFromPlan(state.snapshot, activeMonth));
    setBudgetEditorOpen((open) => !open);
  }

  function handleSumCategoriesToTotal() {
    let sumCents = 0;
    for (const category of BUDGET_CATEGORIES) {
      const parsed = parseAmountToCents(budgetDraft.categories[category], {
        allowZero: true,
      });
      if (!parsed.ok) {
        showFeedback('error', `「${category}」${parsed.error}`);
        return;
      }
      sumCents += parsed.cents;
    }
    setBudgetDraft((prev) => ({
      ...prev,
      totalYuan: formatCents(sumCents, { prefix: '' }),
    }));
    showFeedback(
      'info',
      `已按分类预算合计填充本月总预算：${formatCents(sumCents)}`,
    );
  }

  function handleSaveBudget(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const totalParsed = parseAmountToCents(budgetDraft.totalYuan, {
      allowZero: true,
    });
    if (!totalParsed.ok) {
      showFeedback('error', `本月总预算：${totalParsed.error}`);
      return;
    }
    const categoryBudgets: Record<BudgetCategory, number> = {
      餐饮: 0,
      教材与学习: 0,
      考试与报名: 0,
      交通出行: 0,
      日用生活: 0,
      其他: 0,
    };
    for (const category of BUDGET_CATEGORIES) {
      const parsed = parseAmountToCents(budgetDraft.categories[category], {
        allowZero: true,
      });
      if (!parsed.ok) {
        showFeedback('error', `「${category}」预算：${parsed.error}`);
        return;
      }
      categoryBudgets[category] = parsed.cents;
    }
    const result = studyBudgetStore.saveMonthBudget(
      activeMonth,
      totalParsed.cents,
      categoryBudgets as CategoryBudgets,
    );
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    setBudgetEditorOpen(false);
    showFeedback('success', `已保存 ${formatMonthLabel(activeMonth)} 预算包`);
  }

  function handleCopyPreviousMonthBudget() {
    const result = studyBudgetStore.copyMonthBudget(previousMonth, activeMonth);
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    setBudgetDraft(
      createBudgetDraftFromPlan(result.state.snapshot, activeMonth),
    );
    showFeedback(
      'success',
      `已复制 ${formatMonthLabel(previousMonth)} 预算包至 ${formatMonthLabel(activeMonth)}`,
    );
  }

  function handleSubmitExpense(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountParsed = parseAmountToCents(expenseForm.amountYuan);
    if (!amountParsed.ok) {
      showFeedback('error', amountParsed.error);
      return;
    }
    const payload = {
      date: expenseForm.date,
      category: expenseForm.category,
      amountCents: amountParsed.cents,
      title: expenseForm.title,
      note: expenseForm.note,
    };
    const result = expenseForm.editingId
      ? studyBudgetStore.updateExpense(expenseForm.editingId, payload)
      : studyBudgetStore.addExpense(payload);
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    const entryMonth = payload.date.slice(0, 7);
    if (isValidMonthKey(entryMonth) && entryMonth !== activeMonth) {
      setActiveMonth(entryMonth);
    }
    setExpenseForm(
      createInitialExpenseForm(entryMonth || activeMonth, todayIso),
    );
    showFeedback(
      'success',
      expenseForm.editingId
        ? `已更新支出「${result.expense?.title ?? payload.title}」`
        : `已记录支出「${result.expense?.title ?? payload.title}」${formatCents(amountParsed.cents)}`,
    );
  }

  function handleStartEditExpense(entry: ExpenseEntry) {
    setConfirmDeleteExpenseId(null);
    setExpenseForm({
      editingId: entry.id,
      date: entry.date,
      category: entry.category,
      amountYuan: formatCents(entry.amountCents, { prefix: '' }),
      title: entry.title,
      note: entry.note,
    });
    showFeedback('info', `正在编辑支出「${entry.title}」`);
  }

  function handleDeleteExpense(expenseId: string) {
    const result = studyBudgetStore.deleteExpense(expenseId);
    setConfirmDeleteExpenseId(null);
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    if (expenseForm.editingId === expenseId) {
      setExpenseForm(createInitialExpenseForm(activeMonth, todayIso));
    }
    showFeedback('success', '已删除该笔支出记录');
  }

  function handleSubmitTemplate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountParsed = parseAmountToCents(templateForm.amountYuan);
    if (!amountParsed.ok) {
      showFeedback('error', `固定模板金额：${amountParsed.error}`);
      return;
    }
    const dayNumber = Number(templateForm.dayOfMonth);
    const payload = {
      title: templateForm.title,
      category: templateForm.category,
      amountCents: amountParsed.cents,
      dayOfMonth: dayNumber,
      note: templateForm.note,
    };
    const result = templateForm.editingId
      ? studyBudgetStore.updateTemplate(templateForm.editingId, payload)
      : studyBudgetStore.addTemplate(payload);
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    setTemplateForm(createInitialTemplateForm());
    setTemplateEditorOpen(false);
    showFeedback(
      'success',
      templateForm.editingId
        ? '已更新固定支出模板'
        : `已添加固定支出模板「${payload.title}」`,
    );
  }

  function handleStartEditTemplate(template: RecurringTemplate) {
    setConfirmDeleteTemplateId(null);
    setTemplateEditorOpen(true);
    setTemplateForm({
      editingId: template.id,
      title: template.title,
      category: template.category,
      amountYuan: formatCents(template.amountCents, { prefix: '' }),
      dayOfMonth: String(template.dayOfMonth),
      note: template.note,
    });
  }

  function handleDeleteTemplate(templateId: string) {
    const result = studyBudgetStore.deleteTemplate(templateId);
    setConfirmDeleteTemplateId(null);
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    showFeedback('success', '已删除固定支出模板（已入账的历史支出不受影响）');
  }

  function handleApplyTemplateClick(template: RecurringTemplate) {
    const result = studyBudgetStore.applyTemplate(template.id, activeMonth);
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    showFeedback(
      'success',
      `已手动记入本月：「${template.title}」${formatCents(template.amountCents)}（${result.expense?.date ?? activeMonth}）`,
    );
  }

  function handlePrefillFromTemplate(template: RecurringTemplate) {
    setExpenseForm({
      editingId: null,
      date: clampDayForMonth(activeMonth, template.dayOfMonth),
      category: template.category,
      amountYuan: formatCents(template.amountCents, { prefix: '' }),
      title: template.title,
      note: template.note,
    });
    showFeedback(
      'info',
      `已将模板「${template.title}」填入支出表单，确认或调整后点击保存`,
    );
  }

  function handleLoadSamplesClick() {
    if (hasAnyData && !confirmLoadSamples) {
      setConfirmLoadSamples(true);
      setConfirmResetAll(false);
      return;
    }
    const result = studyBudgetStore.loadSamples(todayIso);
    setConfirmLoadSamples(false);
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    setActiveMonth(currentMonth);
    setBudgetDraft(
      createBudgetDraftFromPlan(result.state.snapshot, currentMonth),
    );
    setExpenseForm(createInitialExpenseForm(currentMonth, todayIso));
    showFeedback('success', '已载入合成学生月度示例数据');
  }

  function handleResetAllConfirmed() {
    const result = studyBudgetStore.resetAll();
    setConfirmResetAll(false);
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    setPendingImport(null);
    setBudgetEditorOpen(false);
    setBudgetDraft(
      createBudgetDraftFromPlan(result.state.snapshot, activeMonth),
    );
    setExpenseForm(createInitialExpenseForm(activeMonth, todayIso));
    showFeedback('success', '已清空学习预算簿并重建空白账本');
  }

  async function handleCopyMarkdown() {
    const copied = await copyTextSafe(markdownReport);
    if (copied) {
      showFeedback('success', `已复制 ${activeMonth} 月度预算 Markdown 报告`);
    } else {
      setMarkdownPreviewOpen(true);
      showFeedback(
        'info',
        '当前环境不支持自动剪贴板，已展开只读文本框供手动全选复制',
      );
    }
  }

  async function handleCopyExportJson() {
    setExportJsonOpen(true);
    const copied = await copyTextSafe(exportedJson);
    if (copied) {
      showFeedback('success', '已复制 JSON 备份并展开备份内容');
    } else {
      showFeedback('info', '已展开 JSON 备份只读文本框，请手动复制保存');
    }
  }

  async function handleCopyCorruptBackup() {
    if (!state.rawBackup) return;
    const copied = await copyTextSafe(state.rawBackup);
    showFeedback(
      copied ? 'success' : 'info',
      copied ? '已复制原始损坏数据备份' : '请从下方只读文本框手动复制原始数据',
    );
  }

  function handleValidateImportPreview() {
    const parsed = parseStudyBudgetImportJson(importRawText);
    if (!parsed.ok) {
      setPendingImport(null);
      showFeedback('error', parsed.error);
      return;
    }
    setPendingImport({ snapshot: parsed.snapshot, preview: parsed.preview });
    showFeedback('info', 'JSON 备份校验通过，请核对下方导入预览后再确认替换');
  }

  function handleConfirmImport() {
    if (!pendingImport) return;
    const result = studyBudgetStore.importSnapshot(pendingImport.snapshot);
    if (!result.ok) {
      showFeedback('error', result.error);
      return;
    }
    const targetMonth = pendingImport.preview.months.at(-1) ?? activeMonth;
    setActiveMonth(targetMonth);
    setBudgetDraft(
      createBudgetDraftFromPlan(result.state.snapshot, targetMonth),
    );
    setPendingImport(null);
    setImportRawText('');
    setImportPanelOpen(false);
    showFeedback('success', '已成功导入 JSON 备份');
  }

  return (
    <main className="sb-page">
      <header className="sb-header">
        <div className="sb-title-block">
          <h1>学习预算簿</h1>
          <p className="sb-subtitle">
            学生月度生活费与学习支出预算簿 · 本地整数分记账 · 零外部账户绑定
          </p>
        </div>

        <div className="sb-header-controls">
          <div className="sb-month-bar">
            <button
              type="button"
              className="sb-btn sb-btn-sm"
              onClick={() => handleSelectMonth(shiftMonth(activeMonth, -1))}
            >
              上月
            </button>
            <input
              type="month"
              className="sb-month-input"
              aria-label="切换统计月份"
              value={activeMonth}
              onChange={(event) => handleSelectMonth(event.target.value)}
            />
            <button
              type="button"
              className="sb-btn sb-btn-sm"
              onClick={() => handleSelectMonth(shiftMonth(activeMonth, 1))}
            >
              下月
            </button>
            {activeMonth !== currentMonth ? (
              <button
                type="button"
                className="sb-btn sb-btn-sm"
                onClick={() => handleSelectMonth(currentMonth)}
              >
                回到本月
              </button>
            ) : null}
          </div>

          {confirmLoadSamples ? (
            <div className="sb-actions">
              <button
                type="button"
                className="sb-btn sb-btn-danger sb-btn-sm"
                onClick={handleLoadSamplesClick}
              >
                确认覆盖为示例
              </button>
              <button
                type="button"
                className="sb-btn sb-btn-sm"
                onClick={() => setConfirmLoadSamples(false)}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="sb-btn sb-btn-sm"
              disabled={state.status === 'corrupt'}
              onClick={handleLoadSamplesClick}
            >
              载入示例数据
            </button>
          )}

          {confirmResetAll ? (
            <div className="sb-actions">
              <button
                type="button"
                className="sb-btn sb-btn-danger sb-btn-sm"
                onClick={handleResetAllConfirmed}
              >
                确认清空全部
              </button>
              <button
                type="button"
                className="sb-btn sb-btn-sm"
                onClick={() => setConfirmResetAll(false)}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="sb-btn sb-btn-danger sb-btn-sm"
              onClick={() => {
                setConfirmResetAll(true);
                setConfirmLoadSamples(false);
              }}
            >
              清空重建
            </button>
          )}
        </div>
      </header>

      {state.status === 'corrupt' ? (
        <section
          className="sb-banner sb-banner-error"
          aria-label="损坏数据保护"
        >
          <strong>
            本地预算数据损坏（{state.corruptReason ?? '格式异常'}）
          </strong>
          <p className="sb-muted">
            为防止数据丢失，已原样保留原始内容并暂停普通写入。请先复制下方备份，再选择二次确认清空重建，或在底部导入有效
            JSON 备份。
          </p>
          <label className="sb-field">
            <span>原始损坏数据备份（只读）</span>
            <textarea
              className="sb-textarea"
              readOnly
              value={state.rawBackup ?? ''}
              aria-label="原始损坏数据备份"
            />
          </label>
          <div className="sb-actions">
            <button
              type="button"
              className="sb-btn sb-btn-sm"
              onClick={() => void handleCopyCorruptBackup()}
            >
              复制原始备份
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-sm"
              onClick={() => setImportPanelOpen(true)}
            >
              导入有效 JSON 恢复
            </button>
            {confirmResetAll ? (
              <>
                <button
                  type="button"
                  className="sb-btn sb-btn-danger sb-btn-sm"
                  onClick={handleResetAllConfirmed}
                >
                  确认清空并重建
                </button>
                <button
                  type="button"
                  className="sb-btn sb-btn-sm"
                  onClick={() => setConfirmResetAll(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                className="sb-btn sb-btn-danger sb-btn-sm"
                onClick={() => setConfirmResetAll(true)}
              >
                清空并重建预算簿
              </button>
            )}
          </div>
        </section>
      ) : null}

      {state.storageNotice ? (
        <div className="sb-banner sb-banner-warning">{state.storageNotice}</div>
      ) : null}

      {feedback ? (
        <output className={`sb-feedback sb-banner sb-banner-${feedback.tone}`}>
          {feedback.message}
        </output>
      ) : null}

      <section className="sb-section" aria-label="月度预算总览">
        <div className="sb-section-head">
          <h2>
            {formatMonthLabel(summary.month)} 预算总览（共 {summary.daysInMonth}{' '}
            天）
          </h2>
          <div className="sb-actions">
            <span className={`sb-badge sb-badge-${summary.overallStatus}`}>
              {getBudgetStatusLabel(summary.overallStatus)}
            </span>
            <button
              type="button"
              className="sb-btn sb-btn-sm"
              disabled={state.status === 'corrupt'}
              onClick={handleOpenBudgetEditor}
            >
              {budgetEditorOpen ? '收起预算设置' : '调整本月预算包'}
            </button>
          </div>
        </div>

        <div className="sb-kpi-grid">
          <div className="sb-kpi">
            <span className="sb-kpi-label">本月总预算</span>
            <span className="sb-kpi-value">
              {summary.totalBudgetCents > 0
                ? formatCents(summary.totalBudgetCents)
                : '未设置'}
            </span>
            <span className="sb-kpi-sub">
              分类合计 {formatCents(summary.allocatedCategoryBudgetCents)}
            </span>
          </div>
          <div className="sb-kpi">
            <span className="sb-kpi-label">本月已支出</span>
            <span className="sb-kpi-value">
              {formatCents(summary.totalSpentCents)}
            </span>
            <span className="sb-kpi-sub">共 {summary.expenseCount} 笔支出</span>
          </div>
          <div className="sb-kpi">
            <span className="sb-kpi-label">
              {summary.overspentCents > 0 ? '本月已超支' : '本月剩余预算'}
            </span>
            <span
              className={`sb-kpi-value ${
                summary.overspentCents > 0
                  ? 'sb-kpi-value-over'
                  : summary.totalBudgetCents > 0
                    ? 'sb-kpi-value-safe'
                    : ''
              }`}
            >
              {summary.totalBudgetCents > 0
                ? formatCents(
                    summary.overspentCents > 0
                      ? summary.overspentCents
                      : summary.remainingBudgetCents,
                  )
                : '未设预算'}
            </span>
            <span className="sb-kpi-sub">
              {summary.totalBudgetCents > 0
                ? `使用率 ${summary.utilizationPercent}%`
                : '请点击调整预算包'}
            </span>
          </div>
          <div className="sb-kpi">
            <span className="sb-kpi-label">日均安全可用</span>
            <span className="sb-kpi-value">
              {formatCents(summary.dailySafeSpendCents)}
            </span>
            <span className="sb-kpi-sub">
              {summary.monthPhase === 'past'
                ? '该月已结束'
                : `按剩余 ${summary.remainingDays} 天平均`}
            </span>
          </div>
          <div className="sb-kpi">
            <span className="sb-kpi-label">预计月末总支出</span>
            <span
              className={`sb-kpi-value ${
                summary.totalBudgetCents > 0 && summary.projectedDeltaCents < 0
                  ? 'sb-kpi-value-over'
                  : ''
              }`}
            >
              {formatCents(summary.projectedMonthEndCents)}
            </span>
            <span className="sb-kpi-sub">
              {summary.monthPhase === 'future'
                ? '未来月份尚未开始'
                : `日均支出 ${formatCents(summary.dailyAverageSpentCents)}（已过 ${summary.elapsedDays} 天）`}
            </span>
          </div>
        </div>

        <div className="sb-overall-progress">
          <div className="sb-progress-row">
            <span>
              月度执行进度：
              {summary.totalBudgetCents > 0
                ? `${summary.utilizationPercent}%`
                : '未设总预算'}
            </span>
            {summary.totalBudgetCents > 0 &&
            summary.unallocatedBudgetCents !== 0 ? (
              <span className="sb-muted">
                {summary.unallocatedBudgetCents > 0
                  ? `尚有 ${formatCents(summary.unallocatedBudgetCents)} 未分配至分类包`
                  : `分类预算合计超出总预算 ${formatCents(Math.abs(summary.unallocatedBudgetCents))}`}
              </span>
            ) : null}
          </div>
          <progress
            className={`sb-progress sb-progress-${summary.overallStatus}`}
            value={summary.progressPercent}
            max={100}
            aria-label="月度总预算执行进度"
          />
        </div>

        {summary.hasOverspendAlert ? (
          <div className="sb-banner sb-banner-error">
            <strong>超支提醒：</strong>
            <span>
              {summary.overallStatus === 'over'
                ? `本月总预算已超支 ${formatCents(summary.overspentCents)}`
                : ''}
              {summary.overallStatus === 'over' &&
              summary.overBudgetCategories.length > 0
                ? '；'
                : ''}
              {summary.overBudgetCategories.length > 0
                ? summary.overBudgetCategories
                    .map(
                      (cat) =>
                        `「${cat.category}」超支 ${formatCents(cat.overspentCents)}`,
                    )
                    .join('、')
                : ''}
            </span>
          </div>
        ) : null}

        {budgetEditorOpen ? (
          <form className="sb-editor-box" onSubmit={handleSaveBudget}>
            <div className="sb-section-head">
              <strong>
                编辑 {formatMonthLabel(activeMonth)}{' '}
                预算包（单位：元，精确到分）
              </strong>
              <div className="sb-actions">
                {hasPreviousMonthPlan ? (
                  <button
                    type="button"
                    className="sb-btn sb-btn-sm"
                    onClick={handleCopyPreviousMonthBudget}
                  >
                    复制上月预算（{previousMonth}）
                  </button>
                ) : null}
                <button
                  type="button"
                  className="sb-btn sb-btn-sm"
                  onClick={handleSumCategoriesToTotal}
                >
                  按分类合计设为总预算
                </button>
              </div>
            </div>

            <div className="sb-form-grid">
              <label className="sb-field">
                <span>本月总预算（元）</span>
                <input
                  type="text"
                  inputMode="decimal"
                  className="sb-input"
                  value={budgetDraft.totalYuan}
                  onChange={(event) =>
                    setBudgetDraft((prev) => ({
                      ...prev,
                      totalYuan: event.target.value,
                    }))
                  }
                  placeholder="例如 1800.00"
                />
              </label>

              {BUDGET_CATEGORIES.map((category) => (
                <label key={category} className="sb-field">
                  <span>{category}（元）</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    className="sb-input"
                    value={budgetDraft.categories[category]}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      setBudgetDraft((prev) => ({
                        ...prev,
                        categories: {
                          ...prev.categories,
                          [category]: nextValue,
                        },
                      }));
                    }}
                    placeholder="0.00"
                  />
                </label>
              ))}
            </div>

            <div className="sb-actions">
              <button type="submit" className="sb-btn sb-btn-primary">
                保存本月预算
              </button>
              <button
                type="button"
                className="sb-btn"
                onClick={() => setBudgetEditorOpen(false)}
              >
                取消
              </button>
            </div>
          </form>
        ) : null}

        <div className="sb-category-grid">
          {summary.categories.map((cat) => {
            const isSelected = categoryFilter === cat.category;
            return (
              <article
                key={cat.category}
                className={`sb-category-card ${isSelected ? 'sb-category-card-active' : ''}`}
              >
                <div className="sb-category-card-head">
                  <span className="sb-category-name">{cat.category}</span>
                  <span className={`sb-badge sb-badge-${cat.status}`}>
                    {getBudgetStatusLabel(cat.status)}
                  </span>
                </div>
                <div className="sb-category-amounts">
                  <span>已用 {formatCents(cat.spentCents)}</span>
                  <span>
                    {cat.budgetCents > 0
                      ? `预算 ${formatCents(cat.budgetCents)}`
                      : '未设分类预算'}
                  </span>
                </div>
                <progress
                  className={`sb-progress sb-progress-${cat.status}`}
                  value={cat.progressPercent}
                  max={100}
                  aria-label={`${cat.category}预算进度`}
                />
                <div className="sb-category-amounts">
                  <span>
                    {cat.budgetCents <= 0
                      ? `${cat.expenseCount} 笔支出`
                      : cat.overspentCents > 0
                        ? `超支 ${formatCents(cat.overspentCents)}（${cat.utilizationPercent}%）`
                        : `剩余 ${formatCents(cat.remainingCents)}（${cat.utilizationPercent}%）`}
                  </span>
                  <button
                    type="button"
                    className="sb-btn sb-btn-sm"
                    onClick={() =>
                      setCategoryFilter((prev) =>
                        prev === cat.category ? 'all' : cat.category,
                      )
                    }
                  >
                    {isSelected ? '显示全部' : '筛选'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="sb-section" aria-label="常用固定支出模板">
        <div className="sb-section-head">
          <div>
            <h2>常用固定支出模板</h2>
            <p className="sb-muted">
              例如月卡、云盘、资料打印。仅在您手动点击「记入本月」或「填入表单」后生效，不会自动扣账或静默入账。
            </p>
          </div>
          <button
            type="button"
            className="sb-btn sb-btn-sm"
            disabled={state.status === 'corrupt'}
            onClick={() => {
              setTemplateForm(createInitialTemplateForm());
              setTemplateEditorOpen((open) => !open);
            }}
          >
            {templateEditorOpen ? '收起模板表单' : '新增固定模板'}
          </button>
        </div>

        {templateEditorOpen ? (
          <form className="sb-editor-box" onSubmit={handleSubmitTemplate}>
            <div className="sb-form-grid">
              <label className="sb-field">
                <span>模板名称</span>
                <input
                  type="text"
                  className="sb-input"
                  value={templateForm.title}
                  onChange={(event) =>
                    setTemplateForm((prev) => ({
                      ...prev,
                      title: event.target.value,
                    }))
                  }
                  placeholder="例如：校园网月卡"
                  required
                />
              </label>
              <label className="sb-field">
                <span>分类</span>
                <select
                  className="sb-select"
                  value={templateForm.category}
                  onChange={(event) =>
                    setTemplateForm((prev) => ({
                      ...prev,
                      category: event.target.value as BudgetCategory,
                    }))
                  }
                >
                  {BUDGET_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </label>
              <label className="sb-field">
                <span>默认金额（元）</span>
                <input
                  type="text"
                  inputMode="decimal"
                  className="sb-input"
                  value={templateForm.amountYuan}
                  onChange={(event) =>
                    setTemplateForm((prev) => ({
                      ...prev,
                      amountYuan: event.target.value,
                    }))
                  }
                  placeholder="例如 39.00"
                  required
                />
              </label>
              <label className="sb-field">
                <span>默认入账日（1-31）</span>
                <input
                  type="number"
                  min={1}
                  max={31}
                  className="sb-input"
                  value={templateForm.dayOfMonth}
                  onChange={(event) =>
                    setTemplateForm((prev) => ({
                      ...prev,
                      dayOfMonth: event.target.value,
                    }))
                  }
                  required
                />
              </label>
              <label className="sb-field sb-field-wide">
                <span>备注（可选）</span>
                <input
                  type="text"
                  className="sb-input"
                  value={templateForm.note}
                  onChange={(event) =>
                    setTemplateForm((prev) => ({
                      ...prev,
                      note: event.target.value,
                    }))
                  }
                  placeholder="例如：月初核对后手动点记一笔"
                />
              </label>
            </div>
            <div className="sb-actions">
              <button type="submit" className="sb-btn sb-btn-primary">
                {templateForm.editingId ? '保存模板修改' : '保存固定模板'}
              </button>
              <button
                type="button"
                className="sb-btn"
                onClick={() => {
                  setTemplateForm(createInitialTemplateForm());
                  setTemplateEditorOpen(false);
                }}
              >
                取消
              </button>
            </div>
          </form>
        ) : null}

        {state.snapshot.templates.length === 0 ? (
          <p className="sb-muted">
            暂无固定支出模板。可点击右上角「新增固定模板」或顶部「载入示例数据」体验快捷入账。
          </p>
        ) : (
          <div className="sb-template-grid">
            {state.snapshot.templates.map((template) => {
              const appliedCount = countTemplateApplicationsInMonth(
                state.snapshot,
                template.id,
                activeMonth,
              );
              const isConfirming = confirmDeleteTemplateId === template.id;
              return (
                <article key={template.id} className="sb-template-card">
                  <div className="sb-template-head">
                    <div>
                      <div className="sb-template-title">{template.title}</div>
                      <span className="sb-muted">
                        {template.category} · 每月 {template.dayOfMonth} 日
                        {appliedCount > 0
                          ? ` · 本月已记 ${appliedCount} 次`
                          : ''}
                      </span>
                    </div>
                    <span className="sb-template-amount">
                      {formatCents(template.amountCents)}
                    </span>
                  </div>
                  {template.note ? (
                    <p className="sb-muted">{template.note}</p>
                  ) : null}
                  <div className="sb-actions">
                    <button
                      type="button"
                      className="sb-btn sb-btn-primary sb-btn-sm"
                      disabled={state.status === 'corrupt'}
                      onClick={() => handleApplyTemplateClick(template)}
                    >
                      记入本月
                    </button>
                    <button
                      type="button"
                      className="sb-btn sb-btn-sm"
                      disabled={state.status === 'corrupt'}
                      onClick={() => handlePrefillFromTemplate(template)}
                    >
                      填入表单
                    </button>
                    <button
                      type="button"
                      className="sb-btn sb-btn-sm"
                      disabled={state.status === 'corrupt'}
                      onClick={() => handleStartEditTemplate(template)}
                    >
                      编辑
                    </button>
                    {isConfirming ? (
                      <>
                        <button
                          type="button"
                          className="sb-btn sb-btn-danger sb-btn-sm"
                          onClick={() => handleDeleteTemplate(template.id)}
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          className="sb-btn sb-btn-sm"
                          onClick={() => setConfirmDeleteTemplateId(null)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="sb-btn sb-btn-danger sb-btn-sm"
                        disabled={state.status === 'corrupt'}
                        onClick={() => setConfirmDeleteTemplateId(template.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="sb-section" aria-label="记录与管理支出">
        <div className="sb-section-head">
          <h2>{expenseForm.editingId ? '编辑支出记录' : '记一笔支出'}</h2>
          <span className="sb-muted">
            总记录容量：{state.snapshot.expenses.length} / {MAX_EXPENSES} 笔
          </span>
        </div>

        <form className="sb-editor-box" onSubmit={handleSubmitExpense}>
          <div className="sb-form-grid">
            <label className="sb-field">
              <span>日期</span>
              <input
                type="date"
                className="sb-input"
                value={expenseForm.date}
                onChange={(event) =>
                  setExpenseForm((prev) => ({
                    ...prev,
                    date: event.target.value,
                  }))
                }
                required
              />
            </label>
            <label className="sb-field">
              <span>分类</span>
              <select
                className="sb-select"
                value={expenseForm.category}
                onChange={(event) =>
                  setExpenseForm((prev) => ({
                    ...prev,
                    category: event.target.value as BudgetCategory,
                  }))
                }
              >
                {BUDGET_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
            <label className="sb-field">
              <span>金额（元，精确到分）</span>
              <input
                type="text"
                inputMode="decimal"
                className="sb-input"
                value={expenseForm.amountYuan}
                onChange={(event) =>
                  setExpenseForm((prev) => ({
                    ...prev,
                    amountYuan: event.target.value,
                  }))
                }
                placeholder="例如 18.50"
                required
              />
            </label>
            <label className="sb-field">
              <span>项目名称</span>
              <input
                type="text"
                className="sb-input"
                value={expenseForm.title}
                onChange={(event) =>
                  setExpenseForm((prev) => ({
                    ...prev,
                    title: event.target.value,
                  }))
                }
                placeholder="例如：一食堂午餐、高数习题册"
                required
              />
            </label>
            <label className="sb-field sb-field-wide">
              <span>备注（可选）</span>
              <input
                type="text"
                className="sb-input"
                value={expenseForm.note}
                onChange={(event) =>
                  setExpenseForm((prev) => ({
                    ...prev,
                    note: event.target.value,
                  }))
                }
                placeholder="可填写购买渠道或分摊说明"
              />
            </label>
          </div>

          <div className="sb-actions">
            <button
              type="submit"
              className="sb-btn sb-btn-primary"
              disabled={state.status === 'corrupt'}
            >
              {expenseForm.editingId ? '保存修改' : '记录支出'}
            </button>
            {expenseForm.editingId ? (
              <button
                type="button"
                className="sb-btn"
                onClick={() =>
                  setExpenseForm(
                    createInitialExpenseForm(activeMonth, todayIso),
                  )
                }
              >
                取消编辑
              </button>
            ) : null}
          </div>
        </form>

        <div className="sb-section-head">
          <fieldset
            className="sb-chip-row sb-fieldset-plain"
            aria-label="按分类筛选支出"
          >
            <button
              type="button"
              className={`sb-chip ${categoryFilter === 'all' ? 'sb-chip-active' : ''}`}
              onClick={() => setCategoryFilter('all')}
            >
              全部
            </button>
            {BUDGET_CATEGORIES.map((category) => (
              <button
                key={category}
                type="button"
                className={`sb-chip ${categoryFilter === category ? 'sb-chip-active' : ''}`}
                onClick={() => setCategoryFilter(category)}
              >
                {category}
              </button>
            ))}
          </fieldset>
          <span className="sb-muted">
            当前筛选：{monthExpenses.length} 笔 · 合计{' '}
            {formatCents(filteredSubtotalCents)}
          </span>
        </div>

        {monthExpenses.length === 0 ? (
          <p className="sb-muted">
            {formatMonthLabel(activeMonth)}
            {categoryFilter === 'all'
              ? '暂无支出记录。'
              : `「${categoryFilter}」分类暂无支出记录。`}
          </p>
        ) : (
          <ul className="sb-expense-list">
            {monthExpenses.map((entry) => {
              const isConfirming = confirmDeleteExpenseId === entry.id;
              return (
                <li key={entry.id} className="sb-expense-row">
                  <div className="sb-expense-main">
                    <div className="sb-expense-title-line">
                      <span className="sb-badge sb-badge-category">
                        {entry.category}
                      </span>
                      <span className="sb-expense-title">{entry.title}</span>
                    </div>
                    <span className="sb-expense-meta">
                      {entry.date}
                      {entry.note ? ` · ${entry.note}` : ''}
                    </span>
                  </div>
                  <div className="sb-expense-right">
                    <span className="sb-expense-amount">
                      {formatCents(entry.amountCents)}
                    </span>
                    <button
                      type="button"
                      className="sb-btn sb-btn-sm"
                      disabled={state.status === 'corrupt'}
                      onClick={() => handleStartEditExpense(entry)}
                    >
                      编辑
                    </button>
                    {isConfirming ? (
                      <>
                        <button
                          type="button"
                          className="sb-btn sb-btn-danger sb-btn-sm"
                          onClick={() => handleDeleteExpense(entry.id)}
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          className="sb-btn sb-btn-sm"
                          onClick={() => setConfirmDeleteExpenseId(null)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="sb-btn sb-btn-danger sb-btn-sm"
                        disabled={state.status === 'corrupt'}
                        onClick={() => setConfirmDeleteExpenseId(entry.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="sb-section" aria-label="月度报告与 JSON 备份导入">
        <div className="sb-section-head">
          <h2>月度报告与 JSON 备份</h2>
          <div className="sb-actions">
            <button
              type="button"
              className="sb-btn sb-btn-primary sb-btn-sm"
              onClick={() => void handleCopyMarkdown()}
            >
              复制本月 Markdown 报告
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-sm"
              onClick={() => setMarkdownPreviewOpen((open) => !open)}
            >
              {markdownPreviewOpen ? '收起 Markdown' : '查看 Markdown'}
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-sm"
              onClick={() => void handleCopyExportJson()}
            >
              导出 JSON 备份
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-sm"
              onClick={() => {
                setImportPanelOpen((open) => !open);
                setPendingImport(null);
              }}
            >
              {importPanelOpen ? '收起导入面板' : '导入 JSON 备份'}
            </button>
          </div>
        </div>

        {markdownPreviewOpen ? (
          <label className="sb-field">
            <span>
              {activeMonth} 月度预算 Markdown 报告（只读，不含内部 ID）
            </span>
            <textarea
              className="sb-textarea"
              readOnly
              value={markdownReport}
              aria-label="月度预算 Markdown 报告"
            />
          </label>
        ) : null}

        {exportJsonOpen ? (
          <label className="sb-field">
            <span>版本化 JSON 备份（只读，整数分格式）</span>
            <textarea
              className="sb-textarea"
              readOnly
              value={exportedJson}
              aria-label="学习预算 JSON 备份"
            />
          </label>
        ) : null}

        {importPanelOpen ? (
          <div className="sb-editor-box">
            <label className="sb-field">
              <span>
                粘贴 JSON 备份内容（先校验预览，确认后再替换当前预算簿）
              </span>
              <textarea
                className="sb-textarea"
                value={importRawText}
                onChange={(event) => {
                  setImportRawText(event.target.value);
                  setPendingImport(null);
                }}
                placeholder='{"version": 1, "monthlyPlans": {}, "expenses": [], "templates": []}'
              />
            </label>
            <div className="sb-actions">
              <button
                type="button"
                className="sb-btn sb-btn-primary sb-btn-sm"
                onClick={handleValidateImportPreview}
              >
                校验并预览导入
              </button>
              <button
                type="button"
                className="sb-btn sb-btn-sm"
                onClick={() => {
                  setImportRawText('');
                  setPendingImport(null);
                  setImportPanelOpen(false);
                }}
              >
                取消
              </button>
            </div>

            {pendingImport ? (
              <div className="sb-import-preview">
                <strong>导入校验通过 · 替换预览</strong>
                <span>
                  月度预算包：{pendingImport.preview.monthCount} 个 · 支出记录：
                  {pendingImport.preview.expenseCount} 笔（累计{' '}
                  {formatCents(pendingImport.preview.totalExpenseCents)}）·
                  固定模板：
                  {pendingImport.preview.templateCount} 个
                </span>
                <span>
                  涉及月份：
                  {pendingImport.preview.months.length > 0
                    ? pendingImport.preview.months.join('、')
                    : '暂无'}
                </span>
                <div className="sb-actions">
                  <button
                    type="button"
                    className="sb-btn sb-btn-danger sb-btn-sm"
                    onClick={handleConfirmImport}
                  >
                    确认替换当前预算簿
                  </button>
                  <button
                    type="button"
                    className="sb-btn sb-btn-sm"
                    onClick={() => setPendingImport(null)}
                  >
                    取消预览
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </main>
  );
}

export default StudyBudgetPage;
