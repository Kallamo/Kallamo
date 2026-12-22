export type SplashScene = 'christmas' | 'new-year' | null;

export const NEW_YEAR_LETTER = '2027';

// Months are zero-based and every date is the computer's own calendar day, so nothing waits on a time zone.
const NEW_YEAR = new Date(2027, 0, 1);
const NEW_YEAR_SPLASH_ENDS = new Date(2027, 0, 8);
const LETTER_ENDS = new Date(2027, 1, 1);

export function splashScene(now: Date = new Date()): SplashScene {
  if (now < NEW_YEAR) return 'christmas';
  return now < NEW_YEAR_SPLASH_ENDS ? 'new-year' : null;
}

export function treeIsUp(now: Date = new Date()): boolean {
  return now < NEW_YEAR;
}

export function newYearLetterInSeason(now: Date = new Date()): boolean {
  return now >= NEW_YEAR && now < LETTER_ENDS;
}
