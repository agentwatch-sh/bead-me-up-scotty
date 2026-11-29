// One answer takes one slot of the board's bd queue (agentwatch board age-6mk).
// Pure checks with a fake bd that logs its calls: the exact calls of a Needs You
// answer and of a To Review Accept and Reverse, a list request made during an
// answer runs its export after it, an answer is written once also when it is sent
// again after a failed close, and every bd call has a time limit, so a hung step
// releases the slot. The last part runs a real child process (a sleeping fake bd
// in a temporary folder); no server, no board, no bd.
import assert from "node:assert/strict";
import * as childProcess from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import util from "node:util";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(name, stubs, cache = new Map()) {
  if (cache.has(name)) return cache.get(name);
  const exports = {};
  cache.set(name, exports);
  const code = ts.transpileModule(fs.readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const resolve = (id) => (id in stubs ? stubs[id] : id.startsWith("./") ? load(id.slice(2), stubs, cache) : require(id));
  vm.runInNewContext(code, { exports, require: resolve, process, console, Error, Object, Date, Array, Map, Set, Promise, JSON, String, Number, TextEncoder, setTimeout }, { filename: name });
  return exports;
}

const ACTOR = "human:test";
const MANAGER = "manager:box/m";

// ---- A fake bd on one item: each call takes a few ms, is logged when it starts and ends ----
const log = [];
const options = [];
let item;
const fail = new Set();
// bd's own refusal, as plain stderr (bd writes no JSON error without --json): a
// command name maps to its stderr. "close" refuses only a plain close, "close --force"
// only a forced one. The exec error's message quotes the argv, as node's does.
const refusals = new Map();
// Other items that `bd show ID` reads (the blockers of a blocked question); an id in `missing`
// is not found (bd answers an empty list). Any other id shows the question.
let others = {};
const missing = new Set();
let now = 0;
// A fake clock in seconds, for the comments' times: at() takes the next second.
const iso = (s) => new Date(Date.UTC(2026, 10, 10, 12, 0, 0) + s * 1000).toISOString();
const at = () => iso(now++);
const shown = () => ({ ...item, comments: undefined, comment_count: item.comments.length });
function fakeExecFile() { throw new Error("only the promisified form is used"); }
fakeExecFile[util.promisify.custom] = async (bin, args, opts) => {
  const call = [...args]; // a copy in this realm: the module runs in a vm context
  options.push({ timeout: opts?.timeout });
  log.push(["start", call]);
  await new Promise((done) => setTimeout(done, 15));
  log.push(["end", call]);
  // A command fails when named; "mark" fails only the click's mark, "cleanup" only an unset of metadata.
  const isMark = call[0] === "update" && call.some((a) => a.startsWith("scotty.answer_click="));
  const isCleanup = call[0] === "update" && call.includes("--unset-metadata");
  // "final-show" fails only a show after the first of this answer: the read after the close.
  const isFinalShow = call[0] === "show" && log.filter(([when, c]) => when === "start" && c[0] === "show").length > 1;
  if (fail.has(call[0]) || (isMark && fail.has("mark")) || (isCleanup && fail.has("cleanup")) || (isFinalShow && fail.has("final-show"))) {
    const error = new Error("bd failed");
    error.stderr = JSON.stringify({ error: `${call[0]} refused`, code: "refused" });
    throw error;
  }
  const refusal = call[0] === "close" && call.includes("--force") ? "close --force" : call[0];
  if (refusals.has(refusal)) {
    const error = Object.assign(new Error(`Command failed: bd ${call.join(" ")}`), { code: 1, stderr: refusals.get(refusal) });
    throw error;
  }
  const actor = opts?.env?.BEADS_ACTOR;
  switch (call[0]) {
    case "show":
      if (missing.has(call[1])) return { stdout: JSON.stringify({ data: [] }), stderr: "" };
      if (call[1] in others) return { stdout: JSON.stringify({ data: [others[call[1]]] }), stderr: "" };
      return { stdout: JSON.stringify({ data: [shown()] }), stderr: "" };
    case "comments": return { stdout: JSON.stringify({ data: item.comments }), stderr: "" };
    case "export": return { stdout: JSON.stringify(shown()) + "\n", stderr: "" };
    case "comment": item = { ...item, comments: [...item.comments, { author: actor, text: call.slice(3).join(" "), created_at: at() }] }; break;
    case "close": item = { ...item, status: "closed", close_reason: call[3], closed_at: at() }; break;
    case "reopen": item = { ...item, status: "open", close_reason: null, closed_at: null }; break;
    case "update": {
      const metadata = { ...(item.metadata ?? {}) };
      let labels = item.labels;
      for (let i = 2; i < call.length; i += 2) {
        if (call[i] === "--unset-metadata") delete metadata[call[i + 1]];
        if (call[i] === "--set-metadata") { const [k, ...v] = call[i + 1].split("="); metadata[k] = v.join("="); }
        if (call[i] === "--remove-label") labels = labels.filter((l) => l !== call[i + 1]);
      }
      item = { ...item, metadata, labels };
      break;
    }
  }
  return { stdout: "", stderr: "" };
};
const stubs = { "server-only": {}, "node:child_process": { execFile: fakeExecFile } };
const cache = new Map();
const { createBdStore } = load("bd", stubs, cache);
const { answerHuman } = load("human-answer", stubs, cache);
const { answerReview } = load("review-answer", stubs, cache);
const store = createBdStore("/nonexistent-repo");

const question = (metadata = {}, comments = []) => ({ id: "q-1", title: "Q", status: "open", issue_type: "task", priority: 2, labels: ["human", "question"], metadata, comments });
const calls = () => log.filter(([at]) => at === "start").map(([, c]) => c);
const other = (id, issue_type = "task") => ({ id, title: id, status: "open", issue_type, priority: 2, labels: [], comment_count: 0 });
const reset = (metadata, comments) => { log.length = 0; options.length = 0; fail.clear(); refusals.clear(); others = { "t-1": other("t-1"), "t-2": other("t-2"), "g-1": other("g-1", "gate") }; missing.clear(); item = question(metadata, comments); };
// Each answer carries the id of its click (click_id), as the page sends it; null sends none.
const CLICK = "click-a";
const answer = (body, keepOpen = false, clickId = CLICK) =>
  answerHuman(store, "q-1", clickId === null ? body : { ...body, click_id: clickId }, { actor: ACTOR, keepOpen, log: () => {} });
const mine = () => item.comments.filter((c) => c.author === ACTOR);
const mark = (id = CLICK) => ["update", "q-1", "--set-metadata", `scotty.answer_click=${id}`];

// Respond: show (validate), comment, the click's mark, close, show (the response).
reset();
let result = await answer({ action: "respond", text: "Use blue." });
assert.equal(result.ok, true);
assert.equal(result.bead.status, "closed");
assert.deepEqual(calls(), [["show", "q-1", "--json"], ["comment", "q-1", "--", "Use blue."], mark(), ["close", "q-1", "--reason", "Responded"], ["show", "q-1", "--json"]]);
assert.equal(item.metadata["scotty.answer_click"], CLICK);

// A bare Dismiss writes no comment; its mark comes before the close.
reset();
result = await answer({ action: "dismiss" });
assert.deepEqual(calls(), [["show", "q-1", "--json"], mark(), ["close", "q-1", "--reason", "Dismissed"], ["show", "q-1", "--json"]]);

// A decline: its comment, the mark, then the close as Declined.
reset();
result = await answer({ action: "decline", text: "The premise is wrong." });
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment", "update", "close", "show"]);
assert.deepEqual(calls()[3], ["close", "q-1", "--reason", "Declined"]);

// A page that sends no click id (an older build): the answer is written, with no mark.
reset();
result = await answer({ action: "respond", text: "Use blue." }, false, null);
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment", "close", "show"]);

// A refused answer reads the item and writes nothing.
reset();
item = { ...item, status: "closed" };
result = await answer({ action: "dismiss", text: "Late." });
assert.equal(result.ok, false);
assert.equal(result.code, "stale_question");
assert.deepEqual(calls(), [["show", "q-1", "--json"]]);

// An item with a manager's review record: the cleanup comes after the close, then one show.
reset({ "board.review": "pending", "board.review_by": MANAGER, "board.review_reason": "r", "board.acked": "true" });
result = await answer({ action: "respond", text: "Mine." });
assert.deepEqual(calls(), [["show", "q-1", "--json"], ["comment", "q-1", "--", "Mine."], mark(), ["close", "q-1", "--reason", "Responded"],
  ["update", "q-1", "--unset-metadata", "board.review", "--unset-metadata", "board.review_by", "--unset-metadata", "board.review_reason", "--unset-metadata", "board.acked"],
  ["show", "q-1", "--json"]]);
// A failed cleanup keeps the answer: the close stands, and the response is the item.
reset({ "board.review": "pending" });
fail.add("cleanup");
result = await answer({ action: "dismiss" });
assert.equal(result.ok, true);
assert.equal(result.bead.status, "closed");
assert.deepEqual(calls().map((c) => c[0]), ["show", "update", "close", "update", "show"]);

// The answer is written and closed, and only the read after it fails (for example a bd_timeout):
// the answer stands, so the route answers 2xx with no item (the gateway records the operator's
// answer only for a 2xx; age-7uad, fix 2). A failed close is still a failure (below).
for (const body of [{ action: "respond", text: "Use blue." }, { action: "dismiss" }]) {
  reset();
  fail.add("final-show");
  result = await answer(body);
  assert.equal(result.ok, true, `${body.action}: the answer stands`);
  assert.equal(result.bead, null, `${body.action}: no item read after the close`);
  assert.equal(item.status, "closed");
  assert.deepEqual(calls().map((c) => c[0]).slice(-2), ["close", "show"]);
}

// SCOTTY_HUMAN_RESPOND=keep-open: the label goes, the item stays open.
reset();
result = await answer({ action: "respond", text: "Open." }, true);
assert.deepEqual(calls(), [["show", "q-1", "--json"], ["comment", "q-1", "--", "Open."], mark(), ["update", "q-1", "--remove-label", "human"], ["show", "q-1", "--json"]]);
console.log("PASS human answer calls: show, comment, the click's mark, close, show; review cleanup; keep-open; no click id; refusals");

// ---- An answer is written once per click: the click id, no clocks (re-check rv-6mk-c) ----
const BODY = { action: "respond", text: "Use blue." };
// A failed close after the comment: the answer and its mark are saved, and the route says so.
reset();
fail.add("close");
result = await answer(BODY);
assert.deepEqual({ ...result }, { ok: false, status: 500, code: "answer_saved_close_failed", error: "Your answer is saved; closing failed: try again." });
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment", "update", "close"]);
assert.equal(mine().length, 1);
// A retry of the same click, whenever it comes: the mark is this click's, so it only closes.
fail.clear();
log.length = 0;
result = await answer(BODY);
assert.equal(result.ok, true);
assert.deepEqual(calls().map((c) => c[0]), ["show", "close", "show"]);
assert.equal(mine().length, 1, "one answer comment after the failed close and the retry");
// The first try finished but its response was lost: the retry finds a closed item and is stale
// (re-check rv-6mk-d: no "this click closed it" inference), with no write.
log.length = 0;
result = await answer(BODY);
assert.equal(result.code, "stale_question");
assert.deepEqual(calls().map((c) => c[0]), ["show"], "no write");
assert.equal(mine().length, 1);
// An edited answer is a new click: its comment is written, also over an earlier click's saved comment.
reset();
fail.add("close");
await answer(BODY);
fail.clear();
log.length = 0;
result = await answer({ action: "respond", text: "Use green." }, false, "click-b");
assert.equal(result.ok, true);
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment", "update", "close", "show"]);
assert.deepEqual(mine().map((c) => c.text), ["Use blue.", "Use green."]);
assert.equal(item.metadata["scotty.answer_click"], "click-b");
// A later answer with the same words (the agent reopened and asked again) is a new click: written.
reset({ "scotty.answer_click": CLICK }, [{ author: ACTOR, text: "Use blue.", created_at: at() }, { author: "agent:a", text: "Are you sure?", created_at: at() }]);
await answer(BODY, false, "click-c");
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment", "update", "close", "show"]);
// The mark fails after the comment: the close is skipped, and the route says the answer is saved;
// a retry then writes the comment again (the known limit). (re-check rv-6mk-d, Minor 1)
reset();
fail.add("mark");
result = await answer(BODY);
assert.equal(result.code, "answer_saved_close_failed");
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment", "update"], "no close without the mark");
assert.equal(item.status, "open");
// A bare Dismiss whose mark fails saved nothing: bd's error, and no close.
reset();
fail.add("mark");
await assert.rejects(answer({ action: "dismiss" }), /update refused/);
assert.deepEqual(calls().map((c) => c[0]), ["show", "update"]);
// A bare Dismiss saved no answer: its failed close fails the request as bd failed.
reset();
fail.add("close");
await assert.rejects(answer({ action: "dismiss" }), /close refused/);
// A failed comment saved nothing: bd's error.
reset();
fail.add("comment");
await assert.rejects(answer(BODY), /comment refused/);
console.log("PASS human answer once: a retry of the same click on an open item only closes; a closed one is stale; an edited or later answer is a new click; no close without the mark");

// ---- A closed or done item is stale for every answer, also with this click's mark (re-check rv-6mk-d) ----
// The route never infers "this click closed it": the mark comes before the close, and another
// writer can close in between. A retry on a closed or done item is stale, as every other answer.
const closedAs = (reason, metadata = {}) => { reset(metadata); item = { ...item, status: "closed", close_reason: reason, closed_at: at() }; };
// Every kind of answer, a tapped choice and a group too: the closed check comes before any shape check.
const CHOICE = { action: "respond", choice: { version: 1, id: "blue", label: "Use blue", description: "Blue.", recommended: true }, text: "Use blue" };
const GROUP = { action: "respond", answers: [{ id: "q1", question: "Theme?", header: "Theme", multiSelect: false, action: "responded", choices: null, text: "Blue." }], text: "Blue." };
const ANSWERS = [BODY, { action: "dismiss", text: "Fine." }, { action: "decline", text: "No." }, { action: "dismiss" }, CHOICE, GROUP];
for (const metadata of [{}, { "scotty.answer_click": CLICK }, { "scotty.answer_click": "click-z" }]) {
  for (const body of ANSWERS) {
    closedAs("Responded", metadata);
    const refused = await answer(body);
    const name = `${body.action}${body.text ? " with words" : ""}, mark ${metadata["scotty.answer_click"] ?? "none"}`;
    assert.equal(refused.code, "stale_question", name);
    assert.deepEqual(calls().map((c) => c[0]), ["show"], `${name}: no comment, no mark, no close`);
  }
}
// Keep-open done (the label gone), with or without this click's mark: stale.
for (const metadata of [{}, { "scotty.answer_click": CLICK }]) {
  for (const body of ANSWERS) {
    reset(metadata);
    item = { ...item, labels: ["question"] };
    assert.equal((await answer(body, true)).code, "stale_question", `keep-open ${body.action}`);
    assert.deepEqual(calls().map((c) => c[0]), ["show"]);
  }
}
// A bare Dismiss on an item that is not waiting (no human label, or deferred): stale, no mark, no close.
for (const change of [{ labels: ["question"] }, { status: "deferred" }]) {
  reset();
  item = { ...item, ...change };
  assert.equal((await answer({ action: "dismiss" })).code, "stale_question", JSON.stringify(change));
  assert.deepEqual(calls().map((c) => c[0]), ["show"]);
}
// A manager's answer that waits for review points to To Review.
closedAs("Responded", { "scotty.answer_click": CLICK, "board.review": "pending" });
assert.equal((await answer(BODY)).code, "manager_answered");
console.log("PASS human answer: a closed or done item is stale for every answer, a bare Dismiss and this click's mark too");

// ---- A list made during an answer waits for the whole answer ----
reset();
const answering = answer({ action: "respond", text: "Use blue." });
// The list arrives while the answer's first call runs.
await new Promise((done) => setTimeout(done, 5));
const listing = store.list();
const [answered, listed] = await Promise.all([answering, listing]);
assert.equal(answered.ok, true);
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment", "update", "close", "show", "export"]);
// Nothing overlaps: each call ends before the next one starts.
for (let i = 0; i < log.length; i += 2) {
  assert.equal(log[i][0], "start");
  assert.equal(log[i + 1][0], "end");
  assert.deepEqual(log[i + 1][1], log[i][1]);
}
assert.equal(listed[0].status, "closed", "the list made during the answer shows the item closed");
console.log("PASS one slot per answer: a list made during an answer runs its export after the close");

// ---- To Review: Accept and Reverse take one slot too, and carry the click's mark ----
const reviewed = (metadata = {}) => {
  reset({ "board.review": "pending", "board.review_by": MANAGER, "board.review_reason": "Blue.", ...metadata }, [{ author: MANAGER, text: "Use blue.", created_at: at() }]);
  item = { ...item, status: "closed", close_reason: "Responded", closed_at: at() };
};
const review = (body, clickId = CLICK) => answerReview(store, "q-1", clickId === null ? body : { ...body, click_id: clickId }, { actor: ACTOR, now: () => "2026-11-10T12:00:00Z", log: () => {} });
reviewed();
let reviewing = review({ action: "accept" });
await new Promise((done) => setTimeout(done, 5));
let [accepted, afterAccept] = await Promise.all([reviewing, store.list()]);
assert.equal(accepted.ok, true);
assert.equal(accepted.bead.metadata["board.review"], "accepted");
assert.equal(accepted.bead.metadata["scotty.answer_click"], CLICK, "the Accept carries the click's mark, in its review write");
assert.deepEqual(calls().map((c) => c[0]), ["show", "comments", "update", "show", "export"]);
assert.equal(afterAccept[0].metadata["board.review"], "accepted", "the list made during the Accept runs after it");
// A retry of the same click after a lost response: the review is in place, so it is not pending (no inference).
log.length = 0;
const again = await review({ action: "accept" });
assert.equal(again.code, "not_pending");
assert.deepEqual(calls().map((c) => c[0]), ["show", "comments"], "no write");
reviewed();
reviewing = review({ action: "reverse", answer: { action: "respond", text: "Use green." } });
await new Promise((done) => setTimeout(done, 5));
const [reversed, afterReverse] = await Promise.all([reviewing, store.list()]);
assert.equal(reversed.ok, true);
assert.equal(reversed.bead.metadata["board.review"], "reversed");
assert.equal(reversed.bead.metadata["scotty.answer_click"], CLICK, "the Reverse carries the click's mark, in its review record");
assert.equal(calls().at(-1)[0], "export", "the list made during the Reverse runs after all of its steps");
assert.equal(afterReverse[0].metadata["board.review"], "reversed");
for (let i = 0; i < log.length; i += 2) assert.deepEqual(log[i + 1][1], log[i][1], "no step of the Reverse overlaps another call");
// A refusal reads and writes nothing more; another click's Accept is not this one.
reviewed({ "board.review": "accepted", "scotty.answer_click": "click-z" });
const refused = await review({ action: "accept" });
assert.equal(refused.ok, false);
assert.equal(refused.code, "not_pending");
assert.deepEqual(calls().map((c) => c[0]), ["show", "comments"]);
console.log("PASS one slot per review: a list made during an Accept or a Reverse runs after it; the click's mark; a retry is not pending");

// ---- A blocked waiting question closes on the operator's answer (agentwatch board age-rnjc) ----
// An agent wrote `bd dep add QUESTION TASK`: the question waits for its task, and bd
// refuses the close. bd's refusal for that blocker alone runs the close again with
// --force; any other refusal, and an item that is not a waiting question, fail as before.
const { renderChoice, renderGroup, normalizeAnswers } = load("human-choices", stubs, cache);
const { closeAnswered, blockersOf } = load("answer-close", stubs, cache);
const { bdErrorLine } = load("review", stubs, cache);
const BLOCKED = "cannot close blocked issue: q-1 is blocked by [t-1] (use --force to override)";
const SECRET = "SECRET-ANSWER-TEXT";
const lines = [];
const answerLogged = (body, clickId = CLICK) => answerHuman(store, "q-1", clickId === null ? body : { ...body, click_id: clickId }, { actor: ACTOR, keepOpen: false, log: (line) => lines.push(line) });
const blocked = (metadata, comments) => { reset(metadata, comments); lines.length = 0; refusals.set("close", `${BLOCKED}\n`); };
const closes = () => calls().filter((c) => c[0] === "close");
const noSecret = () => assert.ok(lines.every((line) => !line.includes(SECRET)), `no log line holds the answer text: ${lines.join(" | ")}`);
const forcedLine = `human: q-1 is blocked, so its answer closes it with --force: BdError: ${JSON.stringify(BLOCKED)}`;
const blueOption = { id: "blue", label: "Use blue", description: "Blue.", recommended: true };
const greenOption = { id: "green", label: "Use green", description: "Green.", recommended: false };
const CHOICES = { "scotty.choices": { version: 1, options: [blueOption, greenOption] } };
const QUESTIONS = { "scotty.choices": { version: 2, questions: [{ id: "q1", question: "Theme?", header: "Theme", options: [blueOption, greenOption] }, { id: "q2", question: "Font?", header: "Font", options: [blueOption, greenOption] }] } };
const groupAnswers = [
  { id: "q1", question: "Theme?", header: "Theme", multiSelect: false, action: "responded", choices: null, text: `${SECRET} theme` },
  { id: "q2", question: "Font?", header: "Font", multiSelect: false, action: "responded", choices: [{ version: 1, ...greenOption }], text: null },
];
const blueChoice = { version: 1, ...blueOption };
const CASES = [
  ["a whole answer", {}, { action: "respond", text: `${SECRET} use blue` }, "Responded"],
  ["a choice", CHOICES, { action: "respond", choice: blueChoice, text: renderChoice(blueChoice) }, "Responded"],
  ["a choice with a comment", CHOICES, { action: "respond", choice: blueChoice, note: SECRET, text: renderChoice(blueChoice, SECRET) }, "Responded"],
  ["a group", QUESTIONS, { action: "respond", answers: groupAnswers, text: renderGroup(normalizeAnswers(groupAnswers)) }, "Responded"],
  ["a bare Dismiss", {}, { action: "dismiss" }, "Dismissed"],
  ["a Dismiss with a comment", {}, { action: "dismiss", text: SECRET }, "Dismissed"],
  ["a Decline", {}, { action: "decline", text: SECRET }, "Declined"],
];
for (const [name, metadata, body, reason] of CASES) {
  blocked(metadata);
  result = await answerLogged(body);
  assert.equal(result.ok, true, `${name}: ${JSON.stringify(result)}`);
  assert.equal(result.bead.status, "closed", name);
  assert.equal(item.close_reason, reason, name);
  assert.equal(item.metadata["scotty.answer_click"], CLICK, `${name}: the click's mark is written, as before`);
  const close = ["close", "q-1", "--reason", reason];
  assert.deepEqual(calls().slice(-4), [close, ["show", "t-1", "--json"], [...close, "--force"], ["show", "q-1", "--json"]], `${name}: a plain close, the read of its blocker, the forced close, the read`);
  assert.equal(closes().length, 2, name);
  assert.deepEqual(lines, [forcedLine], `${name}: the log says the close was forced, with bd's own words`);
  noSecret();
}
// The comment is written once: the forced close needs no second comment, and the click's
// mark comes before the close, as before.
blocked();
await answerLogged({ action: "respond", text: SECRET });
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment", "update", "close", "show", "close", "show"]);
assert.equal(mine().length, 1);
// A page with no click id (an older build): no mark, and the blocked question still closes.
blocked();
result = await answerLogged({ action: "respond", text: SECRET }, null);
assert.equal(result.ok, true);
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment", "close", "show", "close", "show"]);
// The forced close fails too: the answer is saved, and the log names bd's words of the forced close.
blocked();
refusals.set("close --force", "Error closing q-1: database is locked\nmore detail\n");
result = await answerLogged({ action: "respond", text: SECRET });
assert.deepEqual({ ...result }, { ok: false, status: 500, code: "answer_saved_close_failed", error: "Your answer is saved; closing failed: try again." });
assert.equal(item.status, "open");
assert.deepEqual(lines, [forcedLine, 'human: the close of q-1 failed after its answer was saved: BdError: "Error closing q-1: database is locked … more detail"'], "the first and the last line of bd's stderr");
noSecret();
// A retry of the same click: the mark is its own, so it only closes, forced again; one comment.
refusals.delete("close --force");
lines.length = 0;
log.length = 0;
result = await answerLogged({ action: "respond", text: SECRET });
assert.equal(result.ok, true);
assert.deepEqual(calls().map((c) => c[0]), ["show", "close", "show", "close", "show"]);
assert.equal(mine().length, 1, "one answer comment after the failed close and the retry");
assert.deepEqual(lines, [forcedLine]);
// A closed question is still stale: no close, no --force.
log.length = 0;
assert.equal((await answerLogged({ action: "respond", text: SECRET })).code, "stale_question");
assert.deepEqual(calls().map((c) => c[0]), ["show"]);
console.log("PASS blocked question: an answer closes it with --force after bd's blocked refusal (whole, choice, group, Dismiss, Decline, retry); the log names bd's words, never the answer");

// Every other refusal keeps today's failure: one plain close, no --force, and the log names bd's words.
const OTHER = [
  ["pinned", "cannot modify pinned issue q-1 (use --force to override)"],
  ["open children", "cannot close q-1: 1 open child issue(s); close children first or use --force to override"],
  ["a gate", "cannot close q-1: gate condition not satisfied: run pending (use --force to override)"],
  ["another id blocked", "cannot close blocked issue: q-2 is blocked by [t-1] (use --force to override)"],
  ["a warning before the refusal", `Warning: could not evaluate gate condition: x\n${BLOCKED}`],
  ["more text after the refusal", `${BLOCKED} and more`],
];
for (const [name, stderr] of OTHER) {
  reset();
  lines.length = 0;
  refusals.set("close", `${stderr}\n`);
  result = await answerLogged({ action: "respond", text: SECRET });
  assert.equal(result.code, "answer_saved_close_failed", name);
  assert.deepEqual(closes(), [["close", "q-1", "--reason", "Responded"]], `${name}: one plain close, no --force`);
  assert.equal(item.status, "open", name);
  const words = stderr.includes("\n") ? `${stderr.split("\n")[0]} … ${stderr.split("\n").at(-1)}` : stderr;
  assert.deepEqual(lines, [`human: the close of q-1 failed after its answer was saved: BdError: ${JSON.stringify(words)}`], name);
  noSecret();
  // A bare Dismiss saved nothing: bd's error, as before, and no --force.
  reset();
  refusals.set("close", `${stderr}\n`);
  await assert.rejects(answerLogged({ action: "dismiss" }), (e) => e.name === "BdError" && e.message === stderr, name);
  assert.equal(closes().length, 1, name);
}
console.log("PASS blocked question: pinned, open children, a gate, another id or other text keep today's refusal, with bd's words in the log");

// An item that is not a waiting question keeps today's refusal.
// The human route: no human label is stale before any write.
blocked();
item = { ...item, labels: ["question"] };
assert.equal((await answerLogged({ action: "respond", text: SECRET })).code, "stale_question");
assert.deepEqual(calls().map((c) => c[0]), ["show"]);
// The board's status change (a drag to Closed, a close in the drawer) of a blocked item: bd's
// refusal, one plain close, no --force; with or without the human label.
for (const labels of [["question"], ["human", "question"]]) {
  blocked();
  item = { ...item, labels };
  await assert.rejects(store.setStatus("q-1", "closed", ACTOR, "Done"), (e) => e.name === "BdError" && e.message === BLOCKED);
  assert.deepEqual(closes(), [["close", "q-1", "--reason", "Done"]], `${labels}: no --force`);
  assert.equal(item.status, "open");
}
// closeAnswered itself: an item without the human label is not forced.
blocked();
await assert.rejects(store.inOneSlot((s) => closeAnswered(s, "q-1", { ...item, labels: ["question"] }, ACTOR, "Responded", (line) => lines.push(line), "human")), (e) => e.message === BLOCKED);
assert.equal(closes().length, 1);
assert.deepEqual(lines, []);
// blockersOf: only a BdError with bd's exact words, for this id, naming ids.
const bdError = (message) => Object.assign(new Error(message), { name: "BdError" });
// (a copy: the array comes from the module's vm realm)
assert.deepEqual([...blockersOf(bdError(BLOCKED), "q-1")], ["t-1"]);
assert.deepEqual([...blockersOf(bdError("cannot close blocked issue: q-1 is blocked by [t-1 external:other:x-2]"), "q-1")], ["t-1", "external:other:x-2"], "two blockers, no hint");
assert.equal(blockersOf(bdError(BLOCKED), "q-10"), null);
assert.equal(blockersOf(new Error(BLOCKED), "q-1"), null, "not a BdError");
assert.equal(blockersOf(bdError(`${BLOCKED}\ncannot modify pinned issue q-1`), "q-1"), null, "a second line");
assert.equal(blockersOf(bdError("cannot close blocked issue: q-1 is blocked by []"), "q-1"), null, "no blocker");
assert.equal(blockersOf(bdError("cannot close blocked issue: q-1 is blocked by [t-1 \u0007x]"), "q-1"), null, "a blocker that is no id");
console.log("PASS blocked question: a non-human item, and the board's own status change, keep today's refusal");

// bd's own words on a BdError: the first line of its stderr, bounded, never the exec error's message.
const failWith = async (command, stderr, step) => {
  reset();
  refusals.set(command, stderr);
  return store.inOneSlot(step).then(() => assert.fail("no refusal"), (e) => e);
};
let e = await failWith("close", "  \n\tfirst line\u0007 here\n", (s) => s.close("q-1", ACTOR, "Responded"));
assert.equal(e.detail, "first line  here", "the line with text; a control character is a space");
assert.equal(bdErrorLine(e), 'BdError: "first line  here"');
e = await failWith("close", `Warning: could not evaluate gate condition: x\nmiddle\r\n${BLOCKED}\n`, (s) => s.close("q-1", ACTOR, "Responded"));
assert.equal(e.detail, `Warning: could not evaluate gate condition: x … ${BLOCKED}`, "more lines: the first and the last");
e = await failWith("close", "\u001b[31mred\u001b[0m \u0085next\u2028line\u2029end\n", (s) => s.close("q-1", ACTOR, "Responded"));
assert.equal(e.detail, "red  next line end", "no terminal escape, no C1 control, no line separator");
e = await failWith("close", `${"x".repeat(500)}\n`, (s) => s.close("q-1", ACTOR, "Responded"));
assert.equal(e.detail.length, 240);
assert.ok(e.detail.endsWith("…"));
e = await failWith("update", JSON.stringify({ error: "issue q-1 not found", code: "not_found" }), (s) => s.setMetadata("q-1", { k: "v" }, ACTOR));
assert.equal(bdErrorLine(e), 'BdError (not_found): "issue q-1 not found"', "bd's JSON error");
// No stderr: the message is node's, which quotes the argv (here a comment's text): no detail.
e = await failWith("comment", "", (s) => s.addComment("q-1", SECRET, ACTOR));
assert.ok(e.message.includes(SECRET), "the exec message quotes the argv");
assert.equal(e.detail, undefined);
assert.equal(bdErrorLine(e), "BdError");
// A bd that times out names the command only.
assert.equal(bdErrorLine(Object.assign(new Error("bd close did not finish within 60 s"), { name: "BdError", code: "bd_timeout" })), "BdError (bd_timeout)");
console.log("PASS bd's words: the first (and the last) line of bd's stderr, cleaned and bounded, never the exec message that quotes the argv");

// A gate that the question waits on is a blocker to bd, but it is never waived; nor is a
// blocker that cannot be read (another repo's item, a failed read). Two task blockers: forced.
const GATE_BLOCKED = "cannot close blocked issue: q-1 is blocked by [g-1] (use --force to override)";
for (const [name, stderr, setup, why] of [
  ["a gate", GATE_BLOCKED, () => {}, "a gate (g-1)"],
  ["a task and a gate", "cannot close blocked issue: q-1 is blocked by [t-1 g-1] (use --force to override)", () => {}, "a gate (g-1)"],
  ["an item not found", "cannot close blocked issue: q-1 is blocked by [external:other:x-9] (use --force to override)", () => missing.add("external:other:x-9"), "an item it cannot read (external:other:x-9)"],
  ["a failed read", BLOCKED, () => refusals.set("show", "database is locked\n"), null],
]) {
  reset();
  lines.length = 0;
  setup();
  refusals.set("close", `${stderr}\n`);
  // A failed read of the blocker fails the question's first read too: so that case reads through closeAnswered alone.
  if (why === null) {
    await assert.rejects(store.inOneSlot((s) => closeAnswered(s, "q-1", item, ACTOR, "Responded", (line) => lines.push(line), "human")), (e) => e.message === BLOCKED);
    assert.deepEqual(closes(), [["close", "q-1", "--reason", "Responded"]], `${name}: no --force`);
    assert.deepEqual(lines, [`human: q-1 waits on an item it cannot read (t-1), so its close is not forced: BdError: ${JSON.stringify(BLOCKED)}`], name);
    continue;
  }
  result = await answerLogged({ action: "respond", text: SECRET });
  assert.equal(result.code, "answer_saved_close_failed", name);
  assert.deepEqual(closes(), [["close", "q-1", "--reason", "Responded"]], `${name}: one plain close, no --force`);
  assert.equal(item.status, "open", name);
  assert.deepEqual(lines, [
    `human: q-1 waits on ${why}, so its close is not forced: BdError: ${JSON.stringify(stderr)}`,
    `human: the close of q-1 failed after its answer was saved: BdError: ${JSON.stringify(stderr)}`,
  ], name);
  noSecret();
}
reset();
lines.length = 0;
refusals.set("close", "cannot close blocked issue: q-1 is blocked by [t-1 t-2] (use --force to override)\n");
assert.equal((await answerLogged({ action: "respond", text: SECRET })).ok, true);
assert.deepEqual(calls().filter((c) => c[0] === "show").map((c) => c[1]), ["q-1", "t-1", "t-2", "q-1"], "each blocker is read");
assert.equal(closes().length, 2);
// The route's id and bd's full id: bd names the full id (the item as read), and the close uses the route's id.
reset();
refusals.set("close", `${BLOCKED}\n`);
await store.inOneSlot((s) => closeAnswered(s, "q", item, ACTOR, "Responded", () => {}, "human"));
assert.deepEqual(closes(), [["close", "q", "--reason", "Responded"], ["close", "q", "--reason", "Responded", "--force"]]);
reset();
refusals.set("close", "cannot close blocked issue: q is blocked by [t-1] (use --force to override)\n");
await assert.rejects(store.inOneSlot((s) => closeAnswered(s, "q", item, ACTOR, "Responded", () => {}, "human")));
assert.equal(closes().length, 1, "a refusal that names another id than the item's is not forced");
console.log("PASS blocked question: a gate it waits on, or a blocker it cannot read, keeps bd's refusal; each blocker is read; bd's full id");

// To Review: a Reverse closes a blocked question too; another refusal keeps today's reverse_incomplete.
const reviewLogged = (body) => answerReview(store, "q-1", { ...body, click_id: CLICK }, { actor: ACTOR, now: () => "2026-11-10T12:00:00Z", log: (line) => lines.push(line) });
reviewed();
lines.length = 0;
refusals.set("close", `${BLOCKED}\n`);
const reversedBlocked = await reviewLogged({ action: "reverse", answer: { action: "respond", text: SECRET } });
assert.equal(reversedBlocked.ok, true, JSON.stringify(reversedBlocked));
assert.equal(reversedBlocked.bead.status, "closed");
assert.equal(reversedBlocked.bead.metadata["board.review"], "reversed");
assert.deepEqual(closes(), [["close", "q-1", "--reason", "Responded"], ["close", "q-1", "--reason", "Responded", "--force"]]);
assert.deepEqual(lines, [`review: q-1 is blocked, so its answer closes it with --force: BdError: ${JSON.stringify(BLOCKED)}`]);
noSecret();
reviewed();
lines.length = 0;
refusals.set("close", "cannot modify pinned issue q-1 (use --force to override)\n");
const reversedPinned = await reviewLogged({ action: "reverse", answer: { action: "respond", text: SECRET } });
assert.equal(reversedPinned.code, "reverse_incomplete");
assert.equal(closes().length, 1, "no --force");
assert.deepEqual(lines, ['review: the close of q-1 failed: BdError: "cannot modify pinned issue q-1 (use --force to override)"', "review: reverse_incomplete on q-1: BdError"]);
noSecret();
reviewed();
lines.length = 0;
refusals.set("close", `${GATE_BLOCKED}\n`);
assert.equal((await reviewLogged({ action: "reverse", answer: { action: "respond", text: SECRET } })).code, "reverse_incomplete");
assert.equal(closes().length, 1, "a gate: no --force");
assert.deepEqual(lines, [`review: q-1 waits on a gate (g-1), so its close is not forced: BdError: ${JSON.stringify(GATE_BLOCKED)}`, `review: the close of q-1 failed: BdError: ${JSON.stringify(GATE_BLOCKED)}`, "review: reverse_incomplete on q-1: BdError"]);
// Accept closes nothing: a blocked item takes its review record, with no close.
reviewed();
refusals.set("close", `${BLOCKED}\n`);
assert.equal((await reviewLogged({ action: "accept" })).ok, true);
assert.equal(closes().length, 0);
console.log("PASS blocked question in To Review: a Reverse closes it with --force; a pinned item or a gate keeps reverse_incomplete; Accept closes nothing");

// ---- Every bd call has a time limit ----
assert.ok(options.length > 0 && options.every((o) => o.timeout === 60000), "every bd call runs with a 60 s execFile timeout");
console.log("PASS bd time limit: every call has the 60 s execFile timeout");

// ---- A hung step releases the slot (a real child process, a short limit) ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scotty-slot-timeout-"));
const saved = { BD_BIN: process.env.BD_BIN, SCOTTY_BD_TIMEOUT_MS: process.env.SCOTTY_BD_TIMEOUT_MS };
try {
  const bin = path.join(dir, "bd");
  const row = JSON.stringify({ id: "q-1", title: "Q", status: "open", issue_type: "task", priority: 2, labels: ["human", "question"], comment_count: 0 });
  // A bd that hangs on close and answers everything else at once. (The limit stops
  // the BD_BIN process only: a wrapper's own child is not stopped; see lib/bd.ts.)
  fs.writeFileSync(bin, `#!/bin/sh\ncase "$1" in\n  close) echo $$ >> "$(dirname "$0")/pids"; exec sleep 30 ;;\n  show) printf '%s\\n' '{"data":[${row}]}' ;;\n  export) printf '%s\\n' '${row}' ;;\nesac\nexit 0\n`, { mode: 0o755 });
  process.env.BD_BIN = bin;
  process.env.SCOTTY_BD_TIMEOUT_MS = "400";
  const real = new Map();
  const realStubs = { "server-only": {}, "node:child_process": childProcess };
  const timed = load("bd", realStubs, real).createBdStore(dir);
  const { answerHuman: realAnswer } = load("human-answer", realStubs, real);
  const started = Date.now();
  const slow = realAnswer(timed, "q-1", { action: "respond", text: "Use blue." }, { actor: ACTOR, keepOpen: false, log: () => {} });
  const after = timed.list();
  const result = await slow;
  assert.deepEqual({ ...result }, { ok: false, status: 500, code: "answer_saved_close_failed", error: "Your answer is saved; closing failed: try again." });
  const rows = await after;
  assert.equal(rows[0].id, "q-1", "the list queued behind the hung step runs");
  assert.ok(Date.now() - started < 5000, `the slot was released after the time limit (${Date.now() - started} ms)`);
  await assert.rejects(timed.inOneSlot((s) => s.close("q-1", ACTOR, "Responded")), (e) => e.code === "bd_timeout" && /did not finish within 0.4 s/.test(e.message) && !e.message.includes("Use blue"));
  // Each hung bd (its pid stays the same through exec) was stopped: none is left.
  const pids = fs.readFileSync(path.join(dir, "pids"), "utf8").trim().split("\n").map(Number);
  assert.equal(pids.length, 2);
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `the hung bd ${pid} is gone`);
  console.log("PASS bd time limit: a hung close times out with bd_timeout, its bd is stopped, and the slot is released");
} finally {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
