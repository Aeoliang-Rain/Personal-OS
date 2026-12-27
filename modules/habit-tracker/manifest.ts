import type { StandaloneModule } from '../../shared/contracts/renderer-module';
import { readHabitTrackerSummary } from './store';

export const habitTracker: StandaloneModule = {
  id: 'habit-tracker',
  standalone: true,
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [
    {
      id: 'habit-tracker.page',
      title: '每日习惯',
      load: async () => ({ default: (await import('./HabitTrackerPage')).default }),
    },
  ],
  navigation: [
    {
      id: 'habit-tracker.nav',
      target: 'habit-tracker.page',
      title: '习惯',
      label: '每日习惯与连续打卡',
    },
  ],
  dashboardCards: [
    {
      id: 'habit-tracker.card',
      title: '每日习惯',
      load: async () => ({ default: (await import('./HabitTrackerCard')).default }),
    },
  ],
  context: {
    title: '引用习惯打卡摘要',
    readSummary: async () => readHabitTrackerSummary(),
  },
};
