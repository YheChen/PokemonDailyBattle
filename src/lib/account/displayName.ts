/**
 * Public trainer names shown on leaderboards. Shared by the server (authoritative) and the forms (early feedback).
 */
export const DISPLAY_NAME_MIN = 2;
export const DISPLAY_NAME_MAX = 24;

/** Letters, marks, digits, spaces and a little punctuation. */
const ALLOWED = /^[\p{L}\p{M}\p{N} ._'’!?&-]+$/u;

export type DisplayNameCheck = { ok: true; name: string } | { ok: false; error: string };

/** Trims, collapses whitespace and validates a trainer name. */
export function normalizeDisplayName(input: unknown): DisplayNameCheck {
  if (typeof input !== 'string') return { ok: false, error: 'Enter a trainer name.' };
  const name = input.normalize('NFC').replace(/\s+/g, ' ').trim();
  const length = [...name].length;
  if (length < DISPLAY_NAME_MIN) return { ok: false, error: `Use at least ${DISPLAY_NAME_MIN} characters.` };
  if (length > DISPLAY_NAME_MAX) return { ok: false, error: `Use at most ${DISPLAY_NAME_MAX} characters.` };
  if (!ALLOWED.test(name)) return { ok: false, error: "Use letters, numbers, spaces and . _ ' ! ? & - only." };
  return { ok: true, name };
}

/** The placeholder name a new account gets until the player picks one ("Trainer 4821"). */
export function defaultDisplayName(userId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `Trainer ${String(h % 10_000).padStart(4, '0')}`;
}
