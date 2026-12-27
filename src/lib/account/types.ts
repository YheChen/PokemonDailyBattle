/**
 * Shapes exchanged between the account API (src/app/api) and the browser. Types only: safe to import anywhere.
 */
import type { BattleResult } from '@/lib/battle/types';
import type { PlayerStats } from '@/lib/storage/types';

/** Server status of an official Daily attempt. `rejected`: the replay refused it; `abandoned`: never submitted in time. */
export type AttemptStatus = 'in_progress' | 'won' | 'lost' | 'rejected' | 'abandoned';

export interface OfficialDaily {
  date: string;
  trainerId: string;
  /** Lead index in generated team order, fixed when the attempt started. */
  lead: number;
  status: AttemptStatus;
  forfeited: boolean;
  turns: number | null;
  pokemonLeft: number | null;
  /** The result as computed by the server replay (won / lost only). */
  result: BattleResult | null;
  rejectReason: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface DailyStanding {
  /** 1-based rank among today's finished official attempts (ties share a rank). */
  rank: number;
  players: number;
}

export interface AccountProfile {
  displayName: string;
  /** False until the first-sign-in dialog (trainer name + optional import) has been completed or skipped. */
  onboarded: boolean;
}

export interface AccountState {
  profile: AccountProfile;
  stats: PlayerStats;
  /** Official attempts of the last few UTC days, newest first. */
  dailies: OfficialDaily[];
  /** Rank on today's board once today's official attempt is verified. */
  standing: DailyStanding | null;
  /** The server's UTC date. */
  today: string;
}

export interface StartDailyResponse {
  attempt: OfficialDaily;
  /** False when the attempt already existed (started earlier, maybe on another device). */
  created: boolean;
}

export interface SubmitDailyResponse {
  attempt: OfficialDaily;
  stats: PlayerStats;
  standing: DailyStanding | null;
}

/** Error body of every account endpoint. */
export interface ApiError {
  error: string;
  code: string;
  attempt?: OfficialDaily;
}

/** Results the browser reports for the modes the server cannot verify (personal stats only). */
export type ClientEvent =
  | { id: string; type: 'battle'; result: BattleResult }
  | { id: string; type: 'bossRushBest'; defeated: number };

export interface ImportPayload {
  stats: PlayerStats;
}
