// One theme for all boards: a theme chosen on one board (Settings, the sidebar
// toggle, the T key) or on the launcher shows on every board and the launcher.
// Until the first choice, a board keeps the theme of the older per-board key.
// Board A is the demo project; board B ("other") gets its data from a route
// stub, so nothing is written. Run against an isolated demo server:
//   BEADS_DEMO=1 npx next dev -p 3198 &
//   SCOTTY_TEST_URL=http://127.0.0.1:3198 node scripts/test-theme-all-boards.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.SCOTTY_TEST_URL;
assert.ok(base, 'Set SCOTTY_TEST_URL to an isolated demo server');
const ONE_KEY = 'bmus.theme-all';
const BOARD_A = '/p/demo?view=board';
const BOARD_B = '/p/other?view=board';
const LAUNCHER = '/';

const bead = (id) => ({id, title: `Theme ${id}`, status: 'open', issue_type: 'task', priority: 2, labels: [], dependencies: [], created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z'});
const otherBeads = [bead('other-a'), bead('other-b')];

const browser = await chromium.launch();
const errors = [];

/** A new browser profile; `seed` goes into localStorage once, before the first page loads. */
async function newContext(seed = {}) {
  const context = await browser.newContext({viewport: {width: 1400, height: 900}});
  await context.addInitScript((entries) => {
    if (localStorage.getItem('theme-test-seeded')) return;
    for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
    localStorage.setItem('theme-test-seeded', 'true');
  }, seed);
  await context.route('**/api/p/other/**', (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() !== 'GET') return route.fulfill({status: 405, json: {}});
    if (path.endsWith('/beads/stream')) return route.abort();
    if (path.endsWith('/beads')) return route.fulfill({json: {beads: otherBeads, meta: {kind: 'demo', humanActor: 'reviewer', humanAllowlist: ['reviewer'], pollIntervalMs: 300000}}});
    return route.fulfill({json: otherBeads.find((b) => path.endsWith(`/beads/${b.id}`)) ?? {}});
  });
  return context;
}

async function newPage(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => errors.push(e.message));
  return page;
}

// During load a second, hidden toggle can be mounted briefly; act on the visible one.
const themeToggle = (page) => page.getByTitle('Toggle theme', {exact: true}).filter({visible: true});

/**
 * The theme after hydration. The server renders no data-theme; the provider's
 * effect sets it after hydration, and the switch from the server's light
 * snapshot to the stored theme lands in the same task, so a few frames later
 * the value is final.
 */
async function settledTheme(page) {
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.theme));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150)))));
  return page.evaluate(() => document.documentElement.dataset.theme);
}

async function open(page, path) {
  await page.goto(`${base}${path}`);
  await themeToggle(page).waitFor();
  return settledTheme(page);
}

async function expectTheme(page, path, want, why) {
  assert.equal(await open(page, path), want, `${path}: ${why}`);
  const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  assert.equal(dark, want !== 'light', `${path}: the .dark class follows the ${want} theme`);
}

const waitTheme = (page, want) => page.waitForFunction((t) => document.documentElement.dataset.theme === t, want);
const stored = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);

try {
  // 1. A theme chosen in Settings on board A shows on board B and on the launcher.
  {
    const context = await newContext();
    const page = await newPage(context);
    await expectTheme(page, BOARD_A, 'light', 'no saved theme gives the default');
    await open(page, '/p/demo?view=settings');
    await page.getByRole('button', {name: /Dracula/}).click();
    await waitTheme(page, 'dracula');
    assert.equal(await stored(page, ONE_KEY), 'dracula', 'Settings writes the one key');
    assert.equal(await stored(page, 'bmus.theme.demo'), null, 'Settings writes no per-board key');
    await expectTheme(page, BOARD_B, 'dracula', 'a choice on board A shows on board B');
    await expectTheme(page, LAUNCHER, 'dracula', 'a choice on board A shows on the launcher');
    await context.close();
  }

  // 2. The toggle (sidebar button, launcher button, T key) works the same way.
  {
    const context = await newContext();
    const page = await newPage(context);
    await expectTheme(page, BOARD_B, 'light', 'no saved theme gives the default');
    await themeToggle(page).click();
    await waitTheme(page, 'dark');
    assert.equal(await stored(page, ONE_KEY), 'dark', 'the toggle writes the one key');
    await expectTheme(page, BOARD_A, 'dark', 'the sidebar toggle on board B shows on board A');
    await expectTheme(page, LAUNCHER, 'dark', 'the sidebar toggle on board B shows on the launcher');
    await themeToggle(page).click();
    await waitTheme(page, 'light');
    await expectTheme(page, BOARD_A, 'light', 'the launcher toggle shows on board A');
    await expectTheme(page, BOARD_B, 'light', 'the launcher toggle shows on board B');
    await page.keyboard.press('t');
    await waitTheme(page, 'dark');
    await expectTheme(page, BOARD_A, 'dark', 'the T key on board B shows on board A');
    await context.close();
  }

  // 3. Another open tab of another board follows at once (the storage event).
  {
    const context = await newContext();
    const pageA = await newPage(context);
    const pageB = await newPage(context);
    await expectTheme(pageA, BOARD_A, 'light', 'no saved theme gives the default');
    await expectTheme(pageB, BOARD_B, 'light', 'no saved theme gives the default');
    await pageA.bringToFront();
    await themeToggle(pageA).click();
    await waitTheme(pageA, 'dark');
    await waitTheme(pageB, 'dark');
    await context.close();
  }

  // 4. No change at the update: a board with only its old per-board key keeps
  //    that theme until the first choice; then every board uses the one key.
  {
    const context = await newContext({'bmus.theme.demo': 'dark'});
    const page = await newPage(context);
    await expectTheme(page, BOARD_A, 'dark', 'the old per-board key holds until the first choice');
    await expectTheme(page, BOARD_A, 'dark', 'the old per-board key holds after a reload');
    await expectTheme(page, BOARD_B, 'light', 'a board without an old key gets the default');
    await expectTheme(page, LAUNCHER, 'light', 'the launcher without an old key gets the default');
    await open(page, BOARD_B);
    await themeToggle(page).click();
    await waitTheme(page, 'dark');
    await expectTheme(page, LAUNCHER, 'dark', 'the first choice reaches the launcher');
    await expectTheme(page, BOARD_A, 'dark', 'the first choice reaches board A');
    await themeToggle(page).click();
    await waitTheme(page, 'light');
    await expectTheme(page, BOARD_B, 'light', 'a choice on board A reaches board B');
    await expectTheme(page, BOARD_A, 'light', 'the one key overrides the old per-board key');
    assert.equal(await stored(page, 'bmus.theme.demo'), 'dark', 'the old per-board key is never written');
    assert.equal(await stored(page, ONE_KEY), 'light');
    await context.close();
  }
  {
    // The older single key still applies when a board has no own key; the
    // board's own old key comes before it.
    const context = await newContext({'bmus-theme': 'nord', 'bmus.theme.other': 'light', 'bmus.theme': 'dark'});
    const page = await newPage(context);
    await expectTheme(page, BOARD_A, 'nord', 'the older single key applies to a board without its own key');
    await expectTheme(page, BOARD_B, 'light', "the board's own old key comes before the older single key");
    await expectTheme(page, LAUNCHER, 'dark', "the launcher's old key holds until the first choice");
    await context.close();
  }

  // 5. An unknown stored id gives the default.
  {
    const context = await newContext({[ONE_KEY]: 'no-such-theme', 'bmus.theme.demo': 'dark'});
    const page = await newPage(context);
    await expectTheme(page, BOARD_A, 'light', 'an unknown id in the one key gives the default');
    await expectTheme(page, LAUNCHER, 'light', 'an unknown id in the one key gives the default');
    await context.close();
  }
  {
    const context = await newContext({'bmus.theme.demo': 'no-such-theme'});
    const page = await newPage(context);
    await expectTheme(page, BOARD_A, 'light', 'an unknown id in an old per-board key gives the default');
    await context.close();
  }

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS: one theme for all boards (Settings, toggle, T key, launcher, other tabs, old keys, unknown ids)');
} finally {
  await browser.close();
}
