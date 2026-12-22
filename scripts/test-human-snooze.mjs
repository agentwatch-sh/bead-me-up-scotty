// Snooze on a Needs You item: the contract with agentwatch (lib/human-snooze.ts).
// Pure checks: the canonical comments byte for byte (also against Python's
// json.dumps when python3 is here), each refusal of the request body, the
// Snoozed list's rule and its note, the date-time field's zone, and the bd calls
// of a snooze and of Bring back now with a fake bd that logs them (no server,
// no board, no bd).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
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
  vm.runInNewContext(code, { exports, require: resolve, process, console, Error, Object, Date, Array, Map, Set, Promise, JSON, String, Number, Intl, TextEncoder, setTimeout }, { filename: name });
  return exports;
}

// ---- A fake bd on one item: it logs each call (argv and actor) and can fail a named command ----
const log = [];
let item = null;
const fail = new Set();
let shows = 0;
function fakeExecFile() { throw new Error("only the promisified form is used"); }
fakeExecFile[util.promisify.custom] = async (bin, args, opts) => {
  const call = [...args];
  log.push({ call, actor: opts?.env?.BEADS_ACTOR });
  if (call[0] === "show") shows++;
  if (fail.has(call[0]) || (call[0] === "show" && shows > 1 && fail.has("final-show"))) {
    throw Object.assign(new Error(`Command failed: bd ${call.join(" ")}`), { code: 1, stderr: `Error: ${call[0]} refused` });
  }
  switch (call[0]) {
    case "show": return { stdout: JSON.stringify({ data: item ? [{ ...item }] : [] }), stderr: "" };
    case "comment": item = { ...item, comments: [...item.comments, { author: opts.env.BEADS_ACTOR, text: call[3] }] }; break;
    case "defer": item = { ...item, status: "deferred", defer_until: call[call.indexOf("--until") + 1] }; break;
    case "undefer": item = { ...item, status: "open", defer_until: null }; break;
  }
  return { stdout: "", stderr: "" };
};
const stubs = { "server-only": {}, "node:child_process": { execFile: fakeExecFile } };
const cache = new Map();
const snooze = load("human-snooze", stubs, cache);
const { createBdStore } = load("bd", stubs, cache);
const { snoozeHuman } = load("human-snooze-act", stubs, cache);
const { renderSnooze, renderUnsnooze, parseSnooze, checkSnoozeBody, isSnoozeAction, isSnoozed, snoozeNote, presetUntil, wallToUtc, wallValue, isUtcSecond, validSnoozeNote, trimSnoozeNote, toUtcSecond, SNOOZE_PRESETS } = snooze;

// ---- 1. The canonical comments, byte for byte ----
const UNTIL = "2026-12-23T15:04:05Z";
const bytes = (s) => [...Buffer.from(s, "utf8")];
assert.deepEqual(bytes(renderSnooze(UNTIL, "Waiting for the new laptop.")), bytes(
  "The person is blocked and cannot do this until 2026-12-23T15:04:05Z: Waiting for the new laptop.\n\n```board-snooze\n"
  + '{"version":1,"until":"2026-12-23T15:04:05Z","note":"Waiting for the new laptop."}\n```'));
assert.deepEqual(bytes(renderSnooze(UNTIL, "")), bytes(
  "The person is blocked and cannot do this until 2026-12-23T15:04:05Z.\n\n```board-snooze\n"
  + '{"version":1,"until":"2026-12-23T15:04:05Z","note":""}\n```'));
// A non-ASCII note stays as its UTF-8 bytes in the fence (no \u escapes), as ensure_ascii=False writes it.
const WORLD = "Espero la máquina — 東京 🚀";
assert.deepEqual(bytes(renderSnooze(UNTIL, WORLD)), bytes(
  `The person is blocked and cannot do this until 2026-12-23T15:04:05Z: ${WORLD}\n\n\`\`\`board-snooze\n`
  + `{"version":1,"until":"2026-12-23T15:04:05Z","note":"${WORLD}"}\n\`\`\``));
assert.equal(renderUnsnooze(), 'The person brought this back.\n\n```board-unsnooze\n{"version":1}\n```');
// A quote, a backslash, a line break and a tab are JSON escapes in the fence; the visible line keeps them.
const ODD = 'He said "wait"\\ then\nleft\tearly';
assert.equal(renderSnooze(UNTIL, ODD).split("\n```board-snooze\n")[1],
  '{"version":1,"until":"2026-12-23T15:04:05Z","note":"He said \\"wait\\"\\\\ then\\nleft\\tearly"}\n```');
// The same bytes as Python's json.dumps(obj, ensure_ascii=False, separators=(",", ":")): agentwatch's side.
let python = true;
try {
  execFileSync("python3", ["--version"], { stdio: "ignore" });
} catch {
  python = false;
  console.log("SKIP the Python cross-check: no python3 here");
}
if (python) {
  const notes = ["", "Waiting for the new laptop.", WORLD, ODD, "\u0001\u001f\u007f  ok"];
  const script = "import json,sys\nfor n in json.load(sys.stdin):\n    sys.stdout.write(json.dumps({'version':1,'until':'2026-12-23T15:04:05Z','note':n}, ensure_ascii=False, separators=(',', ':'))+'\\n')";
  const out = execFileSync("python3", ["-I", "-c", script], { input: JSON.stringify(notes), encoding: "utf8" }).split("\n").slice(0, -1);
  notes.forEach((note, i) => assert.equal(renderSnooze(UNTIL, note).split("\n```board-snooze\n")[1], `${out[i]}\n\`\`\``, `python bytes for ${JSON.stringify(note)}`));
  const unsnooze = execFileSync("python3", ["-I", "-c", "import json;print(json.dumps({'version':1}, ensure_ascii=False, separators=(',', ':')), end='')"], { encoding: "utf8" });
  assert.equal(renderUnsnooze().split("\n```board-unsnooze\n")[1], `${unsnooze}\n\`\`\``);
  // Trimmed means Python's strip() (agentwatch's snooze_note_ok), not JavaScript's trim():
  // every space character of either language, at the start, at the end and inside.
  const spaces = [];
  for (let c = 0; c <= 0x3000; c++) if (String.fromCodePoint(c).trim() === "") spaces.push(c);
  spaces.push(0x1c, 0x1d, 0x1e, 0x1f, 0x85, 0xfeff, 0x180e, 0x200b);
  const probes = spaces.flatMap((c) => { const ch = String.fromCodePoint(c); return [`${ch}x`, `x${ch}`, `x${ch}x`, ch]; });
  const rule = "import json,sys\nfor n in json.load(sys.stdin):\n    sys.stdout.write(('1' if n == n.strip() else '0') + json.dumps(n.strip(), ensure_ascii=False) + '\\n')";
  const py = execFileSync("python3", ["-I", "-c", rule], { input: JSON.stringify(probes), encoding: "utf8" }).split("\n").slice(0, -1);
  probes.forEach((note, i) => {
    assert.equal(validSnoozeNote(note), py[i][0] === "1", `taken as Python takes ${JSON.stringify(note)}`);
    assert.equal(JSON.stringify(trimSnoozeNote(note)), py[i].slice(1), `trimmed as Python trims ${JSON.stringify(note)}`);
  });
}
// parseSnooze reads a canonical comment back, and nothing else.
assert.deepEqual({ ...parseSnooze(renderSnooze(UNTIL, WORLD)) }, { until: UNTIL, note: WORLD });
assert.deepEqual({ ...parseSnooze(renderSnooze(UNTIL, "")) }, { until: UNTIL, note: "" });
assert.equal(parseSnooze(renderSnooze(UNTIL, "a").replace(": a\n", ": b\n")), null, "the line and the fence disagree");
assert.equal(parseSnooze(renderUnsnooze()), null);
assert.throws(() => renderSnooze("2026-12-23T15:04:05.000Z", ""));
assert.throws(() => renderSnooze(UNTIL, " padded "));
console.log("PASS snooze comments: the exact bytes with and without a note, a non-ASCII note, escapes, Python's bytes");

// ---- 2. The request body: each refusal ----
const NOW = Date.parse("2026-12-22T12:00:00Z");
const check = (body, now = NOW) => { const r = checkSnoozeBody(body, now); return r.ok ? "ok" : `${r.status} ${r.code}`; };
const body = (until, note = "") => ({ action: "snooze", until, note });
assert.equal(check(body("2026-12-22T12:10:00Z")), "ok", "exactly 10 minutes");
assert.equal(check(body("2026-12-22T12:09:59Z")), "400 until_out_of_range");
assert.equal(check(body("2027-03-22T12:00:00Z")), "ok", "exactly 90 days");
assert.equal(check(body("2027-03-22T12:00:01Z")), "400 until_out_of_range");
assert.equal(check(body("2026-12-21T12:00:00Z")), "400 until_out_of_range", "a past time");
for (const until of ["2026-12-23T15:04:05.000Z", "2026-12-23T15:04:05+00:00", "2026-12-23 15:04:05Z", "2026-12-23T15:04Z",
  "2026-12-23T15:04:05z", "2026-12-23T25:00:00Z", "2027-02-30T10:00:00Z", "", 1766491445, null]) {
  assert.equal(check(body(until)), "400 invalid_until", `until ${JSON.stringify(until)}`);
}
assert.equal(isUtcSecond("2028-02-29T10:00:00Z"), true, "a leap day");
assert.equal(isUtcSecond("2027-02-29T10:00:00Z"), false);
assert.equal(check(body(UNTIL, "x".repeat(500))), "ok");
assert.equal(check(body(UNTIL, "\ufeffx\ufeff")), "ok", "U+FEFF is no space to Python's strip(), as agentwatch takes it");
assert.equal(check(body(UNTIL, "🚀".repeat(500))), "ok", "500 characters are 500 code points, not UTF-16 units");
assert.equal(check(body(UNTIL, "x".repeat(501))), "400 invalid_note");
assert.equal(check(body(UNTIL, "🚀".repeat(501))), "400 invalid_note");
for (const note of [" padded", "padded ", "line\n", "\tx", "\u001cx", "x\u0085", "\uD800", "a\uDC00b", 5, null]) {
  assert.equal(check(body(UNTIL, note)), "400 invalid_note", `note ${JSON.stringify(note)}`);
}
assert.equal(check({ action: "snooze", until: UNTIL }), "400 invalid_snooze", "no note key");
assert.equal(check({ action: "snooze", until: UNTIL, note: "", click_id: "c" }), "400 invalid_snooze", "another key");
assert.equal(check({ action: "unsnooze" }), "ok");
assert.equal(check({ action: "unsnooze", note: "" }), "400 invalid_snooze");
assert.equal(isSnoozeAction({ action: "respond", text: "x" }), false);
assert.equal(isSnoozeAction([{ action: "snooze" }]), false);
assert.equal(isSnoozeAction({ action: "unsnooze" }), true);
console.log("PASS snooze body: the keys, the UTC form, the bounds, the note's length and form");

// ---- 3. The Snoozed list, its note, the presets and the date-time field ----
const bead = (fields) => ({ id: "q-1", title: "Q", status: "open", issue_type: "task", priority: 2, labels: ["human", "question"], comments: [], ...fields });
assert.equal(isSnoozed(bead({ status: "deferred", defer_until: UNTIL })), true);
assert.equal(isSnoozed(bead({ status: "deferred" })), false, "deferred with no time is no snooze");
assert.equal(isSnoozed(bead({ status: "deferred", defer_until: null })), false);
assert.equal(isSnoozed(bead({ status: "deferred", defer_until: UNTIL, labels: ["question"] })), false, "no human label");
assert.equal(isSnoozed(bead({ status: "open", defer_until: UNTIL })), false);
const ME = "human:test";
const older = { author: ME, text: renderSnooze("2026-12-20T10:00:00Z", "Old note.") };
const latest = { author: ME, text: renderSnooze(UNTIL, WORLD) };
assert.equal(snoozeNote(bead({ status: "deferred", defer_until: UNTIL, comments: [older, latest] }), ME), WORLD);
assert.equal(snoozeNote(bead({ status: "deferred", defer_until: UNTIL, comments: [older, latest, { author: "agent", text: "Thanks." }] }), ME), WORLD);
assert.equal(snoozeNote(bead({ status: "deferred", defer_until: UNTIL, comments: [latest, { author: "agent", text: renderSnooze(UNTIL, "Fake.") }] }), ME), WORLD, "only the person's comment");
assert.equal(snoozeNote(bead({ status: "deferred", defer_until: "2026-12-30T10:00:00Z", comments: [older, latest] }), ME), "", "another time: no note");
assert.equal(snoozeNote(bead({ status: "deferred", defer_until: "2026-12-23T15:04:05.000Z", comments: [latest] }), ME), WORLD, "the same moment in another form");
assert.equal(snoozeNote(bead({ status: "deferred", defer_until: UNTIL, comments: [latest] }), undefined), "", "no person known yet: no note");
assert.equal(presetUntil(SNOOZE_PRESETS[0].ms, Date.parse("2026-12-22T12:00:00.789Z")), "2026-12-22T16:00:00Z");
assert.deepEqual([...SNOOZE_PRESETS.map((p) => p.label)], ["4 hours", "1 day", "3 days", "1 week"]);
assert.deepEqual([...SNOOZE_PRESETS.map((p) => presetUntil(p.ms, NOW))], ["2026-12-22T16:00:00Z", "2026-12-23T12:00:00Z", "2026-12-25T12:00:00Z", "2026-12-29T12:00:00Z"]);
const zone = (z) => ({ zone: z, fallback: null, labels: [] });
const DAY_MS = 24 * 60 * 60 * 1000;
assert.equal(wallToUtc("2026-12-25T09:00", zone("America/Argentina/Buenos_Aires")), "2026-12-25T12:00:00Z");
assert.equal(wallToUtc("2026-07-04T09:00", zone("America/New_York")), "2026-07-04T13:00:00Z", "EDT");
assert.equal(wallToUtc("2026-12-04T09:00", zone("America/New_York")), "2026-12-04T14:00:00Z", "EST");
assert.equal(wallToUtc("2026-03-08T12:00", zone("America/New_York")), "2026-03-08T16:00:00Z", "the day DST starts");
assert.equal(wallToUtc("2026-12-25T09:00", zone("Asia/Kathmandu")), "2026-12-25T03:15:00Z");
assert.equal(wallToUtc("2027-02-30T09:00", zone("UTC")), null);
// A wall time that a clock change skips is no time: null, never an hour off. A repeated one: its first occurrence.
assert.equal(wallToUtc("2026-03-08T02:30", zone("America/New_York")), null, "New York skips 02:00-03:00");
assert.equal(wallToUtc("2026-03-29T02:30", zone("Europe/Berlin")), null, "Berlin skips 02:00-03:00");
assert.equal(wallToUtc("2026-10-04T02:15", zone("Australia/Lord_Howe")), null, "Lord Howe skips 02:00-02:30");
assert.equal(wallToUtc("2026-11-01T01:30", zone("America/New_York")), "2026-11-01T05:30:00Z", "01:30 EDT, the first one");
assert.equal(wallToUtc("2026-10-25T02:30", zone("Europe/Berlin")), "2026-10-25T00:30:00Z", "02:30 CEST, the first one");
assert.equal(wallToUtc("2026-04-05T02:30", zone("Australia/Sydney")), "2026-04-04T15:30:00Z", "02:30 AEDT, the first one");
// Every 15 minutes around each clock change of 2026 (and one ordinary day), in zones with clock
// changes and odd offsets: each wall time that exists gives its first moment.
const { zoneOffsetSeconds } = load("viewer-zone", stubs, cache);
for (const z of ["America/New_York", "Australia/Lord_Howe", "America/St_Johns", "Pacific/Chatham", "Asia/Kathmandu"]) {
  const info = zone(z);
  const windows = [Date.UTC(2026, 5, 1)];
  for (let d = Date.UTC(2026, 0, 1); d < Date.UTC(2027, 0, 1); d += DAY_MS) {
    if (zoneOffsetSeconds(new Date(d), z) !== zoneOffsetSeconds(new Date(d + DAY_MS), z)) windows.push(d);
  }
  assert.equal(windows.length, z === "Asia/Kathmandu" ? 1 : 3, `${z}: its clock changes of 2026`);
  const seen = new Map();
  for (const start of windows) {
    for (let t = start - DAY_MS; t < start + 2 * DAY_MS; t += 15 * 60 * 1000) {
      const wall = wallValue(t, info);
      if (!seen.has(wall) || seen.get(wall) > t) seen.set(wall, t);
    }
  }
  for (const [wall, first] of seen) assert.equal(wallToUtc(wall, info), toUtcSecond(new Date(first)), `${z} ${wall}`);
}
assert.equal(wallToUtc("tomorrow", zone("UTC")), null);
assert.equal(wallValue("2026-12-25T12:00:00Z", zone("America/Argentina/Buenos_Aires")), "2026-12-25T09:00");
console.log("PASS snoozed list: deferred with a time and the human label; the person's note; presets; the zone of the field");

// ---- 4. The bd calls of a snooze and of Bring back now (one slot, as the person) ----
const store = createBdStore("/nonexistent-repo");
const lines = [];
const act = (b) => snoozeHuman(store, "q-1", b, { actor: ME, log: (line) => lines.push(line) });
const reset = (fields) => { log.length = 0; fail.clear(); shows = 0; item = fields === null ? null : bead(fields); };
const calls = () => log.map((l) => l.call);
const NOTE = "Waiting for the new laptop.";

reset({});
let result = await act({ action: "snooze", until: UNTIL, note: NOTE });
assert.equal(result.ok, true);
assert.equal(result.bead.status, "deferred");
assert.equal(result.bead.defer_until, UNTIL);
assert.deepEqual(calls(), [["show", "q-1", "--json"], ["comment", "q-1", "--", renderSnooze(UNTIL, NOTE)], ["defer", "--until", UNTIL, "--", "q-1"], ["show", "q-1", "--json"]]);
assert.deepEqual(log.filter((l) => l.call[0] !== "show").map((l) => l.actor), [ME, ME], "the comment and the defer are the person's");
assert.deepEqual(item.labels, ["human", "question"], "the human label stays");
assert.equal(item.comments.at(-1).text, renderSnooze(UNTIL, NOTE));

reset({ status: "deferred", defer_until: UNTIL });
result = await act({ action: "unsnooze" });
assert.equal(result.ok, true);
assert.equal(result.bead.status, "open");
assert.deepEqual(calls(), [["show", "q-1", "--json"], ["comment", "q-1", "--", renderUnsnooze()], ["undefer", "--", "q-1"], ["show", "q-1", "--json"]]);
assert.deepEqual(log.filter((l) => l.call[0] !== "show").map((l) => l.actor), [ME, ME]);

// The item's state: 409 with a plain line, and no write.
for (const [fields, b, code] of [
  [{ status: "deferred", defer_until: UNTIL }, { action: "snooze", until: UNTIL, note: "" }, "not_snoozable"],
  [{ status: "closed" }, { action: "snooze", until: UNTIL, note: "" }, "not_snoozable"],
  [{ labels: ["question"] }, { action: "snooze", until: UNTIL, note: "" }, "not_snoozable"],
  [null, { action: "snooze", until: UNTIL, note: "" }, "not_snoozable"],
  [{}, { action: "unsnooze" }, "not_snoozed"],
  [{ status: "closed" }, { action: "unsnooze" }, "not_snoozed"],
  [{ status: "deferred", labels: ["question"] }, { action: "unsnooze" }, "not_snoozed"],
]) {
  reset(fields);
  result = await act(b);
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.code, code, `${b.action} on ${JSON.stringify(fields)}`);
  assert.match(result.error, /^[A-Z][^\n]*\.$/, "a plain line");
  assert.deepEqual(calls(), [["show", "q-1", "--json"]], "no write");
}

// An id that starts with "-" would be a flag to bd: no bd call runs at all.
for (const b of [{ action: "snooze", until: UNTIL, note: "" }, { action: "unsnooze" }]) {
  reset({ status: "deferred", defer_until: UNTIL });
  result = await snoozeHuman(store, "--db=/elsewhere", b, { actor: ME, log: (line) => lines.push(line) });
  assert.deepEqual([result.ok, result.status], [false, 409]);
  assert.deepEqual(calls(), [], `${b.action}: no bd call for a flag-like id`);
}

// A failed bd write answers 500 and says what is saved; never a success for a half-done act.
reset({});
fail.add("comment");
result = await act({ action: "snooze", until: UNTIL, note: NOTE });
assert.deepEqual([result.ok, result.status, result.code], [false, 500, "snooze_not_saved"]);
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment"], "no defer without its comment");
reset({});
fail.add("defer");
result = await act({ action: "snooze", until: UNTIL, note: NOTE });
assert.deepEqual([result.ok, result.status, result.code], [false, 500, "snooze_defer_failed"]);
assert.equal(result.error, "The snooze comment is saved, but the item is still in Needs You: try again.");
assert.equal(item.status, "open");
reset({ status: "deferred", defer_until: UNTIL });
fail.add("comment");
result = await act({ action: "unsnooze" });
assert.deepEqual([result.ok, result.status, result.code], [false, 500, "unsnooze_not_saved"]);
assert.deepEqual(calls().map((c) => c[0]), ["show", "comment"]);
reset({ status: "deferred", defer_until: UNTIL });
fail.add("undefer");
result = await act({ action: "unsnooze" });
assert.deepEqual([result.ok, result.status, result.code], [false, 500, "unsnooze_undefer_failed"]);
assert.equal(item.status, "deferred");
// The act is done and only the read after it fails: 2xx with no item, as for an answer.
reset({});
fail.add("final-show");
result = await act({ action: "snooze", until: UNTIL, note: NOTE });
assert.deepEqual([result.ok, result.bead], [true, null]);
assert.equal(item.status, "deferred");
assert.ok(lines.length > 0 && lines.every((line) => !line.includes(NOTE)), "no log line holds the note");
console.log("PASS snooze bd calls: comment then defer, comment then undefer, as the person; 409s write nothing; failed writes say so");
