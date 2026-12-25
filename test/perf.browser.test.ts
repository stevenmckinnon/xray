/**
 * Speed, and the asynchronous sweep, on the page `pnpm bench` measures.
 *
 * Timings here are ceilings, not targets. A CI machine is several times slower than a
 * laptop and shares its cores, so each is set where only a change of kind would reach it:
 * restyling the page once per finding, say, which is what this used to do. The counts
 * beside them do not depend on the machine, and are the ones that will notice first.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildCards, buildFixture } from '../scripts/bench-fixture.mjs';
import type { RecordDeps } from '../src/client/record';
import { bundleRecord, findChromium, openPage } from './browser';

const chromium = await findChromium();

describe.skipIf(!chromium)('performance on a 3,000 element page', () => {
  let browser: Browser;
  let page: Page;
  let record: string;

  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
    record = await bundleRecord();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    page = await openPage(browser, buildFixture(), [record]);
    await page.evaluate(() => {
      window.freshDeps = () => {
        const xray = window.__xray as never as {
          refresh(): void;
          resolver: RecordDeps['resolver'];
          collectedFor: RecordDeps['collectedFor'];
        };
        xray.refresh();
        return {
          resolver: xray.resolver,
          collectedFor: (el) => xray.collectedFor(el),
          analyseOptions: { lengthTolerance: 1, colorTolerance: 0.02 },
        };
      };
      window.pageState = () => {
        const attributes = (el: Element) => [...el.attributes].map((a) => `${a.name}=${a.value}`).join();
        return [...document.querySelectorAll('*')].map((el) => `${el.tagName} ${attributes(el)}`).join('\n');
      };
    });
  }, 60_000);
  afterEach(async () => {
    await page?.close();
  });

  it('is the page it claims to be', async () => {
    const shape = await page.evaluate(() => ({
      elements: document.querySelectorAll('*').length,
      axes: window.__xray!.diagnose().axes.map((a) => a.variants.length),
      tokens: window.freshDeps().resolver.index(document.querySelector('.cell')!).tokens.size,
    }));
    expect(shape.elements).toBeGreaterThan(2900);
    expect(shape.tokens).toBeGreaterThan(1450);
    expect(shape.axes).toEqual([2, 4]);
  });

  it('inspects an element it has not seen before without a visible pause', async () => {
    const p95 = await page.evaluate(() => {
      window.freshDeps();
      // Nothing warmed up first: the handful of elements that open a new theme context are
      // too few to reach the 95th percentile, unless every new token costs a restyle.
      const others = [...document.querySelectorAll('#root *')].filter((_, i) => i % 13 === 5);
      const times = others.map((el) => {
        const from = performance.now();
        window.__xray!.inspect(el);
        return performance.now() - from;
      });
      return times.sort((a, b) => a - b)[Math.floor(times.length * 0.95)]!;
    });
    // The budget is 8ms and a laptop takes 2. Three times the budget is the room CI gets.
    expect(p95).toBeLessThan(24);
  });

  it('sweeps the page without restyling it once per finding', async () => {
    const { ms, swaps, probes, high } = await page.evaluate(() => {
      const deps = window.freshDeps();
      const observer = new MutationObserver(() => {});
      observer.observe(document.documentElement, { attributes: true, childList: true, subtree: true });
      const from = performance.now();
      const recording = window.__xrayRecord.recordPage(deps, { maxElements: 10_000 });
      const ms = performance.now() - from;
      const records = observer.takeRecords();
      observer.disconnect();
      return {
        ms,
        high: recording.totals.high,
        swaps: records.filter((r) => r.type === 'attributes').length,
        probes: records.filter((r) => r.addedNodes.length).length,
      };
    });
    expect(high).toBeGreaterThan(300);
    // About 50 and 25. Probing for each finding separately took 700 and 1,900.
    expect(swaps).toBeGreaterThan(0);
    expect(swaps).toBeLessThan(200);
    expect(probes).toBeLessThan(200);
    expect(ms).toBeLessThan(5000);
  }, 30_000);

  describe('recordPageAsync', () => {
    for (const sliceMs of [undefined, 0]) {
      it(`finds exactly what recordPage finds (sliceMs ${sliceMs ?? 'default'})`, async () => {
        const { sync, async, same } = await page.evaluate(async (sliceMs) => {
          const before = window.pageState();
          const strip = ({ createdAt, scanned: { durationMs, ...scanned }, ...rest }: ReturnType<typeof window.__xrayRecord.recordPage>) =>
            ({ ...rest, scanned });
          const options = { maxElements: 1500, minSeverity: 'ok' as const };
          const sync = strip(window.__xrayRecord.recordPage(window.freshDeps(), options));
          const async = strip(await window.__xrayRecord.recordPageAsync(window.freshDeps(), { ...options, sliceMs }));
          return { sync, async, same: window.pageState() === before };
        }, sliceMs);
        expect(async).toEqual(sync);
        expect(sync.findings.length).toBeGreaterThan(300);
        expect(same).toBe(true);
      }, 60_000);
    }

    it('gives the page a turn often enough', async () => {
      const worst = await page.evaluate(async () => {
        /**
         * The longest anything else on the page had to wait, from a task that keeps
         * re-posting itself. Measured from outside, so it holds the sweep to what a user
         * would feel rather than to what it reports about itself.
         */
        const measure = async () => {
          const deps = window.freshDeps();
          document.body.getBoundingClientRect();
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
          const { port1, port2 } = new MessageChannel();
          let last = performance.now();
          let worst = 0;
          let turns = 0;
          port1.onmessage = () => {
            const now = performance.now();
            worst = Math.max(worst, now - last);
            last = now;
            turns++;
            port2.postMessage(0);
          };
          port2.postMessage(0);
          await window.__xrayRecord.recordPageAsync(deps, { maxElements: 10_000 });
          worst = Math.max(worst, performance.now() - last);
          port1.close();
          if (turns < 10) throw new Error(`only ${turns} turns`);
          return worst;
        };
        // The best of three: one of them losing the CPU to a neighbour says nothing.
        return Math.min(await measure(), await measure(), await measure());
      });
      // The budget is 50ms, and a laptop takes 40 with a repaint included.
      expect(worst).toBeLessThan(150);
    }, 60_000);

    it('reports progress up to the end', async () => {
      const calls = await page.evaluate(async () => {
        const calls: [number, number][] = [];
        await window.__xrayRecord.recordPageAsync(window.freshDeps(), { onProgress: (done, total) => calls.push([done, total]) });
        return calls;
      });
      expect(calls.length).toBeGreaterThan(5);
      expect(calls.map(([done]) => done)).toEqual(calls.map(([done]) => done).sort((a, b) => a - b));
      expect(new Set(calls.map(([, total]) => total)).size).toBe(1);
      expect(calls.at(-1)![0]).toBe(calls.at(-1)![1]);
    }, 30_000);

    it('stops when aborted, with nothing left in the page', async () => {
      const result = await page.evaluate(async () => {
        const before = window.pageState();
        const run = (signal: AbortSignal, onProgress?: (done: number) => void) =>
          window.__xrayRecord
            .recordPageAsync(window.freshDeps(), { signal, onProgress, sliceMs: 1 })
            .then(() => 'finished', (error: unknown) => (error instanceof DOMException ? error.name : String(error)));

        const early = new AbortController();
        // A reason of the caller's own must not change what the promise rejects with.
        early.abort('changed my mind');
        let calls = 0;
        const never = await run(early.signal, () => calls++);

        const outcomes: string[] = [];
        const states: boolean[] = [];
        for (const stopAt of [0, 12, 40, 200]) {
          const controller = new AbortController();
          let after = 0;
          outcomes.push(
            await run(controller.signal, (done) => {
              if (controller.signal.aborted) after++;
              if (done >= stopAt) controller.abort();
            }),
          );
          states.push(after === 0 && window.pageState() === before);
        }
        return { never, calls, outcomes, states };
      });
      expect(result).toEqual({
        never: 'AbortError',
        calls: 0,
        outcomes: ['AbortError', 'AbortError', 'AbortError', 'AbortError'],
        states: [true, true, true, true],
      });
    }, 30_000);

    it('carries on when the page changes underneath it', async () => {
      const { warnings, analysed, chosen, mode } = await page.evaluate(async () => {
        let chosen = 0;
        let changed = false;
        const recording = await window.__xrayRecord.recordPageAsync(window.freshDeps(), {
          perSource: 20,
          onProgress: (done, total) => {
            chosen = total;
            if (done < 50 || changed) return;
            changed = true;
            document.querySelector('.table')!.remove();
            document.documentElement.classList.add('dark');
          },
        });
        const mode = recording.axes.find((a) => a.name === 'dark');
        return { warnings: recording.warnings, analysed: recording.scanned.analysed, chosen, mode: mode?.active };
      });
      expect(warnings).toEqual([]);
      expect(analysed).toBeGreaterThan(50);
      expect(analysed).toBeLessThan(chosen);
      // Swept half in one mode and half in the other, and says so.
      expect(mode).toBe('mixed');
    }, 30_000);
  });
});

describe.skipIf(!chromium)('800 cards that each have a rule for dark', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const sweep = async (themed: boolean) => {
    const page = await openPage(browser, buildCards(800, { themed }));
    const result = await page.evaluate(async () => {
      const xray = window.__xray!;
      const options = { perSource: Infinity, maxElements: Infinity };
      const observer = new MutationObserver(() => {});
      const swaps = () => observer.takeRecords().length;
      observer.observe(document.documentElement, { attributes: true });
      const time = async (run: () => unknown) => {
        const times: number[] = [];
        for (let i = 0; i < 3; i++) {
          xray.refresh();
          const from = performance.now();
          await run();
          times.push(performance.now() - from);
        }
        return Math.min(...times);
      };
      const { totals } = xray.record(options);
      const swapped = swaps();
      xray.refresh();
      const asynchronous = await xray.recordAsync(options);
      const swappedAsync = swaps();
      return {
        totals,
        same: JSON.stringify(asynchronous.findings) === JSON.stringify(xray.record(options).findings),
        swapped,
        swappedAsync,
        ms: await time(() => xray.record(options)),
        msAsync: await time(() => xray.recordAsync(options)),
      };
    });
    await page.close();
    return result;
  };

  it('are seen in dark together, not one at a time', async () => {
    const [plain, themed] = [await sweep(false), await sweep(true)];
    expect(plain.totals.high).toBe(1);
    expect(themed.totals).toMatchObject({ high: 0, low: 1 });
    expect(themed.same).toBe(true);
    // Two changes of class to a swap. Going card by card made 1,600.
    expect(themed.swapped).toBeLessThan(10);
    expect(themed.swappedAsync).toBeLessThan(150);
    // Each card is looked at twice and read in two themes. One at a time took 40 times as long.
    expect(themed.ms).toBeLessThan(plain.ms * 6 + 50);
    expect(themed.msAsync).toBeLessThan(plain.msAsync * 8 + 100);
  }, 60_000);
});

declare global {
  interface Window {
    freshDeps(): RecordDeps;
    /** Every element and attribute in the light DOM, for comparing before and after. */
    pageState(): string;
  }
}
