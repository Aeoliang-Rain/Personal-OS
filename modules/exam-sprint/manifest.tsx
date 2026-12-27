import type { StandaloneModule } from '../../shared/contracts/renderer-module';
import { formatExamSprintSummary, getBeijingTodayIso } from './scheduler';
import { examSprintStore } from './storage';

export const examSprint: StandaloneModule = {
  id: 'exam-sprint',
  standalone: true,
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [
    {
      id: 'exam-sprint.page',
      title: '考前冲刺',
      load: async () => import('./ExamSprintPage'),
    },
  ],
  navigation: [
    {
      id: 'exam-sprint.nav',
      title: '冲刺',
      label: '考前冲刺',
      target: 'exam-sprint.page',
    },
  ],
  dashboardCards: [
    {
      id: 'exam-sprint.card',
      title: '考前冲刺',
      load: async () => import('./ExamSprintCard'),
    },
  ],
  context: {
    title: '引用考前复习摘要',
    readSummary: async () => {
      const snapshot = examSprintStore.getSnapshot();
      if (snapshot.status === 'corrupt') {
        return '【考前复习摘要】本地考前冲刺数据格式损坏，原始存储已保留未覆盖，请先在「考前冲刺」页面处理后再引用。';
      }
      return formatExamSprintSummary(snapshot.exams, getBeijingTodayIso());
    },
  },
};
