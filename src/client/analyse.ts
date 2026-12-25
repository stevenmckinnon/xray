/**
 * Turn one element into a list of findings.
 *
 * The interesting question is never "is this value in the scale" — it is "would
 * this value still be right in another theme, another density, another mode".
 * A literal that happens to equal a *constant* token is untidy. A literal that
 * equals a token which *varies* is a bug that is currently invisible because you
 * are looking at the one variant where it happens to be correct.
 */

import { explainColor, isCommonplace, isPlausible, isWorthNearMiss, pairedSurfaces, rankScored, type Explanation, type Ranked } from './affinity.js';
import { colorDistance, parseColor, type Lab } from './color.js';
import { flowOf, inlineStyle, matchedRules, mayFollowAxis, mayFollowScheme, native, ownTokens, sheetOf, specifiedValue, usuallyPhysical, type Collected, type CollectedRule, type SpecifiedValue } from './cssom.js';
import { activeVariant, bare, baseOf, isSchemeAxis, parentOf, SCHEME_DEPENDENT, tokenNamesInScope, VIEWPORT_UNIT, type Axis, type Literal, type RenderWant, type TokenIndex, type TokenResolver, type Variant } from './tokens.js';
import { currentScheme } from './scheme.js';

import { roundColors } from '../shared/round-colors.js';
import type { FindingKind, Severity } from '../shared/types.js';

export type { FindingKind, Severity };

export interface VariantBreakdown {
  /** Axis label, e.g. `density` or `mode`. */
  axis: string;
  values: { label: string; raw: string; value: string; wrong: boolean; active: boolean; unset: boolean }[];
  /** Label of the variant currently applied, if any. */
  active: string | null;
  /** Labels of the variants where the hardcoded literal would be wrong. */
  wrongIn: string[];
}

export interface Finding {
  prop: string;
  /** What the browser ended up with. */
  computed: string;
  /** What the author wrote, and where. */
  specified: SpecifiedValue | null;
  kind: FindingKind;
  severity: Severity;
  /** Tokens holding exactly this value in the current context. */
  tokens: string[];
  nearest: { name: string; value: string; delta: number; unit: 'px' | 'ΔE' } | null;
  variants: VariantBreakdown | null;
  message: string;
  /** Tokens named here that `var()` alone will not use, and the code that will. */
  usage?: { token: string; code: string }[];
}

export interface ElementReport {
  tag: string;
  source: string | null;
  signature: string;
  findings: Finding[];
  counts: Record<Severity, number>;
  /** Things that limit how much of this report can be trusted. */
  warnings: string[];
}

const LENGTH_PROPS = [
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'row-gap',
  'column-gap',
  'width',
  'height',
  'min-width',
  'min-height',
  'max-width',
  'max-height',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
  'font-size',
  'line-height',
  'letter-spacing',
  'top',
  'right',
  'bottom',
  'left',
];

const COLOR_PROPS = [
  'color',
  'background-color',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'outline-color',
  'fill',
  'stroke',
  'text-decoration-color',
  'caret-color',
];

const IS_LENGTH_PROP = new Set(LENGTH_PROPS);
const IS_COLOR_PROP = new Set(COLOR_PROPS);
const ALL_PROPS = [...LENGTH_PROPS, ...COLOR_PROPS];

/** Keywords that carry no token meaning. */
const SKIP_VALUES = new Set([
  'auto',
  'none',
  'normal',
  'inherit',
  'initial',
  'unset',
  'revert',
  'revert-layer',
  'currentcolor',
  'transparent',
  '0',
  '0px',
  '0%',
  'fit-content',
  'max-content',
  'min-content',
]);

const SINGLE_LENGTH = /^-?(\d*\.)?\d+(px|rem|em|pt|ch|ex|vh|vw|vmin|vmax|cap|lh|rlh)$/;
const VAR_REF = /var\(\s*(--[^\s,)]+)/g;

function tokenRefs(value: string): string[] {
  return [...value.matchAll(VAR_REF)].map((m) => m[1]!);
}

/** What a value comes to through its `var()`s, in one element's scope. */
interface References {
  /** The tokens that decide it: each first choice in scope, or what stood in for it. */
  used: string[];
  /** Tokens out of scope where a value the author wrote out is used instead. */
  defaulted: string[];
  /** Tokens out of scope with nothing to use instead, so the declaration is dropped. */
  dropped: string[];
}

/**
 * Follow each `var()` in `value` to what it stands for.
 *
 * `var(--a, var(--b))` with `--a` out of scope is not a mistake: it is how a component
 * offers an override, and Tailwind writes most of its utilities that way. What renders is
 * `--b`, so that is the token this value is, and only a chain that ends in a value the
 * author typed, or in nothing at all, has gone wrong.
 */
function resolveRefs(el: Element, value: string): References {
  const refs = tokenRefs(value);
  const missing = new Set(missingTokens(el, refs));
  if (!missing.size && !value.includes(',')) return { used: refs, defaulted: [], dropped: [] };
  const follow = (text: string): References => {
    const out: References = { used: [], defaulted: [], dropped: [] };
    for (let from = 0; ; ) {
      const start = text.indexOf('var(', from);
      if (start === -1) return out;
      from = closing(text, start + 3) + 1;
      const [, name, fallback] = /^\s*(--[^\s,)]+)\s*(?:,([^]*))?$/.exec(text.slice(start + 4, from - 1)) ?? [];
      if (!name) continue;
      if (!missing.has(name)) {
        out.used.push(name);
        continue;
      }
      const inner = follow(fallback ?? '');
      out.used.push(...inner.used);
      if (inner.dropped.length) out.dropped.push(name, ...inner.dropped);
      else if (fallback === undefined) out.dropped.push(name);
      else if (inner.defaulted.length || !inner.used.length) out.defaulted.push(name, ...inner.defaulted);
    }
  };
  return follow(value);
}

const COLOR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;

/** `value` with the alpha taken out of each colour in it, so what is left is the colour. */
function withoutAlpha(value: string): string {
  let out = '';
  let from = 0;
  for (const { index, 0: name } of value.matchAll(COLOR_FUNCTION)) {
    if (index < from) continue;
    const open = index + name.length - 1;
    const end = closing(value, open);
    let cut = end;
    let commas = 0;
    for (let i = open + 1; i < end; i++) {
      if (value[i] === '(') i = closing(value, i);
      else if (value[i] === '/' || (value[i] === ',' && ++commas === 3)) {
        cut = i;
        break;
      }
    }
    out += value.slice(from, cut);
    from = end;
  }
  return out + value.slice(from);
}

/** An expression with nothing in it but lengths that are the same wherever they are used. */
const ABSOLUTE_CALC = /^calc\((?!.*(?:%|\d(?!px|rem|em|pt)[a-z]))/i;

/**
 * What a value holding a `var()` comes to when no token had a say in it, or null.
 *
 * Tailwind 3 writes `bg-white` as `{ --tw-bg-opacity: 1; background-color: rgb(255 255 255 /
 * var(--tw-bg-opacity)) }`. There is a custom property in that and nothing has been
 * tokenised. The same goes for any colour with only its alpha in a variable, and for a
 * variable that a block sets for its own use.
 *
 * "Its own use" means no other rule sets it. `.btn { --btn-bg: #fff; background:
 * var(--btn-bg) }` is something to override, and a theme that does would make a report of
 * `#fff` as hardcoded wrong. Tailwind's own multipliers are the exception: `--tw-space-y-reverse`
 * is set by every utility that uses it.
 */
function hardcodedIn(
  el: Element,
  spec: SpecifiedValue,
  computed: CSSStyleDeclaration,
  computedValue: string,
  collected: Collected,
): string | null {
  let text = withoutAlpha(spec.value);
  const refs = new Set(tokenRefs(text));
  const own = ownTokens(el, spec);
  for (const ref of refs) if (!own.has(ref)) return null;
  // One that is missing takes the whole declaration with it, wherever in the value it is.
  if (resolveRefs(el, spec.value).dropped.length) return null;

  for (const ref of refs) {
    const now = computed.getPropertyValue(ref).trim();
    if (!(ref.startsWith('--tw-') && /^-?[\d.]+$/.test(now))) {
      const elsewhere = collected.declarationsByToken.get(ref) ?? [];
      if (spec.origin === 'inline' ? elsewhere.length : elsewhere.some((rule) => rule.ownTokens !== own)) return null;
      const block = spec.origin === 'inline' ? inlineStyle(el) : elsewhere[0]?.style;
      // Set to something else here, by a sheet we cannot read, or built from a token.
      if (!now || block?.getPropertyValue(ref).trim() !== now) return null;
    }
    for (let at = -1; (at = text.search(new RegExp(`var\\(\\s*${ref.replace(/[^-\w]/g, '\\$&')}(?![-\\w])`))) !== -1; ) {
      text = text.slice(0, at) + now + text.slice(closing(text, at + 3) + 1);
    }
  }
  if (text.includes('var(')) return null;
  if (SCHEME_DEPENDENT.test(text) || /currentcolor/i.test(text) || SINGLE_LENGTH.test(text)) return text;
  return computedValue.endsWith('px') && !ABSOLUTE_CALC.test(text) ? text : computedValue;
}

/** Where the bracket opening at `text[open]` closes, or the end of the text. */
function closing(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\\') i++;
    else if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return text.length;
}

const fmtPx = (n: number) => `${Math.round(n * 1000) / 1000}px`;

export interface AnalyseOptions {
  lengthTolerance: number;
  colorTolerance: number;
  /**
   * Set to false when `ElementReport.signature` will not be read, as in a sweep. Working
   * out which theme context an element is in is most of the cost of analysing one that
   * turns out to have nothing hardcoded.
   */
  signature?: boolean;
  /**
   * Throw `ProbeNeeded` instead of doing a piece of work that touches the page, so that a
   * caller sharing the main thread can run it in a turn of its own and then start this
   * element again. Whatever was asked for is remembered, so the second attempt gets past it.
   */
  deferProbes?: boolean;
}

/** One probe pass an analysis cannot finish without. */
export class ProbeNeeded extends Error {
  constructor(readonly run: () => void) {
    super('This element needs a probe pass before it can be analysed.');
  }
}

/**
 * An analysis that cannot finish without knowing how the element renders in another variant.
 * Restyling the page tells as much about a thousand elements as about one, so a sweep
 * collects the `wants` of all of them and has them worked out together.
 */
export class RenderNeeded extends ProbeNeeded {
  constructor(
    resolver: TokenResolver,
    readonly wants: RenderWant[],
  ) {
    super(() => {
      for (const _ of resolver.render(wants)) continue;
    });
  }
}

/** Where a value is being judged. */
interface Scope {
  el: Element;
  index: TokenIndex;
  resolver: TokenResolver;
  collected: Collected;
  deferProbes: boolean;
  /** What would have to be rendered to finish, filled in only when putting probes off. */
  wants: RenderWant[];
  /** Tokens that cannot explain this value, because the same block set them. */
  own: ReadonlySet<string>;
  prop: string;
  spec: SpecifiedValue;
}

export function analyseElement(
  el: Element,
  collected: Collected,
  resolver: TokenResolver,
  options: AnalyseOptions,
): ElementReport {
  resolver.sync(collected);
  const computed = getComputedStyle(el);
  // Detached, or a child its shadow host does not slot. Every property reads back empty,
  // which looks exactly like every token being out of scope.
  if (!computed.display) {
    return {
      tag: describe(el),
      source: native(el, 'getAttribute').call(el, 'data-xray-src'),
      signature: '',
      findings: [],
      counts: { high: 0, medium: 0, low: 0, ok: 0 },
      warnings: ['This element is not rendered in the page, so it has no styles to check.'],
    };
  }
  // Only once something needs it: an element whose every value is a token, or that sets
  // nothing at all, has no question to ask of the index, and in a sweep that is most of them.
  let index: TokenIndex | null = options.signature === false ? null : resolver.index(el);
  const matched = matchedRules(el, collected);
  const flow = flowOf(computed);
  let certain: CollectedRule[] | null = null;
  const findings: Finding[] = [];
  const wants: RenderWant[] = [];

  for (const prop of ALL_PROPS) {
    const computedValue = computed.getPropertyValue(prop).trim();
    let spec = specifiedValue(el, prop, collected, matched, flow);
    if (spec && isRefuted(el, prop, spec, computed, computedValue)) {
      if (!spec.conditional && !spec.scoped) continue; // something won that we cannot see
      // We guessed that the rule applies and the browser says it does not, so answer from
      // the rules we did not have to guess about.
      certain ??= matched.filter((rule) => !rule.conditional && !rule.scopes);
      spec = specifiedValue(el, prop, collected, certain, flow);
      if (spec && isRefuted(el, prop, spec, computed, computedValue)) continue;
    }
    if (!spec) continue; // the author never set it; browser default, not our business

    const isColor = IS_COLOR_PROP.has(prop);

    let text = spec.value;
    if (text.includes('var(')) text = hardcodedIn(el, spec, computed, computedValue, collected) ?? text;
    if (text.includes('var(')) {
      // A var() inside a shorthand cannot be attributed to one longhand, so
      // report it against the shorthand and let identical rows collapse.
      findings.push(tokenizedFinding(el, spec.viaShorthand ?? prop, computedValue, spec, collected));
      continue;
    }

    if (SKIP_VALUES.has(text.toLowerCase())) continue;
    // The width of a border that is not drawn, which is 0 whatever was asked for.
    if (/^border-.*-width$/.test(prop) && /^(?:none|hidden)$/.test(computed.getPropertyValue(prop.replace(/width$/, 'style')))) continue;

    if (!index) {
      if (options.deferProbes && !resolver.hasIndex(el)) throw new ProbeNeeded(() => resolver.index(el));
      index = resolver.index(el);
    }
    const scope: Scope = { el, index, resolver, collected, deferProbes: options.deferProbes === true, wants, own: ownTokens(el, spec), prop, spec };
    const finding = isColor
      ? analyseColor(prop, computedValue, spec, text, scope, options)
      : analyseLength(prop, computedValue, spec, text, scope, options);
    if (finding) findings.push({ ...finding, message: roundColors(finding.message), ...usageOf(finding, index) });
  }

  if (wants.length) throw new RenderNeeded(resolver, wants);

  const grouped = groupSides(dedupe(findings));
  grouped.sort((a, b) => rank(b.severity) - rank(a.severity) || a.prop.localeCompare(b.prop));

  const counts: Record<Severity, number> = { high: 0, medium: 0, low: 0, ok: 0 };
  for (const f of grouped) counts[f.severity]++;

  const warnings: string[] = [];
  if (collected.skippedSheets.length) {
    // Token *values* still resolve (the browser does that for us), but selectors
    // and authored values from these sheets are invisible, so a value may look
    // untokenised when it is not.
    warnings.push(
      `${collected.skippedSheets.length} stylesheet${collected.skippedSheets.length > 1 ? 's' : ''} could not be read (cross-origin); rules in them are not considered.`,
    );
  }
  if (grouped.some((f) => f.specified?.conditional)) {
    warnings.push('Some values come from a rule whose condition xray cannot evaluate, such as a container query.');
  }

  warnings.push(...resolver.warningsFor(collected));

  return {
    tag: describe(el),
    source: native(el, 'getAttribute').call(el, 'data-xray-src'),
    signature: index?.signature ?? '',
    findings: grouped,
    counts,
    warnings,
  };
}

/** How to write the tokens a finding names that hold bare channels, as `hsl(var(--primary))`. */
function usageOf({ tokens, nearest }: Finding, index: TokenIndex): Pick<Finding, 'usage'> {
  const usage = [...tokens, ...(nearest ? [nearest.name] : [])].flatMap((token) => {
    const code = index.tokens.get(token)?.usage;
    return code ? [{ token, code }] : [];
  });
  return usage.length ? { usage } : {};
}

/** Properties whose computed length can differ from the winning declaration's own. */
const LAID_OUT = /^(?:width|height|top|right|bottom|left|border-.*-width|margin-.*)$/;

/** A value that is one `var()` and nothing else. */
const ONE_VAR = /^var\(\s*(--[^\s,)]+)\s*(?:,[^]*)?\)$/;

/**
 * Does what the browser computed rule out this declaration having won?
 *
 * Asked of every winner, because there is always something the model of the cascade does
 * not know about: a sheet it may not read, a rule whose condition it cannot evaluate.
 * The answer is only trustworthy in one direction. A mismatch says the declaration lost,
 * and a match says nothing.
 */
function isRefuted(el: Element, prop: string, spec: SpecifiedValue, computed: CSSStyleDeclaration, computedValue: string): boolean {
  let { value } = spec;
  if (value.includes('var(')) {
    if (spec.conditional || spec.scoped) {
      // Whether a token exists is only a finding if the declaration using it is in force.
      const { defaulted, dropped } = resolveRefs(el, value);
      if (defaulted.length + dropped.length > 0) return true;
    }
    // The token's own text, which costs a read where resolving it would cost a probe. It
    // settles every colour, and every length written in units that mean the same anywhere.
    const token = ONE_VAR.exec(value)?.[1];
    value = token ? computed.getPropertyValue(token).trim() : '';
  }
  if (!value || !disagrees(prop, value, computed, computedValue)) return false;
  // On its way from one value to another, or held somewhere by an animation, a property has
  // a value no declaration gave it.
  return !native(el, 'getAnimations').call(el).some((animation) => {
    if (animation instanceof CSSTransition) return animation.transitionProperty === prop;
    const frames = (animation.effect as KeyframeEffect | null)?.getKeyframes?.() ?? [];
    const name = prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    return frames.some((frame) => name in frame);
  });
}

function disagrees(prop: string, value: string, computed: CSSStyleDeclaration, computedValue: string): boolean {
  if (IS_COLOR_PROP.has(prop)) {
    const authored = parseColor(value);
    const actual = authored && parseColor(computedValue);
    return !!authored && !!actual && colorDistance(authored, actual) > 0.01;
  }
  if (LAID_OUT.test(prop) || !computedValue.endsWith('px')) return false;
  const [, number, unit] = /^([-+]?[\d.]+)(px|rem|em)$/.exec(value) ?? [];
  // An `em` in `font-size` is the parent's, which there is no need to go and find.
  if (!number || (unit === 'em' && prop === 'font-size')) return false;
  const scale = unit === 'px' ? 1 : parseFloat((unit === 'em' ? computed : getComputedStyle(document.documentElement)).fontSize);
  // Layout works in 64ths of a pixel, and what it hands back has been rounded to one.
  return Math.abs(parseFloat(number) * scale - parseFloat(computedValue)) > 0.02;
}

/** The tokens in `refs` that are not in scope at `el`. */
function missingTokens(el: Element, refs: string[]): string[] {
  const style = getComputedStyle(el);
  const empty = refs.filter((ref) => style.getPropertyValue(ref).trim() === '');
  if (!empty.length) return empty;
  // `--tw-ring-inset: ;` is in scope, and empty on purpose.
  const declared = new Set(tokenNamesInScope(el, []));
  return empty.filter((ref) => !declared.has(ref));
}

/** Drop rows that say exactly the same thing about the same property. */
function dedupe(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = `${f.prop}|${f.kind}|${f.specified?.value}|${f.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Per-side longhands, collapsed back to the name a human would use.
 *
 * Four identical border-radius findings is four times the noise for one bug.
 */
const SIDE_GROUPS: { label: string; props: string[] }[] = [
  { label: 'padding', props: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'] },
  { label: 'margin', props: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'] },
  { label: 'gap', props: ['row-gap', 'column-gap'] },
  {
    label: 'border-radius',
    props: [
      'border-top-left-radius',
      'border-top-right-radius',
      'border-bottom-right-radius',
      'border-bottom-left-radius',
    ],
  },
  {
    label: 'border-width',
    props: ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'],
  },
  {
    label: 'border-color',
    props: ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
  },
  { label: 'inset', props: ['top', 'right', 'bottom', 'left'] },
];

/** Short side name: `padding-top` in the padding group becomes `top`. */
function sideName(prop: string, group: { label: string }): string {
  const stripped = prop.replace(group.label.split('-')[0]!, '').replace(/-?(width|color|radius)$/, '');
  return stripped.replace(/^-|-$/g, '') || prop;
}

function groupSides(findings: Finding[]): Finding[] {
  const byProp = new Map(findings.map((f) => [f.prop, f]));
  const consumed = new Set<string>();
  const out: Finding[] = [];

  for (const group of SIDE_GROUPS) {
    const members = group.props.map((p) => byProp.get(p)).filter((f): f is Finding => !!f);
    if (members.length < 2) continue;

    // Sides that say the same thing merge; sides that disagree stay apart. A
    // button with `padding: 8px 16px` has two separate stories to tell.
    const partitions = new Map<string, Finding[]>();
    for (const m of members) {
      const key = `${m.kind}|${m.specified?.value}|${m.tokens.join(',')}|${m.message}`;
      const bucket = partitions.get(key);
      if (bucket) bucket.push(m);
      else partitions.set(key, [m]);
    }

    for (const bucket of partitions.values()) {
      if (bucket.length < 2) continue;
      for (const m of bucket) consumed.add(m.prop);
      const whole = bucket.length === group.props.length;
      out.push({
        ...bucket[0]!,
        prop: whole ? group.label : `${group.label} (${bucket.map((m) => sideName(m.prop, group)).join(', ')})`,
      });
    }
  }

  for (const f of findings) if (!consumed.has(f.prop)) out.push(f);
  return out;
}

const rank = (s: Severity) => (s === 'high' ? 3 : s === 'medium' ? 2 : s === 'low' ? 1 : 0);

function describe(el: Element): string {
  const id = native(el, 'id') && `#${native(el, 'id')}`;
  const cls = [...native(el, 'classList')]
    .filter((c) => !c.startsWith('xray-'))
    .slice(0, 3)
    .map((c) => `.${c}`)
    .join('');
  return `${native(el, 'tagName').toLowerCase()}${id}${cls}`;
}

/** Where the public CDNs that serve npm packages put the package's name. */
const PACKAGE_URL = [
  /^https?:\/\/cdn\.jsdelivr\.net\/npm\/((?:@[^/]+\/)?[^/@]+)/,
  /^https?:\/\/unpkg\.com\/((?:@[^/]+\/)?[^/@]+)/,
  /^https?:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/([^/]+)/,
];

/**
 * The package a stylesheet was installed from, where that is certain: Vite writes the path
 * of the file on each `<style>` it adds, and a `<link>` has a URL. Being on another origin
 * is not enough, because plenty of apps serve their own CSS from one.
 */
function packageOf(sheet: CSSStyleSheet | null): string | null {
  for (let at = sheet; at; at = at.parentStyleSheet) {
    const node = at.ownerNode;
    const path = at.href ?? (node instanceof Element ? node.getAttribute('data-vite-dev-id') : null);
    if (!path) continue;
    // The last one, because pnpm keeps packages in a `node_modules` inside another.
    const installed = /.*\/node_modules\/((?:@[^/]+\/)?[^/?]+)\//.exec(path)?.[1];
    if (installed) return installed;
    for (const pattern of PACKAGE_URL) {
      const name = pattern.exec(path)?.[1];
      if (name) return name;
    }
  }
  return null;
}

/**
 * The package that reads `missing` as a setting it leaves to the page, if that is what it is.
 *
 * Bootstrap has `font-size: var(--bs-nav-link-font-size)` and declares that nowhere: with
 * nothing set the size is inherited, as intended. It takes a stylesheet nobody here wrote,
 * a property no rule declares, and others of the same family that are declared. Without the
 * last it is as likely that the package's theme was never loaded, which is worth failing over.
 */
function optionalIn(spec: SpecifiedValue, missing: string[], { declarationsByToken }: Collected): string | null {
  const from = packageOf(sheetOf(spec));
  if (!from) return null;
  const optional = missing.every((name) => {
    if (declarationsByToken.has(name)) return false; // declared, and out of scope here
    const family = /^--[^-]+-/.exec(name)?.[0];
    if (!family) return false;
    for (const [token, rules] of declarationsByToken) {
      if (token.startsWith(family) && rules.some((rule) => packageOf(rule.style.parentRule?.parentStyleSheet ?? null))) return true;
    }
    return false;
  });
  return optional ? from : null;
}

function tokenizedFinding(
  el: Element,
  prop: string,
  computedValue: string,
  spec: SpecifiedValue,
  collected: Collected,
): Finding {
  // Ask the element, not our parsed rules. A token declared in a stylesheet we
  // are not allowed to read still resolves here, and reporting it as missing
  // would be a confident lie. This also narrows the claim from "not declared
  // anywhere" to "not in scope at this element", which is what actually matters.
  const { used, defaulted, dropped } = resolveRefs(el, spec.value);
  const hasFallback = dropped.length === 0;
  const missing = [...new Set(hasFallback ? defaulted : dropped)];

  if (missing.length) {
    const optional = hasFallback ? null : optionalIn(spec, missing, collected);
    return {
      prop,
      computed: computedValue,
      specified: spec,
      kind: 'unresolved',
      severity: hasFallback ? 'medium' : optional ? 'low' : 'high',
      tokens: tokenRefs(spec.value),
      nearest: null,
      variants: null,
      message: hasFallback
        ? `${missing.join(', ')} is not in scope here, so the fallback is what renders.`
        : optional
        ? `No rule on this page sets ${missing.join(', ')}, so this declaration from ${optional} does nothing. It looks like a setting ${optional} leaves to you: set it if you want to change this property.`
        : `${missing.join(', ')} is not in scope here: the declaration is dropped and the property falls back to its inherited or initial value.`,
    };
  }
  return {
    prop,
    computed: computedValue,
    specified: spec,
    kind: 'tokenized',
    severity: 'ok',
    tokens: [...new Set(used)],
    nearest: null,
    variants: null,
    message: spec.viaShorthand ? `set via the \`${spec.viaShorthand}\` shorthand` : '',
  };
}

/** Tokens holding exactly this length, best fit for `prop` first. */
function lengthMatches(prop: string, px: number, index: TokenIndex, own: ReadonlySet<string> = NONE): Ranked[] {
  return rankScored(prop, without(index.byLength.get(Math.round(px * 1000) / 1000) ?? [], own));
}

const NONE: ReadonlySet<string> = new Set();
const without = (names: string[], own: ReadonlySet<string>) => (own.size ? names.filter((n) => !own.has(n)) : names);

/** Closer than this in OKLab is the same colour, allowing for how it was written. */
const SAME_COLOR = 0.001;

/** Enough for the hardcoded values of a large app, small enough not to be felt. */
const MAX_LITERALS = 600;

/** Every distinct hardcoded value in a set of stylesheets. */
const literalsIn = new WeakMap<CollectedRule[], Literal[]>();

function literals(collected: Collected) {
  const known = literalsIn.get(collected.rules);
  if (known) return known;
  const seen = new Set<string>();
  const out: Literal[] = [];
  for (const rule of collected.rules) {
    for (const { prop: written, value } of rule.declarations) {
      if (out.length >= MAX_LITERALS) break;
      if (written.startsWith('--')) continue;
      if (seen.has(value)) continue;
      const prop = usuallyPhysical(written);
      if (IS_COLOR_PROP.has(prop)) {
        const lab = parseColor(value);
        if (lab && lab.alpha > 0) out.push({ lab });
        seen.add(value);
      } else if (IS_LENGTH_PROP.has(prop) && /^[\d.]+px$/.test(value)) {
        out.push({ px: parseFloat(value) });
        seen.add(value);
      }
    }
  }
  literalsIn.set(collected.rules, out);
  return out;
}

/**
 * The tokens that this app's hardcoded values may turn out to name, in some variant of `axis`.
 *
 * Purely a hint to the resolver about what to probe together. Worked out from the stylesheets,
 * so on most pages it is every token that will be asked about, but nothing depends on that.
 */
function likelyTokens({ el, resolver, collected }: Scope, axis: Axis): string[] {
  return resolver.couldBe(el, axis, literals(collected));
}

/** The tokens of a context that have another made to go on them. */
const pairsIn = new WeakMap<TokenIndex, Set<string>>();

function pairs(index: TokenIndex): Set<string> {
  let known = pairsIn.get(index);
  if (!known) pairsIn.set(index, (known = pairedSurfaces(index.tokens.keys())));
  return known;
}

/**
 * Tokens holding exactly this colour, best fit for `prop` first, and the closest of any when
 * there are none. Of several equally close, the closest is the one `rankScored` puts first:
 * the best name for the property, then the shortest, then the first in the alphabet. The
 * index lists tokens in the browser's order, which is not the same from one run to the next.
 */
function colorMatches(
  prop: string,
  lab: Lab,
  index: TokenIndex,
  own: ReadonlySet<string> = NONE,
): Explanation & { nearest: { name: string; value: string; delta: number; meant: boolean } | null } {
  let closest = Infinity;
  let tied: string[] = [];
  const matches: string[] = [];
  for (const candidate of index.colors) {
    if (own.has(candidate.name)) continue;
    const delta = colorDistance(lab, candidate.lab);
    if (delta < SAME_COLOR) matches.push(candidate.name);
    if (delta < closest) {
      closest = delta;
      tied = [candidate.name];
    } else if (delta === closest) tied.push(candidate.name);
  }
  if (matches.length || !tied.length) return { ...explainColor(prop, matches, lab, pairs(index)), nearest: null };
  const near = rankScored(prop, tied);
  const { name } = near[0]!;
  return {
    ranked: [],
    basis: 'none',
    meant: [],
    nearest: { name, value: index.tokens.get(name)?.value ?? '', delta: closest, meant: isWorthNearMiss(prop, near) },
  };
}

/**
 * Does the token this finding names move along any axis, here?
 *
 * Several `tokens` are given only when there is no saying which was meant, and then a variant
 * counts as wrong where it would be whichever it was: every one of them has changed there.
 * What is shown is still the first of them, whose value is wrong in each of those too.
 *
 * Three things about this are deliberate, and both were wrong before.
 *
 * **Only the named token.** This used to try every exact match and report the first
 * that moved, which let the name and the evidence come from different tokens: `padding:
 * 20px` inside `.override { --salt-spacing-100: 20px }` was reported as locked to
 * medium and "wrong at high, low, mobile, touch" — the name from the overridden token,
 * stable at every density in that scope, and the variant table from `--salt-spacing-250`,
 * which merely also holds 20px at medium. The element renders correctly everywhere. A
 * message whose two halves describe different tokens cannot be right about either.
 *
 * **Every axis, measured, rather than the axis index.** `axesFor` answers from
 * stylesheet disagreement, which misses a token that varies only through an
 * indirection: Salt declares `--salt-spacing-100` once, as a multiple of a density
 * unit, so no two density selectors disagree about it and the index says no axis moves
 * it — while its resolved value is 4px at high and 8px at medium. Probing the value
 * under each variant is the thing that is actually being claimed, so it is the thing to
 * measure.
 *
 * **Only where nothing on the page looks after the value.** `bg-white dark:bg-zinc-900` is
 * not a value somebody forgot about in dark. It may not be the token there, and `handled`
 * says so, but the author chose it, and xray has no way to know that they chose wrong.
 */
function variantBreakdown(
  scope: Scope,
  tokens: string[],
  literal: string,
  /** The variant the tokens hold the value in, on the only axis to look at, if that is not this one. */
  from?: { axis: Axis; raw: string },
): { variants: VariantBreakdown | null; handled: string; themed: Themed | null } {
  const { el, resolver, collected, deferProbes, wants, prop, spec } = scope;
  const handled: string[] = [];
  let themed: Themed | null = null;
  let lock: VariantBreakdown | null = null;
  if (tokens.length) {
    for (const axis of from ? [from.axis] : resolver.axes) {
      const all = tokens.map((token) => {
        const probe = () => resolver.acrossAxis(el, token, axis, () => [...likelyTokens(scope, axis), ...tokens]);
        if (deferProbes && !resolver.hasProbed(el, [token], axis)) throw new ProbeNeeded(probe);
        return probe();
      });
      if (all.some((resolved) => new Set(resolved.values()).size < 2)) continue;
      const resolved = all[0]!;

      // Another rule may be looking after the other variants. Only then is it worth finding
      // out what the element comes to there, which costs a restyle of the page for each.
      let rendered: ReturnType<TokenResolver['renderedAcross']> | null = null;
      if (isSchemeAxis(axis) ? mayFollowScheme(el, prop, spec, collected) : mayFollowAxis(el, prop, collected, axis.variants)) {
        if (deferProbes && !resolver.hasRendered(el, axis, prop)) {
          const want = wants.find((w) => w.axis === axis && w.el === el);
          if (want) want.props.push(prop);
          else wants.push({ el, axis, props: [prop] });
          continue;
        }
        // Without a sweep to share the cost with, ask once for everything that might be asked.
        rendered = resolver.renderedAcross(el, axis, deferProbes ? [prop] : ALL_PROPS);
      }

      const active = activeVariant(el, axis);
      const here = rendered?.get(active?.raw ?? '')?.get(prop) ?? null;
      // A value the page only gives the element here was never the token's over there.
      if (from && rendered && (here === null || !sameValue(rendered.get(from.raw)?.get(prop) ?? undefined, here))) continue;
      /** Whether the page leaves the value as it is in `raw`, where the tokens come to `values`. */
      const isLeft = (label: string, raw: string, values: string[]): boolean => {
        if (!rendered || raw === active?.raw) return true;
        const there = rendered.get(raw)?.get(prop) ?? null;
        if (there === null || here === null) return false; // No telling, so no claim.
        if (values.some((value) => sameValue(there, value))) return false;
        if (sameValue(there, here)) return true;
        handled.push(` In ${label} the page's own rules make it ${there}, not the token.`);
        return false;
      };
      const values = axis.variants.map((variant) => {
        const value = resolved.get(variant.raw) ?? '';
        const each = all.map((values) => values.get(variant.raw) ?? '');
        return {
          label: variant.label,
          raw: variant.raw,
          value,
          // A token the theme never declares for this variant is not evidence of
          // breakage — say "not set" rather than counting it as a wrong value.
          unset: value === '',
          wrong: each.every((v) => v !== '' && !sameValue(literal, v)) && isLeft(variant.label, variant.raw, each),
          active: variant.raw === active?.raw,
        };
      });
      const wrongIn = values.filter((v) => v.wrong).map((v) => v.label);
      if (!wrongIn.length) continue;
      const variants = { axis: axis.name, values, active: active?.label ?? null, wrongIn };
      // `elsewhere` judges those from the base variant, to say the same in both.
      const base = !from && IS_COLOR_PROP.has(prop) ? baseOf(axis) : undefined;
      if (from || !base) return { variants, handled: '', themed: null };
      // Base here, but this may be the dark half of a page that has a contrast setting too.
      if (base.raw === active?.raw) {
        lock ??= variants;
        continue;
      }
      if (values.some((v) => v.raw === base.raw && !sameValue(literal, v.value))) themed ??= { tokens, axis, variants };
    }
  }
  if (lock && !themed) return { variants: lock, handled: '', themed: null };
  return { variants: null, handled: handled.join(''), themed };
}

/**
 * A colour that is a token in some variant of `axis`, and not in the base one.
 *
 * A code block that is dark in every theme is written in the colours of the dark theme, and
 * so is a footer. That such a colour differs from the token at base is what its author wanted
 * as often as not, so it is mentioned and not called wrong.
 */
interface Themed {
  /** The best name for it first. */
  tokens: string[];
  axis: Axis;
  variants: VariantBreakdown;
}

/** A colour that would be reported as locked if the page were in another variant. */
interface Elsewhere {
  /** The best name for it first. */
  tokens: string[];
  /** Labels of the variants where it is that token. */
  at: string[];
  /** What the token is here, or null where it is no different. */
  here: string | null;
  variants: VariantBreakdown;
  /** Whether that is worth mentioning and no more. */
  isUnsure: boolean;
}

/** By theme context, then axis and value: which tokens hold the value in each variant. */
const heldIn = new WeakMap<TokenIndex, Map<string, Map<Variant, string[]>>>();

function holders(scope: Scope, axis: Axis, value: Literal): Map<Variant, string[]> {
  const { el, resolver, deferProbes } = scope;
  const index = resolver.index(el);
  let known = heldIn.get(index);
  if (!known) heldIn.set(index, (known = new Map()));
  const key = `${axis.name} ${'px' in value ? value.px : `${value.lab.L} ${value.lab.a} ${value.lab.b} ${value.lab.alpha}`}`;
  let out = known.get(key);
  if (out) return out;

  const isIt = (text: string) => {
    if ('px' in value) return text.endsWith('px') && Math.abs(parseFloat(text) - value.px) < 0.001;
    const lab = parseColor(text);
    return !!lab && colorDistance(lab, value.lab) < SAME_COLOR;
  };
  out = new Map(axis.variants.map((variant) => [variant, []]));
  const names = resolver.couldBe(el, axis, [value]);
  const probe = () => resolver.allAcrossAxis(el, names, axis, () => likelyTokens(scope, axis));
  if (deferProbes && !resolver.hasProbed(el, names, axis)) throw new ProbeNeeded(probe);
  const across = probe();
  for (const name of names) {
    for (const [variant, there] of out) if (isIt(across.get(name)!.get(variant.raw) ?? '')) there.push(name);
  }
  known.set(key, out);
  return out;
}

/** For each variant `el` is not in, the tokens that hold `value` there, and those that only do here. */
function* otherVariants(scope: Scope, value: Literal) {
  for (const axis of scope.resolver.axes) {
    const active = activeVariant(scope.el, axis);
    if (!active) continue;
    const held = holders(scope, axis, value);
    for (const variant of axis.variants) {
      const there = without(held.get(variant)!, scope.own);
      if (variant.raw === active.raw || !there.length) continue;
      const here = held.get(axis.variants.find(({ raw }) => raw === active.raw) ?? variant)!;
      yield { axis, active, variant, there, onlyHere: without(here, scope.own).filter((name) => !there.includes(name)) };
    }
  }
}

/**
 * `variantBreakdown`, for a colour that is not known to be wrong anywhere judging by the
 * tokens it equals here: what would be said about it in another variant?
 *
 * `background: #f5f5f5` that is `--muted` in light is as wrong in dark when dark is what the
 * page is showing. Which of them that is says nothing about the declaration, so it is held
 * to the same names and the same rules of the page from either side.
 *
 * On an axis with a base variant, what the colour is there decides. Equal to a token at base,
 * it is `other`, whichever variant is showing. Equal to one only in some other variant, it is
 * `themed`, which says so and calls nothing wrong.
 *
 * A token that holds the colour in both, as Tailwind's `--color-white` does, is weighed the
 * same in both. One that only holds it here is a second explanation: `#fff` that is
 * `--background` in light and `--foreground` in dark is a colour of either theme, and it
 * takes more than the names to tell which of them it was written for.
 */
function elsewhere(scope: Scope, literal: string, lab: Lab): { other: Elsewhere | null; themed: Themed | null; unnamed: Unnamed | null } {
  const { index, own, prop } = scope;
  let equal: string[] | null = null;
  let other: Elsewhere | null = null;
  let themed: Themed | null = null;
  let unnamed: Unnamed | null = null;
  for (const { axis, active, variant, there, onlyHere } of otherVariants(scope, { lab })) {
    equal ??= index.colors.filter((c) => !own.has(c.name) && colorDistance(lab, c.lab) < SAME_COLOR).map((c) => c.name);
    const names = new Set([...equal.filter((name) => !onlyHere.includes(name)), ...there]);
    const { ranked, basis, meant } = explainColor(prop, [...names], lab, pairs(index));
    const base = baseOf(axis);
    if (basis !== 'named' && base) unnamed ??= { name: (meant[0] ?? ranked[0]?.name)!, at: variant.label, basis };
    if (!meant.length) continue;
    const { variants } = variantBreakdown(scope, meant, literal, { axis, raw: variant.raw });
    if (!variants) continue;
    const tokens = [...new Set([...meant, ...ranked.map((r) => r.name)])];
    const here = variants.values.find((v) => v.active);
    const at = variants.values.filter((v) => sameValue(literal, v.value)).map((v) => v.label);
    // What a colour is in the base variant decides, wherever it is seen from.
    if (base && variant.raw === base.raw) {
      const isUnsure = isOffBase(scope, axis, meant);
      return { other: { tokens, at, here: here?.wrong ? here.value : null, variants, isUnsure }, themed: null, unnamed: null };
    }
    if (base) {
      if (base.raw === active.raw ? here?.wrong : variants.values.some((v) => v.raw === base.raw && v.wrong)) themed ??= { tokens, axis, variants };
    } else if (here?.wrong) {
      other ??= { tokens, at, here: here.value, variants, isUnsure: !isOutOfPlace(scope, lab, variant, onlyHere.length > 0) };
    }
  }
  return { other, themed, unnamed };
}

/**
 * Whether some other axis that moves one of `tokens` is out of its base variant.
 *
 * With the page in dark and a contrast setting on, what a token comes to with contrast off is
 * what it is in dark. That is not known to be what it is where neither asks for anything.
 */
function isOffBase({ el, resolver }: Scope, axis: Axis, tokens: string[]): boolean {
  return resolver.axes.some((other) => {
    const base = baseOf(other);
    return other !== axis && base && tokens.some((token) => other.tokens.has(token)) && activeVariant(el, other)?.raw !== base.raw;
  });
}

/**
 * What to add about a length that is no token here and is one in another variant.
 *
 * A remark, where the same thing about a colour is a finding. A scale of lengths has the
 * same few round numbers in it at every density, under other names: `font-size: 20px` on a
 * page heading is `--text-h3-fontSize` in the one density nobody on that page uses. So a
 * length that is a token somewhere else is no evidence that anybody meant that token.
 */
function lengthElsewhere(scope: Scope, px: number): string {
  const { el, resolver, prop } = scope;
  for (const { axis, active, there } of otherVariants(scope, { px })) {
    const ranked = rankScored(prop, there);
    if (!isPlausible(ranked)) continue;
    const { name } = ranked[0]!;
    const values = resolver.acrossAxis(el, name, axis);
    const at = axis.variants.filter((v) => sameValue(fmtPx(px), values.get(v.raw))).map((v) => v.label);
    return alsoSays(name, at, values.get(active.raw) ?? '', active.label);
  }
  return '';
}

/** A colour that equals a token in another variant, none of them with a name that says it was meant. */
interface Unnamed {
  name: string;
  at: string;
  basis: Explanation['basis'];
}

/** Whether a token that is close to `lab` here is not at base, on some axis that moves it. */
function isNearElsewhereOnly(scope: Scope, token: string, lab: Lab, tolerance: number): boolean {
  const { el, resolver, deferProbes } = scope;
  return resolver.axes.some((axis) => {
    const base = baseOf(axis);
    if (!base || activeVariant(el, axis)?.raw === base.raw) return false;
    const probe = () => resolver.acrossAxis(el, token, axis, () => likelyTokens(scope, axis));
    if (deferProbes && !resolver.hasProbed(el, [token], axis)) throw new ProbeNeeded(probe);
    const there = parseColor(probe().get(base.raw) ?? '');
    return !!there && colorDistance(there, lab) > tolerance;
  });
}

/** One declaration, as it was written and as it came out. */
interface Written {
  prop: string;
  spec: SpecifiedValue;
  value: string;
  /** What it says once variables of its own are filled in. Holds a `var()` only if a token decides it. */
  text: string;
}

/** What decides `prop` on `el` itself, or null if that cannot be seen. */
function writtenOn(el: Element, prop: string, collected: Collected): Written | null {
  const computed = getComputedStyle(el);
  const spec = specifiedValue(el, prop, collected);
  const value = computed.getPropertyValue(prop);
  if (!spec || isRefuted(el, prop, spec, computed, value)) return null;
  return { prop, spec, value, text: spec.value.includes('var(') ? (hardcodedIn(el, spec, computed, value, collected) ?? spec.value) : spec.value };
}

/**
 * What is behind a colour, where that says something about whether it can be locked: `fixed`
 * for a background that was hardcoded along with it and is not locked itself, and `picture`
 * for white on a picture. Null where the colour is to be judged by itself.
 *
 * A colour and the solid background under it are one pair, the same in every theme, and
 * nothing about the theme can part them: the white label of a green button is not wrong for
 * being `--background` as well. That takes a background nothing shows through. Behind a tint
 * or a gradient that fades out is whatever is further out, so that is looked for instead, as
 * it is behind an element with `opacity` or a blend mode. A picture may have holes in it too.
 * One over a solid colour of its own has that behind it, and is fixed with it.
 *
 * Asked only where the axis has a base variant, as `elsewhere` asks what a colour is there.
 */
function surfaceUnder(scope: Scope, lab: Lab, axisName: string, options: AnalyseOptions): 'fixed' | 'picture' | null {
  const { el, prop, collected, resolver, deferProbes, wants } = scope;
  const axis = resolver.axes.find(({ name }) => name === axisName);
  if (prop === 'background-color' || !axis || !baseOf(axis)) return null;

  let solid: { node: Element; written: Written; isHidden: boolean } | null = null;
  let alone: 'picture' | null = null;
  for (let node: Element | null = el; node; node = parentOf(node)) {
    const { backgroundImage: image, backgroundColor, backgroundClip, backgroundSize, backgroundRepeat, opacity, mixBlendMode } = getComputedStyle(node);
    const alpha = parseColor(backgroundColor)?.alpha ?? 0;
    if (!solid && backgroundClip !== 'text' && (image !== 'none' || alpha > 0)) {
      for (const layer of ['background-image', 'background-color']) {
        if (layer === 'background-image' ? image === 'none' : alpha === 0) continue;
        const written = writtenOn(node, layer, collected);
        if (!written || written.text.includes('var(') || SCHEME_DEPENDENT.test(written.text) || /currentcolor/i.test(written.text)) return alone;
        if (mayFollow(node, written, axis, collected)) {
          if (deferProbes && !resolver.hasRendered(node, axis, layer)) {
            wants.push({ el: node, axis, props: [layer] });
            return 'fixed'; // To be asked again.
          }
          const values = [...resolver.renderedAcross(node, axis, [layer]).values()].map((of) => of.get(layer));
          if (values.some((value) => value && !sameValue(value, values[0] ?? undefined))) return alone;
        }
        const isHidden = image.includes('gradient(') && !SEE_THROUGH.test(image) && backgroundSize === 'auto';
        if (layer === 'background-color' ? alpha === 1 : isHidden) solid = { node, written, isHidden };
        if (isHidden) break;
        // An icon is not what the text is on, and a picture over a solid colour is told by that.
        const isIcon = backgroundSize === 'auto' && backgroundRepeat === 'no-repeat';
        if (image.includes('url(') && alpha < 1 && !isIcon && isCommonplace(lab) && lab.L > 0.5) alone = 'picture';
      }
    }
    // Everything up to here is mixed with what is behind it. One on its way in has not settled.
    if ((opacity !== '1' || mixBlendMode !== 'normal') && !isAnimating(node)) solid = null;
  }
  if (!solid) return alone;

  const { node, written, isHidden } = solid;
  if (isHidden) return 'fixed';
  if (deferProbes && !resolver.hasIndex(node)) throw new ProbeNeeded(() => resolver.index(node));
  const on: Scope = { ...scope, el: node, index: resolver.index(node), own: ownTokens(node, written.spec), prop: written.prop, spec: written.spec };
  return analyseColor(written.prop, written.value, written.spec, written.text, on, options)?.kind === 'variant-locked' ? alone : 'fixed';
}

const UNDER = {
  fixed: 'The background behind it is hardcoded too, so the two stay together in every theme.',
  picture: 'It is on a picture, so there is no telling whether that is wrong in any theme.',
};

/** A computed image with anything in it that is not opaque, or that may not be. */
const SEE_THROUGH = /url\(|image\(|image-set\(|element\(|rgba\(|transparent|\//i;

/** Whether some rule of the page's own may give `el` another value for a property in another variant. */
function mayFollow(el: Element, { prop, spec }: { prop: string; spec: SpecifiedValue | null }, axis: Axis, collected: Collected): boolean {
  return isSchemeAxis(axis) ? mayFollowScheme(el, prop, spec, collected) : mayFollowAxis(el, prop, collected, axis.variants);
}

/** Where text cannot be read for a colour being hardcoded: in which variants, and against what. */
interface Unreadable {
  token: string;
  /** What that token is in the first of them. */
  value: string;
  labels: string[];
}

/**
 * The variants in which text cannot be read, because the colour in `scope` is hardcoded and
 * the one it is seen with is a token.
 *
 * Worked out from what that token is in each, so that it does not matter which one the page
 * is in. Only where both are sure to be what they are now in all of them: anything that the
 * page's own rules may change with the theme, or may not show there, is left alone.
 */
function unreadableIn(scope: Scope, lab: Lab, axis: Axis): Unreadable | null {
  const { el, prop, resolver, collected, deferProbes } = scope;
  const isBackground = prop === 'background-color';
  if (lab.alpha !== 1 || !(isBackground || /^(?:color|-webkit-text-fill-color)$/.test(prop)) || mayFollow(el, scope, axis, collected)) return null;
  for (const { text, behind } of textsIn(el)) {
    if (isBackground ? behind.node !== el : colorDistance(text.lab, lab) >= SAME_COLOR) continue;
    const written = isBackground ? null : writtenOn(behind.node, 'background-color', collected);
    const partner = isBackground ? colourOf(text.node, collected) : written && { node: behind.node, written };
    if (!partner) continue;
    // Text further in that is this colour by another declaration is not this one's doing.
    if (!isBackground && colourOf(text.node, collected)?.node !== el) continue;
    const { node, written: by } = partner;
    if (!by.text.includes('var(') || mayFollow(node, by, axis, collected)) continue;
    const { used, defaulted, dropped } = resolveRefs(node, by.text);
    const token = used[0];
    if (!token || used.length > 1 || defaulted.length || dropped.length) continue;
    const probe = () => resolver.acrossAxis(node, token, axis, () => likelyTokens(scope, axis));
    if (deferProbes && !resolver.hasProbed(node, [token], axis)) throw new ProbeNeeded(probe);
    const values = probe();
    // The token and nothing else, such as half of it.
    if (!sameValue(by.value, values.get(activeVariant(node, axis)?.raw ?? ''))) continue;
    const labels: string[] = [];
    let value = '';
    for (const variant of axis.variants) {
      const there = parseColor(values.get(variant.raw) ?? '');
      if (there?.alpha !== 1 || contrast(there, lab) >= LEGIBLE) continue;
      labels.push(variant.label);
      value ||= values.get(variant.raw)!;
    }
    // One that cannot be read in any is not the theme's doing.
    if (labels.length && labels.length < axis.variants.length && isShownThroughout(text.node, axis, collected)) return { token, value, labels };
  }
  return null;
}

/** The declaration an element's text colour comes from, its own or inherited. */
function colourOf(el: Element, collected: Collected): { node: Element; written: Written } | null {
  for (let node: Element | null = el; node; node = parentOf(node)) {
    const spec = specifiedValue(node, 'color', collected);
    if (!spec || /^(?:inherit|unset|currentcolor)$/i.test(spec.value)) continue;
    const computed = getComputedStyle(node);
    const value = computed.color;
    if (isRefuted(node, 'color', spec, computed, value)) return null;
    // Something in between that cannot be seen has had a say.
    if (!sameValue(getComputedStyle(el).webkitTextFillColor || getComputedStyle(el).color, value)) return null;
    return { node, written: { prop: 'color', spec, value, text: spec.value.includes('var(') ? (hardcodedIn(node, spec, computed, value, collected) ?? spec.value) : spec.value } };
  }
  return null;
}

/** Whether no rule of the page's own may hide `el` in some variant. */
function isShownThroughout(el: Element, axis: Axis, collected: Collected): boolean {
  for (let node: Element | null = el; node; node = parentOf(node)) {
    for (const prop of ['display', 'visibility', 'opacity']) {
      const spec = specifiedValue(node, prop, collected);
      if (mayFollow(node, { prop, spec }, axis, collected)) return false;
    }
  }
  return true;
}

/** Properties for what is drawn on a surface, and has to be seen against it. */
const IS_CONTENT = /^(?:color|-webkit-text-fill-color|fill|stroke|caret-color|text-decoration-color)$/;

/**
 * Whether what is on the page bears out that a colour belongs to the theme of `variant`, where
 * its being the same as a token does not settle it.
 *
 * It does not for white text, or black. The label of a blue button is white in every theme,
 * and that `--foreground` is white in dark does not make it wrong in light. Nor does it for a
 * colour with a second explanation: a black button in light is not a piece of the dark theme.
 * What does is text that cannot be seen against what is behind it. For white and black text,
 * so does being on a surface that is hardcoded to the same theme.
 */
function isOutOfPlace(scope: Scope, lab: Lab, variant: Variant, isContested: boolean): boolean {
  const { el, index, collected, prop } = scope;
  const isContent = IS_CONTENT.test(prop);
  if (!isContested && !(isContent && isCommonplace(lab))) return true;
  if (/^(?:color|-webkit-text-fill-color|background-color)$/.test(prop) && hasIllegibleText(el, prop, lab)) return true;
  if (isContested) return false;
  const behind = backdropOf(el);
  const spec = behind && specifiedValue(behind.node, 'background-color', collected);
  if (!spec || spec.value.includes('var(')) return false;
  for (const other of otherVariants({ ...scope, el: behind.node, own: NONE }, { lab: behind.lab })) {
    if (other.variant === variant) return explainColor('background-color', other.there, behind.lab, pairs(index)).meant.length > 0;
  }
  return false;
}

/** What is painted behind `el`, or null when there is no telling. */
function backdropOf(el: Element): { node: Element; lab: Lab } | null {
  for (let node: Element | null = el; node; node = parentOf(node)) {
    const { backgroundImage, backgroundColor, position } = getComputedStyle(node);
    if (backgroundImage !== 'none' || isAnimating(node)) return null;
    const lab = parseColor(backgroundColor);
    if (lab && lab.alpha > 0) return lab.alpha === 1 ? { node, lab } : null;
    // Over whatever happens to be there, which need not be what it is inside.
    if (/^(?:absolute|fixed|sticky)$/.test(position)) return null;
  }
  return { node: document.documentElement, lab: canvas() };
}

/** Whether some text that `el` gives its colour, or that is right on its background, cannot be read. */
function hasIllegibleText(el: Element, prop: string, lab: Lab): boolean {
  for (const { text, behind } of textsIn(el)) {
    if (!(prop === 'background-color' ? behind.node === el : colorDistance(text.lab, lab) < SAME_COLOR)) continue;
    if (contrast(text.lab, behind.lab) < LEGIBLE) return true;
  }
  return false;
}

/** The first of the text in `el` that shows, and what is behind each. */
function* textsIn(el: Element): Generator<{ text: { node: Element; lab: Lab }; behind: { node: Element; lab: Lab } }> {
  let looked = 0;
  for (const node of showingText(el)) {
    if (looked++ >= MAX_TEXTS) return;
    const isVisible = native(node, 'checkVisibility') as Element['checkVisibility'] | undefined;
    if (isVisible?.call(node) === false || isAnimating(node)) continue;
    const { color, webkitTextFillColor } = getComputedStyle(node);
    const lab = parseColor(webkitTextFillColor || color);
    const behind = lab?.alpha === 1 ? backdropOf(node) : null;
    if (behind) yield { text: { node, lab: lab! }, behind };
  }
}

/**
 * Each element in `el` that has text directly in it, `el` included. What a form control shows
 * is in no text node of the page: it is what is in the field, or the choice that was made.
 */
function* showingText(el: Element): Generator<Element> {
  if (el instanceof HTMLSelectElement) {
    if (el.selectedOptions[0]?.text.trim()) yield el;
    return;
  }
  if (el instanceof HTMLInputElement) {
    if (el.value.trim() && !/^(?:hidden|checkbox|radio|range|color|image|file)$/.test(el.type)) yield el;
    return;
  }
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { nodeValue, parentElement } = walker.currentNode;
    if (parentElement && nodeValue?.trim()) yield parentElement;
  }
}

/** On its way to other colours, perhaps, as everything is just after a change of theme. */
const isAnimating = (el: Element) => native(el, 'getAnimations').call(el).length > 0;

/** How much text to look at. Its first words are as good as the rest. */
const MAX_TEXTS = 20;

/** Less contrast than this and nobody can have meant it. White on amber, which people do mean, has 2.1. */
const LEGIBLE = 2;

/** Near enough to the ratio WCAG defines, from the lightness OKLab gives, for a colour with little chroma. */
function contrast(a: Lab, b: Lab): number {
  const [light, dark] = [Math.max(a.L, b.L), Math.min(a.L, b.L)];
  return (light ** 3 + 0.05) / (dark ** 3 + 0.05);
}

/** What the browser paints behind a page that has no background of its own. */
function canvas(): Lab {
  const { colorScheme } = getComputedStyle(document.documentElement);
  const isDark = colorScheme.includes('dark') && (!colorScheme.includes('light') || currentScheme() === 'dark');
  return { L: isDark ? 0.18 : 1, a: 0, b: 0, alpha: 1 };
}

/** What to say about a colour that is a token in another variant, where that makes it wrong here. */
function saysWrongHere(text: string, { tokens, at, here, variants }: Elsewhere): string {
  if (here === null) return saysLocked(text, tokens[0]!, variants);
  return `${text} is ${tokens[0]} at ${listed(at)}. This is ${variants.active}, where ${tokens[0]} is ${here}: the hardcoded value is wrong here.`;
}

/** What to say about a colour that is a token in some other variant than the base one. */
function saysThemed(text: string, { tokens, axis, variants }: Themed): string {
  const at = variants.values.filter((v) => sameValue(text, v.value)).map((v) => v.label);
  return `${text} is ${tokens[0]} at ${listed(at)}, not at ${baseOf(axis)?.label}.`;
}

/** What to say about a colour that is a token here, and is wrong in some other variant. */
function saysLocked(text: string, token: string, { active, axis, wrongIn }: VariantBreakdown): string {
  return `${text} is ${token} at ${active ?? 'the current variant'} only. That token changes with ${axis}: hardcoding it breaks ${wrongIn.join(', ')}.`;
}

/** The same, where it is only worth knowing. */
function alsoSays(token: string, at: string[], here: string | null, active: string | null): string {
  return !here ? '' : ` It is ${token} at ${listed(at)}. This is ${active}, where ${token} is ${here}.`;
}

const listed = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

/**
 * Which of `tokens` come to something else in another variant, and on which axis.
 *
 * Asked once `variantBreakdown` has found nothing sure to say, so that all it costs is
 * reading what that worked out.
 */
function moving(scope: Scope, tokens: string[], literal: string): Map<string, string> {
  const { el, resolver, deferProbes } = scope;
  const out = new Map<string, string>();
  for (const axis of resolver.axes) {
    for (const token of tokens) {
      if (out.has(token)) continue;
      const probe = () => resolver.acrossAxis(el, token, axis, () => [...likelyTokens(scope, axis), ...tokens]);
      if (deferProbes && !resolver.hasProbed(el, [token], axis)) throw new ProbeNeeded(probe);
      if ([...probe().values()].some((value) => value !== '' && !sameValue(literal, value))) out.set(token, axis.name);
    }
  }
  return out;
}

/** Whether a computed value is the one a token resolves to, however each is written. */
function sameValue(computed: string | undefined, token: string | undefined): boolean {
  if (computed === undefined || token === undefined) return false;
  if (computed === token) return true;
  const [a, b] = [parseColor(computed), parseColor(token)];
  if (a && b) return colorDistance(a, b) < SAME_COLOR;
  return computed.endsWith('px') && token.endsWith('px') && Math.abs(parseFloat(computed) - parseFloat(token)) < 0.01;
}

function analyseLength(
  prop: string,
  computedValue: string,
  spec: SpecifiedValue,
  text: string,
  scope: Scope,
  options: AnalyseOptions,
): Finding | null {
  const { el, index, resolver, own } = scope;
  const literal = text.trim();
  if (!SINGLE_LENGTH.test(literal)) return null; // calc(), percentages, multi-value: out of scope

  // Prefer the browser's own resolution so rem/em land in the same space as tokens.
  // Not what layout made of it: `width: 20rem` squeezed to 240px is still 320px written down.
  let px = literal.endsWith('px')
    ? parseFloat(literal)
    : ((LAID_OUT.test(prop) ? resolver.lengthAt(el, literal) : undefined) ?? parseFloat(computedValue));
  if (!Number.isFinite(px)) px = parseFloat(literal);
  if (!Number.isFinite(px) || px === 0) return null;

  // What `100dvh` comes to is a fact about the window, so it can be the same as a token
  // that says `100dvh`, but not the same as one that says 900px.
  const fluid = VIEWPORT_UNIT.test(literal);
  const candidates = fluid
    ? rankScored(prop, without(index.fluid.get(literal) ?? [], own))
    : lengthMatches(prop, px, index, own);
  const exact = isPlausible(candidates) ? candidates.map((c) => c.name) : [];

  if (candidates.length && !exact.length) {
    return {
      prop,
      computed: computedValue,
      specified: spec,
      kind: 'untokenized',
      severity: 'low',
      tokens: [],
      nearest: null,
      variants: null,
      message: `${literal} equals ${candidates.length} token${candidates.length > 1 ? 's' : ''} by value (${candidates[0]!.name}), none of them named for this property. Most likely a coincidence.${fluid ? '' : lengthElsewhere(scope, px)}`,
    };
  }

  if (exact.length) {
    const value = fmtPx(px);
    const { variants, handled } = variantBreakdown(scope, exact.slice(0, 1), value);
    if (variants) {
      const correctIn = variants.active ?? 'the current variant';
      return {
        prop,
        computed: computedValue,
        specified: spec,
        kind: 'variant-locked',
        severity: 'high',
        tokens: exact,
        nearest: null,
        variants,
        message:
          `${literal} is ${exact[0]} at ${correctIn} only. ` +
          `This element is locked to one ${variants.axis}: it renders wrong at ${variants.wrongIn.join(', ')}.`,
      };
    }
    return {
      prop,
      computed: computedValue,
      specified: spec,
      kind: 'literal',
      severity: 'low',
      tokens: exact,
      nearest: null,
      variants: null,
      message: `${literal} is exactly ${exact[0]}. Same value today, but it will not follow the token.${handled}`,
    };
  }

  // A value halfway between two tokens is as near to one as to the other. Both are ranked
  // together then, for the reason given at `colorMatches`.
  let closest = Infinity;
  let tied: string[] = [];
  for (const [value, all] of fluid ? [] : index.byLength) {
    const delta = Math.abs(value - px);
    if (delta > closest) continue;
    const names = without(all, own);
    if (!names.length) continue;
    tied = delta < closest ? names : [...tied, ...names];
    closest = delta;
  }
  const ranked = rankScored(prop, tied);
  const meant = isPlausible(ranked);
  const nearest = ranked.length
    ? { name: ranked[0]!.name, value: fmtPx(index.tokens.get(ranked[0]!.name)!.px!), delta: closest }
    : null;

  // Held to the same standard as an exact match: small lengths are all within a pixel of
  // each other, so without it `letter-spacing: 0.2em` was "almost certainly meant to be"
  // whichever border radius happened to be about 3px.
  //
  // And a pixel is not "a hair" beside a token that is itself a fraction of one.
  if (nearest && meant && nearest.delta <= Math.min(options.lengthTolerance, Math.abs(parseFloat(nearest.value)) / 2)) {
    return {
      prop,
      computed: computedValue,
      specified: spec,
      kind: 'off-scale',
      severity: 'medium',
      tokens: [],
      nearest: { ...nearest, unit: 'px' },
      variants: null,
      message: `${literal} is ${fmtPx(nearest.delta)} off ${nearest.name} (${nearest.value}). Off-scale by a hair, almost certainly meant to be the token.`,
    };
  }

  return {
    prop,
    computed: computedValue,
    specified: spec,
    kind: 'untokenized',
    severity: 'low',
    tokens: [],
    nearest: nearest ? { ...nearest, unit: 'px' } : null,
    variants: null,
    message: `${literal} matches no token in this context.${fluid ? '' : lengthElsewhere(scope, px)}`,
  };
}

/** Why a colour that equals a token is reported as no worse than that. */
function unsure(text: string, name: string, basis: Explanation['basis'], moves: Map<string, string>, meant: string[]): string {
  const [first] = moves;
  const still = meant.find((token) => !moves.has(token));
  if (first && still) {
    return `${text} is exactly ${first[0]}, which changes with ${first[1]}, and also ${still}, which does not. Neither is named for this property, so there is no telling which was meant.`;
  }
  const why = basis === 'common' ? ', and a colour this close to white or black is often the same by chance' : '';
  return `${text} is exactly ${name}, though no token here is named for this property${why}.`;
}

function analyseColor(
  prop: string,
  computedValue: string,
  spec: SpecifiedValue,
  text: string,
  scope: Scope,
  options: AnalyseOptions,
): Finding | null {
  const { index } = scope;
  // `light-dark()`, `currentcolor` and the system colours already follow something. The
  // value they happen to have now is not one the author hardcoded.
  if (SCHEME_DEPENDENT.test(text) || /currentcolor/i.test(text)) return null;

  const lab = parseColor(text) ?? parseColor(computedValue);
  if (!lab || lab.alpha === 0) return null;

  const { ranked: candidates, basis, meant, nearest } = colorMatches(prop, lab, index, scope.own);
  // The ones to blame first, so that the first is the one the message is about.
  const exact = [...new Set([...meant, ...candidates.map((c) => c.name)])];
  const breakdown = meant.length ? variantBreakdown(scope, meant, computedValue) : null;

  const { other, themed: there, unnamed } = breakdown?.variants ? { other: null, themed: null, unnamed: null } : elsewhere(scope, computedValue, lab);
  const locked = breakdown?.variants
    ? { tokens: exact, variants: breakdown.variants, message: saysLocked(text, exact[0]!, breakdown.variants) }
    : other && !other.isUnsure
      ? { tokens: other.tokens, variants: other.variants, message: saysWrongHere(text, other) }
      : null;
  const finding = { prop, computed: computedValue, specified: spec, nearest: null };
  if (locked) {
    const { tokens, variants, message } = locked;
    const under = surfaceUnder(scope, lab, variants.axis, options);
    if (!under) return { ...finding, kind: 'variant-locked', severity: 'high', tokens, variants, message };
    const at = variants.values.filter((v) => sameValue(computedValue, v.value)).map((v) => v.label);
    return {
      ...finding,
      kind: 'literal',
      severity: 'low',
      tokens,
      variants: null,
      message: `${text} is ${tokens[0]} at ${listed(at)}. ${UNDER[under]}`,
    };
  }

  const themed = breakdown?.themed ?? there;
  if (themed) {
    const { tokens, axis, variants } = themed;
    const unreadable = unreadableIn(scope, lab, axis);
    if (!unreadable) {
      return { ...finding, kind: 'literal', severity: 'low', tokens, variants: null, message: `${saysThemed(text, themed)} If it should follow the theme, use the token.` };
    }
    const { token, value, labels } = unreadable;
    const is = `is ${token}, ${value}, and`;
    const why = prop === 'background-color' ? `the text on it ${is} cannot be read` : `the background behind it ${is} it cannot be read`;
    return {
      ...finding,
      kind: 'variant-locked',
      severity: 'high',
      tokens,
      variants: { ...variants, wrongIn: labels, values: variants.values.map((v) => ({ ...v, wrong: labels.includes(v.label) })) },
      message: `${saysThemed(text, themed)} At ${labels[0]} ${why}.`,
    };
  }
  const also = other ? alsoSays(other.tokens[0]!, other.at, other.here, other.variants.active) : '';

  if (candidates.length && basis !== 'named') {
    return {
      prop,
      computed: computedValue,
      specified: spec,
      kind: 'literal',
      severity: 'low',
      tokens: exact.slice(0, 3),
      nearest: null,
      variants: null,
      message: unsure(text, exact[0]!, basis, meant.length > 1 ? moving(scope, meant, computedValue) : new Map(), meant) + (breakdown?.handled ?? '') + also,
    };
  }

  if (breakdown) {
    return { ...finding, kind: 'literal', severity: 'low', tokens: exact, variants: null, message: `${text} is exactly ${exact[0]}.${breakdown.handled}${also}` };
  }

  // Held to the same standard as an exact match. Every page has a dozen near-whites, and
  // being next to `--chart-grid-line` says nothing about what a background was meant to be.
  if (nearest?.meant && nearest.delta <= options.colorTolerance && !isNearElsewhereOnly(scope, nearest.name, lab, options.colorTolerance)) {
    return {
      prop,
      computed: computedValue,
      specified: spec,
      kind: 'off-scale',
      severity: 'medium',
      tokens: [],
      nearest: { name: nearest.name, value: nearest.value, delta: nearest.delta, unit: 'ΔE' },
      variants: null,
      message: `${text} is perceptually ${nearest.delta.toFixed(3)} from ${nearest.name} (${nearest.value}): near enough that nobody will see the difference, far enough to dodge every theme.${also}`,
    };
  }

  if (unnamed) {
    const { name, at, basis } = unnamed;
    return { ...finding, kind: 'literal', severity: 'low', tokens: [name], variants: null, message: unsure(text, `${name} at ${at}`, basis, new Map(), []) };
  }

  return {
    prop,
    computed: computedValue,
    specified: spec,
    kind: 'untokenized',
    severity: 'low',
    tokens: [],
    nearest: nearest && { name: nearest.name, value: nearest.value, delta: nearest.delta, unit: 'ΔE' },
    variants: null,
    message: `${text} matches no colour token${nearest ? `; nearest is ${nearest.name} at ΔE ${nearest.delta.toFixed(3)}` : ''}.${also}`,
  };
}
