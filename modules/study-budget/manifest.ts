import type { StandaloneModule } from '../../shared/contracts/renderer-module';
import { readStudyBudgetSummary } from './store';

export const studyBudget: StandaloneModule = {
  id: 'study-budget',
  standalone: true,
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [
    {
      id: 'study-budget.page',
      title: '学习预算',
      load: async () => ({
        default: (await import('./StudyBudgetPage')).default,
      }),
    },
  ],
  navigation: [
    {
      id: 'study-budget.nav',
      target: 'study-budget.page',
      title: '预算',
      label: '学生月度生活费与学习支出预算簿',
    },
  ],
  dashboardCards: [
    {
      id: 'study-budget.card',
      title: '学习预算',
      load: async () => ({
        default: (await import('./StudyBudgetCard')).default,
      }),
    },
  ],
  context: {
    title: '引用学习预算摘要',
    readSummary: async () => readStudyBudgetSummary(),
  },
};
