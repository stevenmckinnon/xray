/**
 * Next.js integration.
 *
 * Two pieces, because Next's config gives no hook for injecting a script into the
 * document the way Vite's `transformIndexHtml` does:
 *
 * - `withXray(nextConfig)` wires up the source transform, so findings link back
 *   to the line of JSX that produced them.
 * - `<Xray />` from `@stevenmckinnon/xray/next/client` boots the overlay.
 *
 * Injecting the client automatically is possible on webpack, by rewriting
 * `config.entry`. It is not possible on Turbopack, which is now the default dev
 * bundler — and an integration that silently does nothing on half of installs is
 * worse than one line in a layout file.
 */

import { fileURLToPath } from 'node:url';
import { formatHotkey, HotkeyError, parseHotkeys } from '../shared/hotkey.js';
import { DEFAULT_HOTKEY, type XrayOptions } from '../shared/types.js';
import { nextVersion } from './version.js';

/**
 * The slice of Next's config this reads and writes.
 *
 * Typed structurally so the package compiles without `next` installed — it is an
 * optional peer, and most installs are Vite.
 */
export interface NextConfigLike {
  webpack?: (config: WebpackConfigLike, context: { dev: boolean; isServer: boolean }) => WebpackConfigLike;
  turbopack?: TurbopackConfigLike;
  [key: string]: unknown;
}

interface TurbopackConfigLike {
  rules?: Record<string, unknown>;
  [key: string]: unknown;
}

interface WebpackConfigLike {
  module?: { rules?: unknown[] };
  [key: string]: unknown;
}

/**
 * The functions of a config, so that parameters written inline get a type. `object` alone
 * would accept every config here, `NextConfig` included, and leave them without one.
 */
type InlineConfig = object | { webpack?: ((config: any, context: any) => any) | null };
type InlineFunction = (phase: string, context: { defaultConfig: any }) => any;

/** Only the build-time half. Runtime options are props on `<Xray />`. */
export interface WithXrayOptions {
  /** Stamp `data-xray-src` on JSX so findings link to source. Default true. */
  source?: boolean;
  /**
   * Only used to print the binding when the dev server starts, so the two halves
   * do not disagree in the console. Set it if you pass a custom `hotkey` to
   * `<Xray />`.
   */
  hotkey?: XrayOptions['hotkey'];
}

const LOADER = fileURLToPath(new URL('./loader.js', import.meta.url));

let announced = false;

/** Next compiles the app's own files; node_modules are somebody else's source. */
const JSX_RULE = {
  // Next's own generated files live under .next and are never matched by this
  // because the rule is scoped by `exclude`.
  test: /\.(jsx|tsx)$/,
  exclude: /node_modules/,
  use: [{ loader: LOADER }],
};

/**
 * One of the user's Turbopack rules, with our loader added to it.
 *
 * Ours has to see the JSX as it was written, so it runs first: last in `loaders`, which
 * run backwards, and before the others in a list of rules. Checked against Next 15.5 and
 * 16.5.
 */
function withLoader(rule: unknown): unknown {
  const ours = { loaders: [LOADER] };
  // Next 15 lets `false` mean "no loaders".
  if (!rule) return ours;

  if (Array.isArray(rule)) {
    // Next 15 runs a bare list of loaders backwards and Next 16 runs it forwards. Ours is
    // at both ends, and does nothing to a file it has been through already.
    const justLoaders = rule.every((item) => typeof item === 'string' || 'loader' in item);
    return justLoaders ? [LOADER, ...rule, LOADER] : [ours, ...rule];
  }

  const item = rule as Record<string, unknown>;
  if (Array.isArray(item['loaders']) && !('condition' in item)) {
    return { ...item, loaders: [...item['loaders'], LOADER] };
  }
  // Next 16: a rule for only some files, or one with no loaders. Ours is for all of them.
  if (['loaders', 'condition', 'type', 'as'].some((key) => key in item)) return [ours, item];

  // Next 15: a rule for each condition, and `default` for when none of them hold.
  const each = Object.entries(item).map(([condition, nested]) => [condition, withLoader(nested)]);
  return { default: ours, ...Object.fromEntries(each) };
}

/**
 * Wrap a Next config, or a function that returns one, async or not.
 *
 * Generic, so a config typed as Next's own `NextConfig` comes back as one.
 */
export function withXray<T extends InlineFunction>(nextConfig: T, options?: WithXrayOptions): T;
export function withXray<T extends InlineConfig = NextConfigLike>(nextConfig?: T, options?: WithXrayOptions): T;
export function withXray(nextConfig: object = {}, options: WithXrayOptions = {}): unknown {
  // Fail at config time. A hotkey that never fires is the hardest kind of bug to
  // notice, because nothing happens and nothing complains.
  let hotkeys;
  try {
    hotkeys = options.hotkey === false ? [] : parseHotkeys(options.hotkey ?? DEFAULT_HOTKEY);
  } catch (error) {
    if (error instanceof HotkeyError) throw new Error(`[xray] ${error.message}`);
    throw error;
  }

  // `next build` and `next start` must be untouched. This is the same promise the
  // Vite plugin makes with `apply: 'serve'`.
  if (process.env['NODE_ENV'] !== 'development') return nextConfig;

  // Next may evaluate a config more than once in a single process, and the same
  // banner twice reads as something having gone wrong.
  if (!announced) {
    announced = true;
    const shown = hotkeys.length
      ? hotkeys.map((chord) => formatHotkey(chord, process.platform === 'darwin')).join(' or ')
      : 'disabled. Run __xray.start() in the browser console';
    console.log(`  \x1b[36m➜\x1b[0m  \x1b[1mxray\x1b[0m:    ${shown}`);
  }

  if (options.source === false) return nextConfig;

  return addLoader(nextConfig);
}

/** Next takes a config, a promise of one, or a function returning either. */
function addLoader(nextConfig: unknown): unknown {
  if (typeof nextConfig === 'function') return (...args: unknown[]) => addLoader(nextConfig(...args));
  // Not a config. Next has its own message for that.
  if (typeof nextConfig !== 'object' || nextConfig === null) return nextConfig;
  if (typeof (nextConfig as PromiseLike<unknown>).then === 'function') {
    return (nextConfig as PromiseLike<unknown>).then(addLoader);
  }
  return addToConfig(nextConfig as NextConfigLike);
}

function addToConfig(nextConfig: NextConfigLike): NextConfigLike {
  const previousWebpack = nextConfig.webpack;

  const experimental = nextConfig['experimental'] as { turbo?: TurbopackConfigLike } | undefined;
  const turbo = experimental?.turbo;
  const turboRules = turbo?.rules ?? rulesFromLoaders(turbo?.['loaders']);

  // Where the rules go. Next warns about a key it does not know, so only one is written.
  // Next 15.0 to 15.2 know `experimental.turbo`. From 15.3 it is `turbopack`, and the rest
  // of Next 15 still reads the old key if `turbopack` has no rules. Next 16 does not.
  // With no version to go by, assume the newer key, unless the old one is in use.
  const [major, minor] = nextVersion() ?? [15, 3];
  const beforeTurbopack = major === 15 && minor < 3;
  // Next 15.0 and 15.1 list `turbo` as an experiment at startup, which is only noise to
  // someone running webpack. Next sets TURBOPACK before the server reads the config.
  const inTurbo = beforeTurbopack
    ? Boolean(process.env['TURBOPACK'])
    : major === 15 && turboRules !== undefined && !nextConfig.turbopack?.rules;

  return {
    ...nextConfig,

    webpack(config, context) {
      const next = previousWebpack ? previousWebpack(config, context) : config;
      // Both compilations, server included. An App Router page is rendered on the
      // server, so skipping that build stamps nothing into the HTML — and
      // stamping only the client bundle would make the two disagree, which is a
      // hydration mismatch rather than a missing feature.
      if (!context.dev) return next;
      next.module ??= {};
      next.module.rules ??= [];
      next.module.rules.push(JSX_RULE);
      return next;
    },

    // From 15.3, present even when it is empty: with a `webpack` hook and no `turbopack`,
    // Next 16 takes the config for one that was never migrated, and stops.
    ...(beforeTurbopack
      ? {}
      : { turbopack: { ...nextConfig.turbopack, ...(inTurbo ? {} : { rules: addRules(nextConfig.turbopack?.rules) }) } }),
    ...(inTurbo ? { experimental: { ...experimental, turbo: { ...turbo, rules: addRules(turboRules) } } } : {}),
  };
}

/** `experimental.turbo.loaders`, by extension, is what Next 15 reads when there are no `rules`. */
function rulesFromLoaders(loaders: unknown): Record<string, unknown> | undefined {
  if (!loaders) return undefined;
  return Object.fromEntries(Object.entries(loaders).map(([extension, list]) => [`*${extension}`, list]));
}

/**
 * Turbopack is the default dev bundler from Next 16, and it runs this loader on both the
 * server and client compilations — verified, not assumed: the stamped attribute appears
 * in the server-rendered HTML.
 */
function addRules(rules: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...rules, '*.tsx': withLoader(rules['*.tsx']), '*.jsx': withLoader(rules['*.jsx']) };
}

export type { XrayOptions };
