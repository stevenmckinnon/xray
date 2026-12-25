/**
 * `withXray` type-checked the way a consumer's `next build` does it, against `dist/`.
 *
 * The rest of the suite is only transpiled, so none of it would notice `next build`
 * stopping at "Argument of type 'NextConfig' is not assignable".
 */
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeEach, expect, it } from 'vitest';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const errors = (fixture: string, { paths = {}, skipLibCheck = false }: ts.CompilerOptions = {}) => {
  const program = ts.createProgram([at(`./types/${fixture}`)], {
    strict: true,
    noEmit: true,
    skipLibCheck,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ['node'],
    paths: {
      '@stevenmckinnon/xray': [at('../dist/index.d.ts')],
      '@stevenmckinnon/xray/client': [at('../dist/client.d.ts')],
      '@stevenmckinnon/xray/next': [at('../dist/next/index.d.ts')],
      '@stevenmckinnon/xray/next/client': [at('../dist/next/client.d.ts')],
      ...paths,
    },
  });
  return (
    ts
      .getPreEmitDiagnostics(program)
      // Vite's own declarations are not what is being checked.
      .filter(({ file }) => !file?.fileName.includes('/node_modules/'))
      .map(({ file, start, messageText }) => {
        const line = file ? file.getLineAndCharacterOfPosition(start!).line + 1 : 0;
        return `${file?.fileName}:${line} ${ts.flattenDiagnosticMessageText(messageText, '\n')}`;
      })
  );
};

// Type checking holds the thread throughout. Without a gap between the three, a busy machine
// takes over a minute to come back to Vitest, which then ends the run with an error of its own.
beforeEach(() => new Promise<void>((done) => setTimeout(done, 20)));

it('takes and returns Next’s own config types', { timeout: 60_000 }, () => {
  expect(errors('with-next.ts', { paths: { next: [at('../playground-next/node_modules/next')] }, skipLibCheck: true })).toEqual([]);
});

it('has types that resolve without Next installed', { timeout: 60_000 }, () => {
  expect(errors('without-next.ts')).toEqual([]);
});

it('knows window.__xray once the client’s types are imported', { timeout: 60_000 }, () => {
  expect(errors('console-api.ts')).toEqual([]);
});

it('knows the props of <Xray />', { timeout: 60_000 }, () => {
  expect(errors('next-client.ts')).toEqual([]);
});
