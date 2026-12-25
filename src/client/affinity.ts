/**
 * Picking which token to name.
 *
 * At medium density `8px` is `--salt-spacing-100`, `--salt-curve-200`,
 * `--salt-size-adornment` and a dozen others — they all hold the same number.
 * Naming the wrong one makes a correct finding look like a guess, so candidates
 * are ranked by how well the token's name fits the property being set.
 */

import type { Lab } from './color.js';

/** Words in a token name that suggest it belongs to a given property. */
const TYPOGRAPHIC = ['fontsize', 'lineheight', 'letterspacing', 'fontweight'];
const ROUNDING = ['curve', 'corner', 'radius'];

/**
 * `avoid` is not a tie-break, it is a veto. Without it, "size" as a strong word
 * for `height` matches `--salt-text-display2-fontSize`, and xray confidently
 * explains a button's height with a display heading's font size.
 */
interface Affinity {
  props: RegExp;
  strong: string[];
  weak: string[];
  avoid?: string[];
  /** Matched against `segmented`, and only when `strong` finds nothing. See `rankScored`. */
  short?: RegExp;
  /** A veto like `avoid`, on whole words and the order they come in. Matched against `segmented`. */
  never?: RegExp;
  /** A name can explain an exact match here, but is no reason to report a near miss. */
  exactOnly?: boolean;
}

/** What a design system puts text or a background on: `--md-sys-color-on-primary`. */
const ROLES = 'surface|background|bg|primary|secondary|tertiary|error|accent|brand|success|warning|danger|info';

/**
 * Names of what goes on a surface, though a surface is in the name.
 *
 * `--on-surface` is, and so is `--surface-foreground`, where the last word says what the
 * token is and the ones before it say where. `--content-background` is a background.
 */
const GOES_ON_TOP = new RegExp(
  `-on-(${ROLES})(?=-)(?!.*-(bg|background)-)|-(foreground|fg|text|content|ink)(?=-)(?!.*-(background|bg|surface|fill|container)-)`,
);
/** The same the other way about: `--text-background` is not a colour for text. */
const GOES_UNDERNEATH = /^(?!.*-on-).*-(background|bg|surface)(?=-)(?!.*-(foreground|fg|text|content|ink)-)/;

const AFFINITY: Affinity[] = [
  {
    props: /^(padding|margin|row-gap|column-gap)/,
    // `space` is strong, not weak. `--space-100` is as plain a spacing scale as
    // `--spacing-100`, and a weak hit can never clear `isPlausible`, so a system
    // using that name had every padding reported as untokenised. The two words are
    // independent substrings — "spacing" does not contain "space" — so a token
    // named `--spacing-100` is not counted twice.
    strong: ['spacing', 'space', 'padding', 'margin', 'gap', 'inset'],
    weak: ['size'],
    avoid: [...TYPOGRAPHIC, ...ROUNDING, 'border', 'stroke'],
  },
  {
    props: /^(width|height|min-width|min-height|max-width|max-height)$/,
    strong: ['size', 'width', 'height'],
    weak: ['spacing'],
    avoid: [...TYPOGRAPHIC, ...ROUNDING],
  },
  {
    props: /^border-(top|right|bottom|left)-width$/,
    strong: ['border', 'stroke', 'strokewidth', 'divider'],
    weak: ['size', 'fixed'],
    avoid: [...TYPOGRAPHIC, ...ROUNDING],
  },
  {
    props: /radius$/,
    strong: ['curve', 'corner', 'radius', 'rounding'],
    weak: ['size'],
    avoid: [...TYPOGRAPHIC, 'spacing', 'icon'],
  },
  {
    props: /^font-size$/,
    strong: ['fontsize', 'textsize', 'font', 'text'],
    weak: ['size'],
    avoid: [...ROUNDING, 'spacing', 'icon', 'bar', 'border'],
  },
  {
    props: /^line-height$/,
    strong: ['lineheight', 'leading'],
    weak: ['text', 'font'],
    avoid: [...ROUNDING, 'spacing', 'fontsize'],
  },
  {
    props: /^letter-spacing$/,
    strong: ['letterspacing', 'tracking'],
    weak: ['text', 'font'],
  },
  {
    props: /^(top|right|bottom|left)$/,
    strong: ['inset', 'offset', 'spacing'],
    weak: ['size'],
    avoid: [...TYPOGRAPHIC, ...ROUNDING],
  },
  {
    props: /^(background-color)$/,
    strong: ['background', 'container', 'surface', 'fill'],
    weak: ['color', 'palette'],
    never: GOES_ON_TOP,
    // The second half is whole names. `--card` is a background, `--card-shadow` is not.
    short: /(?<!-on)-bg-|^-(color-)?(card|popover|sidebar|panel(-solid)?)-$/,
  },
  {
    props: /^(color|-webkit-text-fill-color)$/,
    strong: ['foreground', 'content', 'text'],
    weak: ['color', 'palette'],
    never: GOES_UNDERNEATH,
    short: new RegExp(
      `-fg-|-(body|heading|title|link)-(hover-)?color-(?!bg-)|-on-(${ROLES})(?=-)(?!.*-(bg|background|border|outline|stroke)-)`,
    ),
  },
  {
    props: /^border-(top|right|bottom|left)-color$/,
    strong: ['border', 'separable', 'divider', 'outline'],
    weak: ['color', 'palette'],
    short: /-(stroke|separator)-/,
  },
  {
    props: /^outline-color$/,
    strong: ['focused', 'outline', 'border'],
    weak: ['color', 'palette'],
    // The offset is the gap inside a ring, and is the colour of the page.
    short: /-ring-(?!offset-)/,
  },
  {
    props: /^(fill|stroke|caret-color|text-decoration-color)$/,
    strong: ['foreground', 'content', 'text', 'icon'],
    weak: ['color', 'palette'],
    never: GOES_UNDERNEATH,
    short: new RegExp(`-fg-|-on-(${ROLES})(?=-)(?!.*-(bg|background|border|outline|stroke)-)`),
    exactOnly: true,
  },
];

const isColorProp = (prop: string) => /color$|^fill$|^stroke$/.test(prop);

/*
 * What a name says about a colour property: three answers, not two.
 *
 * `--card` says it is for a background and `--foreground` says it is not. `--primary`,
 * `--muted` and `--blue-600` say nothing either way, and treating that as a no is what made
 * a hardcoded `--primary` look harmless. So:
 *
 *                  background   text, icons   borders, outlines
 *   --card         fits         contradicts   contradicts
 *   --foreground   contradicts  fits          contradicts
 *   --border       contradicts  contradicts   fits
 *   --shadow       contradicts  contradicts   contradicts
 *   --input        neutral      contradicts   neutral
 *   --chart-1      neutral      contradicts   contradicts     (neutral for fill and stroke)
 *   --primary      neutral      neutral       neutral
 *
 * and what an exact match is worth follows from the best answer among the tokens that hold
 * the value:
 *
 *   some token fits     The best of them is what this value is. Wrong where that one changes.
 *   some are neutral    Wrong only where every one of them changes, since then it does not
 *                       matter which was meant. Contradicting names do not get a say.
 *                       Not enough for a colour everybody uses: see `isTelling`.
 *   all contradict      A coincidence.
 *
 * "Fits" is the word lists above. Everything below is about telling the other two apart.
 */

type Role = 'surface' | 'content' | 'line' | 'effect' | 'field' | 'data';

/**
 * Words that say what a colour is for. The last one in a name decides, because the last word
 * says what the token is and the ones before it say where: `--card-border` is a border.
 */
const ROLE_WORDS = new Map<string, Role>();
for (const [role, words] of [
  ['surface', 'background bg surface container canvas backdrop'],
  ['content', 'foreground fg text content ink icon link heading title label caption placeholder'],
  ['line', 'border outline stroke divider separator ring'],
  // Nothing that is written out as a plain colour is meant to be one of these.
  ['effect', 'shadow glow elevation overlay scrim offset gradient syntax hljs prism shiki'],
  ['data', 'chart'],
] as const) {
  for (const word of words.split(' ')) ROLE_WORDS.set(word, role);
}

/** Parts of a page that name a surface on their own, and only the place in `--sidebar-primary`. */
const NAMED_SURFACE = /-(card|popover|sidebar|panel|page|paper|sheet|dialog|modal|drawer|menu|tooltip|toast|body)(-solid)?-$/;
/** What `--input` and `--field` are is the edge of a control in one system and its inside in another. */
const FIELD = /-(input|field)-$/;
/** `--bs-body-color` and `--accent-contrast`: text, with no word for it. */
const TEXT_BY_CONVENTION = /-(body|heading|title|link|emphasis)-(hover-)?color-$|[a-z]-contrast-$/;

const roles = new Map<string, Role | null>();

function roleOf(name: string): Role | null {
  let role = roles.get(name);
  if (role === undefined) {
    const words = segmented(name);
    const last = words.split('-').reduceRight<Role | undefined>((found, word) => found ?? ROLE_WORDS.get(word), undefined);
    if (GOES_ON_TOP.test(words) || TEXT_BY_CONVENTION.test(words)) role = 'content';
    else if (last) role = last;
    else if (NAMED_SURFACE.test(words)) role = 'surface';
    else role = FIELD.test(words) ? 'field' : null;
    if (roles.size >= MAX_FLATTENED) roles.clear();
    roles.set(name, role);
  }
  return role;
}

/** Whether a colour token's name says it is for something other than `prop`. */
function contradicts(prop: string, name: string): boolean {
  const role = roleOf(name);
  if (role === null) return false;
  if (prop === 'background-color') return role !== 'surface' && role !== 'field' && role !== 'data';
  if (prop === 'fill') return role !== 'content' && role !== 'data';
  if (prop === 'stroke') return role !== 'content' && role !== 'line' && role !== 'data';
  if (/^(border|outline)-/.test(prop)) return role !== 'line' && role !== 'field';
  return role !== 'content';
}

/** What a design system calls the colour that goes on `--primary`, after or before its name. */
const PARTNER = /^(--.+)-(?:foreground|fg|text|contrast|content|ink)$|^(--(?:.+-)?)on-(.+)$/;

/**
 * Tokens with another made to go on top of them, as `--primary` has `--primary-foreground`
 * and Material's `--md-sys-color-primary` has `--md-sys-color-on-primary`.
 *
 * That makes a surface of a name that says nothing. The systems that work this way use the
 * same token for borders, outlines and text as well, so it is not made to contradict those.
 */
export function pairedSurfaces(names: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const name of names) {
    const [, under, prefix, rest] = PARTNER.exec(name) ?? [];
    if (under) out.add(under);
    else if (rest) out.add(prefix! + rest);
  }
  return out;
}

/** White, black, and what is close to either. */
export function isCommonplace({ L, a, b }: Lab): boolean {
  return Math.hypot(a, b) < 0.05 && (L <= 0.33 || L >= 0.9);
}

/**
 * Whether a colour is unusual enough that equalling a token with a neutral name means
 * something.
 *
 * White, black, and the near-white and near-black that text is set in are on every page for
 * reasons of their own: the label of a coloured button is white in every theme, and that some
 * `--muted` is white too says nothing about it. Those need a token named for the property.
 * The exceptions are where the match is likelier to be meant: a background, which is where a
 * near-white or near-black token is used, and a line, if the token is known to be a surface.
 */
function isTelling(prop: string, name: string, lab: Lab, paired: ReadonlySet<string>): boolean {
  if (!isCommonplace(lab)) return true;
  const { L } = lab;
  const isPure = L > 0.995 || L < 0.02;
  if (prop === 'background-color') return !isPure || paired.has(name);
  return !isPure && /^(border|outline)-/.test(prop) && paired.has(name);
}

/** What tokens holding exactly a value say about it, for one property. */
export interface Explanation {
  /** Every token given, best first. */
  ranked: Ranked[];
  /**
   * `named`: a token is named for the property. `neutral`: none is, and there are some whose
   * names do not say otherwise. `common`: the same, for a colour too common to go by that.
   * `none`: every name is for something else.
   */
  basis: 'named' | 'neutral' | 'common' | 'none';
  /** The tokens that all have to change before the value is wrong. The first is the one to name. */
  meant: string[];
}

export function explainColor(prop: string, names: string[], lab: Lab, paired: ReadonlySet<string>): Explanation {
  const ranked = rankScored(prop, names);
  if (isPlausible(ranked)) return { ranked, basis: 'named', meant: [ranked[0]!.name] };
  const neutral = ranked.filter(({ name }) => !contradicts(prop, name)).map(({ name }) => name);
  if (!neutral.length) return { ranked, basis: 'none', meant: [] };
  if (!neutral.some((name) => isTelling(prop, name, lab, paired))) return { ranked, basis: 'common', meant: [] };
  return { ranked, basis: 'neutral', meant: neutral };
}

/** `--salt-color-gray-900` is a raw palette entry; `--salt-content-primary-foreground` is the one to use. */
function primitiveness(name: string): number {
  let score = 0;
  if (/(^|-)(color|palette)-/.test(name)) score += 2;
  if (/-\d{2,4}(-|$)/.test(name)) score += 1;
  if (/(^|-)(legacy|internal|deprecated)(-|$)/.test(name)) score += 3;
  return score;
}

/**
 * Token names, reduced to the letters the keyword lists are matched against.
 *
 * Remembered because the same few hundred names are ranked again for every hardcoded
 * value on the page, and reducing them was most of the work.
 */
const flattened = new Map<string, string>();
const MAX_FLATTENED = 20_000;

function normalise(name: string): string {
  let flat = flattened.get(name);
  if (flat === undefined) {
    if (flattened.size >= MAX_FLATTENED) flattened.clear();
    flattened.set(name, (flat = name.toLowerCase().replace(/[^a-z]/g, '')));
  }
  return flat;
}

/**
 * The words of a token name, each between hyphens: `--bgColor-muted2` is `-bg-color-muted-`.
 *
 * Two letters turn up inside other words far too easily to be looked for in `normalise`,
 * where `--subgrid` has a "bg" in it.
 */
function segmented(name: string): string {
  let words = segments.get(name);
  if (words === undefined) {
    if (segments.size >= MAX_FLATTENED) segments.clear();
    words = `-${name.replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase()}-`.replace(/[^a-z]+/g, '-');
    segments.set(name, words);
  }
  return words;
}
const segments = new Map<string, string>();

/** What `localeCompare` does, without looking the locale up again for each pair. */
const alphabetical = new Intl.Collator().compare;

export interface Ranked {
  name: string;
  /** Sort key: affinity minus how primitive the name looks. */
  score: number;
  /** Keyword fit alone. One strong keyword is worth STRONG. */
  affinity: number;
}

const STRONG = 4;

/**
 * Rank token names by fitness for a property, best first.
 *
 * Never filters: the runner-up is often the one the reviewer wanted, so the
 * overlay shows several. Only the order changes — and the score, which callers
 * use to tell a real match from a numeric coincidence.
 *
 * Short names are asked about only when no candidate has a full word for the property.
 * The first name decides the verdict, so letting `--card` in beside `--background`, which
 * is the same white, could change an answer that was already right.
 */
export function rankScored(prop: string, names: string[]): Ranked[] {
  const entry = AFFINITY.find((a) => a.props.test(prop));
  const isColor = isColorProp(prop);
  const scored = names.map((name) => {
    const flat = normalise(name);
    let score = 0;
    if (entry) {
      for (const word of entry.strong) if (flat.includes(word)) score += STRONG;
      for (const word of entry.weak) if (flat.includes(word)) score += 1;
      // A veto outweighs any number of positive hits.
      for (const word of entry.avoid ?? []) if (flat.includes(word)) score -= STRONG * 2;
      if (entry.never?.test(segmented(name))) score = Math.min(score, 0) - STRONG * 2;
    }
    const affinity = score;
    // For colours, prefer the semantic layer over the raw palette. For lengths,
    // numbered scale steps (`--salt-spacing-100`) *are* the semantic layer.
    // This only reorders — it must not decide plausibility, or a token like
    // `--salt-palette-neutral-primary-background` would be dismissed.
    if (isColor) score -= primitiveness(name);
    return { name, score, affinity, length: name.length };
  });
  if (entry?.short && !isPlausible(scored)) {
    for (const candidate of scored) {
      const words = segmented(candidate.name);
      if (!entry.short.test(words) || entry.never?.test(words)) continue;
      candidate.score += STRONG;
      candidate.affinity += STRONG;
    }
  }

  // A name for something else comes after one that says nothing.
  if (isColor) {
    for (const candidate of scored) {
      if (candidate.affinity < STRONG && contradicts(prop, candidate.name)) candidate.score -= STRONG * 2;
    }
  }

  scored.sort((a, b) => b.score - a.score || a.length - b.length || alphabetical(a.name, b.name));
  return scored.map(({ name, score, affinity }) => ({ name, score, affinity }));
}

export function rankTokens(prop: string, names: string[]): string[] {
  return rankScored(prop, names).map((r) => r.name);
}

/**
 * Whether being close to one of these is worth reporting. A near miss is weaker evidence than
 * an exact match, so nothing short of a name for the property will do.
 */
export function isWorthNearMiss(prop: string, ranked: Ranked[]): boolean {
  return isPlausible(ranked) && !AFFINITY.find((a) => a.props.test(prop))?.exactOnly;
}

/**
 * Does any candidate actually look like it belongs to this property?
 *
 * At medium density there are ~40 tokens holding some value between 1 and 48px,
 * so *any* literal will collide with one. `padding: 13px` equalling a
 * `lineHeight` token is arithmetic, not intent — reporting it as a bug is how a
 * tool teaches people to ignore it.
 */
export function isPlausible(ranked: Ranked[]): boolean {
  // A weak hit is not enough: `--salt-text-label-fontSize` contains "size", which
  // makes it a poor explanation for `border-radius: 11px`.
  return ranked.some((r) => r.affinity >= STRONG);
}
