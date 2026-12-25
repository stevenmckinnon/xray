/**
 * What `package.json` promises, against what this repository checks.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const majors = (range: string) => [...range.matchAll(/\^(\d+)/g)].map((match) => Number(match[1]));

describe('the Vite peer range', () => {
  const claimed = majors(read('package.json').peerDependencies.vite);

  it('covers the current major', () => {
    expect(claimed).toEqual([5, 6, 7, 8]);
  });

  it('has its two newest majors in use here, one in the tests and one in the playground', () => {
    const used = ['package.json', 'playground/package.json'].flatMap((path) =>
      majors(read(path).devDependencies.vite),
    );
    expect(used.sort()).toEqual(claimed.slice(-2));
  });
});

describe('the tarball', () => {
  // Built by `pretest`. npm 10 and 11 print a list with one entry. npm 12 prints an object keyed by
  // package name, and the release workflow runs the newest npm, so both are read.
  const report = JSON.parse(
    execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' }),
  ) as Record<string, { files: { path: string }[] }>;
  const packed = Object.values(report)[0]!.files.map((file) => file.path);

  it('holds the build and nothing else', () => {
    expect(packed.filter((path) => !path.startsWith('dist/')).sort()).toEqual(['LICENSE', 'README.md', 'package.json']);
    expect(packed.filter((path) => !/^dist\/.*\.(js|mjs|d\.ts)$/.test(path) && path.startsWith('dist/'))).toEqual([]);
  });

  it('points at no source map, because the sources are not in it', () => {
    const mapped = packed.filter((path) => /sourceMappingURL=/.test(readFileSync(join(root, path), 'utf8')));
    expect(mapped).toEqual([]);
  });

  it('holds every file the export map names, with types for each', () => {
    const { exports } = read('package.json') as { exports: Record<string, string | Record<string, string>> };
    for (const [name, target] of Object.entries(exports)) {
      if (name === './package.json') continue;
      expect(target, name).toMatchObject({ types: expect.any(String), default: expect.any(String) });
      for (const path of Object.values(target)) expect(packed).toContain(path.replace('./', ''));
    }
  });
});
