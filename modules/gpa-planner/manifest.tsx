import type { StandaloneModule } from '../../shared/contracts/renderer-module';
import { readGpaAiSummary } from './storage';

export const gpaPlanner: StandaloneModule = {
  id: 'gpa-planner',
  standalone: true,
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [{
    id: 'gpa-planner.page',
    title: '学分绩点',
    load: async () => ({ default: (await import('./GpaPlannerPage')).GpaPlannerPage }),
  }],
  navigation: [{
    id: 'gpa-planner.nav',
    title: '绩点',
    label: '学分绩点规划',
    target: 'gpa-planner.page',
  }],
  dashboardCards: [{
    id: 'gpa-planner.card',
    title: '学分绩点',
    load: async () => ({ default: (await import('./GpaDashboardCard')).GpaDashboardCard }),
  }],
  context: {
    title: '引用学分绩点摘要',
    readSummary: async () => readGpaAiSummary(),
  },
};
