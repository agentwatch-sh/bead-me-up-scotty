import type { Bead } from "./schema";
import type { SlotSteps } from "./store";
import { bdErrorLine } from "./review";

/**
 * Does bd refuse to close `id` because a live blocker holds it, and for no
 * other reason? bd 1.3.1 says so in one line (storage.ErrCloseBlocked, and the
 * hint that cmd/bd/close_direct.go adds):
 *
 *   cannot close blocked issue: ID is blocked by [A B] (use --force to override)
 *
 * bd checks the other refusals first, each in its own words: a pinned item, a
 * template and another actor's claim, an unsatisfied gate (the CLI's preflight),
 * then open children (in the engine, before the blockers). So this refusal says
 * that each of those passed. Any other text, more lines, or another id: no.
 */
export function isBlockedRefusal(err: unknown, id: string): boolean {
  if (!(err instanceof Error) || err.name !== "BdError") return false;
  const m = /^cannot close blocked issue: (\S+) is blocked by \[[^\]\n]*\](?: \(use --force to override\))?$/.exec(err.message.trim());
  return m !== null && m[1] === id;
}

/**
 * Close a waiting question (label `human`) that the operator answered, from
 * Needs You or by a To Review Reverse. An operator's answer always closes its
 * question (agentwatch board age-rnjc): an agent that wrote `bd dep add
 * QUESTION TASK` (the reverse of `board ask --blocks TASK`) makes the question
 * wait for its task, and bd then refuses the close. On that refusal alone the
 * close runs again with `--force`. bd has one --force for a blocker, open
 * children, a pinned item and a gate; the retry comes only after bd refused for
 * the blocker alone (isBlockedRefusal), so it waives the blocker. The
 * dependency stays as the record, and the log says the close was forced.
 *
 * Any other refusal, and an item without the `human` label, fails as before.
 * Known limit: another writer (an agent's bd) can pin the item or give it an
 * open child between the two calls, and the forced close then waives that too.
 *
 * `item` is the item as read in this slot (its id is bd's full id); `id` is
 * the id the route was given, as every other step uses it.
 */
export async function closeAnswered(
  s: SlotSteps,
  id: string,
  item: Bead,
  actor: string,
  reason: string,
  log: (line: string) => void,
  scope: "human" | "review",
): Promise<void> {
  try {
    await s.close(id, actor, reason);
  } catch (e) {
    if (!item.labels.includes("human") || !isBlockedRefusal(e, item.id)) throw e;
    log(`${scope}: ${id} is blocked, so its answer closes it with --force: ${bdErrorLine(e)}`);
    await s.close(id, actor, reason, { force: true });
  }
}
