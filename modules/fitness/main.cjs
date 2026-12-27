const MAX_WORKOUT_MINUTES = 360;
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const validTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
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
function assertFitnessWrite(patch, previous) {
  if (patch.health && (patch.health.version !== 1 || !Array.isArray(patch.health.advice))) throw new Error('训练健康文档无效');
  if (!patch.workouts) return;
  const old = new Map((previous.workouts ?? []).map(workout => [workout.id, JSON.stringify(workout)]));
  const ids = new Set();
  for (const workout of patch.workouts) {
    if (!workout || typeof workout.id !== 'string' || !workout.id || ids.has(workout.id)) throw new Error('训练编号无效');
    ids.add(workout.id);
    if (old.get(workout.id) === JSON.stringify(workout)) continue;
    if (typeof workout.title !== 'string' || !workout.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(workout.date) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(workout.startTime) || !Number.isInteger(workout.duration) || workout.duration < 1 || workout.duration > 360) throw new Error('训练日期、时间或时长无效');
    if (workout.recordKind === 'actual' && (!['completed', 'partial'].includes(workout.status) ||
        !Number.isFinite(workout.actualDuration) || workout.actualDuration <= 0)) throw new Error('请核对训练实绩');
  }
}
module.exports = { reconcileScheduledTraining, assertFitnessWrite };
