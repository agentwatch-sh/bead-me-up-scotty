import { getStore } from "@/lib/store";
import { getConfig } from "@/lib/config";
import { ok, fail } from "@/lib/api";
import { humanBodySchema } from "@/lib/human-validate";
import { answerHuman } from "@/lib/human-answer";
import { checkSnoozeBody, isSnoozeAction } from "@/lib/human-snooze";
import { snoozeHuman } from "@/lib/human-snooze-act";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ projectId: string; id: string }> };

/**
 * Act on a "Needs You" (human-labelled) bead: respond, dismiss or decline. The
 * rules, and the one queue slot the whole answer takes, are in lib/human-answer.ts.
 * Snooze and Bring back now (`snooze`, `unsnooze`) are in lib/human-snooze.ts
 * (the body and the comments) and lib/human-snooze-act.ts (the bd writes).
 */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const { projectId, id } = await params;
    const store = await getStore(projectId);
    const cfg = getConfig();
    const raw: unknown = await req.json();
    if (isSnoozeAction(raw)) {
      const check = checkSnoozeBody(raw, Date.now());
      if (!check.ok) return ok({ error: check.error, code: check.code }, check.status);
      const result = await snoozeHuman(store, id, check.body, { actor: cfg.humanActor });
      return result.ok ? ok(result.bead ?? { id }) : ok({ error: result.error, code: result.code }, result.status);
    }
    const body = humanBodySchema.parse(raw);
    const keepOpen = process.env.SCOTTY_HUMAN_RESPOND === "keep-open";
    const result = await answerHuman(store, id, body, { actor: cfg.humanActor, keepOpen });
    // An answer written whose read after it failed answers its id only (lib/human-answer.ts).
    return result.ok ? ok(result.bead ?? { id }) : ok({ error: result.error, code: result.code }, result.status);
  } catch (e) {
    return fail(e);
  }
}
