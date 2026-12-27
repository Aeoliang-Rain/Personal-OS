import type { StandaloneModule } from '../../shared/contracts/renderer-module';
import { formatReadingLogAiSummary } from './model';
import { readingLogStore } from './store';

export const readingLog: StandaloneModule = {
  id: 'reading-log',
  standalone: true,
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [
    {
      id: 'reading-log.page',
      title: '阅读进度',
      load: async () => ({ default: (await import('./ReadingLogPage')).ReadingLogPage }),
    },
  ],
  navigation: [
    {
      id: 'reading-log.nav',
      target: 'reading-log.page',
      title: '阅读',
      label: '学术文献与阅读进度',
    },
  ],
  dashboardCards: [
    {
      id: 'reading-log.card',
      title: '阅读进度',
      load: async () => ({ default: (await import('./ReadingLogCard')).ReadingLogCard }),
    },
  ],
  context: {
    title: '引用阅读进度摘要',
    readSummary: async () => formatReadingLogAiSummary(readingLogStore.getSnapshot()),
  },
};
