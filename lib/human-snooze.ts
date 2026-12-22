/**
 * Snooze on a Needs You item: the person is blocked and cannot act on it until
 * a time. The contract with agentwatch (its gateway renders the same comment
 * bytes to bind its record of the act):
 *
 *  - The request: `{"action":"snooze","until":"<UTC>","note":"<note>"}` or
 *    `{"action":"unsnooze"}`, no other key. `until` is YYYY-MM-DDTHH:MM:SSZ, 10
 *    minutes to 90 days after the server's now; `note` holds 0 to 500
 *    characters (code points), as the page sends it: trimmed.
 *  - The canonical comments (renderSnooze, renderUnsnooze): a visible line, then
 *    a `board-snooze` or `board-unsnooze` fence of compact JSON (JSON.stringify,
 *    the same bytes as Python's json.dumps(ensure_ascii=False, separators=(",", ":"))).
 *  - The board write (lib/human-snooze-act.ts): the comment, then
 *    `bd defer ID --until UNTIL`; Bring back now: the comment, then `bd undefer ID`.
 *
 * No server dependencies: the page and the route both use it.
 */
import type { Bead, Comment } from "./schema";
import { shownZone, toDate, zoneOffsetSeconds, zonedParts, type ViewerZone } from "./viewer-zone";

/** The most characters (code points) of a snooze's note. */
export const SNOOZE_NOTE_MAX = 500;
/** The nearest and the farthest return time, after the server's now. */
export const SNOOZE_MIN_MS = 10 * 60 * 1000;
export const SNOOZE_MAX_MS = 90 * 24 * 60 * 60 * 1000;

export type SnoozeBody = { action: "snooze"; until: string; note: string } | { action: "unsnooze" };

/** The page's choices besides "A date and time…". */
export const SNOOZE_PRESETS = [
  { id: "4h", label: "4 hours", ms: 4 * 60 * 60 * 1000 },
  { id: "1d", label: "1 day", ms: 24 * 60 * 60 * 1000 },
  { id: "3d", label: "3 days", ms: 3 * 24 * 60 * 60 * 1000 },
  { id: "1w", label: "1 week", ms: 7 * 24 * 60 * 60 * 1000 },
] as const;

const UTC_SECOND_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
/**
 * The space that "trimmed" means: exactly the characters of Python's
 * str.isspace(), as agentwatch checks `note == note.strip()`. JavaScript's
 * trim() differs (it takes U+FEFF, and leaves U+001C-U+001F and U+0085), so a
 * note that one side takes and the other refuses would write a comment that
 * agentwatch's record cannot bind.
 */
const SPACE = "[\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const LEADING_SPACE_RE = new RegExp(`^${SPACE}+`);
const TRAILING_SPACE_RE = new RegExp(`${SPACE}+$`);

/** A note without its space at the start and the end, as Python's strip() takes it (the page sends this). */
export function trimSnoozeNote(value: string): string {
  return value.replace(LEADING_SPACE_RE, "").replace(TRAILING_SPACE_RE, "");
}

/** A moment as the contract writes it: UTC, whole seconds, a literal Z. */
export function toUtcSecond(date: Date): string {
  return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString().replace(/\.000Z$/, "Z");
}

/** YYYY-MM-DDTHH:MM:SSZ, and a real moment (no February 30, no hour 24). */
export function isUtcSecond(value: unknown): value is string {
  if (typeof value !== "string" || !UTC_SECOND_RE.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && toUtcSecond(new Date(time)) === value;
}

/**
 * A snooze's note: 0 to SNOOZE_NOTE_MAX code points, as the page sends it
 * (trimmed: no space at its start or end, as trimSnoozeNote takes it), and
 * well-formed text (a lone surrogate has no UTF-8 bytes, so the two sides could
 * not render the same comment). The same rule as agentwatch's snooze_note_ok.
 */
export function validSnoozeNote(value: unknown): value is string {
  return typeof value === "string" && value === trimSnoozeNote(value) && Array.from(value).length <= SNOOZE_NOTE_MAX
    && !LONE_SURROGATE_RE.test(value);
}

/** The canonical comment of a snooze (the contract's section 2, byte for byte). */
export function renderSnooze(until: string, note: string): string {
  if (!isUtcSecond(until) || !validSnoozeNote(note)) throw new Error("Invalid snooze");
  const line = note === ""
    ? `The person is blocked and cannot do this until ${until}.`
    : `The person is blocked and cannot do this until ${until}: ${note}`;
  return `${line}\n\n\`\`\`board-snooze\n${JSON.stringify({ version: 1, until, note })}\n\`\`\``;
}

/** The canonical comment of Bring back now. */
export function renderUnsnooze(): string {
  return `The person brought this back.\n\n\`\`\`board-unsnooze\n${JSON.stringify({ version: 1 })}\n\`\`\``;
}

/** The time and the note of a canonical snooze comment, else null. */
export function parseSnooze(text: string): { until: string; note: string } | null {
  const match = /\n\n```board-snooze\n([^\n]+)\n```$/.exec(text);
  if (!match) return null;
  try {
    const data = JSON.parse(match[1]) as Record<string, unknown>;
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const keys = Object.keys(data).sort().join(",");
    if (keys !== "note,until,version" || data.version !== 1 || !isUtcSecond(data.until) || !validSnoozeNote(data.note)) return null;
    return renderSnooze(data.until, data.note) === text ? { until: data.until, note: data.note } : null;
  } catch {
    return null;
  }
}

/** A body for the snooze route (its action is snooze or unsnooze); other actions go to the answer route. */
export function isSnoozeAction(raw: unknown): boolean {
  return !!raw && typeof raw === "object" && !Array.isArray(raw)
    && ((raw as { action?: unknown }).action === "snooze" || (raw as { action?: unknown }).action === "unsnooze");
}

export type SnoozeCheck =
  | { ok: true; body: SnoozeBody }
  | { ok: false; status: 400; error: string; code: string };

const refuse = (error: string, code: string): SnoozeCheck => ({ ok: false, status: 400, error, code });

/** The route's check of the body (the contract's section 1), with the server's now in ms. */
export function checkSnoozeBody(raw: unknown, now: number): SnoozeCheck {
  if (!isSnoozeAction(raw)) return refuse("The action must be snooze or unsnooze.", "invalid_snooze");
  const body = raw as Record<string, unknown>;
  const keys = Object.keys(body).sort().join(",");
  if (body.action === "unsnooze") {
    if (keys !== "action") return refuse("Bring back now sends only its action.", "invalid_snooze");
    return { ok: true, body: { action: "unsnooze" } };
  }
  if (keys !== "action,note,until") return refuse("A snooze sends exactly action, until and note.", "invalid_snooze");
  if (!isUtcSecond(body.until)) return refuse("The return time must be UTC, as YYYY-MM-DDTHH:MM:SSZ.", "invalid_until");
  const ahead = Date.parse(body.until) - now;
  if (ahead < SNOOZE_MIN_MS || ahead > SNOOZE_MAX_MS) {
    return refuse("The return time must be 10 minutes to 90 days from now.", "until_out_of_range");
  }
  if (!validSnoozeNote(body.note)) {
    return refuse(`The note holds at most ${SNOOZE_NOTE_MAX} characters, with no space at its start or end.`, "invalid_note");
  }
  return { ok: true, body: { action: "snooze", until: body.until, note: body.note } };
}

/** In Needs You, so it can be snoozed: the `human` label, not closed, not deferred. */
export function snoozable(item: Bead | null): item is Bead {
  return !!item && item.labels.includes("human") && item.status !== "closed" && item.status !== "deferred";
}

/** Deferred with the `human` label, so Bring back now can act on it. */
export function deferredHuman(item: Bead | null): item is Bead {
  return !!item && item.labels.includes("human") && item.status === "deferred";
}

/**
 * A snoozed item, for the Snoozed list: deferred with the `human` label and a
 * defer-until time. An item deferred with no time is no snooze.
 */
export function isSnoozed(item: Bead): boolean {
  return deferredHuman(item) && toDate(item.defer_until) !== null;
}

/**
 * The note of the item's snooze: the latest canonical snooze comment by the
 * person (`actor`) whose time is the item's defer-until (compared as moments).
 * "" when it has none, or while the board's person is not known yet. bd's
 * comment author is its actor, so this shows what was written as the person;
 * agentwatch's record, not this text, binds the act.
 */
export function snoozeNote(item: Bead, actor: string | undefined): string {
  if (!actor) return "";
  const until = toDate(item.defer_until);
  const comments: Comment[] = item.comments ?? [];
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i];
    if (c.author !== actor) continue;
    const parsed = parseSnooze(c.text);
    if (parsed) return until !== null && Date.parse(parsed.until) === until.getTime() ? parsed.note : "";
  }
  return "";
}

/** The return time of a preset, from now in ms. */
export function presetUntil(ms: number, now: number): string {
  return toUtcSecond(new Date(now + ms));
}

const two = (n: number) => String(n).padStart(2, "0");

/** A moment as a date-time field's value ("2026-12-23T14:05") on the wall clock of the shown zone. */
export function wallValue(value: unknown, info: ViewerZone): string {
  const p = zonedParts(value, info);
  return p ? `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}` : "";
}

/**
 * A date-time field's value, read as a wall clock in the shown zone (the zone
 * the board shows its times in), as the contract's UTC form. null for a value
 * that is no date and time, and for a wall time that the zone skips (the hour
 * that a clock change jumps over): the page then asks for another time, never
 * a time the person did not choose. A wall time that a clock change repeats
 * takes its first occurrence.
 */
export function wallToUtc(wall: string, info: ViewerZone): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(wall);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number);
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(asUtc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  const zone = shownZone(info);
  // The zone's offsets a day before and a day after: a clock change between them
  // gives two candidates. Each candidate counts only when the zone's wall clock
  // at it is the wall time asked for; the earliest one wins.
  const day1 = 24 * 60 * 60 * 1000;
  const offsets = new Set([zoneOffsetSeconds(new Date(asUtc - day1), zone), zoneOffsetSeconds(new Date(asUtc + day1), zone)]);
  const times = [...offsets]
    .map((offset) => asUtc - offset * 1000)
    .filter((time) => zoneOffsetSeconds(new Date(time), zone) * 1000 === asUtc - time)
    .sort((a, b) => a - b);
  return times.length ? toUtcSecond(new Date(times[0])) : null;
}
