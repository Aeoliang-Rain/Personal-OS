import type { StandaloneModule } from '../../shared/contracts/renderer-module';
import { formatCourseGradesAiSummary } from './calculator';
import { courseGradesStore } from './store';

export const courseGrades: StandaloneModule = {
  id: 'course-grades',
  standalone: true,
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [
    {
      id: 'course-grades.page',
      title: '课程保分',
      load: async () => ({ default: (await import('./CourseGradesPage')).CourseGradesPage }),
    },
  ],
  navigation: [
    {
      id: 'course-grades.nav',
      target: 'course-grades.page',
      title: '保分',
      label: '课程平时分与期末保分计算器',
    },
  ],
  dashboardCards: [
    {
      id: 'course-grades.card',
      title: '课程保分',
      load: async () => ({ default: (await import('./CourseGradesCard')).CourseGradesCard }),
    },
  ],
  context: {
    title: '引用课程保分摘要',
    readSummary: async () => formatCourseGradesAiSummary(courseGradesStore.getSnapshot().courses),
  },
};
