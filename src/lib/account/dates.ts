import { utcDateKey } from '@/lib/util/seed';

/** UTC date-key arithmetic shared by the browser and the server. */
export function addDaysKey(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** An attempt started on date D can be submitted until this many hours into D + 1 (a battle across midnight). */
export const SUBMIT_GRACE_HOURS = 2;
/** The oldest date whose in-progress attempt may still be submitted at `now`. */
export function oldestOpenDate(now: Date): string {
  const today = utcDateKey(now);
  return now.getUTCHours() < SUBMIT_GRACE_HOURS ? addDaysKey(today, -1) : today;
}
