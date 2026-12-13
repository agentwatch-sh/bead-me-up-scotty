// Pure tests of the repo reference rules (lib/repo-refs.ts) and the Markdown
// plugin that applies them (remarkRepoRefs, same file). No server, no board data:
//   node scripts/test-repo-refs.mjs
import assert from "node:assert/strict";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import {
  findRefs, toRepoPath, pathCandidates, wholeRef, parseGithubSlug, fillFileLink, isSafeRefHref, MAX_PATHS_PER_TEXT, remarkRepoRefs,
  knownRepoIndex,
} from "../lib/repo-refs.ts";

const files = new Set(["agentwatch/daemon/no_dump.py", "README.md", "docs/a b.md", ".github/workflows/ci.yml"]);
const beads = new Set(["age-36g", "age-411.14"]);
const ctx = {
  github: { owner: "agentwatch-sh", repo: "agentwatch" },
  isFile: (p) => (p.startsWith("unknown/") ? undefined : files.has(p)),
  fileHref: ({ path, line, column }) => fillFileLink("/board-file/selden/age?path={path}&line={line}&col={column}", { path, line, column }),
  isBead: (id) => beads.has(id),
  beadHref: (id) => `/board/p/age?bead=${encodeURIComponent(id)}`,
};
const kinds = (text, c = ctx) => findRefs(text, c).map((r) => [r.kind, text.slice(r.start, r.end), r.href]);

// --- Rule 1: a repo file path, with :LINE, ~LINE or :LINE:COL ---------------
assert.deepEqual(kinds("see agentwatch/daemon/no_dump.py:68 now"), [
  ["path", "agentwatch/daemon/no_dump.py:68", "/board-file/selden/age?path=agentwatch%2Fdaemon%2Fno_dump.py&line=68&col="],
]);
assert.deepEqual(kinds("(agentwatch/daemon/no_dump.py~68)"), [
  ["path", "agentwatch/daemon/no_dump.py~68", "/board-file/selden/age?path=agentwatch%2Fdaemon%2Fno_dump.py&line=68&col="],
]);
assert.deepEqual(kinds("agentwatch/daemon/no_dump.py:68:5, then README.md."), [
  ["path", "agentwatch/daemon/no_dump.py:68:5", "/board-file/selden/age?path=agentwatch%2Fdaemon%2Fno_dump.py&line=68&col=5"],
  ["path", "README.md", "/board-file/selden/age?path=README.md&line=&col="],
]);
assert.deepEqual(kinds("./README.md and .github/workflows/ci.yml").map((k) => k[1]), ["./README.md", ".github/workflows/ci.yml"]);
// A path that does not exist, or whose existence is still unknown, is plain text.
assert.deepEqual(kinds("agentwatch/daemon/gone.py:3 and unknown/x.py"), []);
// Never a path: absolute, home, parent, a URL, a key store, a version, a word.
for (const text of ["/etc/passwd", "~/x/README.md", "../README.md", "docs/../README.md", "https://example.com/README.md",
  ".ssh/id_rsa", "x/.gnupg/key.md", "1.2.3", "word", "a//b.md"]) {
  assert.deepEqual(kinds(text, { ...ctx, isFile: () => true }), [], text);
}
assert.equal(toRepoPath("./agentwatch/x.py"), "agentwatch/x.py");
assert.equal(toRepoPath("Makefile"), null, "a bare word without a dot or a slash is not a path");
assert.equal(toRepoPath(".env"), ".env");
assert.deepEqual(pathCandidates("x.py:12 and y/z.ts~4").map((c) => [c.path, c.line, c.column]), [["x.py", 12, null], ["y/z.ts", 4, null]]);
// No file-link template: no path links (plain Scotty without agentwatch).
assert.deepEqual(kinds("README.md", { ...ctx, fileHref: null }), []);
// Unknown paths are collected so the caller can ask for them, and none links meanwhile.
{
  const unknown = new Set();
  assert.deepEqual(findRefs("unknown/a.py and unknown/b.py:3 and README.md", ctx, unknown).map((r) => r.kind), ["path"]);
  assert.deepEqual([...unknown], ["unknown/a.py", "unknown/b.py"]);
  const many = new Set();
  findRefs(Array.from({ length: 200 }, (_, i) => `unknown/f${i}.py`).join(" "), ctx, many);
  assert.equal(many.size, MAX_PATHS_PER_TEXT, "one text asks for a bounded number of paths");
}

// --- Rule 2: commits and issues go to GitHub ---------------------------------
assert.deepEqual(kinds("fixed in 55e6b91, see 76ab1ebf0c."), [
  ["commit", "55e6b91", "https://github.com/agentwatch-sh/agentwatch/commit/55e6b91"],
  ["commit", "76ab1ebf0c", "https://github.com/agentwatch-sh/agentwatch/commit/76ab1ebf0c"],
]);
assert.deepEqual(kinds("full 55e6b91b152df6978ab7ed5dca01f30bdd5b9b3b sha").map((k) => k[0]), ["commit"]);
// Not a commit: too short, too long, letters only, digits only, upper case, a
// hex word inside a longer word, a UUID part, a file name, a path, a 0x number.
for (const text of ["abc1234567890abcdef1234567890abcdef12345678 (41)", "a1b2c3", "deadbeefcafe", "20261112",
  "ABC1234", "x55e6b91", "55e6b91x", "550e8400-e29b-41d4-a716-446655440000", "55e6b91.md", "55e6b91/x", "0x55e6b91",
  "the decade began", "a facade"]) {
  assert.deepEqual(kinds(text).filter((k) => k[0] === "commit"), [], text);
}
assert.deepEqual(kinds("issue #654 and (#12)."), [
  ["issue", "#654", "https://github.com/agentwatch-sh/agentwatch/issues/654"],
  ["issue", "#12", "https://github.com/agentwatch-sh/agentwatch/issues/12"],
]);
assert.deepEqual(kinds("upstream brendan-appstart/bead-me-up-scotty#95 lands"), [
  ["issue", "brendan-appstart/bead-me-up-scotty#95", "https://github.com/brendan-appstart/bead-me-up-scotty/issues/95"],
]);
for (const text of ["PR#12", "a#12", "#0", "#12abc", "C#", "x/#12", "&#38;", "##12"]) {
  assert.deepEqual(kinds(text).filter((k) => k[0] === "issue"), [], text);
}
// A project with no GitHub remote links no commits and no issues.
assert.deepEqual(kinds("55e6b91 #654 owner/repo#3", { ...ctx, github: null }), []);

// --- Rule 2: the words right before `#N` say which repo ----------------------
{
  const board = { ...ctx, github: { owner: "MarketData-App", repo: "daily-standup" } };
  // This block pins the repo of each mark; the page (`/pull/N` or `/issues/N`)
  // has its own block below, so a pull request link counts as its issue link here.
  const issues = (text) => kinds(text, board).filter((k) => k[0] === "issue").map((k) => [k[1], k[2].replace(/\/pull\/(\d+)$/, "/issues/$1")]);
  const runner = (n) => `https://github.com/MarketData-App/self-hosted-runner/issues/${n}`;
  const own = (n) => `https://github.com/MarketData-App/daily-standup/issues/${n}`;
  // The report (daily-standup board item ds-n6b): another repo's PR links to
  // that repo (same owner), never to the board's repo.
  assert.deepEqual(issues("self-hosted-runner PR #13"), [["#13", runner(13)]]);
  for (const text of ["self-hosted-runner #13", "self-hosted-runner pull #13", "self-hosted-runner pull request #13",
    "self-hosted-runner issue #13", "self-hosted-runner bug #13", "self-hosted-runner's PR #13", "'self-hosted-runner' PR #13",
    "fixed in self-hosted-runner PR #13.", "self-hosted-runner\nPR #13", "self-hosted-runner draft PR #13",
    "self-hosted-runner new PR #13", "self-hosted-runner open PR #13", "self-hosted-runner merged PR #13",
    "self-hosted-runner's new draft PR #13", "self-hosted-runner latest issue #13", "self-hosted-runner merged #13",
    "self-hosted-runner opened #13", "self-hosted-runner closed #13", "self-hosted-runner linked #13",
    "self-hosted-runner PR: #13", "self-hosted-runner PR (#13)", "self-hosted-runner issue - #13",
    "self-hosted-runner pull request: #13"]) {
    assert.deepEqual(issues(text), [["#13", runner(13)]], text);
  }
  assert.deepEqual(issues("code-review-bot #13"), [["#13", "https://github.com/MarketData-App/code-review-bot/issues/13"]]);
  // The name keeps its case: GitHub reads a repo name in any case.
  assert.deepEqual(issues("Self-Hosted-Runner PR #13"), [["#13", "https://github.com/MarketData-App/Self-Hosted-Runner/issues/13"]]);
  // Glued to the name, the whole token is the link (as `owner/repo#N` is).
  assert.deepEqual(issues("see self-hosted-runner#13 now"), [["self-hosted-runner#13", runner(13)]]);
  // `owner/repo` before the mark names that repo: with the board repo's
  // owner, or with an owner and a repo that are no English word, acronym or folder.
  assert.deepEqual(issues("MarketData-App/self-hosted-runner PR #13"), [["#13", runner(13)]]);
  assert.deepEqual(issues("marketdata-app/provisioner issue #4"), [["#4", "https://github.com/marketdata-app/provisioner/issues/4"]]);
  assert.deepEqual(issues("brendan-appstart/bead-me-up-scotty PR #95"), [["#95", "https://github.com/brendan-appstart/bead-me-up-scotty/issues/95"]]);
  assert.deepEqual(issues("AsyncAlchemist/code-review-bot #4"), [["#4", "https://github.com/AsyncAlchemist/code-review-bot/issues/4"]]);
  for (const text of ["and/or #3", "client/server PR #3", "Client/Server #3", "lib/repo-refs.ts #3", "a/b/c #3",
    "packages/web-client #12", "docs/getting-started #3", "web-client/src PR #12", "e2e/tests #3", "CI/CD PR #12",
    "UI/UX PR #7", "QA/UAT #3", "iOS/Android PR #4", "PR/MR #3", "HTTP/2 PR #4", "Q3/Q4 #3", "v1/v2 #3",
    "agentwatch-sh/provisioner issue #4", "/opt/self-hosted-runner #3", "./self-hosted-runner/x #3",
    "https://github.com/MarketData-App/self-hosted-runner/pull/13 #13"]) {
    assert.deepEqual(issues(text), [], text);
  }

  // No name before the mark, or the board's own name: the board's repo, as before.
  for (const text of ["#13", "PR #13", "PRs #13", "pull request #13", "pull-request #13", "issue #13", "Issue #13", "Bug #13",
    "ticket #13", "(#13)", "feat: a thing (#13)", "done. #13", "see: #13", "daily-standup #13", "Daily-Standup PR #13",
    "fixes #13", "Closes #13", "see PR #13", "the PR #13", "the draft PR #13", "this pull request #13", "GitHub issue #13",
    "follow-up #13", "follow-up PR #13", "commit 55e6b91, issue #13", "55e6b91 #13", "age-36g #13", "2026-11-26 #13",
    "e.g. #13", "Tested PR #13", "Pushed PR #13", "Rebased PR #13", "Reviewing PR #13", "Deployed #13", "Created issue #13",
    "@alice PR #13", "@alice's PR #13", "Tested the PR #13", "the self-hosted-runner fix and the PR #13"]) {
    assert.deepEqual(issues(text).map((k) => k[1]), [own(13)], text);
  }
  assert.deepEqual(issues("daily-standup#13"), [["daily-standup#13", own(13)]]);
  assert.deepEqual(issues("MarketData-App/daily-standup PR #13"), [["#13", own(13)]]);
  assert.deepEqual(issues("two PRs #13 and #14").map((k) => k[1]), [own(13), own(14)]);

  // An ordinary English word is no repo name: plain text, never a cross-repo
  // link, and never the board's repo either (it may name another repo).
  for (const text of ["step #3", "Step #3", "item #2", "the #1", "our #1 goal", "option #2", "provisioner PR #13",
    "agentwatch #12", "Scotty PR #95", "Alice's PR #14", "upstream PR #95", "security issue #13",
    "step#3", "a#12", "PR#12"]) {
    assert.deepEqual(issues(text), [], text);
  }
  // A repo name of two parts is English as often (`dark-mode`): no link of
  // either kind. A hyphenated English word, a version, an id of another
  // board, a file or a name with a dot: no link either.
  for (const text of ["agent-browser #3", "dark-mode PR #7", "tech-debt PR #9", "rate-limit issue #3", "needs-review #5",
    "help-wanted #3", "unit-test PR #5", "time-boxed #2", "high-priority #5", "high-priority issue #5", "docs-only PR #6",
    "re-open #7", "good-first-issue #5", "up-to-date #8", "work-in-progress PR #9", "ready-for-review #3", "do-not-merge #3",
    "pre-existing issue #3", "cross-repo PR #3", "self-hosted #3", "x-ray #3", "UTF-8 #3", "SHA-256 #3", "agent-v2 #3",
    "ds-n6b #3", "README.md #3", "next.js PR #3", "follow-up#4", "pre-commit#5", "daily-standup-v2 #3",
    "do-it-yourself #3", "not-yet-implemented #3", "follow-up-work PR #3", "customer-reported-bug #5", "code_review_bot #13",
    "get_user_id PR #12", "MAX_PATH_LENGTH #3", "--no-verify-ssl #3"]) {
    assert.deepEqual(issues(text), [], text);
  }
  // An unmistakable repo name behind punctuation may own the mark: no link.
  for (const text of ["self-hosted-runner (#13)", "self-hosted-runner (PR #13)", "self-hosted-runner: #13",
    "self-hosted-runner, PR #13", "(self-hosted-runner) PR #13", "self-hosted-runner – #13", "self-hosted-runner - #13",
    "MarketData-App/self-hosted-runner (#13)", "self-hosted-runner, the PR #13"]) {
    assert.deepEqual(issues(text), [], text);
  }
  // A verb or a preposition between a repo name and the mark: either repo may own it, no link.
  for (const text of ["self-hosted-runner approved PR #13", "self-hosted-runner shipped PR #13", "self-hosted-runner reverted PR #13",
    "self-hosted-runner: fixed in #13", "self-hosted-runner fixes #13", "updated code-review-bot for #13"]) {
    assert.deepEqual(issues(text), [], text);
  }

  // A list goes on in the repo of its first mark.
  assert.deepEqual(issues("self-hosted-runner PRs #13 and #14"), [["#13", runner(13)], ["#14", runner(14)]]);
  assert.deepEqual(issues("self-hosted-runner #13, #14, and PR #15"), [["#13", runner(13)], ["#14", runner(14)], ["#15", runner(15)]]);
  assert.deepEqual(issues("self-hosted-runner PRs: #13, #14"), [["#13", runner(13)], ["#14", runner(14)]]);
  assert.deepEqual(issues("self-hosted-runner PRs (#13, #14)"), [["#13", runner(13)], ["#14", runner(14)]]);
  assert.deepEqual(issues("agentwatch-sh/provisioner#5 & #6").map((k) => k[1]), ["https://github.com/agentwatch-sh/provisioner/issues/5", "https://github.com/agentwatch-sh/provisioner/issues/6"]);
  assert.deepEqual(issues("step #3 and #4"), []);
  assert.deepEqual(issues("fixes #3 and #4").map((k) => k[1]), [own(3), own(4)]);
  assert.deepEqual(issues("self-hosted-runner PR #13 and fixes #14"), [["#13", runner(13)], ["#14", own(14)]]);
  // Never inside a URL.
  assert.deepEqual(issues("https://example.com/?q=self-hosted-runner#13"), []);
  // The board repo's owner is the guess for the other repo.
  assert.deepEqual(kinds("code-review-bot PR #2").map((k) => k[2]), ["https://github.com/agentwatch-sh/code-review-bot/pull/2"]);
}

// --- Rule 2: the page of a mark: `/pull/N` after a `PR` word, else `/issues/N` ---
{
  const hrefs = (text, c = ctx) => kinds(text, c).filter((k) => k[0] === "issue").map((k) => [k[1], k[2]]);
  const pull = (n, repo = "agentwatch-sh/agentwatch") => `https://github.com/${repo}/pull/${n}`;
  const issue = (n, repo = "agentwatch-sh/agentwatch") => `https://github.com/${repo}/issues/${n}`;
  // The operator's report: a mark after `PR` opened the issue page.
  assert.deepEqual(hrefs("Fixed in PR #433."), [["#433", pull(433)]]);
  // The pull request page: after PR, PRs, pull, pull request, merge request, in any case.
  for (const text of ["PR #13", "pr #13", "Pr #13", "PRs #13", "prs #13", "pull #13", "Pull #13", "pulls #13",
    "pull request #13", "Pull Request #13", "PULL REQUEST #13", "pull requests #13", "pull-request #13", "pull-requests #13",
    "merge request #13", "Merge Request #13", "merge requests #13", "merge-request #13", "Merge-Requests #13",
    "the PR #13", "the draft PR #13", "Tested PR #13", "see PR #13", "GitHub PR #13", "PR: #13", "PR (#13)", "PR - #13",
    "pull request: #13", "pull\nrequest #13", "PR\n#13", "review PR #13", "merged PR #13"]) {
    assert.deepEqual(hrefs(text), [["#13", pull(13)]], text);
  }
  // The issue page: after issue, bug or ticket, and with no keyword (GitHub forwards
  // an issue link of a pull request to the pull request).
  for (const text of ["issue #13", "Issue #13", "issues #13", "bug #13", "Bugs #13", "ticket #13", "TICKETS #13", "#13",
    "(#13)", "see #13", "fixes #13", "Closes #13", "merge #13", "merged #13", "issue: #13", "the issue #13", "done. #13"]) {
    assert.deepEqual(hrefs(text), [["#13", issue(13)]], text);
  }
  // A list keeps its page; a keyword in it changes the page.
  assert.deepEqual(hrefs("PRs #5 and #6"), [["#5", pull(5)], ["#6", pull(6)]]);
  assert.deepEqual(hrefs("PR #13 and issue #14"), [["#13", pull(13)], ["#14", issue(14)]]);
  assert.deepEqual(hrefs("issue #13 and PR #14"), [["#13", issue(13)], ["#14", pull(14)]]);
  assert.deepEqual(hrefs("PRs #5, #6, and #7"), [["#5", pull(5)], ["#6", pull(6)], ["#7", pull(7)]]);
  assert.deepEqual(hrefs("PRs #5 & #6 or #7"), [["#5", pull(5)], ["#6", pull(6)], ["#7", pull(7)]]);
  assert.deepEqual(hrefs("PRs: #5, #6"), [["#5", pull(5)], ["#6", pull(6)]]);
  assert.deepEqual(hrefs("PRs (#5, #6)"), [["#5", pull(5)], ["#6", pull(6)]]);
  assert.deepEqual(hrefs("PR #1, bug #2 and ticket #3"), [["#1", pull(1)], ["#2", issue(2)], ["#3", issue(3)]]);
  assert.deepEqual(hrefs("issue #5 and merge request #6, #7"), [["#5", issue(5)], ["#6", pull(6)], ["#7", pull(7)]]);
  assert.deepEqual(hrefs("PR #13 and pull request #14"), [["#13", pull(13)], ["#14", pull(14)]]);
  assert.deepEqual(hrefs("two PRs #5 and #6"), [["#5", pull(5)], ["#6", pull(6)]]);
  // A list ends at other words or a sentence end: the next mark reads its own words.
  assert.deepEqual(hrefs("PR #13. #14"), [["#13", pull(13)], ["#14", issue(14)]]);
  assert.deepEqual(hrefs("PR #13 fixes #14"), [["#13", pull(13)], ["#14", issue(14)]]);
  // A keyword reaches over an opening bracket, a colon or a dash, never over a comma, a semicolon or a closing bracket.
  assert.deepEqual(hrefs("Before the PR, #13 must close"), [["#13", issue(13)]]);
  assert.deepEqual(hrefs("the PR; #13"), [["#13", issue(13)]]);
  assert.deepEqual(hrefs("Merged the PR, vedlo/vedlo#12 tracks the bug"), [["vedlo/vedlo#12", issue(12, "vedlo/vedlo")]]);
  assert.deepEqual(hrefs("PR [#13]"), [["#13", pull(13)]]);
  assert.deepEqual(hrefs("PR \u2013 #13"), [["#13", pull(13)]]);
  assert.deepEqual(hrefs("Fixes #3, see PR #4"), [["#3", issue(3)], ["#4", pull(4)]]);
  // `owner/repo#N`: the issue page unless a `PR` word stands right before it.
  assert.deepEqual(hrefs("vedlo/vedlo#1720"), [["vedlo/vedlo#1720", issue(1720, "vedlo/vedlo")]]);
  assert.deepEqual(hrefs("see vedlo/vedlo#1720"), [["vedlo/vedlo#1720", issue(1720, "vedlo/vedlo")]]);
  assert.deepEqual(hrefs("issue vedlo/vedlo#1720"), [["vedlo/vedlo#1720", issue(1720, "vedlo/vedlo")]]);
  assert.deepEqual(hrefs("PR vedlo/vedlo#1720"), [["vedlo/vedlo#1720", pull(1720, "vedlo/vedlo")]]);
  assert.deepEqual(hrefs("PR: vedlo/vedlo#1720"), [["vedlo/vedlo#1720", pull(1720, "vedlo/vedlo")]]);
  assert.deepEqual(hrefs("pull request vedlo/vedlo#1720"), [["vedlo/vedlo#1720", pull(1720, "vedlo/vedlo")]]);
  assert.deepEqual(hrefs("PRs vedlo/vedlo#1 and #2"), [["vedlo/vedlo#1", pull(1, "vedlo/vedlo")], ["#2", pull(2, "vedlo/vedlo")]]);
  assert.deepEqual(hrefs("vedlo/vedlo#1 and PR #2"), [["vedlo/vedlo#1", issue(1, "vedlo/vedlo")], ["#2", pull(2, "vedlo/vedlo")]]);
  // A mark glued to a repo name reads the word before the name.
  assert.deepEqual(hrefs("self-hosted-runner#13"), [["self-hosted-runner#13", issue(13, "agentwatch-sh/self-hosted-runner")]]);
  assert.deepEqual(hrefs("PR self-hosted-runner#13"), [["self-hosted-runner#13", pull(13, "agentwatch-sh/self-hosted-runner")]]);
  // Another repo's mark gets its page too.
  assert.deepEqual(hrefs("self-hosted-runner PR #13 and issue #14"),
    [["#13", pull(13, "agentwatch-sh/self-hosted-runner")], ["#14", issue(14, "agentwatch-sh/self-hosted-runner")]]);
  assert.deepEqual(hrefs("self-hosted-runner bug #13"), [["#13", issue(13, "agentwatch-sh/self-hosted-runner")]]);
  // Left as before: `PR#12` glued is no link; `request #5` alone is no keyword.
  assert.deepEqual(hrefs("PR#12"), []);
  assert.deepEqual(hrefs("request #5"), []);
  console.log("PASS repo refs: the page of a mark (pull request or issue)");
}

// --- Rule 2: words that name no GitHub item give no link ----------------------
{
  const hrefs = (text, c = ctx) => kinds(text, c).filter((k) => k[0] === "issue").map((k) => [k[1], k[2]]);
  const own = (n, page = "issues") => `https://github.com/agentwatch-sh/agentwatch/${page}/${n}`;
  // The operator's report: numbers that are no GitHub items got links.
  assert.deepEqual(hrefs("review #2 found nothing"), []);
  assert.deepEqual(hrefs("item 4 and #5"), []);
  for (const word of ["review", "round", "item", "attempt", "try", "pass", "gate", "phase", "part", "point", "mail", "comment",
    "question", "answer", "choice", "slide", "page", "line", "row", "column", "test", "case", "step", "option", "stage",
    "section", "chapter", "figure", "table", "reviews", "rounds", "items", "tries", "passes", "tests", "cases"]) {
    assert.deepEqual(hrefs(`${word} #3`), [], word);
    assert.deepEqual(hrefs(`${word[0].toUpperCase()}${word.slice(1)} #3`), [], word);
    assert.deepEqual(hrefs(`${word} 2 and #3`), [], `${word}: a list`);
  }
  // A list of numbers that such a word starts: `,`, `&`, `and`, `or` and `#N` go on with it.
  for (const text of ["items 3, 4, #5", "items 3, 4 and #5", "items 3, 4, and #5", "rounds 1 & #2", "attempt 2 or #3",
    "item #4 and #5", "review #2 and #3", "items 3, #4, 5 and #6", "page 1\nand #2"]) {
    assert.deepEqual(hrefs(text), [], text);
  }
  // Only right before the mark, or before its list of numbers: a keyword between makes it a GitHub item.
  assert.deepEqual(hrefs("review PR #4"), [["#4", own(4, "pull")]]);
  assert.deepEqual(hrefs("PR review #2"), []);
  // A mark with its own keyword after one of no GitHub item reads its own words: the list's "no link" stops there.
  assert.deepEqual(hrefs("review #2 and PR #3"), [["#3", own(3, "pull")]]);
  assert.deepEqual(hrefs("item #4 and issue #5"), [["#5", own(5)]]);
  assert.deepEqual(hrefs("round #1, PR #2"), [["#2", own(2, "pull")]]);
  assert.deepEqual(hrefs("review#2 and PR #3"), [["#3", own(3, "pull")]]);
  assert.deepEqual(hrefs("item 4 and PR #5"), [["#5", own(5, "pull")]]);
  assert.deepEqual(hrefs("review #2, #3 and PR #4"), [["#4", own(4, "pull")]]);
  assert.deepEqual(hrefs("provisioner PR #4 and issue #5"), [], "an English word's list keeps its no link");
  assert.deepEqual(hrefs("Fixed the tests and #5"), [["#5", own(5)]], "no number between: no list of numbers");
  assert.deepEqual(hrefs("fixes #4 and #5"), [["#4", own(4)], ["#5", own(5)]]);
  assert.deepEqual(hrefs("2 and #5"), [["#5", own(5)]], "a list with no word before it");
  assert.deepEqual(hrefs("item 4. See #5"), [["#5", own(5)]], "a sentence ends the list");
  // Behind punctuation the word reads as before (`Fixes: #12` is an issue): the punctuation rule.
  assert.deepEqual(hrefs("review: #2"), [["#2", own(2)]]);
  // The list is read back at most twelve words.
  const long = `item ${Array.from({ length: 13 }, (_, i) => i + 1).join(", ")} and #14`;
  assert.deepEqual(hrefs(long), [["#14", own(14)]], long);
  assert.deepEqual(hrefs(`item ${Array.from({ length: 10 }, (_, i) => i + 1).join(", ")} and #14`), []);
  // Good before, and still: no link for these words (an English word may also name another repo).
  for (const text of ["step #3", "option #2", "release #3", "CI run #42", "the #1 priority", "provisioner PR #4"]) {
    assert.deepEqual(hrefs(text), [], text);
  }
  console.log("PASS repo refs: words of no GitHub item, and their lists of numbers");
}

// --- Rule 2: the repos of this box name the repo of a mark --------------------
{
  const known = knownRepoIndex([
    { owner: "agentwatch-sh", repo: "agentwatch", folders: ["agentwatch", "agentwatch-lead"] },
    { owner: "agentwatch-sh", repo: "agent-browser", folders: ["agent-browser", "agent-browser-wt"] },
    { owner: "agentwatch-sh", repo: "chrome-extension", folders: ["chrome-extension"] },
    { owner: "agentwatch-sh", repo: "bead-me-up-scotty", folders: ["bead-me-up-scotty", "scotty-117"] },
    { owner: "agentwatch-sh", repo: "provisioner", folders: ["provisioner"] },
    { owner: "vedlo", repo: "vedlo", folders: ["vedlo"] },
    { owner: "MarketData-App", repo: "code-review-bot", folders: ["code-review-bot"] },
    { owner: "MarketData-App", repo: "api-server", folders: ["mdapi"] },
    // One name, two owners, none the board's: no name. One of the board's owner: that one.
    { owner: "AsyncAlchemist", repo: "tools", folders: ["tools"] },
    { owner: "MarketDataApp", repo: "tools", folders: ["tools"] },
    { owner: "agentwatch-sh", repo: "docs", folders: ["docs"] },
    { owner: "MarketDataApp", repo: "docs", folders: ["docs"] },
    // Words that the rules read as words are never names.
    { owner: "x-org", repo: "review", folders: ["test", "the", "fixes", "PR", "issue", "request", "merge", "and", "item"] },
  ]);
  const box = { ...ctx, known };
  const hrefs = (text, c = box) => kinds(text, c).filter((k) => k[0] === "issue").map((k) => [k[1], k[2]]);
  const gh = (repo, page, n) => `https://github.com/${repo}/${page}/${n}`;
  // The operator's examples.
  assert.deepEqual(hrefs("agent-browser PR #433"), [["#433", gh("agentwatch-sh/agent-browser", "pull", 433)]]);
  assert.deepEqual(hrefs("chrome-extension PR #71"), [["#71", gh("agentwatch-sh/chrome-extension", "pull", 71)]]);
  assert.deepEqual(hrefs("vedlo #1667"), [["#1667", gh("vedlo/vedlo", "issues", 1667)]], "the repo's owner, not the board's");
  assert.deepEqual(hrefs("Scotty PR #117"), [], "no alias beyond a folder and the GitHub name");
  assert.deepEqual(hrefs("bead-me-up-scotty PR #117"), [["#117", gh("agentwatch-sh/bead-me-up-scotty", "pull", 117)]]);
  assert.deepEqual(hrefs("scotty-117 PR #9"), [["#9", gh("agentwatch-sh/bead-me-up-scotty", "pull", 9)]], "a folder name");
  assert.deepEqual(hrefs("mdapi PR #9"), [["#9", gh("MarketData-App/api-server", "pull", 9)]], "a folder of another name");
  assert.deepEqual(hrefs("provisioner PR #4"), [["#4", gh("agentwatch-sh/provisioner", "pull", 4)]], "known: may be English, links");
  assert.deepEqual(hrefs("code-review-bot #4"), [["#4", gh("MarketData-App/code-review-bot", "issues", 4)]], "its real owner");
  assert.deepEqual(hrefs("agentwatch-lead #5"), [["#5", gh("agentwatch-sh/agentwatch", "issues", 5)]], "a folder of the board's repo");
  // Any case; the link takes the repo's own spelling.
  assert.deepEqual(hrefs("Agent-Browser PR #433"), [["#433", gh("agentwatch-sh/agent-browser", "pull", 433)]]);
  assert.deepEqual(hrefs("VEDLO #1667"), [["#1667", gh("vedlo/vedlo", "issues", 1667)]]);
  // Glued, `owner/repo`, with adjectives between, in a list.
  assert.deepEqual(hrefs("vedlo#1667"), [["vedlo#1667", gh("vedlo/vedlo", "issues", 1667)]]);
  assert.deepEqual(hrefs("agent-browser#433"), [["agent-browser#433", gh("agentwatch-sh/agent-browser", "issues", 433)]]);
  assert.deepEqual(hrefs("vedlo/vedlo PR #3"), [["#3", gh("vedlo/vedlo", "pull", 3)]]);
  assert.deepEqual(hrefs("vedlo/vedlo PR #3", ctx), [], "unknown: as before");
  assert.deepEqual(hrefs("agent-browser draft PR #433"), [["#433", gh("agentwatch-sh/agent-browser", "pull", 433)]]);
  assert.deepEqual(hrefs("agent-browser's new PR #433"), [["#433", gh("agentwatch-sh/agent-browser", "pull", 433)]]);
  assert.deepEqual(hrefs("agent-browser PRs #433 and #434"),
    [["#433", gh("agentwatch-sh/agent-browser", "pull", 433)], ["#434", gh("agentwatch-sh/agent-browser", "pull", 434)]]);
  assert.deepEqual(hrefs("vedlo #1667 and agent-browser PR #433"),
    [["#1667", gh("vedlo/vedlo", "issues", 1667)], ["#433", gh("agentwatch-sh/agent-browser", "pull", 433)]]);
  // The other rules stay: behind punctuation or a verb, the mark may be in either repo.
  assert.deepEqual(hrefs("agent-browser (#433)"), []);
  assert.deepEqual(hrefs("agent-browser fixes #12"), []);
  // A name that several repos have: the board repo owner's one, else none.
  assert.deepEqual(hrefs("docs #3"), [["#3", gh("agentwatch-sh/docs", "issues", 3)]]);
  assert.deepEqual(hrefs("tools #3"), []);
  assert.deepEqual(hrefs("AsyncAlchemist/tools #3"), [["#3", gh("AsyncAlchemist/tools", "issues", 3)]], "`owner/repo` is one repo");
  // Words that the rules read as words keep their meaning.
  assert.deepEqual(hrefs("review #2"), []);
  assert.deepEqual(hrefs("test PR #3"), []);
  assert.deepEqual(hrefs("item 4 and #5"), []);
  assert.deepEqual(hrefs("fixes #3"), [["#3", gh("agentwatch-sh/agentwatch", "issues", 3)]]);
  assert.deepEqual(hrefs("the PR #4"), [["#4", gh("agentwatch-sh/agentwatch", "pull", 4)]]);
  assert.deepEqual(hrefs("merge request #5"), [["#5", gh("agentwatch-sh/agentwatch", "pull", 5)]]);
  assert.deepEqual(hrefs("x-org/review #2"), [["#2", gh("x-org/review", "issues", 2)]], "`owner/repo` of such a repo still names it");
  // A word not on the list keeps the rules before.
  for (const text of ["dark-mode PR #7", "step #3", "option #2", "release #3", "CI run #42", "the #1 priority", "Scotty PR #117"]) {
    assert.deepEqual(hrefs(text), [], text);
  }
  assert.deepEqual(hrefs("vedlo/vedlo#1720"), [["vedlo/vedlo#1720", gh("vedlo/vedlo", "issues", 1720)]]);
  // No list (no answer yet, or an old server): as before.
  for (const text of ["agent-browser PR #433", "chrome-extension PR #71", "vedlo #1667", "Scotty PR #117", "provisioner PR #4"]) {
    assert.deepEqual(hrefs(text, ctx), [], text);
    assert.deepEqual(hrefs(text, { ...ctx, known: null }), [], text);
  }
  // No GitHub repo of the board: no mark links, a known name neither.
  assert.deepEqual(hrefs("agent-browser PR #433", { ...box, github: null }), []);
  // The index takes only well-formed entries.
  assert.equal(knownRepoIndex(null), null);
  assert.equal(knownRepoIndex({ repos: [] }), null);
  const index = knownRepoIndex([7, null, "x", { owner: "a/b", repo: "c" }, { owner: "-a", repo: "b" }, { owner: "a-", repo: "b" },
    { owner: "ok", repo: ".." }, { owner: "ok", repo: "a b" }, { owner: 3, repo: "x" },
    { owner: "ok", repo: "fine", folders: "nope" }, { owner: "ok", repo: "fine2", folders: [3, null, "a b", "x", "Good-Name"] }]);
  assert.deepEqual([...index.keys()].sort(), ["fine", "fine2", "good-name", "ok/fine", "ok/fine2"]);
  console.log("PASS repo refs: the repos of this box name a mark's repo");
}

// --- Rule 3: an item id of this board ----------------------------------------
assert.deepEqual(kinds("blocked by age-36g and age-411.14."), [
  ["bead", "age-36g", "/board/p/age?bead=age-36g"],
  ["bead", "age-411.14", "/board/p/age?bead=age-411.14"],
]);
assert.deepEqual(kinds("age-999 x-age-36g age-36g-b"), [], "only whole ids of this board");
assert.deepEqual(kinds("age-36g", { ...ctx, isBead: undefined }), []);

// --- All together, in their own places ----------------------------------------
assert.deepEqual(kinds("README.md:3 fixes #9 in 55e6b91 for age-36g").map((k) => k[0]), ["path", "issue", "commit", "bead"]);

// --- Inline code: the whole content must be one reference ---------------------
assert.equal(wholeRef(" agentwatch/daemon/no_dump.py:68 ", ctx)?.kind, "path");
assert.equal(wholeRef("55e6b91", ctx)?.kind, "commit");
assert.equal(wholeRef("git show 55e6b91", ctx), null);
assert.equal(wholeRef("age-36g", ctx)?.kind, "bead");

// --- GitHub slug and the file link -------------------------------------------
assert.deepEqual(parseGithubSlug("agentwatch-sh/agentwatch"), { owner: "agentwatch-sh", repo: "agentwatch" });
for (const bad of [null, "", "a", "a/b/c", "a/..", "-a/b", "a b/c", 7]) assert.equal(parseGithubSlug(bad), null, String(bad));
assert.equal(fillFileLink("/f?path={path}&line={line}", { path: "a b/c#d.md", line: null, column: null }), "/f?path=a%20b%2Fc%23d.md&line=");
for (const bad of ["//evil.example/{path}", "javascript:alert(1)//{path}", "/\\evil/{path}", "relative/{path}", ""]) {
  assert.equal(fillFileLink(bad, { path: "README.md", line: 1, column: null }), null, bad);
}
assert.equal(fillFileLink("https://box.example/f?p={path}", { path: "README.md", line: 1, column: null }), "https://box.example/f?p=README.md");
assert.equal(isSafeRefHref("/board/p/age?bead=age-36g"), true);
assert.equal(isSafeRefHref("//evil.example/x"), false);
assert.equal(isSafeRefHref("javascript:alert(1)"), false);
console.log("PASS repo refs: paths, commits, issues, board ids, inline code, the file link");

// --- The Markdown plugin -------------------------------------------------------
function links(markdown, c = ctx, unknown) {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkRepoRefs, { ctx: c, unknown });
  const tree = processor.runSync(processor.parse(markdown));
  const out = [];
  (function walk(node, inCode) {
    if (node.type === "link") {
      const text = node.children.map((child) => child.value ?? child.children?.map((x) => x.value).join("")).join("");
      out.push({ url: node.url, text, ref: node.data?.hProperties?.dataRepoRef ?? null, code: node.children[0]?.type === "inlineCode" });
    }
    for (const child of node.children ?? []) walk(child, inCode || node.type === "code");
  })(tree, false);
  return out;
}
const md = [
  "See agentwatch/daemon/no_dump.py:68 and `README.md` and `55e6b91`, #654, age-36g.",
  "",
  "```",
  "agentwatch/daemon/no_dump.py:68 55e6b91 #654 age-36g",
  "```",
  "",
  "    README.md in an indented block",
  "",
  "A [README.md link](https://example.com/README.md) and https://github.com/x/y/commit/55e6b91 stay as they are.",
  "",
  "| File | Commit |",
  "| --- | --- |",
  "| README.md | 55e6b91 |",
  "",
  "`git show 55e6b91` stays code.",
].join("\n");
const found = links(md);
assert.deepEqual(found.map((l) => [l.ref, l.text, l.code]), [
  ["path", "agentwatch/daemon/no_dump.py:68", false],
  ["path", "README.md", true],
  ["commit", "55e6b91", true],
  ["issue", "#654", false],
  ["bead", "age-36g", false],
  [null, "README.md link", false],
  [null, "https://github.com/x/y/commit/55e6b91", false],
  ["path", "README.md", false],
  ["commit", "55e6b91", false],
], "fenced and indented code stays plain; links stay as written; tables link");
// No context at all: nothing changes.
assert.deepEqual(links("README.md 55e6b91 #654 age-36g", { github: null }), []);
// The name before an issue mark can be in inline code, bold or a link, and
// the mark in bold or inline code: the plugin reads the inline nodes before.
{
  const issues = (markdown) => links(markdown).filter((l) => l.ref === "issue").map((l) => [l.text, l.url, l.code]);
  const runner = (n, page = "issues") => `https://github.com/agentwatch-sh/self-hosted-runner/${page}/${n}`;
  const own = (n, page = "issues") => `https://github.com/agentwatch-sh/agentwatch/${page}/${n}`;
  assert.deepEqual(issues("`self-hosted-runner` PR #13"), [["#13", runner(13, "pull"), false]]);
  assert.deepEqual(issues("**self-hosted-runner** PR #13"), [["#13", runner(13, "pull"), false]]);
  assert.deepEqual(issues("**self-hosted-runner PR** #13"), [["#13", runner(13, "pull"), false]]);
  assert.deepEqual(issues("self-hosted-runner **PR** #13"), [["#13", runner(13, "pull"), false]]);
  assert.deepEqual(issues("[self-hosted-runner](https://example.com) PR #13"), [["#13", runner(13, "pull"), false]]);
  assert.deepEqual(issues("`self-hosted-runner`#13"), [["#13", runner(13), false]]);
  assert.deepEqual(issues("`brendan-appstart/bead-me-up-scotty`#95"), [["#95", "https://github.com/brendan-appstart/bead-me-up-scotty/issues/95", false]]);
  assert.deepEqual(issues("self-hosted-runner PR **#13**"), [["#13", runner(13, "pull"), false]]);
  assert.deepEqual(issues("self-hosted-runner PR `#13`"), [["#13", runner(13, "pull"), true]]);
  assert.deepEqual(issues("**self-hosted-runner PR #13** and #14"), [["#13", runner(13, "pull"), false], ["#14", runner(14, "pull"), false]]);
  assert.deepEqual(issues("**Fixes** #13"), [["#13", own(13), false]]);
  assert.deepEqual(issues("**Fixed**#13"), [["#13", own(13), false]]);
  assert.deepEqual(issues("**Note:** #13"), [["#13", own(13), false]]);
  assert.deepEqual(issues("PR `#13`"), [["#13", own(13, "pull"), true]]);
  // The keyword, a list of numbers and `owner/repo` can stand in the nodes before.
  assert.deepEqual(issues("**PRs** #5 and #6"), [["#5", own(5, "pull"), false], ["#6", own(6, "pull"), false]]);
  assert.deepEqual(issues("`PR` vedlo/vedlo#3"), [["vedlo/vedlo#3", "https://github.com/vedlo/vedlo/pull/3", false]]);
  assert.deepEqual(issues("**PR** `vedlo/vedlo`#3"), [["#3", "https://github.com/vedlo/vedlo/pull/3", false]]);
  assert.deepEqual(issues("**review** #2"), []);
  assert.deepEqual(issues("**review**#2"), []);
  assert.deepEqual(issues("**item 4** and #5"), []);
  assert.deepEqual(issues("`step` #3"), []);
  assert.deepEqual(issues("`step`#3"), []);
  assert.deepEqual(issues("step `#3`"), []);
  // A block or a line break before is no name: each paragraph starts afresh.
  assert.deepEqual(issues("self-hosted-runner\n\n#13"), [["#13", own(13), false]]);
  assert.deepEqual(issues("- self-hosted-runner\n- #13"), [["#13", own(13), false]]);
  assert.deepEqual(issues("self-hosted-runner\\\n#13"), [["#13", own(13), false]]);
}
// Unknown paths are reported by the plugin too.
{
  const unknown = new Set();
  links("unknown/q.py and `unknown/r.py`", ctx, unknown);
  assert.deepEqual([...unknown].sort(), ["unknown/q.py", "unknown/r.py"]);
}
console.log("PASS remark repo refs: text, inline code, fenced code, links, tables");

// --- The provider source: one context fetch, batched path checks, a cache ---
{
  const { RefsSource, REFS_TTL_MS } = await import("../lib/repo-refs.ts");
  const calls = [];
  let now = 1_000_000;
  let fail = false;
  const fetcher = async (url) => {
    calls.push(url);
    if (fail) return { ok: false, json: async () => ({}) };
    const asked = new URL(url, "https://box.example").searchParams.getAll("path");
    return { ok: true, json: async () => ({ s: "ok", data: { github: "agentwatch-sh/agentwatch",
      file_link: "/board-file/selden/age?path={path}&line={line}&col={column}", files: asked.filter((p) => files.has(p)) } }) };
  };
  const later = [];
  const source = new RefsSource("/api/board/refs/selden/age", { fetcher, now: () => now, schedule: (fn) => later.push(fn) });
  let bumps = 0;
  source.subscribe(() => { bumps += 1; });
  assert.equal(source.github, null, "nothing is known before the first answer");
  await source.ready;
  assert.deepEqual(source.github, { owner: "agentwatch-sh", repo: "agentwatch" });
  assert.equal(source.fileHref({ path: "README.md", line: 3, column: null }), "/board-file/selden/age?path=README.md&line=3&col=");
  assert.equal(calls.length, 1);
  assert.equal(source.isFile("README.md"), undefined);
  source.request(["README.md", "nope.md", "README.md"]);
  source.request(["agentwatch/daemon/no_dump.py"]);
  assert.equal(calls.length, 1, "paths wait for one batch");
  later.shift()();
  await source.idle();
  assert.equal(calls.length, 2, "one request for the batch");
  assert.deepEqual(new URL(calls[1], "https://box.example").searchParams.getAll("path"), ["README.md", "nope.md", "agentwatch/daemon/no_dump.py"]);
  assert.equal(source.isFile("README.md"), true);
  assert.equal(source.isFile("nope.md"), false);
  assert.ok(bumps >= 2, "subscribers hear each answer");
  source.request(["README.md"]);
  assert.equal(later.length, 0, "a known path is not asked again");
  now += REFS_TTL_MS + 1;
  assert.equal(source.isFile("README.md"), true, "a stale answer still shows");
  source.request(["README.md"]);
  assert.equal(later.length, 1, "a stale path is asked again");
  fail = true;
  later.shift()();
  await source.idle();
  assert.equal(source.isFile("README.md"), true, "a failed check keeps the last answer");
  assert.deepEqual(source.github, { owner: "agentwatch-sh", repo: "agentwatch" }, "a failed check keeps the context");
  // A source whose provider never answers links nothing.
  const dead = new RefsSource("/x", { fetcher: async () => { throw new Error("down"); }, now: () => now, schedule: (fn) => fn() });
  await dead.ready;
  assert.equal(dead.github, null);
  assert.equal(dead.fileHref({ path: "README.md", line: null, column: null }), null);
  // A provider that names a bad link or repo is ignored.
  const bad = new RefsSource("/x", { fetcher: async () => ({ ok: true, json: async () => ({ data: { github: "a/b/c", file_link: "//evil/{path}", files: [] } }) }), now: () => now, schedule: (fn) => fn() });
  await bad.ready;
  assert.equal(bad.github, null);
  assert.equal(bad.fileHref({ path: "README.md", line: null, column: null }), null);
  console.log("PASS refs source: context, batching, cache, stale answers, failures");
}

// --- A failed answer starts no request loop (review of age-62v) ---------------
// The renderer asks for its unknown paths after every render, and an answer
// renders again. A failed answer must change nothing (no render) and a failed
// path waits a backoff (REFS_RETRY_MS, doubling, at most REFS_TTL_MS) before it
// is asked again; a provider with no file link has no path asked at all.
{
  const { RefsSource, REFS_TTL_MS, REFS_RETRY_MS, retryDelay, sourceRefContext } = await import("../lib/repo-refs.ts");
  assert.deepEqual([1, 2, 3, 4, 5, 6, 50].map(retryDelay),
    [REFS_RETRY_MS, 2 * REFS_RETRY_MS, 4 * REFS_RETRY_MS, 8 * REFS_RETRY_MS, REFS_TTL_MS, REFS_TTL_MS, REFS_TTL_MS]);
  const render = (source, text, extra = {}) => {
    // What DescriptionContent does: the context from the source, a render, then
    // request(unknown) after every render, also when no path is collected (a
    // failed context is asked again there).
    const unknown = new Set();
    links(text, { ...sourceRefContext(source), isBead: ctx.isBead, beadHref: ctx.beadHref, ...extra }, unknown);
    if (source) source.request(unknown);
    return unknown;
  };
  const TEXT = "See README.md and agentwatch/daemon/no_dump.py:68, then 55e6b91.";
  const CONTEXT = { github: "agentwatch-sh/agentwatch", file_link: "/f?path={path}&line={line}&col={column}", files: [] };
  const asked = (url) => new URL(url, "https://box.example").searchParams.getAll("path");

  // 1. A fetcher that always fails, asked again after every round.
  {
    let now = 5_000_000;
    let calls = 0;
    const failing = new RefsSource("/x", { fetcher: async () => { calls += 1; return { ok: false, json: async () => ({}) }; },
      now: () => now, schedule: (fn) => fn() });
    let bumps = 0;
    failing.subscribe(() => { bumps += 1; });
    await failing.ready;
    for (let round = 0; round < 500; round += 1) {
      failing.request(["README.md", "nope.md"]);
      await failing.idle();
    }
    assert.equal(calls, 2, "the context once and the paths once while no time passes");
    assert.equal(bumps, 0, "a failure changes nothing, so it renders nothing");
    // 300 s of rounds, 100 ms apart: the paths and the failed context are each
    // asked again at +5, +15, +35, +75, +135, +195 and +255 s.
    for (let round = 0; round < 3000; round += 1) {
      now += 100;
      failing.request(["README.md", "nope.md"]);
      await failing.idle();
    }
    assert.equal(calls, 2 + 7 + 7, "a bounded number of asks: the backoff grows to REFS_TTL_MS");
    assert.equal(bumps, 0);
  }

  // 2. The context answers; every path check fails (a 502, a 401, the gateway gone).
  //    Rounds of render + request, each answer rendering again, as the page does.
  for (const failure of ["status", "throw", "no-links"]) {
    let now = 7_000_000;
    let pathCalls = 0;
    const source = new RefsSource("/y", {
      fetcher: async (url) => {
        if (!asked(url).length) return { ok: true, json: async () => ({ s: "ok", data: CONTEXT }) };
        pathCalls += 1;
        if (failure === "throw") throw new Error("down");
        if (failure === "status") return { ok: false, json: async () => ({ s: "error" }) };
        // The gateway's no-links answer: the daemon is gone for now.
        return { ok: true, json: async () => ({ s: "ok", data: { github: null, file_link: null, files: [] } }) };
      },
      now: () => now, schedule: (fn) => fn(),
    });
    let renders = 0;
    source.subscribe(() => { renders += 1; });
    await source.ready;
    assert.equal(renders, 1, "the context answer renders once");
    for (let round = 0; round < 500; round += 1) {
      render(source, TEXT);
      await source.idle();
    }
    assert.equal(pathCalls, 1, `${failure}: one path check, not a loop`);
    assert.equal(renders, 1, `${failure}: a failed check renders nothing`);
    assert.deepEqual(source.github, { owner: "agentwatch-sh", repo: "agentwatch" }, `${failure}: the context stays`);
    assert.equal(source.fileLink, CONTEXT.file_link, `${failure}: the file link stays`);
    now += retryDelay(1);
    render(source, TEXT);
    await source.idle();
    assert.equal(pathCalls, 2, `${failure}: asked again after the backoff`);
  }

  // 3. A stale answer whose refresh fails keeps showing and waits the backoff too.
  //    The renderer collects a stale path as it collects an unknown one.
  {
    let now = 9_000_000;
    let fail = false;
    let pathCalls = 0;
    const source = new RefsSource("/z", {
      fetcher: async (url) => {
        const paths = asked(url);
        if (!paths.length) return { ok: true, json: async () => ({ data: CONTEXT }) };
        pathCalls += 1;
        if (fail) return { ok: false, json: async () => ({}) };
        // A path batch answer may leave out the repo (the provider reads the remotes only for the context).
        return { ok: true, json: async () => ({ data: { file_link: CONTEXT.file_link, files: paths.filter((p) => files.has(p)) } }) };
      },
      now: () => now, schedule: (fn) => fn(),
    });
    await source.ready;
    render(source, TEXT);
    await source.idle();
    assert.equal(source.isFile("README.md"), true);
    assert.deepEqual(source.github, { owner: "agentwatch-sh", repo: "agentwatch" }, "a path answer without github keeps the repo");
    let renders = 0;
    source.subscribe(() => { renders += 1; });
    render(source, TEXT);
    await source.idle();
    assert.equal(pathCalls, 1, "fresh answers are not asked again");
    now += REFS_TTL_MS + 1;
    fail = true;
    for (let round = 0; round < 200; round += 1) {
      render(source, TEXT);
      await source.idle();
    }
    assert.equal(pathCalls, 2, "a stale path whose refresh failed waits the backoff");
    assert.equal(source.isFile("README.md"), true, "the stale answer still shows");
    assert.equal(renders, 0);
    // The same answer again changes nothing: no render.
    fail = false;
    now += REFS_TTL_MS + 1;
    render(source, TEXT);
    await source.idle();
    assert.equal(pathCalls, 3);
    assert.equal(renders, 0, "an answer that changes nothing renders nothing");
  }

  // 4. A provider that never answered collects no paths: nothing to ask.
  {
    const hanging = new RefsSource("/never", { fetcher: () => new Promise(() => {}), schedule: (fn) => fn() });
    const failed = new RefsSource("/failed", { fetcher: async () => { throw new Error("down"); }, schedule: (fn) => fn() });
    await failed.ready;
    const empty = new RefsSource("/empty", { fetcher: async () => ({ ok: true, json: async () => ({ data: { github: null, file_link: null, files: [] } }) }),
      schedule: (fn) => fn() });
    await empty.ready;
    for (const source of [hanging, failed, empty, null]) {
      assert.deepEqual(sourceRefContext(source), { github: null, isFile: null, isStale: null, fileHref: null });
      assert.equal(render(source, TEXT).size, 0, "no path is collected before a file link is known");
    }
    // The links that need no provider still work.
    assert.deepEqual(links("age-36g and README.md", { ...sourceRefContext(hanging), isBead: ctx.isBead, beadHref: ctx.beadHref })
      .map((l) => l.ref), ["bead"]);
    // A context with a file link collects them.
    const ready = new RefsSource("/ok", { fetcher: async () => ({ ok: true, json: async () => ({ data: CONTEXT }) }), schedule: () => {} });
    await ready.ready;
    assert.deepEqual([...render(ready, TEXT)].sort(), ["README.md", "agentwatch/daemon/no_dump.py"]);
  }
  console.log("PASS refs source: no request loop after a failure; no paths before a file link");
}

// --- A failed context is asked again (review 2 of age-62v) ----------------------
// A board page stays open for days (the iPhone and iPad app). Its first render
// can fall in a gateway restart (a 502, no answer) or before the user's daemon
// is back (the no-links answer). Such a context, and a context with no file
// link and no GitHub repo, is a failure: it waits retryDelay as a path does, and
// the next render after the wait asks it again.
{
  const { RefsSource, REFS_TTL_MS, retryDelay, sourceRefContext } = await import("../lib/repo-refs.ts");
  const render = (source, text) => {
    const unknown = new Set();
    links(text, { ...sourceRefContext(source), isBead: ctx.isBead, beadHref: ctx.beadHref }, unknown);
    if (source) source.request(unknown);
    return unknown;
  };
  const TEXT = "See README.md and agentwatch/daemon/no_dump.py:68, then 55e6b91.";
  const CONTEXT = { github: "agentwatch-sh/agentwatch", file_link: "/f?path={path}&line={line}&col={column}", files: [] };
  const asked = (url) => new URL(url, "https://box.example").searchParams.getAll("path");
  const failed = (failure) => {
    if (failure === "throw") throw new Error("down");
    if (failure === "status") return { ok: false, json: async () => ({ s: "error" }) };
    // The gateway's no-links answer (the daemon not back yet), or a context
    // that names no valid link and no valid repo.
    const data = failure === "no-links" ? { github: null, file_link: null, files: [] }
      : { github: "a/b/c", file_link: "//evil/{path}", files: [] };
    return { ok: true, json: async () => ({ s: "ok", data }) };
  };

  // 1. The context fails, then answers after retryDelay(1): one render, then the links.
  for (const failure of ["status", "throw", "no-links", "bad"]) {
    let now = 11_000_000;
    let down = true;
    const contextCalls = [];
    const pathCalls = [];
    const source = new RefsSource("/ctx", {
      fetcher: async (url) => {
        const paths = asked(url);
        (paths.length ? pathCalls : contextCalls).push(now);
        if (!paths.length && down) return failed(failure);
        return { ok: true, json: async () => ({ s: "ok", data: { ...CONTEXT, files: paths.filter((p) => files.has(p)) } }) };
      },
      now: () => now, schedule: (fn) => fn(),
    });
    let bumps = 0;
    source.subscribe(() => { bumps += 1; });
    await source.ready;
    assert.equal(source.github, null, `${failure}: nothing known`);
    for (let round = 0; round < 300; round += 1) {
      assert.equal(render(source, TEXT).size, 0, `${failure}: no path before a file link`);
      await source.idle();
    }
    assert.equal(contextCalls.length, 1, `${failure}: not asked again inside the backoff`);
    assert.equal(bumps, 0, `${failure}: a failed context renders nothing`);
    down = false;
    now += retryDelay(1) - 1;
    render(source, TEXT);
    await source.idle();
    assert.equal(contextCalls.length, 1, `${failure}: still inside the backoff`);
    now += 1;
    render(source, TEXT);
    await source.idle();
    assert.equal(contextCalls.length, 2, `${failure}: the next render after retryDelay(1) asks the context again`);
    assert.equal(bumps, 1, `${failure}: exactly one render for the context answer`);
    assert.deepEqual(source.github, { owner: "agentwatch-sh", repo: "agentwatch" });
    assert.equal(source.fileLink, CONTEXT.file_link);
    // The render the answer causes collects the paths, and they are asked.
    assert.deepEqual([...render(source, TEXT)].sort(), ["README.md", "agentwatch/daemon/no_dump.py"]);
    await source.idle();
    assert.equal(pathCalls.length, 1);
    assert.equal(bumps, 2, "the path answer renders once");
    // A context that answered is never asked again.
    for (let round = 0; round < 50; round += 1) {
      now += REFS_TTL_MS;
      render(source, "no paths here");
      await source.idle();
    }
    assert.equal(contextCalls.length, 2, `${failure}: an answered context is not asked again`);
  }

  // 2. A context that keeps failing makes a bounded number of calls over many renders.
  for (const failure of ["status", "throw", "no-links", "bad"]) {
    let now = 13_000_000;
    let calls = 0;
    const source = new RefsSource("/down", {
      fetcher: async (url) => { calls += 1; assert.deepEqual(asked(url), []); return failed(failure); },
      now: () => now, schedule: (fn) => fn(),
    });
    let bumps = 0;
    source.subscribe(() => { bumps += 1; });
    await source.ready;
    // 300 s of renders, 100 ms apart: asked again at +5, +15, +35, +75, +135, +195 and +255 s.
    for (let round = 0; round < 3000; round += 1) {
      now += 100;
      render(source, TEXT);
      await source.idle();
    }
    assert.equal(calls, 1 + 7, `${failure}: a bounded number of context calls`);
    assert.equal(bumps, 0, `${failure}: nothing renders`);
  }

  // 3. A context with a repo and no file link (no checkout on this box), or with
  //    a file link and no repo, is an answer: it is not asked again.
  for (const data of [{ github: "agentwatch-sh/agentwatch", file_link: null, files: [] }, { github: null, file_link: CONTEXT.file_link, files: [] }]) {
    let now = 15_000_000;
    let calls = 0;
    const source = new RefsSource("/half", {
      fetcher: async (url) => { calls += 1; return { ok: true, json: async () => ({ s: "ok", data: asked(url).length ? CONTEXT : data }) }; },
      now: () => now, schedule: (fn) => fn(),
    });
    await source.ready;
    for (let round = 0; round < 100; round += 1) {
      now += REFS_TTL_MS;
      render(source, "no paths here");
      await source.idle();
    }
    assert.equal(calls, 1, "a context with a repo or a file link is not asked again");
  }

  // 4. A context in flight is not asked twice.
  {
    let calls = 0;
    let release;
    const source = new RefsSource("/slow", {
      fetcher: () => { calls += 1; return new Promise((resolve) => { release = resolve; }); },
      now: () => 17_000_000 + calls * REFS_TTL_MS, schedule: (fn) => fn(),
    });
    for (let round = 0; round < 20; round += 1) render(source, TEXT);
    assert.equal(calls, 1, "the first context call is still in flight");
    release({ ok: true, json: async () => ({ data: CONTEXT }) });
    await source.ready;
    assert.equal(source.fileLink, CONTEXT.file_link);
  }
  console.log("PASS refs source: a failed context is asked again after its backoff, a bounded number of times");
}

// --- A stale answer is asked again (review 2 of age-62v) ------------------------
// An answer is fresh for REFS_TTL_MS. The renderer collects a path with a stale
// answer too, and the page asks it again; the stale answer still shows until a
// new one comes. A fresh answer is not collected.
{
  const { RefsSource, REFS_TTL_MS, retryDelay, sourceRefContext } = await import("../lib/repo-refs.ts");
  const CONTEXT = { github: "agentwatch-sh/agentwatch", file_link: "/f?path={path}&line={line}&col={column}", files: [] };
  const asked = (url) => new URL(url, "https://box.example").searchParams.getAll("path");
  let now = 19_000_000;
  const onDisk = new Set(["README.md"]);
  let fail = false;
  const pathCalls = [];
  const source = new RefsSource("/stale", {
    fetcher: async (url) => {
      const paths = asked(url);
      if (!paths.length) return { ok: true, json: async () => ({ data: CONTEXT }) };
      pathCalls.push(paths);
      if (fail) return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => ({ data: { file_link: CONTEXT.file_link, files: paths.filter((p) => onDisk.has(p)) } }) };
    },
    now: () => now, schedule: (fn) => fn(),
  });
  const render = (text) => {
    const unknown = new Set();
    const found = links(text, { ...sourceRefContext(source), isBead: ctx.isBead, beadHref: ctx.beadHref }, unknown);
    source.request(unknown);
    return { unknown, found };
  };
  await source.ready;
  const TEXT = "README.md and docs/new.md";
  render(TEXT);
  await source.idle();
  assert.deepEqual(pathCalls, [["README.md", "docs/new.md"]]);
  let view = render(TEXT);
  assert.deepEqual([...view.unknown], [], "fresh answers are not collected");
  assert.deepEqual(view.found.map((l) => l.text), ["README.md"]);
  now += REFS_TTL_MS - 1;
  assert.deepEqual([...render(TEXT).unknown], [], "still fresh");
  await source.idle();
  assert.equal(pathCalls.length, 1);
  // The answer goes stale: a render collects both paths and asks them again;
  // the stale link still shows meanwhile.
  now += 1;
  onDisk.add("docs/new.md");
  onDisk.delete("README.md");
  let renders = 0;
  source.subscribe(() => { renders += 1; });
  view = render(TEXT);
  assert.deepEqual([...view.unknown].sort(), ["README.md", "docs/new.md"], "a stale answer is collected");
  assert.deepEqual(view.found.map((l) => l.text), ["README.md"], "the stale link shows until a new answer");
  await source.idle();
  assert.deepEqual(pathCalls[1], ["README.md", "docs/new.md"], "both asked again");
  assert.equal(renders, 1, "a changed answer renders once");
  view = render(TEXT);
  assert.deepEqual(view.found.map((l) => l.text), ["docs/new.md"], "a file made later links; a file gone unlinks");
  assert.deepEqual([...view.unknown], []);
  // A stale refresh that fails waits the backoff: many renders, few calls.
  now += REFS_TTL_MS;
  fail = true;
  const before = pathCalls.length;
  for (let round = 0; round < 500; round += 1) {
    render(TEXT);
    await source.idle();
  }
  assert.equal(pathCalls.length, before + 1, "one refresh, then the backoff");
  assert.deepEqual(render(TEXT).found.map((l) => l.text), ["docs/new.md"], "the stale answer still shows");
  now += retryDelay(1);
  render(TEXT);
  await source.idle();
  assert.equal(pathCalls.length, before + 2, "asked again after the backoff");
  console.log("PASS refs source: a stale answer is collected and asked again; a fresh one is not");
}

// --- The list of this box's repos: asked once; a failure waits its backoff ------
{
  const { KnownReposSource, retryDelay } = await import("../lib/repo-refs.ts");
  const LIST = [{ owner: "agentwatch-sh", repo: "agent-browser", folders: ["agent-browser"] }];
  const answer = (body) => async () => ({ ok: true, json: async () => body });
  // One answer: the index; the source is not asked again, also not after a long time.
  {
    let now = 1_000;
    let calls = 0;
    const source = new KnownReposSource("/board/api/known-repos", { fetcher: async (url) => {
      calls += 1;
      assert.equal(url, "/board/api/known-repos");
      return answer({ repos: LIST })();
    }, now: () => now });
    let bumps = 0;
    source.subscribe(() => { bumps += 1; });
    assert.equal(source.index, null, "nothing is known before the answer");
    await source.ready;
    assert.equal(calls, 1);
    assert.equal(bumps, 1, "one render for the answer");
    assert.equal(source.getVersion(), 1);
    assert.deepEqual(findRefs("agent-browser PR #433", { ...ctx, known: source.index }).map((r) => r.href),
      ["https://github.com/agentwatch-sh/agent-browser/pull/433"]);
    now += 10 * 60_000;
    for (let i = 0; i < 50; i += 1) source.request();
    assert.equal(calls, 1, "a list that came is not asked again");
  }
  // The gateway's envelope (`{data: {repos}}`) and an empty list are answers too.
  {
    const wrapped = new KnownReposSource("/k", { fetcher: answer({ s: "ok", data: { repos: LIST } }) });
    await wrapped.ready;
    assert.ok(wrapped.index?.has("agent-browser"));
    let calls = 0;
    const empty = new KnownReposSource("/k", { fetcher: async () => { calls += 1; return answer({ repos: [] })(); }, now: () => 9e12 });
    await empty.ready;
    assert.equal(empty.index?.size, 0);
    empty.request();
    assert.equal(calls, 1, "an empty list is an answer");
  }
  // A failure (an error status, a throw, no list) changes nothing and waits its backoff.
  for (const fetcher of [async () => ({ ok: false, json: async () => ({}) }), async () => { throw new Error("down"); },
    answer({ repos: "nope" }), answer(null), answer({ data: { files: [] } })]) {
    let now = 50_000;
    let calls = 0;
    let good = false;
    const source = new KnownReposSource("/k", { fetcher: async (url) => { calls += 1; return good ? answer({ repos: LIST })() : fetcher(url); },
      now: () => now });
    let bumps = 0;
    source.subscribe(() => { bumps += 1; });
    await source.ready;
    assert.equal(source.index, null);
    assert.equal(bumps, 0, "a failure does not render");
    for (let i = 0; i < 100; i += 1) source.request();
    assert.equal(calls, 1, "no request loop inside the backoff");
    now += retryDelay(1);
    source.request();
    source.request();
    assert.equal(calls, 2, "asked again once after the backoff");
    await new Promise((resolve) => setTimeout(resolve, 0));
    now += retryDelay(1);
    source.request();
    assert.equal(calls, 2, "the second backoff is longer");
    now += retryDelay(2);
    good = true;
    source.request();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls, 3);
    assert.ok(source.index?.has("agent-browser"), "a later answer is used");
    assert.equal(bumps, 1);
  }
  console.log("PASS known repos source: asked once, a failure waits its backoff, no request loop");
}
