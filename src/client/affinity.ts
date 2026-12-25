/**
 * Picking which token to name.
 *
 * At medium density `8px` is `--salt-spacing-100`, `--salt-curve-200`,
 * `--salt-size-adornment` and a dozen others — they all hold the same number.
 * Naming the wrong one makes a correct finding look like a guess, so candidates
 * are ranked by how well the token's name fits the property being set.
 */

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
];

const isColorProp = (prop: string) => /color$|^fill$|^stroke$/.test(prop);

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

  scored.sort((a, b) => b.score - a.score || a.length - b.length || alphabetical(a.name, b.name));
  return scored.map(({ name, score, affinity }) => ({ name, score, affinity }));
}

export function rankTokens(prop: string, names: string[]): string[] {
  return rankScored(prop, names).map((r) => r.name);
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
