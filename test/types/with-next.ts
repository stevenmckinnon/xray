/**
 * Compiled, never run, by `test/next-types.test.ts`: `withXray` against Next's own types,
 * written the ways a `next.config.ts` is.
 */
import type { NextConfig } from 'next';
import { withXray } from '@stevenmckinnon/xray/next';

// What create-next-app generates.
const nextConfig: NextConfig = {};
export default withXray(nextConfig);
export const object: NextConfig = withXray(nextConfig, { source: false });
export const inline: NextConfig = withXray({ output: 'export', turbopack: { rules: { '*.svg': ['a'] } } });
export const empty: NextConfig = withXray({});

// Parameters written inline still have a type, or `strict` rejects them.
export const hook: NextConfig = withXray({
  webpack(config, { dev }) {
    if (dev) config.devtool = false;
    return config;
  },
});

type Context = { defaultConfig: NextConfig };
const fn = (phase: string, { defaultConfig }: Context): NextConfig => ({ ...defaultConfig, basePath: `/${phase}` });
export const sync: (phase: string, context: Context) => NextConfig = withXray(fn);
export const asynchronous: () => Promise<NextConfig> = withXray(async (): Promise<NextConfig> => ({ basePath: '/x' }));
export const inlineFunction = withXray((phase, { defaultConfig }) => ({ ...defaultConfig, basePath: phase }));

// The type goes through unchanged, rather than turning into `any`.
// @ts-expect-error
export const wrong: string = withXray(nextConfig);
// @ts-expect-error
export const uncalled: NextConfig = withXray('not a config');
