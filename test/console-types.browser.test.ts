/**
 * What the console API returns, against what its types say it returns.
 *
 * TypeScript lets a value have more in it than its type, so nothing else notices a field that
 * was added to the client and never declared, which nobody can then use from TypeScript. The
 * declarations are read with the compiler rather than copied here.
 */
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, openPage } from './browser';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const API = at('../dist/shared/api.d.ts');
const CLIENT = at('../src/client/index.ts');
const RECORD = at('../src/client/record.ts');
const RECORDING = at('../src/shared/recording.ts');

const program = ts.createProgram([API, CLIENT], {
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  types: [],
});
const checker = program.getTypeChecker();

/** The type called `name` in a file, exported or not. */
function typeIn(path: string, name: string): ts.Type {
  const found = program.getSourceFile(path)!.statements.find(
    (s): s is ts.InterfaceDeclaration | ts.ClassDeclaration => (ts.isInterfaceDeclaration(s) || ts.isClassDeclaration(s)) && s.name?.text === name,
  );
  if (!found) throw new Error(`no ${name} in ${path}`);
  return checker.getTypeAtLocation(found);
}
const keysOf = (type: ts.Type) =>
  type
    .getProperties()
    .filter((p) => !p.declarations?.some((d) => ts.canHaveModifiers(d) && ts.getCombinedModifierFlags(d as ts.Declaration) & ts.ModifierFlags.Private))
    .map((p) => p.name)
    .sort();
const returnedBy = (method: string) => {
  const type = checker.getTypeOfSymbol(typeIn(API, 'XrayApi').getProperty(method)!);
  const returned = type.getCallSignatures()[0]!.getReturnType();
  return checker.getAwaitedType(returned) ?? returned;
};

/** Paths in `value` that `type` says nothing of. */
function undeclared(value: unknown, type: ts.Type, path: string): string[] {
  if (typeof value !== 'object' || value === null) return [];
  const known = checker.getNonNullableType(type);
  if (Array.isArray(value)) {
    const item = checker.getIndexTypeOfType(known, ts.IndexKind.Number);
    return item ? value.flatMap((each) => undeclared(each, item, `${path}[]`)) : [path];
  }
  return Object.entries(value).flatMap(([key, each]) => {
    const property = known.getProperty(key);
    return property ? undeclared(each, checker.getTypeOfSymbol(property), `${path}.${key}`) : [`${path}.${key}`];
  });
}
const unique = (paths: string[]) => [...new Set(paths)];

/** Every kind of finding, and something in every field of a report that can be empty. */
const PAGE = `<!doctype html><html><head><style>
  :root { --bg: rgb(255, 255, 255); --fg: rgb(17, 17, 17); --line: rgb(200, 200, 200); --gap: 8px; --space-300: 24px; --promo: 40px; }
  .dark { --bg: rgb(17, 17, 17); --fg: rgb(238, 238, 238); --line: rgb(60, 60, 60); }
  .promo { --gap: 9px; --promo: 44px; }
  .locked { background: rgb(255, 255, 255); }
  .drift { padding: 24px; }
  .off { padding: 23px; }
  .loose { color: rgb(200, 10, 90); }
  .missing { color: var(--nope); }
  .short { padding: 0 var(--gap); }
  .fine { color: var(--fg); }
</style><link rel="stylesheet" href="http://elsewhere.test/far.css"></head><body>
  <p class="locked" data-xray-src="src/A.tsx:1:2">a</p><p class="drift">b</p><p class="off">c</p><p class="loose">d</p>
  <p class="missing" data-xray-ignore="on purpose">e</p><p class="short">f</p><p class="fine">g</p><p style="padding: 8px" class="promo">h</p>
</body></html>`;

describe('the types of the console API', () => {
  it('list every member the client has, and no option that it ignores', () => {
    expect(keysOf(typeIn(CLIENT, 'Xray'))).toEqual(keysOf(typeIn(API, 'XrayApi')));
    expect(keysOf(typeIn(RECORD, 'RecordOptions'))).toEqual(keysOf(typeIn(API, 'XraySweepOptions')));
    expect(keysOf(typeIn(RECORD, 'RecordAsyncOptions'))).toEqual(keysOf(typeIn(API, 'XraySweepAsyncOptions')));
    // `report()` prints to a console, so of what the command line can ask for it has only this.
    const report = checker.getTypeOfSymbol(typeIn(API, 'XrayApi').getProperty('report')!).getCallSignatures()[0]!;
    const options = checker.getNonNullableType(checker.getTypeOfSymbol(report.getParameters()[0]!));
    expect(keysOf(typeIn(RECORDING, 'FormatOptions'))).toContain('perFile');
    expect(keysOf(options)).toEqual([...keysOf(typeIn(RECORD, 'RecordOptions')), 'perFile'].sort());
  });
});

const chromium = await findChromium();

describe.skipIf(!chromium)('what the console API returns, in a real browser', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('is all in its types, down to the last field', async () => {
    const page = await openPage(browser, PAGE, [], { files: { 'http://elsewhere.test/far.css': '.x { color: red }' } });
    const { reports, ...results } = await page.evaluate(async () => {
      const xray = window.__xray!;
      return {
        reports: [...document.querySelectorAll('p')].map((el) => xray.inspect(el)),
        diagnose: xray.diagnose(),
        record: xray.record({ minSeverity: 'ok' }),
        recordAsync: await xray.recordAsync({ minSeverity: 'ok' }),
        nothing: [xray.start(), xray.pin(document.querySelector('.locked')!), xray.unpin(), xray.refresh(), xray.invalidate(), xray.toggle(), xray.stop()],
        active: xray.active,
      };
    });
    await page.close();
    // The page has to fill things in, or there would be nothing in them to compare.
    const findings = reports.flatMap((r) => r.findings);
    expect(unique(findings.map((f) => f.kind)).sort()).toEqual(['literal', 'off-scale', 'tokenized', 'unresolved', 'untokenized', 'variant-locked']);
    expect(findings.some((f) => f.nearest) && findings.some((f) => f.variants) && findings.some((f) => f.specified)).toBe(true);
    expect(results.diagnose.dismissedAxes.length).toBeGreaterThan(0);
    expect(results.diagnose.unreadableStylesheets.length).toBeGreaterThan(0);
    expect(results.record.findings.some((f) => f.nearest)).toBe(true);
    expect(results.record.ignored?.by.length).toBeGreaterThan(0);
    expect(results.nothing).toEqual([null, null, null, null, null, null, null].map(() => undefined));
    expect(results.active).toBe(false);

    expect(unique(reports.flatMap((r) => undeclared(r, returnedBy('inspect'), 'inspect()')))).toEqual([]);
    for (const method of ['diagnose', 'record', 'recordAsync'] as const) {
      expect(unique(undeclared(results[method], returnedBy(method), `${method}()`))).toEqual([]);
    }
  }, 30_000);
});
