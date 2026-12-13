/**
 * The repos of this box: the GitHub repos that the user's folders hold as
 * checkouts. The board names them in its link rules (lib/repo-refs.ts): a
 * known repo's name or folder before `#N` (`agent-browser PR #433`) links into
 * that repo, also when the name may be English.
 *
 * Where it reads: only `<home>/<folder>/<repo>/.git/config` (the layout
 * `~/<Owner>/<repo>`), as the server's user. No network call, no `git`
 * process, nothing outside `home`:
 *  - the home must be a folder of the server's user, never `/`;
 *  - a symlink is never followed, and a folder on another filesystem than
 *    the home (a mount: sshfs, NFS, a FUSE drive) is never entered, so a
 *    network drive costs at most one `lstat` of its mount folder;
 *  - a folder whose name starts with a dot (`.ssh`, `.config`) is never read,
 *    and neither are the folders a desktop guards (`Documents`, `Desktop`,
 *    `Library` and the like: on macOS a read there asks the user);
 *  - a checkout whose `.git` is a file (a worktree, a submodule) is skipped:
 *    its main checkout names the repo.
 * Of a config, only the remote URLs are read, and of a URL only `owner/repo`
 * of a GitHub host leaves this module: never the URL, which may hold a token.
 *
 * Its cost is bounded: at most MAX_DIR_ENTRIES names are read of one folder,
 * at most MAX_SCANNED_FOLDERS checkouts are looked at, SCAN_CONCURRENCY files
 * are read at once, and a scan answers within SCAN_TIMEOUT_MS with what it
 * found by then. A scan that is still running (a filesystem call that hangs)
 * is never started again: the cache answers with its list meanwhile.
 *
 * No imports but Node's own, so `node` tests load it as it is.
 */
import { promises as fs } from "node:fs";
import path from "node:path";

export interface KnownRepo {
  owner: string;
  repo: string;
  /** The folders that hold a checkout of it (`bead-me-up-scotty`). */
  folders: string[];
}

/** How long a scan is used before the next request scans again. */
export const KNOWN_REPOS_TTL_MS = 60_000;
/** A scan answers within this time, with the repos it found by then. */
export const SCAN_TIMEOUT_MS = 5_000;
/** Most names read of one folder: a folder of a million files cannot make a slow scan. */
export const MAX_DIR_ENTRIES = 5_000;
/** Most checkouts looked at in all, and in one owner folder. */
export const MAX_SCANNED_FOLDERS = 10_000;
export const MAX_FOLDERS_PER_OWNER = 2_000;
/** Most repos listed. */
export const MAX_REPOS = 2_000;
/** Checkouts looked at at once (each a few `lstat` calls and one small read). */
export const SCAN_CONCURRENCY = 8;
/** A larger `.git/config` is no checkout's config: skipped. */
const MAX_CONFIG_BYTES = 64 * 1024;

const OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
// A folder of the home that may name an owner (`MarketData-App`, `marketdata-projects`).
const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** Home folders never read (any case): the ones a desktop guards, and big ones that hold no checkouts. */
const SKIPPED_HOME_FOLDERS = new Set([
  "applications", "desktop", "documents", "downloads", "library", "movies", "music", "pictures", "public",
  "dropbox", "onedrive", "icloud", "snap", "node_modules",
]);
// The GitHub hosts of a remote: github.com, its SSH host, and an SSH alias of
// one account (`github.com-AsyncAlchemist`).
const GITHUB_HOST_RE = /^(?:www\.|ssh\.)?github\.com(?:-[A-Za-z0-9._-]+)?$/i;
// `scheme://[user[:pass]@]host[:port]/path`
const URL_FORM_RE = /^(?:ssh|git|https?|git\+ssh|ssh\+git):\/\/(?:[^@/\s]*@)?([^/:\s]+)(?::\d{1,5})?\/(\S+)$/i;
// `[user@]host:path` (scp form)
const SCP_FORM_RE = /^(?:[^@/\s:]+@)?([^/:\s]+):(?!\/\/)(\S+)$/;

/** `owner/repo` of a GitHub remote URL, or null: another host, a local path, or a URL of another shape. */
export function githubRepoOfRemote(url: string): { owner: string; repo: string } | null {
  if (typeof url !== "string") return null;
  const m = URL_FORM_RE.exec(url.trim()) ?? SCP_FORM_RE.exec(url.trim());
  if (!m || !GITHUB_HOST_RE.test(m[1])) return null;
  const parts = m[2].replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/i, "").split("/");
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!OWNER_RE.test(owner) || owner.endsWith("-") || !REPO_RE.test(repo) || repo === "." || repo === "..") return null;
  return { owner, repo };
}

/** The remotes of a git config text: each remote's name and its first `url`. */
export function remotesOfGitConfig(text: string): Map<string, string> {
  const remotes = new Map<string, string>();
  let remote: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      const head = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
      remote = head && head[1].toLowerCase() === "remote" && head[2] !== undefined ? head[2].replace(/\\(.)/g, "$1") : null;
      continue;
    }
    if (remote === null || remotes.has(remote)) continue;
    const kv = /^url\s*=\s*(.*)$/i.exec(line);
    if (!kv) continue;
    let value = kv[1].trim();
    const quoted = /^"((?:[^"\\]|\\.)*)"/.exec(value);
    if (quoted) {
      value = quoted[1].replace(/\\(.)/g, "$1");
    } else {
      // A comment after the value: one forward search (a pattern that starts at every space is quadratic).
      const comment = value.search(/\s[#;]/);
      if (comment >= 0) value = value.slice(0, comment).trim();
    }
    if (value) remotes.set(remote, value);
  }
  return remotes;
}

/** The GitHub repo a checkout's config names: `origin`'s, else the one GitHub repo its remotes name, else null. */
export function githubRepoOfGitConfig(text: string): { owner: string; repo: string } | null {
  const remotes = remotesOfGitConfig(text);
  const origin = remotes.get("origin");
  const fromOrigin = origin === undefined ? null : githubRepoOfRemote(origin);
  if (fromOrigin) return fromOrigin;
  const found = new Map<string, { owner: string; repo: string }>();
  for (const url of remotes.values()) {
    const repo = githubRepoOfRemote(url);
    if (repo) found.set(`${repo.owner}/${repo.repo}`.toLowerCase(), repo);
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

/** At most MAX_DIR_ENTRIES names of a folder that `keep` accepts, sorted; none when it cannot be read. */
async function folderNames(dir: string, keep: (name: string) => boolean): Promise<string[]> {
  const names: string[] = [];
  let handle: import("node:fs").Dir | null = null;
  try {
    handle = await fs.opendir(dir);
    let read = 0;
    for await (const entry of handle) {
      if (++read > MAX_DIR_ENTRIES) break;
      if (keep(entry.name)) names.push(entry.name);
    }
  } catch {
    return [];
  } finally {
    // A `for await` that ends early closes the folder itself; a second close fails and is ignored.
    await handle?.close().catch(() => {});
  }
  return names.sort();
}

/** A folder on the home's filesystem (`dev`), never a symlink, and of the server's user when `uid` is given. */
async function sameFsFolder(dir: string, dev: number, uid: number | null): Promise<boolean> {
  try {
    const stat = await fs.lstat(dir);
    return stat.isDirectory() && stat.dev === dev && (uid === null || stat.uid === uid);
  } catch {
    return false;
  }
}

/** The text of `<checkout>/.git/config` when the checkout and `.git` are folders on the home's filesystem and the config a small file; no symlink. */
async function gitConfigOf(checkout: string, dev: number): Promise<string | null> {
  try {
    if (!(await sameFsFolder(checkout, dev, null))) return null;
    const git = path.join(checkout, ".git");
    if (!(await sameFsFolder(git, dev, null))) return null;
    const config = path.join(git, "config");
    const stat = await fs.lstat(config);
    if (!stat.isFile() || stat.dev !== dev || stat.size > MAX_CONFIG_BYTES) return null;
    return await fs.readFile(config, "utf8");
  } catch {
    return null;
  }
}

/** Run `each` on every item, at most `limit` at once. */
async function inPool<T>(items: T[], limit: number, each: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await each(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** The home's folder stat, when it may be scanned: absolute, never `/`, a folder of the server's user. */
async function homeStat(home: string): Promise<{ dev: number; uid: number | null } | null> {
  if (typeof home !== "string" || !path.isAbsolute(home) || path.resolve(home) === path.parse(path.resolve(home)).root) return null;
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  try {
    const stat = await fs.lstat(home);
    if (!stat.isDirectory() || (uid !== null && stat.uid !== uid)) return null;
    return { dev: stat.dev, uid };
  } catch {
    return null;
  }
}

/** Fill `found` (by lower-case `owner/repo`) with the GitHub repos of the checkouts at `<home>/<folder>/<repo>`. Never throws. */
async function scanInto(home: string, found: Map<string, KnownRepo>): Promise<void> {
  const root = await homeStat(home);
  if (!root) return;
  let scanned = 0;
  const owners = await folderNames(home, (name) => FOLDER_RE.test(name) && !SKIPPED_HOME_FOLDERS.has(name.toLowerCase()));
  for (const owner of owners) {
    if (scanned >= MAX_SCANNED_FOLDERS || found.size >= MAX_REPOS) break;
    const ownerDir = path.join(home, owner);
    if (!(await sameFsFolder(ownerDir, root.dev, root.uid))) continue;
    const folders = (await folderNames(ownerDir, (name) => FOLDER_RE.test(name)))
      .slice(0, Math.min(MAX_FOLDERS_PER_OWNER, MAX_SCANNED_FOLDERS - scanned));
    scanned += folders.length;
    const repos = new Map<string, { owner: string; repo: string }>();
    await inPool(folders, SCAN_CONCURRENCY, async (name) => {
      const text = await gitConfigOf(path.join(ownerDir, name), root.dev);
      const repo = text === null ? null : githubRepoOfGitConfig(text);
      if (repo) repos.set(name, repo);
    });
    // In folder order, so the list does not depend on which read ends first.
    for (const name of folders) {
      const repo = repos.get(name);
      if (!repo) continue;
      const key = `${repo.owner}/${repo.repo}`.toLowerCase();
      const entry = found.get(key);
      if (entry) {
        if (!entry.folders.includes(name)) entry.folders.push(name);
      } else if (found.size < MAX_REPOS) {
        found.set(key, { ...repo, folders: [name] });
      }
    }
  }
}

/** The list of `found`, sorted by `owner/repo`, as a copy. */
function listOf(found: Map<string, KnownRepo>): KnownRepo[] {
  return [...found.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, entry]) => ({ owner: entry.owner, repo: entry.repo, folders: [...entry.folders] }));
}

/** The GitHub repos of the checkouts at `<home>/<folder>/<repo>`, sorted by `owner/repo`. Never throws. */
export async function scanKnownRepos(home: string): Promise<KnownRepo[]> {
  const found = new Map<string, KnownRepo>();
  await scanInto(home, found);
  return listOf(found);
}

export interface CachedKnownReposOptions {
  /** The scan (tests): fills `found` and settles when done. */
  scan?: (home: string, found: Map<string, KnownRepo>) => Promise<void>;
  timeoutMs?: number;
}

let cache: { home: string; at: number; scanning: boolean; repos: Promise<KnownRepo[]> } | null = null;

/**
 * The repos of `home`, scanned at most once per KNOWN_REPOS_TTL_MS; requests
 * during a scan share it. A scan answers within SCAN_TIMEOUT_MS with what it
 * found by then, and while it still runs (a filesystem call that hangs) no
 * new scan starts: the last answer stays.
 */
export function cachedKnownRepos(home: string, now: () => number = Date.now, options: CachedKnownReposOptions = {}): Promise<KnownRepo[]> {
  const t = now();
  if (cache && cache.home === home && (t - cache.at < KNOWN_REPOS_TTL_MS || cache.scanning)) return cache.repos;
  const scan = options.scan ?? scanInto;
  const found = new Map<string, KnownRepo>();
  const state: { home: string; at: number; scanning: boolean; repos: Promise<KnownRepo[]> } = {
    home, at: t, scanning: true, repos: Promise.resolve([]),
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = Promise.resolve()
    .then(() => scan(home, found))
    .catch(() => {})
    .finally(() => {
      state.scanning = false;
      if (timer !== undefined) clearTimeout(timer);
    });
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, options.timeoutMs ?? SCAN_TIMEOUT_MS);
    // A scan that hangs must not keep the process alive.
    (timer as { unref?: () => void }).unref?.();
  });
  state.repos = Promise.race([done, late]).then(() => listOf(found));
  cache = state;
  return state.repos;
}
