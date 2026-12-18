-- Game data for signed-in players: public profile, personal stats, battle history and official Daily attempts.

-- Public identity on leaderboards. Never the OAuth name or email: players pick a trainer name.
CREATE TABLE player_profile (
  user_id      text PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 2 AND 24),
  -- false until the first-sign-in dialog (trainer name + optional import of local stats) is completed or skipped
  onboarded    boolean NOT NULL DEFAULT false,
  imported_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Running totals (Daily streaks are not stored: they are computed from daily_attempt).
CREATE TABLE player_stats (
  user_id           text PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
  total_battles     integer NOT NULL DEFAULT 0 CHECK (total_battles >= 0),
  wins              integer NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses            integer NOT NULL DEFAULT 0 CHECK (losses >= 0),
  trainers_defeated jsonb   NOT NULL DEFAULT '{}'::jsonb,
  best_boss_rush    integer NOT NULL DEFAULT 0 CHECK (best_boss_rush >= 0),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- One official Daily attempt per account per UTC date: the primary key is the one-attempt rule.
-- The row is created when the battle starts; the verified submission finalizes it exactly once.
CREATE TABLE daily_attempt (
  user_id       text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  date          date NOT NULL,
  trainer_id    text NOT NULL,
  lead          smallint NOT NULL CHECK (lead BETWEEN 0 AND 5),
  status        text NOT NULL DEFAULT 'in_progress'
                CHECK (status IN ('in_progress', 'won', 'lost', 'rejected', 'abandoned')),
  forfeited     boolean NOT NULL DEFAULT false,
  turns         integer CHECK (turns >= 0),
  pokemon_left  smallint CHECK (pokemon_left BETWEEN 0 AND 6),
  opponent_left smallint CHECK (opponent_left BETWEEN 0 AND 6),
  -- the player's p1 choices as submitted (verified or rejected), for audit and replay
  choices       jsonb,
  -- BattleResult computed by the server replay
  result        jsonb,
  reject_reason text,
  submissions   smallint NOT NULL DEFAULT 0,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  PRIMARY KEY (user_id, date),
  CHECK ((status = 'in_progress') = (finished_at IS NULL)),
  CHECK (status NOT IN ('won', 'lost') OR (turns IS NOT NULL AND pokemon_left IS NOT NULL AND result IS NOT NULL))
);

CREATE INDEX daily_attempt_board_idx ON daily_attempt (date, status);
CREATE INDEX daily_attempt_open_idx ON daily_attempt (date) WHERE status = 'in_progress';

-- Finished battles shown on the stats page: verified Dailies, results reported by the client for the
-- other modes (personal stats only, never on a leaderboard) and history imported on first sign-in.
CREATE TABLE battle_history (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  -- idempotency key: the client's event id, 'daily:<date>' for verified Dailies, 'import:<n>' for imports
  event_id    text NOT NULL,
  source      text NOT NULL CHECK (source IN ('client', 'verified', 'import')),
  mode        text NOT NULL,
  won         boolean NOT NULL,
  result      jsonb NOT NULL,
  finished_at timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, event_id)
);

CREATE INDEX battle_history_user_idx ON battle_history (user_id, finished_at DESC, id DESC);
