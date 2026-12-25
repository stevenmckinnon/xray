/**
 * Record what xray says about the playground's hand-written button, for the docs panel.
 *
 *   node scripts/capture-report.mjs [playground url]
 *
 * Writes `inspect()` output to src/data/report.json as it came, less the `signature` xray
 * caches by. Playwright comes from the repo root, one folder up, so install there first.
 */
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const url = new URL(process.argv[2] ?? 'http://localhost:5199/');
url.searchParams.set('xray-dump', '.hand-button');

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(url.href);
  const { signature, ...report } = JSON.parse(await page.locator('#xray-dump').textContent());
  writeFileSync(new URL('../src/data/report.json', import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`${report.tag}: ${report.findings.length} findings → src/data/report.json`);
} finally {
  await browser.close();
}
