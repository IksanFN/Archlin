import { addDays, REVIEW_LADDER_DAYS, REVIEW_MAX_STEP } from '../../contracts';
import type { ReviewGrade } from '../../contracts';

export function nextStep(step: number, grade: ReviewGrade): number {
  switch (grade) {
    case 'remember':
      return Math.min(step + 1, REVIEW_MAX_STEP);
    case 'fuzzy':
      return step;
    case 'forgot':
      return 0;
  }
}

export function reviewDueOn(today: string, step: number): string {
  const days = REVIEW_LADDER_DAYS[step];
  if (days === undefined) throw new RangeError(`The review ladder has no step ${step}.`);
  return addDays(today, days);
}
