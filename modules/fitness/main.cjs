const MAX_WORKOUT_MINUTES = 360;
function validDate(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}
function validTime(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}
const shiftDate = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

function reconciledDuration(event, fallback) {
  let elapsedMs = NaN;
  if (typeof event.startAt === 'string' && typeof event.endAt === 'string') {
    const start = Date.parse(event.startAt);
    const end = Date.parse(event.endAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) elapsedMs = end - start;
  }
  if (!Number.isFinite(elapsedMs) && validDate(event.date) && validTime(event.startTime) && validTime(event.endTime)) {
    const rollover = event.endTime === '00:00' && event.startTime !== '00:00' && (!event.endDate || event.endDate === event.date);
    const endDate = rollover ? shiftDate(event.date, 1) : (event.endDate || event.date);
    if (validDate(endDate)) {
      const start = Date.parse(`${event.date}T${event.startTime}:00+08:00`);
      const end = Date.parse(`${endDate}T${event.endTime}:00+08:00`);
      if (Number.isFinite(start) && Number.isFinite(end)) elapsedMs = end - start;
    }
  }
  const minutes = Math.round(elapsedMs / 60000);
  if (!Number.isFinite(minutes) || minutes <= 0) return fallback;
  return Math.min(MAX_WORKOUT_MINUTES, Math.max(1, minutes));
}

function reconciledTitle(rawTitle, fallback) {
  const stripped = typeof rawTitle === 'string'
    ? rawTitle.trim().replace(/^健身\s*·\s*/, '').trim().slice(0, 200).trim()
    : '';
  return stripped || fallback;
}

// Called only inside the Calendar transaction for the events that actually changed.
function reconcileScheduledTraining(workouts, changes) {
  return workouts.map(workout => {
    if (!changes.has(workout.scheduleEventId)) return workout;
    const event = changes.get(workout.scheduleEventId);
    if (!event) {
      const next = { ...workout };
      delete next.scheduleEventId;
      if (next.plannedSession) {
        next.plannedSession = { ...next.plannedSession };
        delete next.plannedSession.scheduleEventId;
      }
      return next;
    }
    const status = workout.status || (workout.completed ? 'completed' : 'planned');
    if (workout.recordKind === 'actual' || status === 'completed' || status === 'partial') return workout;
    return {
      ...workout,
      date: validDate(event.date) ? event.date : workout.date,
      startTime: validTime(event.startTime) ? event.startTime : workout.startTime,
      duration: reconciledDuration(event, workout.duration),
      title: reconciledTitle(event.title, workout.title),
    };
  });
}
function validWorkoutBase(workout) {
  return Boolean(
    workout &&
    typeof workout === 'object' &&
    !Array.isArray(workout) &&
    typeof workout.title === 'string' &&
    workout.title.trim() &&
    validDate(workout.date) &&
    validTime(workout.startTime) &&
    Number.isInteger(workout.duration) &&
    workout.duration >= 1 &&
    workout.duration <= 360,
  );
}
function assertFitnessWrite(patch, previous) {
  if (patch.health !== undefined) {
    if (!patch.health || typeof patch.health !== 'object' || Array.isArray(patch.health) || patch.health.version !== 1 || !Array.isArray(patch.health.advice)) {
      throw new Error('训练健康文档无效');
    }
    const oldAdvice = new Set((previous?.health?.advice ?? []).map(item => JSON.stringify(item)));
    if (patch.health.advice.some(item => !oldAdvice.has(JSON.stringify(item)) && (!item || typeof item !== 'object' || !validDate(item.date)))) {
      throw new Error('训练健康文档无效');
    }
    if (patch.health.recovery !== undefined) {
      if (!Array.isArray(patch.health.recovery)) throw new Error('训练健康文档无效');
      const oldRecovery = new Set((previous?.health?.recovery ?? []).map(item => JSON.stringify(item)));
      if (patch.health.recovery.some(item => !oldRecovery.has(JSON.stringify(item)) && (!item || typeof item !== 'object' || !validDate(item.date)))) {
        throw new Error('训练健康文档无效');
      }
    }
  }
  if (patch.workouts === undefined) return;
  if (!Array.isArray(patch.workouts)) throw new Error('训练编号无效');
  const old = new Map((previous?.workouts ?? []).map(workout => [workout.id, JSON.stringify(workout)]));
  const ids = new Set();
  for (const workout of patch.workouts) {
    if (!workout || typeof workout !== 'object' || Array.isArray(workout) || typeof workout.id !== 'string' || !workout.id || ids.has(workout.id)) throw new Error('训练编号无效');
    ids.add(workout.id);
    if (old.get(workout.id) === JSON.stringify(workout)) continue;
    if (!validWorkoutBase(workout)) throw new Error('训练日期、时间或时长无效');
    if (workout.fullPlan !== undefined &&
        (!workout.fullPlan || typeof workout.fullPlan !== 'object' || Array.isArray(workout.fullPlan) ||
          !Number.isInteger(workout.fullPlan.duration) || workout.fullPlan.duration < 1 || workout.fullPlan.duration > 360)) {
      throw new Error('训练日期、时间或时长无效');
    }
    if (workout.plannedSession !== undefined) {
      if (!validWorkoutBase(workout.plannedSession) || workout.plannedSession.plannedSession !== undefined) {
        throw new Error('训练日期、时间或时长无效');
      }
      if (workout.plannedSession.actualDuration !== undefined &&
          (!Number.isFinite(workout.plannedSession.actualDuration) || workout.plannedSession.actualDuration < 0 || workout.plannedSession.actualDuration > 360)) {
        throw new Error('请核对训练实绩');
      }
    }
    if (workout.actualDuration !== undefined &&
        (!Number.isFinite(workout.actualDuration) || workout.actualDuration < 0 || workout.actualDuration > 360)) {
      throw new Error('请核对训练实绩');
    }
    if (workout.recordKind !== undefined && workout.recordKind !== 'actual') throw new Error('请核对训练实绩');
    if (workout.recordKind === 'actual' && (!['completed', 'partial'].includes(workout.status) ||
        !Number.isFinite(workout.actualDuration) || workout.actualDuration <= 0 || workout.actualDuration > 360)) throw new Error('请核对训练实绩');
  }
}
module.exports = { reconcileScheduledTraining, assertFitnessWrite };
