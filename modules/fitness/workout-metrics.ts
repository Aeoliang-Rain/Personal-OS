import {
  exerciseKey,
  type WorkoutExercise,
  type WorkoutSession,
  type WorkoutSet,
} from './health';
import { isActualWorkout } from './workout-records';

export const E1RM_DISCLAIMER = '估测参考值，非实测极限';

export type VolumeSummary = {
  setCount: number;
  totalReps: number;
  tonnageKg: number;
  avgRpe: number | null;
};

export type ExercisePersonalBest = {
  maxWeight: number;
  maxSetVolume: number;
  bestE1rm: number | null;
  achievedDate: string;
};

export type PersonalBestComparison = {
  currentMaxWeight: number;
  currentMaxSetVolume: number;
  currentBestE1rm: number | null;
  isNewMaxWeight: boolean;
  isNewBestE1rm: boolean;
  isNewMaxSetVolume: boolean;
  hasAnyNewPr: boolean;
};

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

function isValidSet(set: WorkoutSet | null | undefined): set is WorkoutSet {
  return Boolean(
    set &&
      typeof set === 'object' &&
      Number.isFinite(set.reps) &&
      set.reps > 0 &&
      Number.isFinite(set.weight) &&
      set.weight >= 0,
  );
}

function isValidRpe(rpe: number | undefined): rpe is number {
  return rpe !== undefined && Number.isFinite(rpe) && rpe >= 1 && rpe <= 10;
}

export function exerciseVolume(
  sets: readonly WorkoutSet[] | null | undefined,
): VolumeSummary {
  if (!Array.isArray(sets) || sets.length === 0) {
    return { setCount: 0, totalReps: 0, tonnageKg: 0, avgRpe: null };
  }
  let setCount = 0;
  let totalReps = 0;
  let tonnage = 0;
  let rpeSum = 0;
  let rpeCount = 0;

  for (const set of sets) {
    if (!isValidSet(set)) continue;
    setCount += 1;
    totalReps += set.reps;
    tonnage += set.weight * set.reps;
    if (isValidRpe(set.rpe)) {
      rpeSum += set.rpe;
      rpeCount += 1;
    }
  }

  return {
    setCount,
    totalReps,
    tonnageKg: round2(tonnage),
    avgRpe: rpeCount > 0 ? round1(rpeSum / rpeCount) : null,
  };
}

export function sessionVolume(
  entries: readonly Pick<WorkoutExercise, 'sets'>[] | null | undefined,
): VolumeSummary {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { setCount: 0, totalReps: 0, tonnageKg: 0, avgRpe: null };
  }
  const allSets: WorkoutSet[] = [];
  for (const entry of entries) {
    if (entry && Array.isArray(entry.sets)) {
      allSets.push(...entry.sets);
    }
  }
  return exerciseVolume(allSets);
}

export function estimateOneRepMax(weight: number, reps: number): number | null {
  if (
    !Number.isFinite(weight) ||
    weight <= 0 ||
    !Number.isFinite(reps) ||
    !Number.isInteger(reps) ||
    reps < 1 ||
    reps > 12
  ) {
    return null;
  }
  if (reps === 1) return round1(weight);
  return round1(weight * (1 + reps / 30));
}

export function exercisePersonalBests(
  workouts: readonly WorkoutSession[] | null | undefined,
  excludeId?: string,
): Record<string, ExercisePersonalBest> {
  const bests: Record<string, ExercisePersonalBest> = {};
  if (!Array.isArray(workouts) || workouts.length === 0) return bests;

  const actuals = workouts
    .filter(
      (workout) =>
        Boolean(workout) &&
        isActualWorkout(workout) &&
        (excludeId === undefined || workout.id !== excludeId),
    )
    .sort(
      (a, b) =>
        (a.date || '').localeCompare(b.date || '') ||
        (a.startTime || '').localeCompare(b.startTime || ''),
    );

  for (const workout of actuals) {
    const entries = workout.exerciseEntries;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || typeof entry.name !== 'string') continue;
      const key = exerciseKey(entry.name);
      if (!key || !Array.isArray(entry.sets)) continue;
      for (const set of entry.sets) {
        if (!isValidSet(set)) continue;
        const weight = set.weight;
        const setVolume = round2(weight * set.reps);
        const e1rm = estimateOneRepMax(weight, set.reps);
        if (!Object.hasOwn(bests, key)) {
          bests[key] = {
            maxWeight: weight,
            maxSetVolume: setVolume,
            bestE1rm: e1rm,
            achievedDate: workout.date || '',
          };
          continue;
        }
        const current = bests[key];
        let improved = false;
        if (weight > current.maxWeight) {
          current.maxWeight = weight;
          improved = true;
        }
        if (setVolume > current.maxSetVolume) {
          current.maxSetVolume = setVolume;
          improved = true;
        }
        if (
          e1rm !== null &&
          (current.bestE1rm === null || e1rm > current.bestE1rm)
        ) {
          current.bestE1rm = e1rm;
          improved = true;
        }
        if (improved && workout.date) {
          current.achievedDate = workout.date;
        }
      }
    }
  }

  return bests;
}

export function compareWithPersonalBest(
  entry: Pick<WorkoutExercise, 'sets'> | null | undefined,
  pb: ExercisePersonalBest | null | undefined,
): PersonalBestComparison {
  let currentMaxWeight = 0;
  let currentMaxSetVolume = 0;
  let currentBestE1rm: number | null = null;

  if (entry && Array.isArray(entry.sets)) {
    for (const set of entry.sets) {
      if (!isValidSet(set)) continue;
      if (set.weight > currentMaxWeight) currentMaxWeight = set.weight;
      const setVolume = round2(set.weight * set.reps);
      if (setVolume > currentMaxSetVolume) currentMaxSetVolume = setVolume;
      const e1rm = estimateOneRepMax(set.weight, set.reps);
      if (
        e1rm !== null &&
        (currentBestE1rm === null || e1rm > currentBestE1rm)
      ) {
        currentBestE1rm = e1rm;
      }
    }
  }

  const isNewMaxWeight = Boolean(
    pb && currentMaxWeight > 0 && currentMaxWeight > pb.maxWeight,
  );
  const isNewMaxSetVolume = Boolean(
    pb && currentMaxSetVolume > 0 && currentMaxSetVolume > pb.maxSetVolume,
  );
  const isNewBestE1rm = Boolean(
    pb &&
      pb.bestE1rm !== null &&
      currentBestE1rm !== null &&
      currentBestE1rm > pb.bestE1rm,
  );

  return {
    currentMaxWeight,
    currentMaxSetVolume,
    currentBestE1rm,
    isNewMaxWeight,
    isNewBestE1rm,
    isNewMaxSetVolume,
    hasAnyNewPr: isNewMaxWeight || isNewBestE1rm || isNewMaxSetVolume,
  };
}
