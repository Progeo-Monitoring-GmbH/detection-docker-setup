// Browser part of `manage.py measure_portal` - not a Playwright test (no
// .e2e.ts): plain Node, started by the command with its settings in
// MEASURE_CONFIG (JSON) and the demo token in MEASURE_TOKEN.
//
// Per run a fresh browser (empty cache, like a first visit) logs in by the
// demo link and measures:
//   load     - page.goto of each project's status page (a full page load);
//   overview - page.goto of /location/overview/ (a full page load);
//   switch   - from there client-side navigation to each project (as the
//              sidebar's links - the first visit in this page session);
//   return   - client-side navigation back to each project (visited before).
// Per page: plan_ms (status: plan drawn - no spinner, the heatmap canvas,
// the tiles or the Lageplan zones; tiles and zones need no measurements,
// on a client-side switch they are there at once - data_ms is the time to
// the first heatmap answer of the page), settled_ms (the last GET answered, then 1.5 s quiet),
// requests (GETs), kb (bytes on the wire, compressed), heatmaps
// (heatmap GETs), duplicates (GETs of an URL already asked for on this
// page) and slowest (the GET that took longest, its path and ms). Writes the rows as JSON to config.out.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { chromium } = createRequire(path.join(frontend, 'package.json'))('playwright');

const config = JSON.parse(process.env.MEASURE_CONFIG ?? '{}');
const token = process.env.MEASURE_TOKEN ?? '';
const BASE = config.base.replace(/\/$/, '');
const QUIET_MS = 1500;
const LIMIT_MS = 120000;

const isGet = (request) =>
  request.method() === 'GET' &&
  ['fetch', 'xhr'].includes(request.resourceType()) &&
  !request.url().includes('/heartbeat/');

const measure = async (page, open, { plan }) => {
  const rows = [];
  let inflight = 0;
  let lastDone = 0;
  let bytes = 0;
  let dataAt = null;
  let slowest = null;
  const seen = new Map();
  const startedAt = new Map();
  const began = new Map();
  const onRequest = (request) => {
    if (!isGet(request)) return;
    inflight += 1;
    const url = request.url();
    seen.set(url, (seen.get(url) ?? 0) + 1);
    startedAt.set(request, Date.now());
    began.set(request, Date.now());
    rows.push(url);
  };
  const onDone = async (request) => {
    // Only this page's requests - one of the page before may end later.
    if (!isGet(request) || !startedAt.has(request)) return;
    startedAt.delete(request);
    inflight -= 1;
    lastDone = Date.now();
    const took = lastDone - began.get(request);
    const shortUrl = request.url().replace(BASE, '').split('?')[0];
    if (!slowest || took > slowest.ms) slowest = { url: shortUrl, ms: took };
    if (dataAt === null && shortUrl.includes('/heatmap/')) dataAt = lastDone;
    try {
      bytes += (await request.sizes()).responseBodySize;
    } catch {
      // gone with a navigation
    }
  };
  page.on('request', onRequest);
  page.on('requestfinished', onDone);
  page.on('requestfailed', onDone);
  const started = Date.now();
  let planMs = null;
  try {
    await open();
    // The plan as the location shows it: the heatmap (canvas), tiles or the
    // zones of a Lageplan - a location without one (climate sensors only)
    // keeps plan_ms null. Settled: no spinner, nothing on its way for QUIET_MS.
    const state = () =>
      page.evaluate(() => ({
        loading: Boolean(document.querySelector('[data-testid="status-loading"]')),
        plan: Boolean(
          document.querySelector(
            '[data-testid="plan-panel"] canvas, [data-testid="plan-panel-tiles-tile"], [data-testid="lageplan-zone"]',
          ),
        ),
      }));
    let quietSince = Date.now();
    while (Date.now() - started < LIMIT_MS) {
      const now = await state().catch(() => ({ loading: true, plan: false }));
      if (plan && planMs === null && !now.loading && now.plan) {
        planMs = Date.now() - started;
      }
      if (inflight > 0 || now.loading) {
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= QUIET_MS) {
        break;
      }
      await page.waitForTimeout(25);
    }
  } finally {
    page.off('request', onRequest);
    page.off('requestfinished', onDone);
    page.off('requestfailed', onDone);
  }
  return {
    plan_ms: planMs,
    settled_ms: lastDone ? lastDone - started : null,
    data_ms: dataAt ? dataAt - started : null,
    slowest,
    // Still on their way when the page counted as settled (or at the limit).
    open: startedAt.size,
    requests: rows.length,
    heatmaps: rows.filter((url) => url.includes('/heatmap/')).length,
    duplicates: [...seen.values()].reduce((sum, count) => sum + count - 1, 0),
    kb: Math.round(bytes / 1024),
  };
};

const spa = (page, target) =>
  page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, target);

const results = [];
const record = (run, scenario, page, values) => {
  const row = { run, scenario, page, ...values };
  results.push(row);
  console.log(JSON.stringify(row));
};

const browser = await chromium.launch();
try {
  for (let run = 0; run < config.runs; run += 1) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-DE' });
    const page = await context.newPage();
    const login = await measure(
      page,
      async () => {
        await page.goto(`${BASE}/demo/login/${token}`);
        await page.waitForURL((url) => !url.pathname.startsWith('/demo/login'), { timeout: LIMIT_MS });
      },
      { plan: true },
    );
    record(run, 'login', page.url().replace(BASE, ''), login);
    for (const project of config.projects) {
      const target = `/project/${project}/status`;
      record(run, 'load', target, await measure(page, () => page.goto(`${BASE}${target}`), { plan: true }));
    }
    // A full page load: the next switches start with nothing kept in memory.
    record(run, 'overview', '/location/overview/', await measure(page, () => page.goto(`${BASE}/location/overview/`), { plan: false }));
    for (const project of config.projects) {
      const target = `/project/${project}/status`;
      record(run, 'switch', target, await measure(page, () => spa(page, target), { plan: true }));
    }
    for (const project of config.projects) {
      const target = `/project/${project}/status`;
      record(run, 'return', target, await measure(page, () => spa(page, target), { plan: true }));
    }
    await context.close();
  }
} finally {
  await browser.close();
}
fs.writeFileSync(config.out, JSON.stringify(results, null, 2));
