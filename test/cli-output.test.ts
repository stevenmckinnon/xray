import { describe, expect, it } from 'vitest';
import type { RecordCommand } from '../src/cli/args';
import { wantsColor } from '../src/cli/color';
import { describeFailure } from '../src/cli/errors';
import { annotation } from '../src/cli/github';
import { render, truncationWarning, type JsonDiff } from '../src/cli/output';
import { RECORDING_VERSION, type RecordedFinding, type Recording } from '../src/shared/recording';

function command(overrides: Partial<RecordCommand> = {}): RecordCommand {
  return {
    url: 'http://localhost:5173',
    baseline: null,
    out: null,
    update: false,
    failOn: 'high',
    perSource: 3,
    maxElements: 2000,
    wait: null,
    timeout: 30_000,
    allowHttpErrors: false,
    full: false,
    format: 'text',
    debug: false,
    ...overrides,
  };
}

function finding(overrides: Partial<RecordedFinding> = {}): RecordedFinding {
  return {
    file: 'src/App.tsx',
    line: 36,
    column: 13,
    exact: true,
    prop: 'padding-left',
    kind: 'variant-locked',
    severity: 'high',
    computed: '8px',
    authored: '8px',
    token: '--space-100',
    nearest: null,
    axis: 'density',
    wrongIn: ['low'],
    message: '8px is --space-100 at medium only.',
    elements: 1,
    example: 'button.hand',
    ...overrides,
  };
}

function recording(findings: RecordedFinding[], warnings: string[] = []): Recording {
  return {
    version: RECORDING_VERSION,
    url: 'http://localhost:5173/',
    createdAt: '2026-08-09T00:00:00.000Z',
    axes: [],
    scanned: { elements: 10, analysed: 5, locations: 3, truncated: false, durationMs: 20 },
    findings,
    totals: { high: 0, medium: 0, low: 0, ok: 0 },
    warnings,
  };
}

describe('describeFailure', () => {
  const context = { url: 'http://localhost:5173', wait: '.ready', timeout: 5000 };
  const log = '\nCall log:\n\u001b[2m  - navigating to "http://localhost:5173/"\u001b[22m\n';

  it.each([
    ['page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:5173/', 'Could not reach http://localhost:5173. Is the dev server running?'],
    ['page.goto: net::ERR_NAME_NOT_RESOLVED at http://localhost:5173/', 'Could not find the host localhost.'],
    ['page.goto: net::ERR_CONNECTION_TIMED_OUT at http://localhost:5173/', 'connection timed out'],
    ['page.goto: net::ERR_SSL_PROTOCOL_ERROR at https://localhost:5173/', 'use http://'],
    ['page.goto: net::ERR_UNSAFE_PORT at http://localhost:1/', 'ERR_UNSAFE_PORT'],
    ['page.goto: Timeout 5000ms exceeded.', 'did not finish loading within 5000ms. Raise --timeout'],
    ['page.waitForSelector: Timeout 5000ms exceeded.', 'Nothing matching ".ready" became visible within 5000ms. Check the --wait selector'],
    ["page.waitForSelector: SyntaxError: The string '..x[' is not a valid XPath expression.\n    at Object.queryAll", 'is not a selector the browser understands'],
    ["browserType.launch: Executable doesn't exist at /x/chrome\n╔════╗\n║ npx playwright install ║\n╚════╝", 'npx playwright install chromium'],
    ['browserType.launch: Host system is missing dependencies to run browsers.', '--with-deps'],
    ["page.addScriptTag: Executing inline script violates the following Content Security Policy directive", 'Content Security Policy'],
    ['page.evaluate: Execution context was destroyed, most likely because of a navigation', 'navigated away'],
    ['page.evaluate: Something new\n  at foo (bar.js:1:1)', 'Something new\nRun again with --debug'],
  ])('explains %s', (raw, expected) => {
    const text = describeFailure(raw + log, context);
    expect(text).toContain(expected);
    expect(text).not.toContain('Call log');
    expect(text).not.toContain('\u001b');
    expect(text).not.toContain('\u2014');
    expect(text.split('\n').length).toBeLessThanOrEqual(2);
  });
});

describe('wantsColor', () => {
  it('follows the terminal unless told otherwise', () => {
    expect(wantsColor({}, true)).toBe(true);
    expect(wantsColor({}, false)).toBe(false);
    expect(wantsColor({ TERM: 'dumb' }, true)).toBe(false);
  });

  it('honours NO_COLOR and FORCE_COLOR', () => {
    expect(wantsColor({ NO_COLOR: '1' }, true)).toBe(false);
    expect(wantsColor({ NO_COLOR: '' }, true)).toBe(true);
    expect(wantsColor({ FORCE_COLOR: '1' }, false)).toBe(true);
    expect(wantsColor({ FORCE_COLOR: '' }, false)).toBe(false);
    expect(wantsColor({ FORCE_COLOR: '0' }, true)).toBe(false);
    expect(wantsColor({ NO_COLOR: '1', FORCE_COLOR: '1' }, true)).toBe(false);
  });
});

describe('annotation', () => {
  it('pins a finding to its file, line and column', () => {
    expect(annotation(finding(), 'error')).toBe(
      '::error file=src/App.tsx,line=36,col=13,title=LOCKED padding-left::' +
        'padding-left: 8px - 8px is --space-100 at medium only.',
    );
  });

  it('escapes what the runner would otherwise parse', () => {
    const line = annotation(
      finding({ file: 'C:/a,b/100%.tsx', message: '50%\r\nnext: line, still' }),
      'warning',
    );
    expect(line).toContain('::warning file=C%3A/a%2Cb/100%25.tsx,line=36');
    expect(line).toContain('50%25%0D%0Anext: line, still');
    expect(line).not.toContain('\n');
  });

  it('leaves the location out when there is none', () => {
    const line = annotation(finding({ file: null, line: null, column: null }), 'error');
    expect(line).toMatch(/^::error title=/);
    expect(line).toContain('button.hand');
  });

  it('maps the path', () => {
    expect(annotation(finding(), 'error', (f) => `apps/web/${f}`)).toContain('file=apps/web/src/App.tsx,');
  });
});

describe('render', () => {
  const low = finding({ prop: 'color', severity: 'low', kind: 'untokenized' });
  const known = finding({ prop: 'height' });
  const now = recording([finding(), known, low], ['half the page threw']);
  const before = recording([known]);
  const against = { baseline: 'xray.json' };

  it('exits the same way in every format', () => {
    for (const format of ['text', 'json', 'github'] as const) {
      const code = (c: Partial<RecordCommand>, base: Recording | null, r = now) =>
        render(command({ format, ...c }), r, base).code;
      expect(code({}, null)).toBe(0);
      expect(code(against, before)).toBe(1);
      expect(code(against, before, recording([known, low]))).toBe(0);
      expect(code({ ...against, failOn: 'low' }, before, recording([known, low]))).toBe(1);
      expect(code({ ...against, update: true }, null)).toBe(0);
    }
  });

  it('prints the recording as JSON, and nothing else on stdout', () => {
    const { stdout, stderr } = render(command({ format: 'json' }), now, null, { stdoutColor: true });
    expect(JSON.parse(stdout)).toEqual(now);
    expect(JSON.parse(stdout).findings[2].kind).toBe('untokenized');
    expect(stderr).toBe('');
  });

  it('prints the diff as JSON against a baseline', () => {
    const body = JSON.parse(
      render(command({ format: 'json', ...against }), now, before).stdout,
    ) as JsonDiff;
    expect(body).toMatchObject({
      version: RECORDING_VERSION,
      baseline: 'xray.json',
      failOn: 'high',
      failed: true,
      removed: [],
      spread: [],
      unchanged: 1,
      warnings: ['half the page threw'],
    });
    expect(body.added.map((f) => f.prop)).toEqual(['padding-left', 'color']);
    expect(body).not.toHaveProperty('recording');

    const full = render(command({ format: 'json', full: true, ...against }), now, before);
    expect(JSON.parse(full.stdout).recording).toEqual(now);
  });

  it('keeps the baseline note off stdout in JSON', () => {
    const out = render(command({ format: 'json', update: true, ...against }), now, null);
    expect(JSON.parse(out.stdout)).toEqual(now);
    expect(out.stderr).toBe('Wrote xray.json: 3 findings, 3 tracked for comparison.');
  });

  it('annotates only the findings that fail', () => {
    const github = (c: Partial<RecordCommand>, base: Recording | null) =>
      render(command({ format: 'github', ...c }), now, base);
    const props = (stdout: string) => [...stdout.matchAll(/title=\S+ ([\w-]+)::/g)].map((m) => m[1]);

    expect(props(github({}, null).stdout)).toEqual(['padding-left', 'height']);
    expect(props(github({ failOn: 'low' }, null).stdout)).toEqual(['padding-left', 'height', 'color']);
    expect(props(github(against, before).stdout)).toEqual(['padding-left']);
    expect(github({ ...against, update: true }, null).stdout).toBe('');

    const { stderr } = github(against, before);
    expect(stderr).toContain('2 new findings (1 at or above high), 0 fixed, 1 unchanged against xray.json.');
    expect(stderr).toContain('Failing: 2 new findings.');
  });

  it('lists everything with --full, as the hint promises', () => {
    const long = recording(Array.from({ length: 64 }, (_, i) => finding({ prop: `prop-${i}` })));
    const short = render(command(), long, null).stdout;
    expect(short).toContain('… 54 more. Pass --full to list every finding.');
    expect(short).not.toContain('prop-63');

    for (const base of [null, recording([])]) {
      const full = render(command({ full: true, baseline: base && 'b.json' }), long, base).stdout;
      expect(full).not.toMatch(/… \d+ more/);
      expect(full).toContain('prop-63');
    }
  });

  it('colours each stream on its own terms', () => {
    const plain = render(command(against), now, before);
    expect(plain.stdout + plain.stderr).not.toContain('\u001b');
    const colored = render(command(against), now, before, { stdoutColor: true });
    expect(colored.stdout).toContain('\u001b[31mFailing:');
    expect(colored.stderr).not.toContain('\u001b');
    const github = render(command({ format: 'github' }), now, null, { stdoutColor: true, stderrColor: true });
    expect(github.stdout).not.toContain('\u001b');
  });

  it('warns on stderr when a diff would hide it', () => {
    expect(render(command(against), now, before).stderr).toBe('warning: half the page threw');
  });

  describe('after a sweep that hit the element cap', () => {
    const cut = (r: Recording): Recording => ({ ...r, scanned: { ...r.scanned, truncated: true } });
    const warning = truncationWarning(recording([]));
    const partial = cut(recording([known], [warning]));
    const more = recording([known, finding({ prop: 'width' })]);

    it('says so in text, and calls nothing fixed', () => {
      const { stdout, stderr, code } = render(command(against), partial, more);
      expect(stdout).toBe(
        'This sweep hit the element cap, so it saw only part of the page and cannot say what is fixed.\n\n' +
          'Nothing new in the part that was swept (1 finding already in the baseline).',
      );
      expect(stderr).toBe(`warning: ${warning}`);
      expect(code).toBe(0);
    });

    it('says so in JSON, and calls nothing fixed', () => {
      const { stdout, code } = render(command({ format: 'json', ...against }), partial, more);
      expect(JSON.parse(stdout)).toMatchObject({ truncated: true, removed: [], unchanged: 1, warnings: [warning] });
      expect(code).toBe(0);
    });

    it('says so on the pull request, and calls nothing fixed', () => {
      for (const base of [null, more]) {
        const { stdout } = render(command({ format: 'github', failOn: 'low', ...against }), partial, base);
        expect(stdout.split('\n')[0]).toBe(`::warning title=xray saw only part of the page::${warning}`);
      }
      const { stderr } = render(command({ format: 'github', ...against }), partial, more);
      expect(stderr).toContain('0 new findings (0 at or above high), 1 unchanged against xray.json.');
      expect(stderr).not.toContain('fixed');
    });

    it('still fails on what is new, without suggesting an update it would refuse', () => {
      for (const format of ['text', 'json', 'github'] as const) {
        const out = render(command({ format, ...against }), partial, recording([]));
        expect(out.code).toBe(1);
        expect(out.stdout + out.stderr).not.toContain('or re-record with --update-baseline');
      }
    });

    it('changes nothing about a whole sweep', () => {
      const whole = recording([known]);
      expect(render(command(against), whole, more).stdout).toBe(
        'Fixed (1):\n  - src/App.tsx:36  width: 8px',
      );
      const json = JSON.parse(render(command({ format: 'json', ...against }), whole, more).stdout) as JsonDiff;
      expect(json).toMatchObject({ truncated: false, warnings: [] });
      expect(json.removed.map((f) => f.prop)).toEqual(['width']);
      const github = render(command({ format: 'github', ...against }), whole, more);
      expect(github).toEqual({
        stdout: '',
        stderr: '0 new findings (0 at or above high), 1 fixed, 1 unchanged against xray.json.',
        code: 0,
      });
    });
  });

  it('prints no em-dash', () => {
    const dashed = recording([finding({ message: 'one \u2014 two' })]);
    for (const format of ['text', 'github'] as const) {
      for (const base of [null, recording([])]) {
        const out = render(command({ format, full: true, baseline: 'b.json' }), dashed, base);
        expect(out.stdout + out.stderr).not.toContain('\u2014');
      }
    }
  });
});

describe('ignored elements', () => {
  const by = { by: 'data-xray-ignore', selector: null, reason: null, file: 'src/App.tsx', line: 1, example: 'div.qr', elements: 1 } as const;
  const quiet: Recording = { ...recording([]), ignored: { elements: 1, by: [by], files: ['src/App.tsx'] } };
  const line = '1 element ignored (data-xray-ignore)';
  const against = (overrides: Partial<RecordCommand>) =>
    render(command({ baseline: 'b.json', ...overrides }), quiet, recording([finding()]));

  it('are one line of text, compared with a baseline or not', () => {
    expect(render(command(), quiet, null).stdout.split(line)).toHaveLength(2);
    for (const full of [false, true]) {
      const { stdout, code } = against({ full });
      expect(stdout.split(line)).toHaveLength(2);
      expect(stdout).toContain('ignored or fixed (1)');
      expect(stdout).not.toContain('Fixed');
      expect(code).toBe(0);
    }
  });

  it('are in the JSON of a sweep and of a comparison', () => {
    expect(JSON.parse(render(command({ format: 'json' }), quiet, null).stdout).ignored).toEqual(quiet.ignored);
    const diff = JSON.parse(against({ format: 'json' }).stdout) as JsonDiff;
    expect(diff.ignored).toEqual(quiet.ignored);
    expect(diff.removed).toEqual([]);
    expect(diff.fixedOrIgnored).toHaveLength(1);
  });

  it('are in the summary beside GitHub annotations', () => {
    const { stdout, stderr } = against({ format: 'github' });
    expect(stdout + stderr).toContain(line);
    expect(stdout + stderr).toContain('0 fixed, 1 ignored or fixed,');
  });
});
