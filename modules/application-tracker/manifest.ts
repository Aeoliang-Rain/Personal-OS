import type { StandaloneModule } from '../../shared/contracts/renderer-module';
import { formatApplicationTrackerAiSummary } from './model';
import { applicationTrackerStore } from './store';

export const applicationTracker: StandaloneModule = {
  id: 'application-tracker',
  standalone: true,
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [
    {
      id: 'application-tracker.page',
      title: '申请投递追踪',
      load: () => import('./ApplicationTrackerPage'),
    },
  ],
  navigation: [
    {
      id: 'application-tracker.nav',
      title: '申请追踪',
      label: '申请投递追踪',
      target: 'application-tracker.page',
    },
  ],
  dashboardCards: [
    {
      id: 'application-tracker.card',
      title: '申请投递追踪',
      load: () => import('./ApplicationTrackerCard'),
    },
  ],
  context: {
    title: '引用申请投递摘要',
    readSummary: async () =>
      formatApplicationTrackerAiSummary(applicationTrackerStore.getSnapshot().items),
  },
};
