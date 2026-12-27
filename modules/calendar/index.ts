export type { CalendarEvent, CalendarReader, CalendarSnapshot, CalendarTone, Course, CourseReview, DateRange, EventDraft } from './contracts';
export { getCourseCatalog, queryCalendar, selectCoursesForWeek } from './read';
export { prepareEvent } from './events';
export { parseQuickEvent } from './quick-parse';
export { checkConflicts, queryAvailability, findFreeSlots } from './availability';
export * from './format';
export * from './schedule-safety';
export * from './china-holidays';
export {
  DEFAULT_SEMESTER_WEEKS,
  MAKEUP_WORKDAY_WINDOW_DAYS,
  MAX_SEMESTER_WEEKS,
  analyzeUpcomingHolidays,
  formatSemesterHolidayMarkdown,
  inferSemesterStart,
  inferSemesterTotalWeeks,
  summarizeSemesterProgress,
  type HolidayAffectedCourse,
  type HolidayAnnotationInput,
  type HolidayMakeupWorkday,
  type SemesterPhase,
  type SemesterProgressSummary,
  type UpcomingHolidayImpact,
} from './semester-holidays';
export type * from './import/types';
export type { CourseMetadataPreview, CourseMetadataResult, CourseMetadataRules } from './course-metadata.mjs';

export type { ScheduleBlock } from './schedule-block';
