import type { StandaloneModule } from '../../shared/contracts/renderer-module';
import { formatFlashcardsAiSummary } from './model';
import { flashcardsStore } from './store';

export const flashcards: StandaloneModule = {
  id: 'flashcards',
  standalone: true,
  contractVersion: 1,
  requires: [],
  optional: [],
  pages: [
    {
      id: 'flashcards.page',
      title: '课程闪卡',
      load: async () => ({ default: (await import('./FlashcardsPage')).FlashcardsPage }),
    },
  ],
  navigation: [
    {
      id: 'flashcards.nav',
      target: 'flashcards.page',
      title: '闪卡',
      label: '课程闪卡与间隔记忆本',
    },
  ],
  dashboardCards: [
    {
      id: 'flashcards.card',
      title: '课程闪卡',
      load: async () => ({ default: (await import('./FlashcardsCard')).FlashcardsCard }),
    },
  ],
  context: {
    title: '引用课程闪卡摘要',
    readSummary: async () => formatFlashcardsAiSummary(flashcardsStore.getSnapshot().state),
  },
};
