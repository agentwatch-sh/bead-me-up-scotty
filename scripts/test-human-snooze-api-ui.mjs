// Snooze on the Needs You card (the contract with agentwatch: lib/human-snooze.ts).
// API and browser checks on an isolated server and a disposable bd board only
// (SCOTTY_TEST_URL, SCOTTY_CHOICES_REPO, project id "choices"): the route's
// comment bytes and bd writes, each refusal, the card's Snooze menu, the
// "Snoozed (N)" list shown and hidden, and Bring back now. The browser runs in
// Buenos Aires time (UTC-3), with no zone from a host: the board's zone is the browser's.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";

const base = process.env.SCOTTY_TEST_URL;
const repo = process.env.SCOTTY_CHOICES_REPO;
assert.ok(base && repo, "Set SCOTTY_TEST_URL and SCOTTY_CHOICES_REPO to disposable fixtures");
const BD = process.env.SCOTTY_TEST_BD || "bd";
const bd = (...args) => JSON.parse(execFileSync(BD, args, { cwd: repo, encoding: "utf8" }));
const bdRaw = (...args) => execFileSync(BD, args, { cwd: repo, encoding: "utf8" });
const create = (title, labels = "human,question") => bd("create", `--title=${title}`, "--type", "task", "--labels", labels, "--json").id;
const show = (id) => bd("show", id, "--json")[0];
const comments = (id) => bd("comments", id, "--json");
const post = (id, body) => fetch(`${base}/api/p/choices/beads/${id}/human`, {
  method: "POST", headers: { "content-type": "application/json", origin: new URL(base).origin }, body: JSON.stringify(body),
});
const actor = (await (await fetch(`${base}/api/p/choices/beads`)).json()).meta.humanActor;
assert.ok(actor, "the board names its person");

// The contract's section 2, written here from the contract (not from the code under test).
const snoozeText = (until, note) => `The person is blocked and cannot do this until ${until}${note ? `: ${note}` : "."}`
  + `\n\n\`\`\`board-snooze\n{"version":1,"until":"${until}","note":${JSON.stringify(note)}}\n\`\`\``;
const UNSNOOZE = 'The person brought this back.\n\n```board-unsnooze\n{"version":1}\n```';
const utc = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const isSnoozedNow = (b) => b.status === "deferred" && (b.labels ?? []).includes("human") && !!b.defer_until;
const snoozedOnBoard = () => bdRaw("export", "--json").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((b) => b.id && isSnoozedNow(b));
const leftovers = snoozedOnBoard().map((b) => b.id);

// ---- API: a snooze writes the canonical comment as the person, then bd defer --until ----
{
  const id = create("Pick the laptop model?");
  const until = utc(Date.now() + DAY);
  const NOTE = "Espero la máquina nueva — 東京 🚀";
  const response = await post(id, { action: "snooze", until, note: NOTE });
  assert.equal(response.status, 200, await response.text());
  const item = show(id);
  assert.equal(item.status, "deferred");
  assert.equal(item.defer_until, until);
  assert.ok(item.labels.includes("human"), "the human label stays");
  const last = comments(id).at(-1);
  assert.deepEqual([...Buffer.from(last.text, "utf8")], [...Buffer.from(snoozeText(until, NOTE), "utf8")], "the exact comment bytes");
  assert.equal(last.author, actor);
  // A snoozed item is not in Needs You: no second snooze, no new comment.
  const again = await post(id, { action: "snooze", until, note: "" });
  assert.equal(again.status, 409);
  assert.match((await again.json()).error, /^[A-Z][^\n]*\.$/);
  assert.equal(comments(id).length, 1);
  // Bring back now: the comment, then bd undefer.
  const back = await post(id, { action: "unsnooze" });
  assert.equal(back.status, 200, await back.text());
  assert.equal(show(id).status, "open");
  assert.equal(comments(id).at(-1).text, UNSNOOZE);
  assert.equal(comments(id).at(-1).author, actor);
  assert.equal((await post(id, { action: "unsnooze" })).status, 409, "an item in Needs You is not snoozed");
  // No note: the line ends with a full stop and the fence holds "".
  const plain = utc(Date.now() + 4 * HOUR);
  assert.equal((await post(id, { action: "snooze", until: plain, note: "" })).status, 200);
  assert.equal(comments(id).at(-1).text, snoozeText(plain, ""));
  assert.equal((await post(id, { action: "unsnooze" })).status, 200);
  console.log("PASS snooze API: the comment bytes as the person, bd defer --until, Bring back now with bd undefer");
}

// ---- API: each refusal answers a plain line and writes nothing ----
{
  const id = create("Approve the budget?");
  const until = utc(Date.now() + DAY);
  for (const [body, status] of [
    [{ action: "snooze", until: until.replace("Z", ".000Z"), note: "" }, 400],
    [{ action: "snooze", until: until.replace("Z", "+00:00"), note: "" }, 400],
    [{ action: "snooze", until: utc(Date.now() + 5 * 60 * 1000), note: "" }, 400],
    [{ action: "snooze", until: utc(Date.now() + 91 * DAY), note: "" }, 400],
    [{ action: "snooze", until, note: "x".repeat(501) }, 400],
    [{ action: "snooze", until, note: " padded " }, 400],
    [{ action: "snooze", until }, 400],
    [{ action: "snooze", until, note: "", click_id: "c-1" }, 400],
    [{ action: "unsnooze", note: "" }, 400],
    [{ action: "unsnooze" }, 409],
  ]) {
    const response = await post(id, body);
    assert.equal(response.status, status, JSON.stringify(body));
    const answer = await response.json();
    assert.match(answer.error, /^[A-Z][^\n]*\.$/, `a plain line for ${JSON.stringify(body)}`);
  }
  assert.equal(comments(id).length, 0, "a refused act writes no comment");
  assert.equal(show(id).status, "open");
  // A closed item and an item without the human label are not in Needs You.
  const closed = create("Closed already?");
  bdRaw("close", closed);
  const work = create("Plain work", "backlog");
  for (const other of [closed, work]) {
    const response = await post(other, { action: "snooze", until, note: "" });
    assert.equal(response.status, 409);
    assert.equal(comments(other).length, 0);
  }
  console.log("PASS snooze API: 400 for the keys, the form, the bounds and the note; 409 for the item's state; nothing written");
}

// ---- Browser: the card's Snooze, the Snoozed list, Bring back now ----
const browser = await chromium.launch({ executablePath: process.env.SCOTTY_BROWSER_EXECUTABLE || undefined });
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "America/Argentina/Buenos_Aires" });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  const card = (id) => page.locator(`[data-keyboard-bead-id="${id}"]`);
  // A list export already running when the item was created can answer without it: load again until it shows.
  const visit = async (id) => {
    for (let attempt = 1; ; attempt++) {
      await page.goto(`${base}/p/choices?view=needsyou`);
      try {
        await card(id).getByRole("button", { name: "Snooze", exact: true }).waitFor({ timeout: 8000 });
        return card(id);
      } catch (e) {
        if (attempt === 4) throw e;
      }
    }
  };
  const waiting = async () => Number((await page.getByText(/· \d+ waiting on you|· nothing waiting/).textContent()).match(/\d+/)?.[0] ?? 0);
  const snoozedButton = page.getByRole("button", { name: /^Snoozed \(\d+\)$/ });
  const NOTE = "I need the new laptop first.";

  // A preset: the card leaves Needs You and its count; the item is snoozed for a day with the note.
  const first = create("Which laptop model should we order?");
  let panel = await visit(first);
  const before = await waiting();
  await panel.getByRole("button", { name: "Snooze", exact: true }).click();
  const menu = page.locator(`[data-snooze-panel="${first}"]`);
  await menu.getByRole("textbox", { name: "Why you are blocked (optional)" }).fill(NOTE);
  const clicked = Date.now();
  await menu.getByRole("group", { name: "Snooze for" }).getByRole("button", { name: "1 day", exact: true }).click();
  await panel.waitFor({ state: "detached" });
  assert.equal(await waiting(), before - 1, "the count leaves with the card");
  let item = show(first);
  assert.equal(item.status, "deferred");
  const ahead = Date.parse(item.defer_until) - clicked;
  assert.ok(Math.abs(ahead - DAY) < 2 * 60 * 1000, `one day ahead (${ahead} ms)`);
  assert.equal(comments(first).at(-1).text, snoozeText(item.defer_until, NOTE));

  // "Snoozed (N)" is collapsed; open, it shows the title, the return time in the board's zone and the note.
  await snoozedButton.waitFor();
  assert.equal(await snoozedButton.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator(`[data-snoozed-item="${first}"]`).count(), 0, "collapsed");
  await snoozedButton.click();
  const row = page.locator(`[data-snoozed-item="${first}"]`);
  await row.waitFor();
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const local = new Date(Date.parse(item.defer_until) - 3 * HOUR); // Buenos Aires: UTC-3, no DST
  const two = (n) => String(n).padStart(2, "0");
  const shown = `${MONTHS[local.getUTCMonth()]} ${local.getUTCDate()}, ${local.getUTCFullYear()}, ${two(local.getUTCHours())}:${two(local.getUTCMinutes())}`;
  const text = await row.textContent();
  assert.ok(text.includes("Which laptop model should we order?"), text);
  assert.ok(text.includes(`Back in Needs You at ${shown}`), `${text} holds ${shown}`);
  assert.ok(text.includes(`Your note: ${NOTE}`), text);

  // A date and time: the field is read in the board's zone and sent as UTC.
  const second = create("Sign the vendor contract?");
  panel = await visit(second);
  await panel.getByRole("button", { name: "Snooze", exact: true }).click();
  const menu2 = page.locator(`[data-snooze-panel="${second}"]`);
  await menu2.getByRole("button", { name: "A date and time…" }).click();
  const day = new Date(Date.now() + 2 * DAY - 3 * HOUR);
  const wall = `${day.getUTCFullYear()}-${two(day.getUTCMonth() + 1)}-${two(day.getUTCDate())}T09:30`;
  await menu2.getByLabel("Back at").fill(wall);
  // A note too long keeps every choice of time off.
  await menu2.getByRole("textbox", { name: "Why you are blocked (optional)" }).fill("x".repeat(501));
  assert.equal(await menu2.getByRole("button", { name: "Snooze until then" }).isDisabled(), true);
  assert.equal(await menu2.getByRole("button", { name: "4 hours" }).isDisabled(), true);
  await menu2.getByRole("textbox", { name: "Why you are blocked (optional)" }).fill("");
  // A refusal shows its plain line, and the card stays.
  await page.route(`**/beads/${second}/human`, (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "This item is not in Needs You, so it cannot be snoozed.", code: "not_snoozable" }) }));
  await menu2.getByRole("button", { name: "Snooze until then" }).click();
  await menu2.getByRole("alert").filter({ hasText: "This item is not in Needs You, so it cannot be snoozed." }).waitFor();
  assert.equal(show(second).status, "open");
  await page.unroute(`**/beads/${second}/human`);
  await menu2.getByRole("button", { name: "Snooze until then" }).click();
  await panel.waitFor({ state: "detached" });
  item = show(second);
  assert.equal(item.status, "deferred");
  assert.equal(item.defer_until, `${wall}:00Z`.replace(/T09:30:00Z$/, "T12:30:00Z"), "09:30 in Buenos Aires is 12:30 UTC");
  assert.equal(comments(second).at(-1).text, snoozeText(item.defer_until, ""));

  // An item deferred with no time is no snooze: it shows nowhere new.
  const parked = create("Parked question?");
  bdRaw("defer", parked);
  await page.goto(`${base}/p/choices?view=needsyou`);
  await snoozedButton.click();
  await page.locator(`[data-snoozed-item="${second}"]`).waitFor();
  assert.equal(await page.locator(`[data-snoozed-item="${parked}"]`).count(), 0, "no time: not in Snoozed");
  assert.equal(await card(parked).count(), 0, "deferred: not in Needs You");

  // Bring back now: the item is in Needs You again, and the list hides at 0.
  for (const id of [first, second]) {
    await page.locator(`[data-snoozed-item="${id}"]`).getByRole("button", { name: "Bring back now" }).click();
    await page.locator(`[data-snoozed-item="${id}"]`).waitFor({ state: "detached" });
    await card(id).getByRole("button", { name: "Snooze", exact: true }).waitFor();
    assert.equal(show(id).status, "open");
    assert.equal(comments(id).at(-1).text, UNSNOOZE);
    assert.equal(comments(id).at(-1).author, actor);
  }
  if (leftovers.length === 0) {
    await page.goto(`${base}/p/choices?view=needsyou`);
    await card(first).waitFor();
    assert.equal(await snoozedButton.count(), 0, "no snoozed item: no list");
  } else {
    console.log(`SKIP the hidden list check: the board had snoozed items before the test (${leftovers.length})`);
  }
  await context.close();
  assert.deepEqual(errors, []);
  console.log("PASS snooze UI: presets, the note, a date and time in the board's zone, the count, Snoozed (N) shown and hidden, Bring back now");
} finally {
  await browser.close();
}
