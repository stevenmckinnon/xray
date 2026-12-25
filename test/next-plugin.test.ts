import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withXray, type NextConfigLike } from '../src/next/index';

/**
 * `withXray` reads NODE_ENV to decide whether to do anything at all, so each test
 * states the environment it means.
 */
let originalEnv: string | undefined;

beforeEach(() => {
  originalEnv = process.env['NODE_ENV'];
  process.env['NODE_ENV'] = 'development';
});

afterEach(() => {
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

    it('keeps the ones Next 15 reads from experimental.turbo', () => {
      const out = withXray<NextConfigLike>({ experimental: { turbo: { rules: { '*.tsx': ['a'], '*.svg': ['b'] } } } });
      expect(out['experimental']).toEqual({
        turbo: { rules: { '*.tsx': [LOADER, 'a', LOADER], '*.svg': ['b'], '*.jsx': ours } },
      });
      // Rules here would make Next 15 drop those, and Next 16 needs the key to exist.
      expect(out.turbopack).toEqual({});
    });

    it('does not write to the caller’s config', () => {
      const rules = { '*.tsx': { loaders: ['a'] } };
      withXray({ turbopack: { rules } });
      expect(rules).toEqual({ '*.tsx': { loaders: ['a'] } });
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
