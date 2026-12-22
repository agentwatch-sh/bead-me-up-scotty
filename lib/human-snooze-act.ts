import type { BeadsStore } from "./store";
import type { HumanAnswerResult } from "./human-answer";
import { deferredHuman, renderSnooze, renderUnsnooze, snoozable, type SnoozeBody } from "./human-snooze";
import { bdErrorLine, errorTag } from "./review";

export interface SnoozeOptions {
  /** The board user's actor (`human:<user>`): the comment is the person's, like an answer's. */
  actor: string;
  /** Where a failed write is reported (the route's console.error). */
  log?: (line: string) => void;
}

const failed = (status: number, error: string, code: string): HumanAnswerResult => ({ ok: false, status, error, code });

/**
 * Snooze a Needs You item, or bring it back now (lib/human-snooze.ts holds the
 * contract), in ONE slot of the board's bd queue, like an answer: read the
 * item, write the canonical comment as the person, then `bd defer ID --until
 * UNTIL` (or `bd undefer ID`), then read the item once for the response.
 *
 *  - snooze: only an item in Needs You (label `human`, not closed, not deferred).
 *  - unsnooze: only a deferred item with the label `human`.
 *  - Else 409 with a plain line, and nothing is written.
 *
 * A failed bd write answers 500 and says what is saved; never a success for a
 * half-done act. A retry after a failed defer writes the comment again (two bd
 * calls cannot be one). The `human` label stays. Each log line names bd's own
 * words only for a call whose argv holds no note (bdErrorLine): the comment's
 * failure names the error's name and code only.
 */
export async function snoozeHuman(store: BeadsStore, id: string, body: SnoozeBody, opts: SnoozeOptions): Promise<HumanAnswerResult> {
  const log = opts.log ?? ((line: string) => console.error(line));
  // bd writes no id that starts with "-": such an id is a flag to bd's read, so no bd call runs.
  if (id.startsWith("-")) {
    return body.action === "snooze"
      ? failed(409, "This item is not in Needs You, so it cannot be snoozed.", "not_snoozable")
      : failed(409, "This item is not snoozed, so it cannot be brought back.", "not_snoozed");
  }
  return store.inOneSlot(async (s) => {
    const item = await s.get(id);
    if (body.action === "snooze") {
      if (!snoozable(item)) return failed(409, "This item is not in Needs You, so it cannot be snoozed.", "not_snoozable");
      try {
        await s.addComment(id, renderSnooze(body.until, body.note), opts.actor);
      } catch (e) {
        log(`snooze: the snooze comment of ${id} was not written: ${errorTag(e)}`);
        return failed(500, "The snooze is not saved: its comment could not be written. Try again.", "snooze_not_saved");
      }
      try {
        await s.defer(id, body.until, opts.actor);
      } catch (e) {
        log(`snooze: ${id} has its snooze comment, but its defer failed: ${bdErrorLine(e)}`);
        return failed(500, "The snooze comment is saved, but the item is still in Needs You: try again.", "snooze_defer_failed");
      }
    } else {
      if (!deferredHuman(item)) return failed(409, "This item is not snoozed, so it cannot be brought back.", "not_snoozed");
      try {
        await s.addComment(id, renderUnsnooze(), opts.actor);
      } catch (e) {
        log(`snooze: the bring-back comment of ${id} was not written: ${errorTag(e)}`);
        return failed(500, "The item is still snoozed: its comment could not be written. Try again.", "unsnooze_not_saved");
      }
      try {
        await s.undefer(id, opts.actor);
      } catch (e) {
        log(`snooze: ${id} has its bring-back comment, but its undefer failed: ${bdErrorLine(e)}`);
        return failed(500, "The bring-back comment is saved, but the item is still snoozed: try again.", "unsnooze_undefer_failed");
      }
    }
    // The act is done: a failed read after it is no failure of the act (as for an answer).
    try {
      return { ok: true, bead: await s.show(id) };
    } catch (e) {
      log(`snooze: ${id} is ${body.action === "snooze" ? "snoozed" : "back"}, but the read after it failed: ${bdErrorLine(e)}`);
      return { ok: true, bead: null };
    }
  });
}
