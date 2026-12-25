/**
 * Just enough colour science to answer "is this literal the same colour as that
 * token, or near it?" in a way that matches human perception rather than hex
 * proximity. Everything lands in OKLab, where euclidean distance is ~ΔE.
 */

export interface Lab {
  L: number;
  a: number;
  b: number;
  alpha: number;
}

const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearSrgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

type Triple = [number, number, number];

/** Rows of a 3x3 matrix. */
type Matrix = readonly [Triple, Triple, Triple];

const times = (m: Matrix, [x, y, z]: Triple): Triple =>
  m.map((row) => row[0] * x + row[1] * y + row[2] * z) as Triple;

/** The matrices below are the ones CSS Color 4 gives. XYZ is relative to D65 unless it says so. */
const XYZ_TO_LINEAR_SRGB: Matrix = [
  [12831 / 3959, -329 / 214, -1974 / 3959],
  [-851781 / 878810, 1648619 / 878810, 36519 / 878810],
  [705 / 12673, -2585 / 12673, 705 / 667],
];
/** Bradford adaptation: `lab()`, `lch()` and ProPhoto have a warmer white than a screen does. */
const D50_TO_D65: Matrix = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];
const LINEAR_REC2020_TO_XYZ: Matrix = [
  [63426534 / 99577255, 20160776 / 139408157, 47086771 / 278816314],
  [26158966 / 99577255, 472592308 / 697040785, 8267143 / 139408157],
  [0, 19567812 / 697040785, 295819943 / 278816314],
];
const LINEAR_A98_TO_XYZ: Matrix = [
  [573536 / 994567, 263643 / 1420810, 187206 / 994567],
  [591459 / 1989134, 6239551 / 9945670, 374412 / 4972835],
  [53769 / 1989134, 351524 / 4972835, 4929758 / 4972835],
];
const LINEAR_PROPHOTO_TO_XYZ_D50: Matrix = [
  [0.7977666449006423, 0.13518129740053308, 0.0313477341283922],
  [0.2880748288194013, 0.711835234241873, 0.00008993693872564],
  [0, 0, 0.8251046025104602],
];

/** Apply a transfer function to the size of a channel and keep its sign, as wide gamuts need. */
const signed = (fn: (n: number) => number) => (n: number) => Math.sign(n) * fn(Math.abs(n));

const a98ToLinear = signed((n) => Math.pow(n, 563 / 256));
const prophotoToLinear = signed((n) => (n <= 16 / 512 ? n / 16 : Math.pow(n, 1.8)));
/** What Chromium does, which is the older of the two curves the specification has given. */
const REC2020 = { alpha: 1.09929682680944, beta: 0.018053968510807 };
const rec2020ToLinear = signed((n) =>
  n < REC2020.beta * 4.5 ? n / 4.5 : Math.pow((n + REC2020.alpha - 1) / REC2020.alpha, 1 / 0.45),
);

const fromXyz = (xyz: Triple, alpha: number): Lab => {
  const [L, a, b] = linearSrgbToOklab(...times(XYZ_TO_LINEAR_SRGB, xyz));
  return { L, a, b, alpha };
};
const fromXyzD50 = (xyz: Triple, alpha: number) => fromXyz(times(D50_TO_D65, xyz), alpha);

/** CIE Lab, which is relative to D50. */
function fromCieLab(lightness: number, a: number, b: number, alpha: number): Lab {
  const L = Math.min(100, Math.max(0, lightness));
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const kappa = 24389 / 27;
  const inverse = (f: number) => (f ** 3 > 216 / 24389 ? f ** 3 : (116 * f - 16) / kappa);
  const white: Triple = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];
  return fromXyzD50([inverse(fx) * white[0], (L > 8 ? fy ** 3 : L / kappa) * white[1], inverse(fz) * white[2]], alpha);
}

/** display-p3 primaries → linear sRGB. */
function p3ToLinearSrgb(r: number, g: number, b: number): [number, number, number] {
  return [
    1.2249401762 * r - 0.2249404624 * g + 0.0000002886 * b,
    -0.0420569547 * r + 1.0420571695 * g - 0.0000000148 * b,
    -0.0196375546 * r - 0.0786360454 * g + 1.0982736 * b,
  ];
}

function splitArgs(inner: string): string[] {
  return inner
    .replace(/\//g, ' / ')
    .split(/[\s,]+/)
    .filter(Boolean);
}

function num(token: string | undefined, scale = 1): number {
  if (!token) return 0;
  if (token.endsWith('%')) return (parseFloat(token) / 100) * scale;
  if (token === 'none') return 0;
  return parseFloat(token);
}

function alphaOf(args: string[]): number {
  const slash = args.indexOf('/');
  if (slash !== -1) {
    const raw = args[slash + 1];
    if (!raw || raw === 'none') return 1;
    return raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
  }
  return 1;
}

/**
 * Parse any colour string a browser will hand back from `getComputedStyle`, plus
 * the authored forms tokens tend to use.
 *
 * Returns null for `none`, `currentcolor`, gradients and anything unparseable —
 * callers treat that as "not a colour we can compare".
 */
export function parseColor(input: string): Lab | null {
  const lab = parse(input);
  // Forms this does not model (`rgb(from …)`, `calc()` in a channel) come out as NaN
  // rather than failing, and NaN is neither near nor far from anything.
  return lab && [lab.L, lab.a, lab.b, lab.alpha].every(Number.isFinite) ? lab : null;
}

function parse(input: string): Lab | null {
  const s = input.trim().toLowerCase();
  if (!s || s === 'none' || s === 'transparent' || s === 'currentcolor' || s === 'inherit') {
    return s === 'transparent' ? { L: 0, a: 0, b: 0, alpha: 0 } : null;
  }

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    const expand = (h: string) => parseInt(h.length === 1 ? h + h : h, 16) / 255;
    let parts: string[];
    if (hex.length === 3 || hex.length === 4) parts = hex.split('');
    else if (hex.length === 6 || hex.length === 8) parts = hex.match(/.{2}/g) ?? [];
    else return null;
    const [r, g, b, a] = parts.map(expand);
    return fromSrgb(r ?? 0, g ?? 0, b ?? 0, a ?? 1);
  }

  const fn = s.match(/^([a-z-]+)\((.*)\)$/s);
  if (!fn) return null;
  const name = fn[1]!;
  // Whatever it comes to, it is not to be read off the text.
  if (fn[2]!.includes('var(')) return null;
  // A hue in anything but degrees. The browser's own answer is always in degrees.
  if (/\d(?:g?rad|turn)\b/.test(fn[2]!)) return null;
  const args = splitArgs(fn[2]!);
  const alpha = alphaOf(args);
  const positional = args.slice(0, args.indexOf('/') === -1 ? args.length : args.indexOf('/'));

  switch (name) {
    case 'rgb':
    case 'rgba': {
      const [r, g, b, a] = positional;
      const toUnit = (t: string | undefined) => (t?.endsWith('%') ? parseFloat(t) / 100 : num(t) / 255);
      return fromSrgb(toUnit(r), toUnit(g), toUnit(b), positional.length > 3 ? num(a) : alpha);
    }
    case 'hsl':
    case 'hsla': {
      const [h, sat, light, a] = positional;
      const rgb = hslToRgb(parseFloat(h ?? '0'), num(sat, 1), num(light, 1));
      return fromSrgb(rgb[0], rgb[1], rgb[2], positional.length > 3 ? num(a) : alpha);
    }
    case 'oklab': {
      const [L, A, B] = positional;
      return { L: num(L, 1), a: num(A, 0.4), b: num(B, 0.4), alpha };
    }
    case 'lab': {
      const [L, A, B] = positional;
      return fromCieLab(num(L, 100), num(A, 125), num(B, 125), alpha);
    }
    case 'lch': {
      const [L, C, H] = positional;
      const hue = (num(H) * Math.PI) / 180;
      const c = Math.max(0, num(C, 150));
      return fromCieLab(num(L, 100), c * Math.cos(hue), c * Math.sin(hue), alpha);
    }
    case 'oklch': {
      const [L, C, H] = positional;
      const hue = ((parseFloat(H ?? '0') || 0) * Math.PI) / 180;
      const c = num(C, 0.4);
      return { L: num(L, 1), a: c * Math.cos(hue), b: c * Math.sin(hue), alpha };
    }
    case 'color': {
      const space = positional[0];
      const [r, g, b] = positional.slice(1).map((t) => num(t, 1));
      if (space === 'srgb') return fromSrgb(r ?? 0, g ?? 0, b ?? 0, alpha);
      if (space === 'srgb-linear') {
        const [L, A, B] = linearSrgbToOklab(r ?? 0, g ?? 0, b ?? 0);
        return { L, a: A, b: B, alpha };
      }
      if (space === 'display-p3' || space === 'display-p3-linear') {
        const linear = space === 'display-p3' ? signed(srgbToLinear) : (n: number) => n;
        const [lr, lg, lb] = p3ToLinearSrgb(linear(r ?? 0), linear(g ?? 0), linear(b ?? 0));
        const [L, A, B] = linearSrgbToOklab(lr, lg, lb);
        return { L, a: A, b: B, alpha };
      }
      const channels: Triple = [r ?? 0, g ?? 0, b ?? 0];
      switch (space) {
        case 'xyz':
        case 'xyz-d65':
          return fromXyz(channels, alpha);
        case 'xyz-d50':
          return fromXyzD50(channels, alpha);
        case 'rec2020':
          return fromXyz(times(LINEAR_REC2020_TO_XYZ, channels.map(rec2020ToLinear) as Triple), alpha);
        case 'a98-rgb':
          return fromXyz(times(LINEAR_A98_TO_XYZ, channels.map(a98ToLinear) as Triple), alpha);
        case 'prophoto-rgb':
          return fromXyzD50(times(LINEAR_PROPHOTO_TO_XYZ_D50, channels.map(prophotoToLinear) as Triple), alpha);
      }
      return null;
    }
    default:
      return null;
  }
}

function fromSrgb(r: number, g: number, b: number, alpha: number): Lab {
  const [L, A, B] = linearSrgbToOklab(
    srgbToLinear(clamp01(r)),
    srgbToLinear(clamp01(g)),
    srgbToLinear(clamp01(b)),
  );
  return { L, a: A, b: B, alpha: clamp01(alpha) };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (!Number.isFinite(h)) return [NaN, NaN, NaN]; // `hsl(from …)`, which `parseColor` turns down.
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const seg = Math.floor(hue / 60) % 6;
  const table: [number, number, number][] = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ];
  const [r, g, b] = table[seg]!;
  return [r + m, g + m, b + m];
}

/** Perceptual distance. ~0.02 is "a careful eye might notice"; ~0.05 is obvious. */
export function colorDistance(a: Lab, b: Lab): number {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  const dAlpha = a.alpha - b.alpha;
  // Alpha differences are not perceptual, but a token with a different alpha is
  // simply a different token — weight it heavily so it never counts as a match.
  return Math.sqrt(dL * dL + da * da + db * db) + Math.abs(dAlpha) * 2;
}

export function isColorLike(value: string): boolean {
  return parseColor(value) !== null;
}
