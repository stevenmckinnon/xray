import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { annotation } from '../src/cli/github';
import { colorDistance, parseColor } from '../src/client/color';
import { diffRecordings, formatDiff, formatRecording, type Recording } from '../src/shared/recording';
import { roundColors } from '../src/shared/round-colors';

const NOISY = 'lab(96.52 -0.0000298023 0.0000119209)';

describe('roundColors', () => {
  it.each([
    [NOISY, 'lab(96.52 0 0)'],
    ['lab(48.4961234 -12.34567 1.2e-7 / 0.8999999762)', 'lab(48.5 -12.35 0 / 0.9)'],
    ['lch(29.2345 39.8765 281.12345)', 'lch(29.23 39.88 281.12)'],
    ['oklch(0.646000027 0.222000003 41.1160011)', 'oklch(0.646 0.222 41.116)'],
    ['oklab(0.97 -0.00000894 0.0000298023 / 0.5)', 'oklab(0.97 0 0 / 0.5)'],
    ['color(display-p3 0.2000000001 0.4 1)', 'color(display-p3 0.2 0.4 1)'],
    ['color(srgb 0.13333334 0.33333 0.9333333 / 0.123456)', 'color(srgb 0.1333 0.3333 0.9333 / 0.123)'],
    ['rgba(10.25, 20, 30, 0.0784314)', 'rgba(10.3, 20, 30, 0.078)'],
    [`${NOISY} is exactly --muted, near ${NOISY}.`, 'lab(96.52 0 0) is exactly --muted, near lab(96.52 0 0).'],
    // Nothing in these to round, or nothing that is a colour.
    ['oklch(0.97 0 0)', 'oklch(0.97 0 0)'],
    ['rgb(255, 255, 255)', 'rgb(255, 255, 255)'],
    ['#fafafa', '#fafafa'],
    ['rgb(59 130 246 / var(--tw-bg-opacity-0.123456))', 'rgb(59 130 246 / var(--tw-bg-opacity-0.123456))'],
    ['calc(1.23456789px * 2)', 'calc(1.23456789px * 2)'],
    ['12.3456789px is 0.3456789px off --space-3', '12.3456789px is 0.3456789px off --space-3'],
  ])('%s', (text, shown) => {
    expect(roundColors(text)).toBe(shown);
  });

  it('stays the same colour to look at', () => {
    for (const text of ['lab(48.4961 -12.34567 33.98765)', 'oklch(0.64612345 0.22212345 41.1162345)', 'color(srgb 0.133334 0.33333 0.933333)']) {
      expect(colorDistance(parseColor(text)!, parseColor(roundColors(text))!)).toBeLessThan(0.001);
    }
  });
});

describe('a long colour in a recording', () => {
  /** What 0.4.2 wrote, with one of its colours as Turbopack makes them. */
  const old = JSON.parse(
    readFileSync(new URL('./fixtures/baseline-0.4.2.json', import.meta.url), 'utf8').replaceAll('rgb(255, 255, 255)', NOISY),
  ) as Recording;
  const found = old.findings.find((f) => f.computed === NOISY)!;

  it('is printed short everywhere, from old recordings too', () => {
    const empty = { ...old, findings: [] };
    for (const text of [
      formatRecording(old, { perFile: Infinity }),
      formatDiff(diffRecordings(empty, old)),
      formatDiff(diffRecordings(old, empty)),
      annotation(found, 'error'),
    ]) {
      expect(text).toContain('lab(96.52 0 0)');
      expect(text).not.toContain('0.0000');
    }
  });

  it('is still told apart by every digit, so an old baseline goes on matching', () => {
    const now = structuredClone(old);
    for (const finding of now.findings) finding.message = roundColors(finding.message);
    expect(diffRecordings(old, now)).toMatchObject({ added: [], removed: [], unchanged: 5 });
    const other = structuredClone(now);
    other.findings.find((f) => f.computed === NOISY)!.computed = 'lab(96.52 0 0)';
    expect(diffRecordings(old, other).added).toHaveLength(1);
  });
});
