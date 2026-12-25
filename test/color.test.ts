import { describe, expect, it } from 'vitest';
import { colorDistance, parseColor } from '../src/client/color';

const lab = (input: string) => {
  const parsed = parseColor(input);
  if (!parsed) throw new Error(`could not parse ${input}`);
  return parsed;
};

describe('parseColor', () => {
  it('reads the rgb() form browsers return', () => {
    expect(colorDistance(lab('rgb(255, 255, 255)'), lab('#ffffff'))).toBeLessThan(1e-6);
  });

  it('reads short and long hex', () => {
    expect(colorDistance(lab('#fff'), lab('#ffffff'))).toBeLessThan(1e-6);
  });

  it('reads oklch, matching its sRGB equivalent', () => {
    // oklch(1 0 0) is white; oklch(0 0 0) is black.
    expect(colorDistance(lab('oklch(1 0 0)'), lab('#ffffff'))).toBeLessThan(0.01);
    expect(colorDistance(lab('oklch(0 0 0)'), lab('#000000'))).toBeLessThan(0.01);
  });

  it('reads hsl', () => {
    expect(colorDistance(lab('hsl(0, 100%, 50%)'), lab('#ff0000'))).toBeLessThan(1e-6);
  });

  it('reads color(srgb ...)', () => {
    expect(colorDistance(lab('color(srgb 1 0 0)'), lab('#ff0000'))).toBeLessThan(1e-6);
  });

  it('handles alpha in both notations', () => {
    expect(lab('rgba(0, 0, 0, 0.5)').alpha).toBeCloseTo(0.5, 3);
    expect(lab('#00000080').alpha).toBeCloseTo(0.502, 2);
  });

  it('returns transparent as fully transparent black', () => {
    expect(lab('transparent').alpha).toBe(0);
  });

  it('refuses values that are not colours', () => {
    expect(parseColor('currentcolor')).toBeNull();
    expect(parseColor('linear-gradient(red, blue)')).toBeNull();
    expect(parseColor('')).toBeNull();
  });
});

describe('CIE Lab, LCH and the wide gamut spaces', () => {
  it.each([
    ['lab(100% 0 0)', '#ffffff'],
    ['lab(100 0 0)', '#ffffff'],
    ['lab(0% 0 0)', '#000000'],
    ['lab(none none none)', '#000000'],
    ['lch(100% 0 0)', '#ffffff'],
    ['lch(0% 0 none)', '#000000'],
    ['color(xyz 0.95046 1 1.08906)', '#ffffff'],
    ['color(xyz-d50 0.96430 1 0.82510)', '#ffffff'],
    ['color(rec2020 1 1 1)', '#ffffff'],
    ['color(a98-rgb 1 1 1)', '#ffffff'],
    ['color(prophoto-rgb 1 1 1)', '#ffffff'],
    ['color(display-p3-linear 1 1 1)', '#ffffff'],
  ])('%s is %s', (written, hex) => {
    expect(colorDistance(lab(written), lab(hex))).toBeLessThan(0.001);
  });

  // The hex is what Chromium paints for each, so half a step of an 8-bit channel is allowed for.
  it.each([
    ['lab(29.2345% 39.3825 20.0664)', '#7d2329'],
    ['lab(50% 40 59.5)', '#bf5700'],
    ['lch(52.2345% 72.2 56.2)', '#c65d06'],
    ['color(rec2020 0.42 0.47 0.13)', '#748615'],
    ['color(xyz-d50 .2 .3 .1)', '#56a653'],
    ['color(xyz-d65 .2 .3 .1)', '#68a443'],
    ['color(display-p3-linear .2 .3 .1)', '#759651'],
  ])('%s paints as %s', (written, hex) => {
    expect(colorDistance(lab(written), lab(hex))).toBeLessThan(0.004);
  });

  it.each([
    ['#ff0000', 'lab(54.29054 80.80492 69.89098)', 'lch(54.29054 106.83719 40.85766)'],
    ['#00ff00', 'lab(87.81853 -79.27108 80.99459)', 'lch(87.81853 113.33148 134.38385)'],
    ['#0000ff', 'lab(29.56829 68.28740 -112.02971)', 'lch(29.56829 131.20085 301.36428)'],
    ['#808080', 'lab(53.58501 0 0)', 'lch(53.58501 0 none)'],
  ])('%s is the same colour in lab() and lch()', (hex, asLab, asLch) => {
    expect(colorDistance(lab(asLab), lab(hex))).toBeLessThan(0.001);
    expect(colorDistance(lab(asLch), lab(hex))).toBeLessThan(0.001);
  });

  it('reads percentages and alpha', () => {
    expect(colorDistance(lab('lab(50% 20% -20%)'), lab('lab(50 25 -25)'))).toBeLessThan(1e-9);
    expect(colorDistance(lab('lch(50% 20% 90)'), lab('lch(50 30 90)'))).toBeLessThan(1e-9);
    expect(colorDistance(lab('oklab(50% 50% -25%)'), lab('oklab(0.5 0.2 -0.1)'))).toBeLessThan(1e-9);
    expect(lab('lab(50% 0 0 / 40%)').alpha).toBeCloseTo(0.4, 6);
    expect(lab('lch(50% 0 0 / 0.4)').alpha).toBeCloseTo(0.4, 6);
  });
});

describe('colorDistance', () => {
  it('is near zero for imperceptible differences', () => {
    expect(colorDistance(lab('#ffffff'), lab('#fefefe'))).toBeLessThan(0.01);
  });

  it('is large for obvious differences', () => {
    expect(colorDistance(lab('#ffffff'), lab('#000000'))).toBeGreaterThan(0.9);
  });

  it('never counts a different alpha as a match', () => {
    expect(colorDistance(lab('rgb(0, 0, 0)'), lab('rgba(0, 0, 0, 0.5)'))).toBeGreaterThan(0.5);
  });
});

describe('forms the parser does not model', () => {
  // Null sends the caller to the browser's computed value. NaN would go into the report.
  it.each(['rgb(from red r g b)', 'oklch(calc(1 - 0.5) 0.1 20)', 'hsl(0.5turn 50% 50%)', 'rgb(1 2 3 / calc(1/2))', 'hsl(from red h s l)', 'hsl(var(--primary))', 'hsla(var(--primary), 0.5)', 'rgb(59 130 246 / var(--tw-bg-opacity))'])(
    'returns null for %s',
    (input) => expect(parseColor(input)).toBeNull(),
  );
});
