import os from "node:os";
import { knownReposEnabled } from "@/lib/config";
import { cachedKnownRepos } from "@/lib/known-repos";
import { ok, fail } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * The repos of this box for the board's link rules (lib/repo-refs.ts):
 * `{repos: [{owner, repo, folders}]}`, read from the user's folders
 * (lib/known-repos.ts). An empty list when the board links no repo
 * references.
 */
export async function GET() {
  try {
    if (!knownReposEnabled()) return ok({ repos: [] });
    return ok({ repos: await cachedKnownRepos(os.homedir()) });
  } catch (e) {
    return fail(e);
  }
}
