/** What `<Xray />` hands the client, with React and the client themselves stood in for. */
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { expect, it } from 'vitest';

const STUBS: Record<string, string> = {
  react: 'export const useEffect = (effect) => effect();',
  '../client.mjs': 'export const start = (config) => started(config);',
};

async function configFor(props: object): Promise<unknown> {
  const { outputFiles } = await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/next/client.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'cjs',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{
      name: 'stubs',
      setup(build) {
        build.onResolve({ filter: /^react$|client\.mjs$/ }, ({ path }) => ({ path, namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: STUBS[path] }));
      },
    }],
  });
  return new Promise((started) => {
    const module = { exports: {} as { Xray(props: object): null } };
    new Function('module', 'exports', 'window', 'started', outputFiles[0]!.text)(module, module.exports, {}, started);
    module.exports.Xray(props);
  });
}

it('passes on the options it is given, and no others', async () => {
  expect(await configFor({ ignore: ['.qr'], axisMinTokens: 2 })).toEqual({ ignore: ['.qr'], axisMinTokens: 2 });
  expect(await configFor({})).toEqual({});
});
