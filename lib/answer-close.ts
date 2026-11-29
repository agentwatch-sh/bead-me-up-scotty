import type { Bead } from "./schema";
import type { SlotSteps } from "./store";
import { bdErrorLine } from "./review";

/**
 * The blockers that bd names when it refuses to close `id` because live
 * blockers hold it, and for no other reason; null for any other error. bd 1.3.1
 * says so in one line (storage.ErrCloseBlocked, and the hint that
 * cmd/bd/close_direct.go and close_proxied_server.go add):
 *
 *   cannot close blocked issue: ID is blocked by [A B] (use --force to override)
 *
 * bd checks the other refusals of the item first, each in its own words: a
 * pinned item, a template and another actor's claim, the item's own
 * unsatisfied gate (the CLI's preflight), then open children (in the engine,
 * before the blockers). So this refusal says that each of those passed. Any
 * other text, more lines, another id, no blocker or a blocker that is no id: null.
 */
export function blockersOf(err: unknown, id: string): string[] | null {
  if (!(err instanceof Error) || err.name !== "BdError") return null;
  const m = /^cannot close blocked issue: (\S+) is blocked by \[([^\]\n]*)\](?: \(use --force to override\))?$/.exec(err.message.trim());
  if (m === null || m[1] !== id) return null;
  const blockers = m[2].split(/\s+/).filter((b) => b !== "");
  // An id as bd writes one (also another repo's `external:PROJECT:ID`); anything else: not this refusal.
  return blockers.length > 0 && blockers.every((b) => /^[A-Za-z0-9._:/-]{1,128}$/.test(b)) ? blockers : null;
}

/**
 * Close a waiting question (label `human`) that the operator answered, from
 * Needs You or by a To Review Reverse. An operator's answer always closes its
 * question (agentwatch board age-rnjc): an agent that wrote `bd dep add
 * QUESTION TASK` (the reverse of `board ask --blocks TASK`) makes the question
 * wait for its task, and bd then refuses the close. On that refusal alone the
 * close runs again with `--force`. bd has one --force for a blocker, open
 * children, a pinned item and a gate; the retry comes only after bd refused for
 * blockers alone (blockersOf), so it waives the blockers. The dependency stays
 * as the record, and the log says the close was forced.
 *
 * A gate is a blocker to bd when the question waits on it (`bd gate create
 * --blocks QUESTION`: a person's approval, a timer, a PR): it is never waived.
 * Each blocker that bd names is read first; a gate, or a blocker that cannot be
 * read (another repo's item, a failed read), keeps bd's refusal.
 *
 * Any other refusal, and an item without the `human` label, fails as before.
 * Known limit: another writer (an agent's bd) can pin the item, give it an open
 * child or a gate between the refusal and the forced close, and the forced
 * close then waives that too.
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
    const blockers = blockersOf(e, item.id);
    if (!item.labels.includes("human") || blockers === null) throw e;
    for (const blocker of blockers) {
      let found: Bead | null = null;
      try {
        found = await s.get(blocker);
      } catch {
        found = null;
      }
      if (found === null || found.issue_type === "gate") {
        const why = found === null ? "an item it cannot read" : "a gate";
        log(`${scope}: ${id} waits on ${why} (${blocker}), so its close is not forced: ${bdErrorLine(e)}`);
        throw e;
      }
    }
    log(`${scope}: ${id} is blocked, so its answer closes it with --force: ${bdErrorLine(e)}`);
    await s.close(id, actor, reason, { force: true });
  }
}
