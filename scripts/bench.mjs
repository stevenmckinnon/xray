/**
 * How long xray takes on a page the size of a real application.
 *
 *   pnpm bench                    # human-readable table
 *   pnpm bench --json             # the same numbers, for comparing two commits
 *   pnpm bench --runs 9
 *   pnpm bench --client old.js    # measure another build's dist/client.js
 *
 * Each run gets a fresh page, because the interesting numbers are about caches that
 * have not been filled yet. What is printed is the median across runs, which throws
 * away the run that lost the CPU to something else.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { buildCards, buildFixture } from './bench-fixture.mjs';

const { values: args } = parseArgs({
  options: {
    runs: { type: 'string', default: '7' },
    client: { type: 'string', default: fileURLToPath(new URL('../dist/client.js', import.meta.url)) },
    json: { type: 'boolean', default: false },
  },
});

const clientSource = readFileSync(args.client, 'utf8');

const html = buildFixture();
/** How many cards. Four times as many should take about four times as long. */
const CARDS = [200, 400, 800, 5000];
const browser = await chromium.launch({ headless: true });

async function open(html) {
  const page = await browser.newPage();
  // A real origin: `cssRules` throws on an opaque one.
  await page.route('http://xray.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: html }),
  );
  await page.goto('http://xray.test/');
  await page.addScriptTag({ content: clientSource });
  await page.evaluate(() => {
    window.__xrayClient.start({ hotkeys: [] });
    /** An async sweep: how long it took, and the longest it kept the page waiting. */
    window.timeAsync = async (options) => {
      // A task that keeps re-posting itself. The longest gap between two of its turns is
      // the longest anything else on the page had to wait, which is what a slice means
      // to a user and does not depend on the sweep reporting on itself.
      const beat = new MessageChannel();
      let last = performance.now();
      let worst = 0;
      let running = true;
      beat.port1.onmessage = () => {
        const now = performance.now();
        worst = Math.max(worst, now - last);
        last = now;
        if (running) beat.port2.postMessage(0);
      };
      beat.port2.postMessage(0);
      const from = performance.now();
      await window.__xray.recordAsync(options);
      const total = performance.now() - from;
      await new Promise((resolve) => setTimeout(resolve, 0));
      running = false;
      return { total, worst };
    };
  });
  return page;
}

async function measureCards(cards) {
  const page = await open(buildCards(cards));
  const result = await page.evaluate(async () => {
    const xray = window.__xray;
    const every = { maxElements: Infinity, perSource: Infinity };
    document.body.getBoundingClientRect();
    xray.refresh();
    const from = performance.now();
    xray.record(every);
    const sync = performance.now() - from;
    xray.refresh();
    return { sync, ...(await window.timeAsync(every)) };
  });
  await page.close();
  return { [`cards${cards}`]: result.sync, [`cardsAsync${cards}`]: result.total, [`cardsWorst${cards}`]: result.worst };
}

async function measure() {
  const page = await open(html);
  const result = await page.evaluate(async () => {
    const xray = window.__xray;
    const time = (fn) => {
      const from = performance.now();
      fn();
      return performance.now() - from;
    };
    // Whatever the page itself still owed the browser is not ours to be charged for.
    document.body.getBoundingClientRect();

    const all = [...document.querySelectorAll('#root *')];
    // Every eleventh element, in an order a pointer might visit them: the point of a
    // stride coprime with the row length is to land on every kind of element.
    const sample = all.filter((_, i) => i % 11 === 0);

    const out = { elements: document.querySelectorAll('*').length };
    xray.refresh();
    out.refresh = time(() => xray.refresh());
    out.coldInspect = time(() => xray.inspect(document.querySelector('.cell')));
    // One untimed pass resolves each theme context, so what is timed is a hover over an
    // element in a context xray has already seen: the normal case.
    for (const el of sample) xray.inspect(el);
    const warm = sample.map((el) => time(() => xray.inspect(el))).sort((a, b) => a - b);
    const at = (q) => warm[Math.min(warm.length - 1, Math.floor(warm.length * q))];
    out.warmP50 = at(0.5);
    out.warmP95 = at(0.95);

    // A first visit to each element, contexts warm but nothing known about the element.
    xray.refresh();
    const visits = all.filter((_, i) => i % 13 === 5).map((el) => time(() => xray.inspect(el))).sort((a, b) => a - b);
    out.visitP50 = visits[Math.floor(visits.length * 0.5)];
    out.visitP95 = visits[Math.floor(visits.length * 0.95)];

    xray.refresh();
    out.sweep = time(() => xray.record({ maxElements: 10_000 }));
    xray.refresh();
    out.sweepEvery = time(() => xray.record({ maxElements: 10_000, perSource: Infinity }));

    xray.refresh();
    const { total, worst } = await window.timeAsync({ maxElements: 10_000 });
    out.asyncSweep = total;
    out.asyncWorstSlice = worst;

    const diagnosis = xray.diagnose();
    out.tokens = xray.resolver.collected.tokenNames.length;
    out.rules = diagnosis.rules;
    out.axes = diagnosis.axes.map((a) => `${a.name}[${a.variants}]`).join(' ');
    return out;
  });
  await page.close();
  for (const cards of CARDS) Object.assign(result, await measureCards(cards));
  return result;
}

const runs = [];
try {
  await measure(); // The first page in a browser pays for starting its renderer.
  for (let i = 0; i < Number(args.runs); i++) runs.push(await measure());
} finally {
  await browser.close();
}

const median = (key) => {
  const sorted = runs.map((r) => r[key]).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const METRICS = [
  ['refresh', 'refresh()'],
  ['coldInspect', 'first inspect() after a refresh'],
  ['warmP50', 'inspect() again, p50'],
  ['warmP95', 'inspect() again, p95'],
  ['visitP50', 'inspect() of a new element, p50'],
  ['visitP95', 'inspect() of a new element, p95'],
  ['sweep', 'record(), 3 per source location'],
  ['sweepEvery', 'record(), every element'],
  ['asyncSweep', 'recordAsync(), total'],
  ['asyncWorstSlice', 'recordAsync(), worst slice'],
  ...CARDS.flatMap((cards) => [
    [`cards${cards}`, `${cards} dark: cards, record()`],
    [`cardsAsync${cards}`, `${cards} dark: cards, recordAsync()`],
    [`cardsWorst${cards}`, `${cards} dark: cards, worst slice`],
  ]),
];
const { elements, tokens, rules, axes } = runs[0];

if (args.json) {
  const medians = Object.fromEntries(METRICS.map(([key]) => [key, median(key)]));
  console.log(JSON.stringify({ fixture: { elements, tokens, rules, axes }, runs: runs.length, medians }, null, 2));
} else {
  console.log(`\n${elements} elements, ${tokens} tokens, ${rules} rules, axes ${axes}`);
  console.log(`median of ${runs.length} runs, ms\n`);
  for (const [key, label] of METRICS) {
    const value = median(key);
    if (Number.isFinite(value)) console.log(`  ${label.padEnd(36)} ${value.toFixed(1).padStart(8)}`);
  }
}
