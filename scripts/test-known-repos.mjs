// Pure tests of the list of this box's repos (lib/known-repos.ts): the remote
// URL rules, the git config reader, and a scan of a made-up home in a
// temporary folder (removed at the end). Never the user's own home:
//   node scripts/test-known-repos.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  githubRepoOfRemote, remotesOfGitConfig, githubRepoOfGitConfig, scanKnownRepos, cachedKnownRepos, KNOWN_REPOS_TTL_MS,
  SCAN_TIMEOUT_MS,
} from "../lib/known-repos.ts";

// --- A remote URL: owner/repo of a GitHub host only ----------------------------
const R = (owner, repo) => ({ owner, repo });
for (const [url, want] of [
  ["git@github.com:agentwatch-sh/agentwatch.git", R("agentwatch-sh", "agentwatch")],
  ["git@github.com-AsyncAlchemist:agentwatch-sh/bead-me-up-scotty.git", R("agentwatch-sh", "bead-me-up-scotty")],
  ["git@github.com-MarketData-App:MarketData-App/code-review-bot.git", R("MarketData-App", "code-review-bot")],
  ["github.com:vedlo/vedlo", R("vedlo", "vedlo")],
  ["https://github.com/vedlo/vedlo", R("vedlo", "vedlo")],
  ["https://github.com/vedlo/vedlo.git/", R("vedlo", "vedlo")],
  ["https://www.github.com/a/b.c", R("a", "b.c")],
  ["ssh://git@github.com/owner/repo.git", R("owner", "repo")],
  ["ssh://git@ssh.github.com:443/owner/repo.git", R("owner", "repo")],
  ["git://github.com/owner/repo", R("owner", "repo")],
  ["  https://github.com/owner/repo  ", R("owner", "repo")],
]) {
  assert.deepEqual(githubRepoOfRemote(url), want, url);
}
// A token in the URL never leaves: only owner and repo come back.
assert.deepEqual(githubRepoOfRemote("https://x-access-token:s3cr3t-value@github.com/owner/repo.git"), R("owner", "repo"));
assert.ok(!JSON.stringify(githubRepoOfRemote("https://user:s3cr3t-value@github.com/owner/repo.git")).includes("s3cr3t"));
for (const url of ["git@gitlab.com:owner/repo.git", "https://example.com/owner/repo", "https://github.com.evil.example/owner/repo",
  "git@github.com.evil.example:owner/repo", "https://notgithub.com/owner/repo", "/home/u/repo", "../repo", "file:///x/y/z",
  "https://github.com/owner", "https://github.com/a/b/c", "git@github.com:-bad/repo", "git@github.com:bad-/repo",
  "git@github.com:owner/..", "git@github.com:owner/a b", "", "   ", null, 7]) {
  assert.equal(githubRepoOfRemote(url), null, String(url));
}

// --- A git config: the remotes, then the repo of the checkout --------------------
const CONFIG = [
  "[core]",
  "\trepositoryformatversion = 0",
  "\turl = https://github.com/not/a-remote",
  "[remote \"origin\"]",
  "\turl = git@github.com-AsyncAlchemist:agentwatch-sh/bead-me-up-scotty.git ; a comment",
  "\turl = https://github.com/second/url",
  "\tfetch = +refs/heads/*:refs/remotes/origin/*",
  "# [remote \"commented\"]",
  "[remote \"upstream\"]",
  "\tURL = \"https://github.com/brendan-appstart/bead-me-up-scotty.git\"",
  "[branch \"main\"]",
  "\tremote = origin",
].join("\n");
assert.deepEqual([...remotesOfGitConfig(CONFIG)], [
  ["origin", "git@github.com-AsyncAlchemist:agentwatch-sh/bead-me-up-scotty.git"],
  ["upstream", "https://github.com/brendan-appstart/bead-me-up-scotty.git"],
]);
assert.deepEqual(githubRepoOfGitConfig(CONFIG), R("agentwatch-sh", "bead-me-up-scotty"), "origin first");
const remote = (name, url) => `[remote "${name}"]\n\turl = ${url}\n`;
assert.deepEqual(githubRepoOfGitConfig(remote("upstream", "https://github.com/a/b")), R("a", "b"), "the one GitHub remote");
assert.deepEqual(githubRepoOfGitConfig(remote("origin", "git@gitlab.com:x/y") + remote("gh", "https://github.com/a/b")), R("a", "b"));
assert.deepEqual(githubRepoOfGitConfig(remote("a", "https://github.com/a/b") + remote("b", "git@github.com:A/B.git")), R("A", "B"),
  "two remotes of one repo");
assert.equal(githubRepoOfGitConfig(remote("a", "https://github.com/a/b") + remote("b", "https://github.com/c/d")), null,
  "two repos and no origin: none");
assert.equal(githubRepoOfGitConfig("[core]\n\tbare = false\n"), null);
assert.equal(githubRepoOfGitConfig(remote("origin", "/srv/git/x.git")), null);
// A long run of spaces in a value costs one pass, not one pass per space.
{
  const started = Date.now();
  const long = `[remote "origin"]\n\turl = https://github.com/a/b${" ".repeat(60_000)}x\n`;
  assert.equal(githubRepoOfGitConfig(long), null);
  assert.deepEqual(githubRepoOfGitConfig(`[remote "origin"]\n\turl = https://github.com/a/b${" ".repeat(60_000)}# note\n`), R("a", "b"));
  assert.ok(Date.now() - started < 1_000, `a long value took ${Date.now() - started} ms`);
}
console.log("PASS known repos: remote URLs and git configs");

// --- A scan of a made-up home ------------------------------------------------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), "scotty-known-repos-"));
try {
  const home = path.join(root, "home");
  const checkout = (rel, config) => {
    const git = path.join(home, rel, ".git");
    fs.mkdirSync(git, { recursive: true });
    fs.writeFileSync(path.join(git, "config"), config);
  };
  checkout("agentwatch-sh/agentwatch", remote("origin", "git@github.com-AsyncAlchemist:agentwatch-sh/agentwatch.git"));
  checkout("agentwatch-sh/agentwatch-lead", remote("origin", "https://github.com/agentwatch-sh/agentwatch.git"));
  checkout("agentwatch-sh/agent-browser", remote("origin", "git@github.com-AsyncAlchemist:agentwatch-sh/agent-browser.git"));
  checkout("vedlo/vedlo", remote("origin", "git@github.com-AsyncAlchemist:vedlo/vedlo.git"));
  checkout("MarketData-App/api", remote("origin", "git@github.com-MarketData-App:MarketData-App/api-server.git"));
  checkout("marketdata-projects/old-app", remote("origin", "git@github.com:MarketDataApp/old-app.git"));
  // Not listed: another host, no remote, a hidden or guarded home folder, a worktree, symlinks, a big config.
  checkout("MarketData-App/gl", remote("origin", "git@gitlab.com:x/gl.git"));
  checkout("MarketData-App/local", "[core]\n\tbare = false\n");
  checkout(".hidden/secret-repo", remote("origin", "https://github.com/hidden/secret-repo"));
  checkout("Documents/doc-repo", remote("origin", "https://github.com/docs/doc-repo"));
  checkout("Library/lib-repo", remote("origin", "https://github.com/lib/lib-repo"));
  checkout("agentwatch-sh/deep/nested", remote("origin", "https://github.com/deep/nested"));
  checkout("agentwatch-sh/.dot-repo", remote("origin", "https://github.com/dot/dot-repo"));
  fs.mkdirSync(path.join(home, "agentwatch-sh/scotty-117"), { recursive: true });
  fs.writeFileSync(path.join(home, "agentwatch-sh/scotty-117/.git"), "gitdir: /elsewhere/.git/worktrees/scotty-117\n");
  fs.mkdirSync(path.join(home, "plain/no-git"), { recursive: true });
  fs.writeFileSync(path.join(home, "a-file"), "x");
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "far/.git"), { recursive: true });
  fs.writeFileSync(path.join(outside, "far/.git/config"), remote("origin", "https://github.com/outside/far"));
  fs.symlinkSync(outside, path.join(home, "linked"));
  fs.symlinkSync(path.join(outside, "far"), path.join(home, "agentwatch-sh/far-link"));
  fs.mkdirSync(path.join(home, "agentwatch-sh/config-link/.git"), { recursive: true });
  fs.symlinkSync(path.join(outside, "far/.git/config"), path.join(home, "agentwatch-sh/config-link/.git/config"));
  checkout("agentwatch-sh/huge", remote("origin", "https://github.com/agentwatch-sh/huge") + "#".repeat(70 * 1024));

  const repos = await scanKnownRepos(home);
  assert.deepEqual(repos, [
    { owner: "agentwatch-sh", repo: "agent-browser", folders: ["agent-browser"] },
    { owner: "agentwatch-sh", repo: "agentwatch", folders: ["agentwatch", "agentwatch-lead"] },
    { owner: "MarketData-App", repo: "api-server", folders: ["api"] },
    { owner: "MarketDataApp", repo: "old-app", folders: ["old-app"] },
    { owner: "vedlo", repo: "vedlo", folders: ["vedlo"] },
  ]);
  assert.ok(!JSON.stringify(repos).includes(root), "no path leaves the scan");
  // A home that is not there, not absolute, a file or the root of the disk: an empty list, never an error.
  assert.deepEqual(await scanKnownRepos(path.join(root, "missing")), []);
  assert.deepEqual(await scanKnownRepos("relative/home"), []);
  assert.deepEqual(await scanKnownRepos(path.join(home, "a-file")), []);
  assert.deepEqual(await scanKnownRepos("/"), []);
  assert.deepEqual(await scanKnownRepos("/.."), []);
  // A big folder of files is read only up to its limit, and the scan still ends.
  fs.mkdirSync(path.join(home, "many"));
  for (let i = 0; i < 6_000; i += 1) fs.writeFileSync(path.join(home, "many", `f${i}`), "");
  assert.deepEqual(await scanKnownRepos(home), repos, "a folder of files adds nothing");

  // The cache: one scan per KNOWN_REPOS_TTL_MS; a new home scans at once.
  let now = 1_000_000;
  const first = cachedKnownRepos(home, () => now);
  assert.equal(cachedKnownRepos(home, () => now), first, "requests during a scan share it");
  assert.deepEqual(await first, repos);
  checkout("agentwatch-sh/chrome-extension", remote("origin", "git@github.com:agentwatch-sh/chrome-extension.git"));
  now += KNOWN_REPOS_TTL_MS - 1;
  assert.equal(cachedKnownRepos(home, () => now), first, "fresh: the same list");
  now += 1;
  const second = await cachedKnownRepos(home, () => now);
  assert.deepEqual(second.map((r) => r.repo), ["agent-browser", "agentwatch", "chrome-extension", "api-server", "old-app", "vedlo"]);
  assert.deepEqual(await cachedKnownRepos(path.join(root, "missing"), () => now), []);

  // A scan that hangs (a dead network drive): the answer comes after the time
  // limit with what was found, and no new scan starts while it still runs.
  {
    // The limit's timer does not keep a process alive (a server keeps its own): this test does.
    const alive = setInterval(() => {}, 1_000);
    let scans = 0;
    const hang = (_home, found) => {
      scans += 1;
      found.set("a/b", { owner: "a", repo: "b", folders: ["b"] });
      return new Promise(() => {});
    };
    let t = 9_000_000;
    const started = Date.now();
    const answer = await cachedKnownRepos("/hanging-home", () => t, { scan: hang, timeoutMs: 30 });
    assert.deepEqual(answer, [{ owner: "a", repo: "b", folders: ["b"] }]);
    assert.ok(Date.now() - started < SCAN_TIMEOUT_MS, "the time limit answers");
    t += 10 * KNOWN_REPOS_TTL_MS;
    assert.deepEqual(await cachedKnownRepos("/hanging-home", () => t, { scan: hang, timeoutMs: 30 }), answer);
    assert.equal(scans, 1, "no second scan while the first one runs");
    clearInterval(alive);
  }
  // A scan that fails answers what it found, and the next one starts after the TTL.
  {
    let scans = 0;
    const fail = async () => { scans += 1; throw new Error("EIO"); };
    let t = 20_000_000;
    assert.deepEqual(await cachedKnownRepos("/failing-home", () => t, { scan: fail }), []);
    t += KNOWN_REPOS_TTL_MS;
    assert.deepEqual(await cachedKnownRepos("/failing-home", () => t, { scan: fail }), []);
    assert.equal(scans, 2);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("PASS known repos: a scan of the user's folders, its limits and its cache");
