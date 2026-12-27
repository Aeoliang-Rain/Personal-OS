export type { CalendarEvent, CalendarReader, CalendarSnapshot, CalendarTone, Course, CourseReview, DateRange, EventDraft } from './contracts';
export { getCourseCatalog, queryCalendar, selectCoursesForWeek } from './read';
export { prepareEvent, updateEventDraftStartDate } from './events';
export { mergeQuickEvent } from './merge-quick-event';
export { parseQuickEvent } from './quick-parse';
export { checkConflicts, queryAvailability, findFreeSlots } from './availability';
export {
  analyzeWeekWorkload,
  isRestCalendarEvent,
  DEFAULT_DAY_END,
  DEFAULT_DAY_START,
  DEFAULT_DEEP_WORK_MINUTES,
  MAX_DEEP_WORK_MINUTES,
  MIN_DEEP_WORK_MINUTES,
  OVERLOAD_CONTINUOUS_MINUTES,
  OVERLOAD_DAILY_MINUTES,
  CONTINUOUS_BREAK_THRESHOLD_MINUTES,
  type ContinuousStretch,
  type DailyWorkloadSummary,
  type DeepWorkSlot,
  type OverloadReason,
  type WeekWorkloadAnnotation,
  type WeekWorkloadEvent,
  type WeekWorkloadInput,
  type WeekWorkloadOptions,
  type WeekWorkloadReport,
  type WorkloadConflict,
} from './week-analytics';
export * from './format';
export { courseReviewDraft, replaceCourseReview } from './review-draft';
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
