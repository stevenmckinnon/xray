import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withXray, type NextConfigLike } from '../src/next/index';
import { nextVersion } from '../src/next/version';

// Each test states the version of Next it means, rather than getting an installed one.
vi.mock('../src/next/version', () => ({ nextVersion: vi.fn() }));
const useNext = (version: [number, number] | null) => vi.mocked(nextVersion).mockReturnValue(version);

/**
 * `withXray` reads NODE_ENV to decide whether to do anything at all, so each test
 * states the environment it means.
 */
let originalEnv: string | undefined;

beforeEach(() => {
  originalEnv = process.env['NODE_ENV'];
  process.env['NODE_ENV'] = 'development';
  useNext([16, 5]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (originalEnv === undefined) delete process.env['NODE_ENV'];
  else process.env['NODE_ENV'] = originalEnv;
});

interface FakeWebpackConfig {
  module?: { rules?: unknown[] };
  [key: string]: unknown;
}

const context = (over: { dev?: boolean; isServer?: boolean } = {}) => ({
  dev: over.dev ?? true,
  isServer: over.isServer ?? false,
});

/** Run the returned config's webpack hook and report how many rules it added. */
function rulesAdded(config: NextConfigLike, over: Parameters<typeof context>[0] = {}): number {
  const input: FakeWebpackConfig = {};
  const out = config.webpack!(input, context(over)) as FakeWebpackConfig;
  return out.module?.rules?.length ?? 0;
}

describe('withXray', () => {
  it('adds the source loader in dev', () => {
    expect(rulesAdded(withXray())).toBe(1);
  });

  // Getting this wrong stamped nothing at all: an App Router page renders on the
  // server, so excluding that compilation leaves the attribute out of the HTML.
  it('stamps the server compilation too', () => {
    expect(rulesAdded(withXray(), { isServer: true })).toBe(1);
  });

  it('adds nothing to a production compilation', () => {
    expect(rulesAdded(withXray(), { dev: false })).toBe(0);
  });

  it('leaves the config untouched outside development', () => {
    process.env['NODE_ENV'] = 'production';
    const original: NextConfigLike = { output: 'export' };
    expect(withXray(original)).toBe(original);
  });

  it('keeps the caller’s own settings', () => {
    const out = withXray<NextConfigLike>({ output: 'export', images: { unoptimized: true } });
    expect(out['output']).toBe('export');
    expect(out['images']).toEqual({ unoptimized: true });
  });

  it('calls a webpack hook the caller already had, and keeps its result', () => {
    let called = false;
    const out = withXray<NextConfigLike>({
      webpack(config) {
        called = true;
        (config as FakeWebpackConfig)['marker'] = true;
        return config;
      },
    });
    const result = out.webpack!({}, context()) as FakeWebpackConfig;
    expect(called).toBe(true);
    expect(result['marker']).toBe(true);
    // And ours is added on top rather than instead.
    expect(result.module?.rules).toHaveLength(1);
  });

  it('registers turbopack rules for both jsx and tsx', () => {
    const rules = withXray().turbopack?.rules ?? {};
    expect(Object.keys(rules).sort()).toEqual(['*.jsx', '*.tsx']);
  });

  it('keeps turbopack rules the caller already had', () => {
    const out = withXray<NextConfigLike>({ turbopack: { rules: { '*.svg': { loaders: ['svg-loader'] } } } });
    expect(Object.keys(out.turbopack?.rules ?? {}).sort()).toEqual(['*.jsx', '*.svg', '*.tsx']);
  });

  // Next accepts all of these. A function used to be taken, spread, and lost.
  describe('a config that is not an object yet', () => {
    const stampedAndKept = (config: NextConfigLike) => {
      expect(config['basePath']).toBe('/x');
      expect(rulesAdded(config)).toBe(1);
      expect(Object.keys(config.turbopack?.rules ?? {})).toContain('*.tsx');
    };

    it('wraps what a function returns, and passes on what Next gave it', () => {
      const seen: unknown[] = [];
      const out = withXray((phase: string, context: { defaultConfig: unknown }) => {
        seen.push(phase, context);
        return { basePath: '/x' };
      });
      const context = { defaultConfig: {} };
      stampedAndKept(out('phase-development-server', context));
      expect(seen).toEqual(['phase-development-server', context]);
    });

    it('wraps what an async function resolves to', async () => {
      const out = withXray(async () => ({ basePath: '/x' }));
      stampedAndKept(await out());
    });

    it('wraps a promise', async () => {
      stampedAndKept(await withXray(Promise.resolve({ basePath: '/x' })));
    });

    it('leaves Next to complain about something that is not a config', () => {
      expect(withXray(() => undefined)()).toBeUndefined();
    });

    it('returns the same function outside development', () => {
      process.env['NODE_ENV'] = 'production';
      const config = () => ({ basePath: '/x' });
      expect(withXray(config)).toBe(config);
    });
  });

  // Each shape was run through a real dev server, on the Next version that has it.
  describe('a turbopack rule the caller has for the same files', () => {
    const LOADER = expect.stringMatching(/next[\\/]loader\.js$/);
    const ours = { loaders: [LOADER] };
    const user = { loader: 'user-loader', options: { a: 1 } };

    it.each([
      ['a list of loaders', ['a', user], [LOADER, 'a', user, LOADER]],
      ['an object', { loaders: [user], as: '*.js' }, { loaders: [user, LOADER], as: '*.js' }],
      ['`false`', false, ours],
      [
        'a condition (Next 16)',
        { condition: 'browser', loaders: [user] },
        [ours, { condition: 'browser', loaders: [user] }],
      ],
      ['a type (Next 16)', { type: 'ecmascript' }, [ours, { type: 'ecmascript' }]],
      ['a list of rules (Next 16)', [user, { loaders: ['a'] }], [ours, user, { loaders: ['a'] }]],
      [
        'named conditions (Next 15)',
        { browser: { loaders: [user] }, node: false },
        { default: ours, browser: { loaders: [user, LOADER] }, node: ours },
      ],
    ])('keeps %s', (_, rule, expected) => {
      const out = withXray<NextConfigLike>({ turbopack: { rules: { '*.tsx': rule } } });
      expect(out.turbopack!.rules!['*.tsx']).toEqual(expected);
      expect(out.turbopack!.rules!['*.jsx']).toEqual(ours);
    });

    it('does not write to the caller’s config', () => {
      const rules = { '*.tsx': { loaders: ['a'] } };
      withXray({ turbopack: { rules } });
      expect(rules).toEqual({ '*.tsx': { loaders: ['a'] } });
    });
  });

  // Every version warns about the key it does not know, so where the rules are is not enough:
  // the other key must not be there. Checked against dev servers of 15.0, 15.2, 15.5 and 16.5.
  describe('the key each version of Next reads rules from', () => {
    const LOADER = expect.stringMatching(/next[\\/]loader\.js$/);
    const ours = { loaders: [LOADER] };
    const added = { '*.tsx': ours, '*.jsx': ours };
    const svg = { '*.svg': ['b'] };

    beforeEach(() => vi.stubEnv('TURBOPACK', '1'));

    it.each([[15, 0], [15, 1], [15, 2]])('is experimental.turbo, and only that, on %i.%i', (...version) => {
      useNext(version as [number, number]);
      const out = withXray<NextConfigLike>({ basePath: '/x' });
      expect(out).toEqual({ basePath: '/x', webpack: expect.any(Function), experimental: { turbo: { rules: added } } });
      expect(out).not.toHaveProperty('turbopack');
    });

    it.each([[15, 3], [15, 5], [16, 0], [17, 0]])('is turbopack, and only that, on %i.%i', (...version) => {
      useNext(version as [number, number]);
      const out = withXray<NextConfigLike>({ basePath: '/x' });
      expect(out).toEqual({ basePath: '/x', webpack: expect.any(Function), turbopack: { rules: added } });
      expect(out).not.toHaveProperty('experimental');
    });

    it('is neither on 15.0 to 15.2 when the bundler is webpack', () => {
      useNext([15, 0]);
      vi.stubEnv('TURBOPACK', undefined);
      const experimental = { turbo: { rules: svg } };
      expect(withXray<NextConfigLike>({})).toEqual({ webpack: expect.any(Function) });
      expect(withXray<NextConfigLike>({ experimental })['experimental']).toBe(experimental);
    });

    it('is the one for the installed version in a function’s config too', async () => {
      useNext([15, 2]);
      const expected = { webpack: expect.any(Function), experimental: { turbo: { rules: added } } };
      expect(withXray(() => ({}))()).toEqual(expected);
      expect(await withXray(async () => ({}))()).toEqual(expected);
    });

    it('keeps everything else under experimental.turbo on 15.2', () => {
      useNext([15, 2]);
      const turbo = { resolveAlias: { a: 'b' }, rules: { '*.tsx': ['a'], ...svg } };
      const out = withXray<NextConfigLike>({ experimental: { ppr: true, turbo } });
      expect(out['experimental']).toEqual({
        ppr: true,
        turbo: { resolveAlias: { a: 'b' }, rules: { '*.tsx': [LOADER, 'a', LOADER], '*.jsx': ours, ...svg } },
      });
      expect(turbo.rules['*.tsx']).toEqual(['a']);
    });

    // 15.2 ignores `turbopack` and warns about it. That is for the user to hear about.
    it('leaves a turbopack key alone on 15.2', () => {
      useNext([15, 2]);
      const turbopack = { rules: svg };
      const out = withXray<NextConfigLike>({ turbopack });
      expect(out.turbopack).toBe(turbopack);
      expect(out['experimental']).toEqual({ turbo: { rules: added } });
    });

    it.each([
      ['15.5', [15, 5]],
      ['an unknown version', null],
    ] as const)('is still experimental.turbo on %s if the caller’s rules are there', (_, version) => {
      useNext(version as [number, number] | null);
      const out = withXray<NextConfigLike>({ experimental: { turbo: { rules: svg } } });
      expect(out['experimental']).toEqual({ turbo: { rules: { ...added, ...svg } } });
      // Rules here would make Next 15 drop those.
      expect(out.turbopack).toEqual({});
    });

    it.each([[15, 2], [15, 5]])('keeps experimental.turbo.loaders on %i.%i', (...version) => {
      useNext(version as [number, number]);
      const loaders = { '.tsx': ['a'], '.svg': ['b'] };
      const out = withXray<NextConfigLike>({ experimental: { turbo: { loaders } } });
      // Next only reads `loaders` when there are no `rules`.
      expect(out['experimental']).toEqual({
        turbo: { loaders, rules: { '*.tsx': [LOADER, 'a', LOADER], '*.jsx': ours, ...svg } },
      });
    });

    it('is turbopack on 16 whatever is left under experimental.turbo', () => {
      const experimental = { turbo: { rules: svg } };
      const out = withXray<NextConfigLike>({ experimental });
      expect(out['experimental']).toBe(experimental);
      expect(out.turbopack).toEqual({ rules: added });
    });

    it('is turbopack when Next cannot be found', () => {
      useNext(null);
      const out = withXray<NextConfigLike>({ turbopack: { rules: svg } });
      expect(out.turbopack).toEqual({ rules: { ...added, ...svg } });
      expect(out).not.toHaveProperty('experimental');
    });
  });

  it('keeps a webpack rule the caller added for the same files', () => {
    const mine = { test: /\.tsx$/, use: ['mine'] };
    const out = withXray<NextConfigLike>({
      webpack(config) {
        config.module!.rules!.push(mine);
        return config;
      },
    });
    const { module } = out.webpack!({ module: { rules: [] } }, context());
    expect(module!.rules).toHaveLength(2);
    expect(module!.rules![0]).toBe(mine);
  });

  it('skips the loader entirely when source links are turned off', () => {
    const out = withXray<NextConfigLike>({}, { source: false });
    expect(out.webpack).toBeUndefined();
    expect(out.turbopack).toBeUndefined();
  });

  it('rejects a malformed hotkey at config time', () => {
    // A hotkey that never fires is the hardest kind of bug to notice, so this must
    // fail while the developer is looking at the config.
    expect(() => withXray({}, { hotkey: 'mod+shift+nope' })).toThrow(/\[xray\]/);
    expect(() => withXray({}, { hotkey: 'x' })).toThrow(/\[xray\]/);
  });

  it('accepts the bindings the client accepts', () => {
    expect(() => withXray({}, { hotkey: 'alt+f8' })).not.toThrow();
    expect(() => withXray({}, { hotkey: ['mod+shift+x', 'shift shift'] })).not.toThrow();
    expect(() => withXray({}, { hotkey: false })).not.toThrow();
  });
});

describe('nextVersion', () => {
  let root: string;
  let actual: typeof nextVersion;
  const argv1 = process.argv[1];

  /** A folder with this version of Next in it, or with none. */
  const project = (name: string, version?: string) => {
    const dir = join(root, name);
    mkdirSync(join(dir, 'node_modules/next/dist/bin'), { recursive: true });
    writeFileSync(join(dir, 'node_modules/next/dist/bin/next'), '');
    if (version) writeFileSync(join(dir, 'node_modules/next/package.json'), JSON.stringify({ name: 'next', version }));
    return dir;
  };
  const running = (script: string | undefined, cwd: string) => {
    process.argv[1] = script as string;
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  };

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'xray-next-')));
    ({ nextVersion: actual } = await vi.importActual<typeof import('../src/next/version')>('../src/next/version'));
  });

  afterEach(() => {
    process.argv[1] = argv1!;
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('is the Next that is running, not the one in the working directory', () => {
    const app = project('app', '15.2.9');
    const bin = join(app, 'node_modules/next/dist/bin/next');
    const repo = project('repo', '16.5.3');
    running(bin, repo);
    expect(actual()).toEqual([15, 2]);

    // How npm runs it.
    mkdirSync(join(app, 'node_modules/.bin'));
    symlinkSync(bin, join(app, 'node_modules/.bin/next'));
    running(join(app, 'node_modules/.bin/next'), repo);
    expect(actual()).toEqual([15, 2]);
  });

  it('is the one in the working directory when something else loads the config', () => {
    const app = project('app', '15.3.0-canary.46');
    const server = join(project('tool', '16.5.3'), 'server.js');
    writeFileSync(server, '');
    running(server, app);
    expect(actual()).toEqual([15, 3]);
    running(undefined, project('other', '15.10.1'));
    expect(actual()).toEqual([15, 10]);
  });

  it('is null when the version is not one', () => {
    running(undefined, project('odd', 'workspace'));
    expect(actual()).toBeNull();
  });

  // In a process of its own: pnpm sets NODE_PATH, which would find this repo's Next.
  it.each([
    ['15.0.4', { experimental: { turbo: { rules: ['*.tsx', '*.jsx'] } } }],
    [undefined, { turbopack: { rules: ['*.tsx', '*.jsx'] } }],
  ])('gives the built package the right key with Next %s in the project', (version, expected) => {
    const { NODE_PATH: _, ...env } = process.env;
    const script = `
      const { withXray } = await import(process.env.XRAY);
      console.log(JSON.stringify(withXray({}), (key, value) => (key === 'rules' ? Object.keys(value) : value)));`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: project('app', version),
      env: { ...env, TURBOPACK: '1', XRAY: new URL('../dist/next/index.js', import.meta.url).href },
      encoding: 'utf8',
    });
    expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual(expected);
  });
});
