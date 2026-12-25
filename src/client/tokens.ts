/**
 * Token resolution, done by asking the browser instead of reimplementing CSS.
 *
 * The computed value of an unregistered custom property is the substituted token
 * stream — `calc(0.5 * 8px)`, not `4px`. Rather than write a calc evaluator and a
 * unit resolver, we hand the value back to the engine: a probe element declares
 * `letter-spacing: var(--token)` and we read the computed result. Anything the
 * browser can resolve, we can read, including nested var() chains, calc(),
 * relative units and colour functions.
 *
 * Probes live *inside* the element being inspected, so every token resolves in
 * that element's real cascade context — the right theme, the right density, the
 * right container.
 */

import { parseColor, type Lab } from './color.js';
import { collectRules, type Collected, type CollectedRule } from './cssom.js';
import {
  allowsBoth,
  currentScheme,
  holdScheme,
  inOtherScheme,
  opposite,
  releaseScheme,
  rootFollowsSystem,
  schemeIsHeld,
  type Scheme,
  type SchemeSites,
} from './scheme.js';
import { AXIS_MIN_TOKENS } from '../shared/types.js';

/** Values no real token is likely to hold, used to detect "var() was invalid here". */
const LENGTH_SENTINEL = '-97.31px';
const COLOR_SENTINEL = 'rgb(1, 2, 3)';

export interface ResolvedToken {
  name: string;
  kind: 'length' | 'color' | 'other';
  /** Resolved literal, e.g. `4px` or `rgb(43, 43, 43)`. */
  value: string;
  px?: number;
  lab?: Lab;
}

export interface TokenIndex {
  tokens: Map<string, ResolvedToken>;
  /** Rounded px → token names holding that value in this context. */
  byLength: Map<number, string[]>;
  /**
   * Tokens whose length depends on the window or a container, by the text that says so.
   * Kept out of `byLength`: `100dvh` is 900px only until someone resizes the window.
   */
  fluid: Map<string, string[]>;
  colors: { name: string; lab: Lab }[];
  signature: string;
}

/**
 * One value of a variant axis, as a selector fragment we can both match against
 * and re-create on a probe element.
 *
 * Libraries split about evenly between classes (`.dark`, `.salt-density-high`)
 * and attributes (`[data-mode=dark]`, `[data-theme=night]`), so we handle both.
 */
export interface Variant {
  /** The selector fragment, e.g. `.dark` or `[data-mode=dark]`. */
  raw: string;
  /**
   * `base` is the absence of the others — the `:root` declaration that `.dark`
   * overrides. Without it the commonest setup in the ecosystem (one root block
   * plus one `.dark` block) has only a single condition and reads as a modifier
   * rather than an axis.
   *
   * `scheme` is the operating system's setting. No element carries it, so there is nothing
   * to match, add or remove: see `scheme.ts`.
   */
  kind: 'class' | 'attr' | 'base' | 'scheme';
  /** Class name, or attribute name. */
  name: string;
  /** Attribute value, when the selector pinned one. */
  value: string | null;
  /** Short display label, e.g. `high` or `dark`. */
  label: string;
}

export interface Axis {
  /** Human label, e.g. `density` or `mode`. */
  name: string;
  /** Mutually exclusive variants. */
  variants: Variant[];
  /** Tokens whose value depends on this axis. */
  tokens: Set<string>;
  /** The variant in force, for an axis that is a property of the page and not of an element. */
  current?: () => Variant;
}

/** The two values of `prefers-color-scheme`, written as the condition each stands for. */
const SCHEME_VARIANTS: Record<Scheme, Variant> = {
  light: { raw: '(prefers-color-scheme: light)', kind: 'scheme', name: 'light', value: null, label: 'light' },
  dark: { raw: '(prefers-color-scheme: dark)', kind: 'scheme', name: 'dark', value: null, label: 'dark' },
};

export const isSchemeAxis = (axis: Axis): boolean => axis.variants[0]?.kind === 'scheme';

/**
 * The next element up, stepping over shadow boundaries onto the host.
 *
 * `parentElement` returns null at the top of a shadow root, so a web component's
 * internals would never find the theme provider that wraps the component.
 */
export function parentOf(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const parent = el.parentNode;
  return parent instanceof ShadowRoot ? parent.host : null;
}

/** Elements that frameworks and dev servers add to a page while it is being developed. */
const DEV_HOSTS = new Set([
  'astro-dev-toolbar',
  'next-route-announcer',
  'nextjs-portal',
  'nuxt-devtools-frame',
  'vite-error-overlay',
]);

/**
 * Whether `el` is a tool's and not the page's: something xray inserted, or one of the hosts
 * above. Nothing inside one is the author's to fix, so it goes for the whole subtree.
 */
export function isTooling(el: Element): boolean {
  // Off the prototype, because a form exposes its controls as properties of itself.
  return Element.prototype.hasAttribute.call(el, 'data-xray') || DEV_HOSTS.has(el.localName);
}

export const BASE_VARIANT: Variant = {
  raw: ':root',
  kind: 'base',
  name: '',
  value: null,
  label: 'base',
};

export function applyVariant(el: HTMLElement, variant: Variant): void {
  if (variant.kind === 'scheme') return; // not something an element has
  if (variant.kind === 'base') return; // clearing the others *is* applying base
  if (variant.kind === 'class') el.classList.add(variant.name);
  else el.setAttribute(variant.name, variant.value ?? '');
}

export function clearVariant(el: HTMLElement, variant: Variant): void {
  if (variant.kind === 'base' || variant.kind === 'scheme') return;
  if (variant.kind === 'class') el.classList.remove(variant.name);
  else el.removeAttribute(variant.name);
}

export function matchesVariant(el: Element, variant: Variant): boolean {
  if (variant.kind === 'base' || variant.kind === 'scheme') return false;
  try {
    return el.matches(variant.raw);
  } catch {
    return false;
  }
}

/**
 * The variant of `axis` in force at `el`, found by walking up the tree. Falls
 * back to the axis's base variant, since "no `.dark` anywhere above me" is
 * itself an answer.
 */
export function activeVariant(el: Element, axis: Axis): Variant | null {
  if (axis.current) return axis.current();
  for (let node: Element | null = el; node; node = parentOf(node)) {
    const hit = axis.variants.find((v) => matchesVariant(node!, v));
    if (hit) return hit;
  }
  return axis.variants.find((v) => v.kind === 'base') ?? null;
}

/**
 * A class in a selector, escape sequences included.
 *
 * Tailwind escapes the punctuation in its variant classes \u2014 `.md\:ms-4`,
 * `.hover\:bg-red-500`, `.w-1\/2` \u2014 and a pattern that stops at the backslash
 * reads those as classes called `md`, `hover` and `w-1`. Unrelated selectors then
 * look like the same condition, which is how a page using Tailwind grew an `md`
 * axis that does not exist anywhere in its stylesheet.
 */
const CLASS_IN_SELECTOR = /\.((?:\\.|[-_a-zA-Z\u00a0-\uffff])(?:\\.|[-\w\u00a0-\uffff])*)/g;

/**
 * `md\:ms-4` \u2192 `md:ms-4`.
 *
 * The escaped form is what a selector needs; the plain form is what `classList`
 * needs. Only single-character escapes are unwound, which is what CSS tooling
 * emits \u2014 a numeric escape like `\3a ` would survive as-is and simply fail to
 * match, rather than matching the wrong thing.
 */
const unescapeClass = (name: string) => name.replace(/\\(.)/g, '$1');
const ATTR_IN_SELECTOR = /\[\s*([-\w]+)\s*(?:([~^$*|]?=)\s*("[^"]*"|'[^']*'|[^\]\s]*))?\s*[iIsS]?\s*\]/g;

/** The class and attribute conditions a selector imposes, as reusable fragments. */
function conditionsIn(selector: string): Variant[] {
  const out: Variant[] = [];
  for (const m of selector.matchAll(CLASS_IN_SELECTOR)) {
    // `raw` keeps the escapes, because that is what `matches()` needs; `name` and
    // `label` drop them, because that is what `classList` and a human need.
    const plain = unescapeClass(m[1]!);
    out.push({ raw: `.${m[1]!}`, kind: 'class', name: plain, value: null, label: plain });
  }
  for (const m of selector.matchAll(ATTR_IN_SELECTOR)) {
    const name = m[1]!;
    const op = m[2];
    const rawValue = m[3];
    // Only equality pins a value we can reproduce; `[data-x]` alone is presence.
    const value = op === '=' && rawValue ? rawValue.replace(/^["']|["']$/g, '') : null;
    out.push({
      raw: value === null ? `[${name}]` : `[${name}="${value}"]`,
      kind: 'attr',
      name,
      value,
      label: value ?? name,
    });
  }
  return out;
}

/** Parse a user-supplied axis value: `dark`, `.dark` or `[data-mode=dark]`. */
export function parseVariant(raw: string): Variant {
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    const found = conditionsIn(trimmed)[0];
    if (found) return found;
  }
  const name = trimmed.replace(/^\./, '');
  return { raw: `.${name}`, kind: 'class', name, value: null, label: name };
}

/** Longest common prefix of the variant labels, used to name the axis. */
function axisLabel(variants: Variant[]): string {
  if (variants.length === 1) return variants[0]!.label;
  const attr = variants.find((v) => v.kind === 'attr');
  if (attr) return attr.name.replace(/^data-/, '');
  const first = variants[0]!.label;
  let prefix = first.length;
  for (const v of variants.slice(1)) {
    let i = 0;
    while (i < prefix && i < v.label.length && v.label[i] === first[i]) i++;
    prefix = i;
  }
  const common = first.slice(0, prefix).replace(/[-_]+$/, '');
  return common.length > 2 ? common.split(/[-_]/).pop()! : variants.map((v) => v.label).join('|');
}

/** Trim a shared prefix off each label so chips read `high` not `salt-density-high`. */
function shortenLabels(variants: Variant[]): Variant[] {
  if (variants.length < 2 || variants.some((v) => v.kind !== 'class')) return variants;
  const labels = variants.map((v) => v.label);
  let prefix = labels[0]!.length;
  for (const l of labels.slice(1)) {
    let i = 0;
    while (i < prefix && i < l.length && l[i] === labels[0]![i]) i++;
    prefix = i;
  }
  if (prefix < 3) return variants;
  return variants.map((v) => ({ ...v, label: v.label.slice(prefix).replace(/^[-_]+/, '') || v.label }));
}

/**
 * Find the variant axes in a document without being told what they are.
 *
 * A token declared once is constant. A token declared under several selectors
 * with different values varies — and the classes those selectors disagree on
 * *are* the axis. `--salt-spacing-100` declared under `.salt-theme.salt-density-high`
 * and `.salt-theme.salt-density-medium` yields the density axis; `--background`
 * declared under `:root` and `.dark` yields the dark-mode axis. No config, no
 * per-library adapters.
 */

export function discoverAxes(collected: Collected, minTokens = AXIS_MIN_TOKENS): Axis[] {
  const byClassSet = new Map<string, Axis>();
  /** Axes some rule selects whatever the colour scheme is. */
  const anchored = new Set<Axis>();

  // Both answers are properties of the rule, not of the token, and a theme block declares
  // hundreds of tokens under one selector. Working them out per token made this quadratic
  // in the size of a theme.
  const conditions = new Map<CollectedRule, Map<string, Variant>>();
  const declared = new Map<CollectedRule, Map<string, string[]>>();
  const conditionsOf = (rule: CollectedRule) => {
    let found = conditions.get(rule);
    if (!found) conditions.set(rule, (found = new Map(conditionsIn(rule.selector).map((v) => [v.raw, v]))));
    return found;
  };
  const declaredBy = (rule: CollectedRule, token: string): string[] => {
    let found = declared.get(rule);
    if (!found) {
      found = new Map();
      for (const decl of rule.declarations) {
        const values = found.get(decl.prop);
        if (values) values.push(decl.value);
        else found.set(decl.prop, [decl.value]);
      }
      declared.set(rule, found);
    }
    return found.get(token) ?? [];
  };

  for (const [token, rules] of collected.declarationsByToken) {
    if (rules.length < 2) continue;

    const values = new Set<string>();
    for (const rule of rules) {
      for (const value of declaredBy(rule, token)) values.add(value);
    }
    if (values.size < 2) continue;

    // Conditions common to every declaring selector are context, not axis:
    // `.salt-theme` appears on all of them, `[data-mode=dark]` does not.
    const conditionSets = rules.map(conditionsOf);
    const shared = new Set(conditionSets[0]?.keys() ?? []);
    for (const set of conditionSets.slice(1)) {
      for (const raw of [...shared]) if (!set.has(raw)) shared.delete(raw);
    }
    const distinguishing = new Map<string, Variant>();
    let hasBase = false;
    for (const set of conditionSets) {
      let distinguishingHere = 0;
      for (const [raw, variant] of set) {
        if (shared.has(raw)) continue;
        distinguishing.set(raw, variant);
        distinguishingHere++;
      }
      // This rule is the unqualified one — `:root`, or `.salt-theme` alone.
      if (distinguishingHere === 0) hasBase = true;
    }
    if (distinguishing.size === 0) continue;
    if (distinguishing.size + (hasBase ? 1 : 0) < 2) continue; // a modifier, not an axis

    const variants = [...distinguishing.values()].sort((a, b) => a.raw.localeCompare(b.raw));
    if (hasBase) variants.unshift({ ...BASE_VARIANT });
    const key = variants.map((v) => v.raw).join('|');
    let axis = byClassSet.get(key);
    if (axis) axis.tokens.add(token);
    else {
      axis = { name: axisLabel(variants), variants: shortenLabels(variants), tokens: new Set([token]) };
      byClassSet.set(key, axis);
    }
    // The class in `@media (prefers-color-scheme: dark) { :root:not(.light) { … } }` is a
    // way out of the system setting, not a theme. On its own it is not an axis, and would
    // only be mistaken for one with the system in dark.
    if (rules.some((rule, i) => !rule.schemeOnly && conditionSets[i]!.size > shared.size)) anchored.add(axis);
  }

  const real = [...byClassSet.values()]
    .filter((a) => a.tokens.size >= minTokens && anchored.has(a))
    .sort((a, b) => b.tokens.size - a.tokens.size);

  const axes = mergeOverlapping(real);
  const tokens = schemeTokens(collected, axes);
  // Not held to `minTokens`, which is there to tell a theme from a state class. Nothing but
  // a theme is written against the system's colour scheme, so one token is enough.
  if (tokens.size) {
    axes.push({
      name: 'scheme',
      variants: [SCHEME_VARIANTS.light, SCHEME_VARIANTS.dark],
      tokens,
      current: () => SCHEME_VARIANTS[currentScheme()],
    });
  }
  return dedupeNames(axes);
}

const MODE_NAME = /(?:^|[^a-z])(?:light|dark|day|night)(?:[^a-z]|$)/i;

/**
 * Tokens that take another value when the system's colour scheme changes, apart from those
 * one of `axes` already accounts for.
 *
 * A page that offers a theme switch and defaults to the system setting declares its dark
 * values twice, once under a class and once under the media query. Those are one axis, and
 * the class is the one to name, because it is the one the page can be switched with.
 */
export function schemeTokens(collected: Collected, axes: Axis[]): Set<string> {
  const out = new Set<string>();
  const { scheme, declarationsByToken } = collected;
  if (!scheme || (!scheme.tokens.size && !scheme.lightDark.size)) return out;

  /**
   * Every value the scheme's tokens are given, and how: by a rule for one scheme only, or
   * by one that always applies. In one pass, for the reason `discoverAxes` works by rule.
   */
  const declared = new Map<string, { value: string; rule: CollectedRule; bySystem: boolean }[]>();
  const read = (rules: Iterable<CollectedRule>, there: boolean) => {
    for (const rule of rules) {
      for (const { prop, value } of rule.declarations) {
        if (!scheme.tokens.has(prop)) continue;
        const entry = { value, rule, bySystem: there || rule.schemeOnly === true };
        const bucket = declared.get(prop);
        if (bucket) bucket.push(entry);
        else declared.set(prop, [entry]);
      }
    }
  };
  if (scheme.tokens.size) {
    read(new Set([...scheme.tokens].flatMap((token) => declarationsByToken.get(token) ?? [])), false);
    read(scheme.elsewhere, true);
  }

  const covered = (token: string) =>
    axes.some((axis) => {
      if (!axis.tokens.has(token)) return false;
      if (axis.variants.some((v) => MODE_NAME.test(v.value ?? v.name))) return true;
      // Or it is called something else, and sets the very values the system setting does.
      const all = declared.get(token) ?? [];
      const bySystem = all.filter((d) => d.bySystem);
      const byAxis = new Set(
        all
          .filter((d) => !d.bySystem && axis.variants.some((v) => v.kind !== 'base' && d.rule.selector.includes(v.raw)))
          .map((d) => d.value),
      );
      return bySystem.length > 0 && bySystem.every((d) => byAxis.has(d.value));
    });

  for (const [token, all] of declared) {
    if (new Set(all.map((d) => d.value)).size > 1 && !covered(token)) out.add(token);
  }

  // `light-dark()` answers to `color-scheme`, which answers to the system only where the
  // page lets it. Looked for last, because finding out reads computed styles.
  const rest = [...scheme.lightDark].filter((token) => !out.has(token) && !covered(token));
  if (rest.length && somethingFollows(collected)) for (const token of rest) out.add(token);
  return out;
}

/** Whether any part of the page takes its used colour scheme from the system. */
function somethingFollows({ scheme, root }: Collected): boolean {
  if (scheme!.setsColorScheme || rootFollowsSystem()) return true;
  return scheme!.followers.some((selector) => {
    if (schemeIsHeld()) return true;
    try {
      // The declaration may have lost, to a class that pins the page to one of the two.
      const el = root instanceof ShadowRoot && selector.startsWith(':host') ? root.host : root!.querySelector(selector);
      return el !== null && allowsBoth(getComputedStyle(el).colorScheme);
    } catch {
      return false;
    }
  });
}

/**
 * One axis often surfaces as several.
 *
 * Salt declares some tokens under all five density classes and others under
 * `.salt-density-mobile, .salt-density-touch` together, so the same conceptual
 * axis is discovered twice with different variant sets. Fold them back together.
 */
function mergeOverlapping(axes: Axis[]): Axis[] {
  const merged: Axis[] = [];

  for (const axis of axes) {
    const host = merged.find((candidate) => {
      const shared = axis.variants.filter((v) => candidate.variants.some((c) => c.raw === v.raw));
      if (!shared.length) return false;
      const subset = shared.length === Math.min(axis.variants.length, candidate.variants.length);
      const kin = family(axis) !== null && family(axis) === family(candidate);
      return subset || shared.length >= 2 || kin;
    });

    if (!host) {
      merged.push(axis);
      continue;
    }
    for (const v of axis.variants) {
      if (!host.variants.some((c) => c.raw === v.raw)) host.variants.push(v);
    }
    for (const t of axis.tokens) host.tokens.add(t);
  }

  for (const axis of merged) {
    axis.variants.sort((a, b) => a.label.localeCompare(b.label));
    // Name from the full class/attribute names — labels have already been
    // shortened, and `high|low|medium` is not a useful axis name.
    const named = axis.variants.filter((v) => v.kind !== 'base');
    axis.name = axisLabel(named.map((v) => ({ ...v, label: v.kind === 'class' ? v.name : v.label })));
  }
  return merged;
}

/**
 * A naming fingerprint for an axis: the shared prefix of its class names, or the
 * attribute they all test. Two axes sharing one variant *and* a family are the
 * same axis seen twice — `.salt-density-{high,medium,touch}` and
 * `.salt-density-{touch,mobile}` both belong to `salt-density-`.
 */
function family(axis: Axis): string | null {
  const named = axis.variants.filter((v) => v.kind !== 'base');
  if (!named.length) return null;

  if (named.every((v) => v.kind === 'attr')) {
    const names = new Set(named.map((v) => v.name));
    return names.size === 1 ? `attr:${[...names][0]}` : null;
  }
  if (!named.every((v) => v.kind === 'class')) return null;

  let prefix = named[0]!.name;
  for (const v of named.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < v.name.length && v.name[i] === prefix[i]) i++;
    prefix = prefix.slice(0, i);
  }
  // Trim back to a separator so `salt-density-h` cannot masquerade as a family.
  prefix = prefix.replace(/[^-_]*$/, '');
  return prefix.length >= 3 ? `class:${prefix}` : null;
}

function dedupeNames(axes: Axis[]): Axis[] {
  const seen = new Map<string, number>();
  for (const axis of axes) {
    const n = (seen.get(axis.name) ?? 0) + 1;
    seen.set(axis.name, n);
    if (n > 1) axis.name = `${axis.name}-${n}`;
  }
  return axes;
}

/** Selectors that declare a token, used to find which ancestor owns its value. */
export function declaringSelectors(collected: Collected, token: string): string[] {
  const rules = collected.declarationsByToken.get(token) ?? [];
  return rules.map((r) => r.selector);
}

/**
 * Every custom property in scope for an element, asked of the browser directly.
 *
 * Better than the names harvested from parsed rules in three ways: it sees
 * tokens declared in cross-origin sheets we are not allowed to read, it sees
 * tokens declared inside a shadow root, and it lists exactly what is in scope
 * *here* rather than everything declared anywhere in the document.
 *
 * Engines that do not enumerate custom properties fall back to the parsed names.
 */
export function tokenNamesInScope(el: Element, fallback: string[]): string[] {
  const cs = getComputedStyle(el);
  const names: string[] = [];
  for (let i = 0; i < cs.length; i++) {
    const prop = cs.item(i);
    if (prop.startsWith('--')) names.push(prop);
  }
  return names.length ? names : fallback;
}

/**
 * Styles that keep an injected node from disturbing the page.
 *
 * `position: absolute` is the load-bearing one: an absolutely positioned child is
 * neither a flex item nor a grid item, so it adds no gap, no track and no
 * reordering to the container we are borrowing.
 */
const OUT_OF_FLOW = [
  'position:absolute',
  'left:-9999px',
  'top:0',
  'width:0',
  'height:0',
  'margin:0',
  'padding:0',
  'border:0',
  'overflow:hidden',
  'visibility:hidden',
  'pointer-events:none',
  'contain:strict',
];

/** What one piece of token text means, independent of which token held it. */
interface Resolution {
  kind: ResolvedToken['kind'];
  value: string;
  px?: number;
  lab?: Lab;
}

const NOT_COMPARABLE: Resolution = { kind: 'other', value: '' };

/** The probe's own property. Named so no page stylesheet can be declaring it. */
const PROBE_PROPERTY = '--xray-probe';

/**
 * Units that resolve against the element's own font, so the same text means different
 * lengths on two elements. `%` is not here: a percentage never becomes a px length.
 */
const FONT_SIZE_UNIT = /[\d.]em\b/i;
const FONT_METRIC_UNIT = /[\d.](?:ex|ch|cap|ic|lh)\b/i;

/** Text whose colour depends on `color-scheme` rather than on any token. */
export const SCHEME_DEPENDENT =
  /light-dark\(|(?<![-\w])(?:canvas|canvastext|linktext|visitedtext|activetext|buttonface|buttontext|buttonborder|field|fieldtext|highlight|highlighttext|selecteditem|selecteditemtext|mark|marktext|graytext|accentcolor|accentcolortext)(?![-\w])/i;

/**
 * Text with a different answer on every element, whatever theme it is in: container
 * units, tree-counting functions, `random()`, the text colour. There is no "value of this
 * token here" to compare a literal with, so these are never offered as a match.
 */
const PER_ELEMENT = /[\d.]cq(?:w|h|i|b|min|max)\b|\bsibling-(?:index|count)\(|\brandom\(|\bcurrentcolor\b/i;

/** Units that measure the window. */
export const VIEWPORT_UNIT = /[\d.][sld]?v(?:w|h|i|b|min|max)\b/i;
/** Text whose length is a share of something, so equal to an absolute one only by accident. */
const isFluid = (text: string) => VIEWPORT_UNIT.test(text) || PER_ELEMENT.test(text) || /[\d.]%/.test(text);

const VAR_REFERENCE = /var\(\s*(--[^\s,)]+)/gi;

const fontSizeOf = (cs: CSSStyleDeclaration) => cs.fontSize;
const fontMetricsOf = (cs: CSSStyleDeclaration) => `${cs.fontSize}/${cs.lineHeight}/${cs.fontWeight}/${cs.fontFamily}`;

/** Everything about an element, besides the text itself, that decides what `text` means. */
function dependencies(text: string, cs: CSSStyleDeclaration): string {
  let out = '';
  if (FONT_METRIC_UNIT.test(text)) out += `|${fontMetricsOf(cs)}`;
  else if (FONT_SIZE_UNIT.test(text)) out += `|${fontSizeOf(cs)}`;
  if (SCHEME_DEPENDENT.test(text)) out += `|${cs.colorScheme}`;
  return out;
}

/**
 * Ask the browser what each piece of text computes to, as a length and as a colour.
 *
 * The text goes in through a custom property and `var()` rather than being written into
 * `letter-spacing` directly, so it is parsed exactly as it would be where the token is
 * used, including in a quirks-mode document, and an unusable value inherits the sentinel.
 *
 * `!important` because a page rule as ordinary as `* { letter-spacing: 0 !important }`
 * would otherwise answer for every probe.
 */
function measure(parent: Element, texts: string[], context?: CSSStyleDeclaration): Resolution[] | null {
  const host = document.createElement('div');
  host.setAttribute('data-xray', 'probe');
  // Invisible and out of flow, but still inheriting: font-size has to come through for
  // `em`-based tokens to resolve as they would on the real element.
  host.style.cssText = [
    ...OUT_OF_FLOW,
    `letter-spacing:${LENGTH_SENTINEL} !important`,
    `color:${COLOR_SENTINEL} !important`,
  ].join(';');
  if (context) {
    for (const prop of ['font-size', 'line-height', 'font-weight', 'font-family', 'color-scheme']) {
      host.style.setProperty(prop, context.getPropertyValue(prop));
    }
  }

  const spans = texts.map((text) => {
    const span = document.createElement('span');
    span.style.cssText = `letter-spacing:var(${PROBE_PROPERTY}) !important;color:var(${PROBE_PROPERTY}) !important`;
    span.style.setProperty(PROBE_PROPERTY, text);
    host.appendChild(span);
    return span;
  });

  parent.appendChild(host);
  try {
    // A node outside the flat tree has no computed style at all.
    if (!getComputedStyle(host).letterSpacing) return null;
    return spans.map(readProbe);
  } finally {
    host.remove();
  }
}

function readProbe(span: HTMLElement): Resolution {
  const cs = getComputedStyle(span);
  const spacing = cs.letterSpacing;

  // `px` has to be checked for: engines that accept a percentage here hand it back as
  // one, and `50%` read as a number is a token claiming to be 50px.
  if (spacing.endsWith('px') && spacing !== LENGTH_SENTINEL) {
    const px = parseFloat(spacing);
    if (Number.isFinite(px)) return { kind: 'length', value: `${round(px)}px`, px };
  }
  const color = cs.color;
  if (color && color !== COLOR_SENTINEL) {
    const lab = parseColor(color);
    if (lab) return { kind: 'color', value: color, lab };
  }
  return NOT_COMPARABLE;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The class and attributes `applyVariant` and `clearVariant` can touch, as they were. */
function snapshot(el: Element, axis: Axis): () => void {
  const names = new Set(axis.variants.flatMap((v) => (v.kind === 'base' ? [] : [v.kind === 'class' ? 'class' : v.name])));
  const before = [...names].map((name) => [name, el.getAttribute(name)] as const);
  return () => {
    for (const [name, value] of before) {
      if (el.getAttribute(name) === value) continue;
      if (value === null) el.removeAttribute(name);
      else el.setAttribute(name, value);
    }
  };
}

/** One theme context: every element in it sees the same tokens with the same values. */
interface Context {
  signature: string;
  index: TokenIndex | null;
  /** Axis name, then token, then variant: what `acrossAxis` has already worked out. */
  across: Map<string, Map<string, Map<string, string>>>;
}

/**
 * How many contexts to keep. A page has a handful, but one that sets a custom property
 * inline on every row of a list has one per row, and each holds every token there is.
 */
const MAX_CONTEXTS = 64;
const MAX_RESOLUTIONS = 20_000;

export class TokenResolver {
  /** Least recently used first. */
  private contexts = new Map<string, Context>();
  /**
   * What token text resolves to, kept across contexts.
   *
   * Measuring is the expensive part of an index: a probe per token, and a style pass to
   * read them back. Reading a token's *text* off the element costs nothing by
   * comparison, and two contexts agree on most of it, as do a token and its aliases. So
   * each distinct text is measured once, and a new context only pays for what it changed.
   */
  private resolutions = new Map<string, Resolution>();
  private overridable: Set<string> | null = null;
  /** Axis name, then token: the answers `mayMove` has given. */
  private movable = new Map<string, Map<string, boolean>>();
  /** Root font size and viewport, as of everything remembered below. */
  private environment = '';
  /** Rules of the shadow roots seen so far, for the colour scheme axis. */
  private shadows = new Map<Node, Collected>();
  private schemeRules = new Map<Collected, CollectedRule[]>();
  private pinsRoot: boolean | null = null;
  /** Set when the browser would not let a stylesheet be put into the other colour scheme. */
  private refused = false;
  private fontUnits: { size: boolean; metrics: boolean } | null = null;
  /**
   * Which context an element was last seen in, and what it looked like at the time.
   *
   * A signature reads every token that could have been overridden, which is most of the
   * cost of inspecting an element for the first time. `witness` is what makes reusing it
   * safe when a class or attribute above the element changes: the app switching its own
   * theme does not tell xray it has done so.
   */
  private seen = new WeakMap<Element, { witness: string; signature: string }>();
  /** What `renderedAcross` has read, by axis, variant and property. */
  private rendered = new WeakMap<Element, { witness: string; axes: Map<string, Map<string, Map<string, string>>> }>();

  private readonly schemeAxis: Axis | null;

  constructor(
    private collected: Collected,
    readonly axes: Axis[],
  ) {
    this.schemeAxis = axes.find(isSchemeAxis) ?? null;
  }

  /**
   * Read `collected` again, in place, if the colour scheme has changed since.
   *
   * Which rules apply is settled when they are collected. A flip changes that without
   * touching a stylesheet, and so does the system setting, which nobody is listening to
   * unless the overlay is up.
   */
  sync(collected: Collected): void {
    const { root, scheme } = collected;
    if (this.schemeAxis && root && root !== document) this.shadows.set(root, collected);
    if (!root || !scheme?.readIn || scheme.readIn === currentScheme()) return;
    Object.assign(collected, collectRules(root));
    this.schemeRules.delete(collected);
    if (collected !== this.collected) return;
    this.overridable = null;
    this.fontUnits = null;
    this.movable.clear();
    this.invalidate();
  }

  /**
   * Stylesheets that change with the system's colour scheme in a way xray cannot follow,
   * and why. Nothing is claimed about the scheme on the strength of these.
   */
  get unmodelledScheme(): { sheet: string; why: string }[] {
    return this.unmodelledIn(this.collected);
  }

  private unmodelledIn(collected: Collected): { sheet: string; why: string }[] {
    const { scheme, root } = collected;
    const out = (scheme?.unreadable ?? []).map((sheet) => ({ sheet, why: 'it is from another origin' }));
    if (this.refused) out.push({ sheet: 'the page', why: 'the browser would not let its media queries be changed' });
    if (!this.schemeAxis && scheme && schemeTokens(collected, this.axes).size) {
      const inside = root instanceof ShadowRoot ? `the shadow root of <${root.host.localName}>` : 'the page';
      out.push({ sheet: inside, why: root === document ? 'only the configured axes are checked' : 'the document itself does not theme that way' });
    }
    return out;
  }

  /** The same, as something to say in a report about an element styled by `collected`. */
  schemeWarnings(collected: Collected): string[] {
    const known = this.schemeWarned.get(collected);
    if (known?.refused === this.refused && known.scheme === collected.scheme) return known.warnings;
    const seen = new Map<string, string>();
    for (const from of new Set([this.collected, collected])) {
      for (const { sheet, why } of this.unmodelledIn(from)) seen.set(sheet, why);
    }
    const warnings = [...seen].map(
      ([sheet, why]) =>
        `The system colour scheme changes styles in ${sheet} that xray cannot check, because ${why}. A value that is only right in light or in dark may be missed.`,
    );
    this.schemeWarned.set(collected, { refused: this.refused, scheme: collected.scheme, warnings });
    return warnings;
  }

  private schemeWarned = new WeakMap<Collected, { refused: boolean; scheme: Collected['scheme']; warnings: string[] }>();

  /**
   * Tokens whose value can differ between two elements in this document.
   *
   * A token declared only by rules that apply to the whole document (`:root`,
   * `html`, `html.dark`) has one value everywhere, so it cannot tell two contexts
   * apart. One declared anywhere else can: the component-level override hook that
   * every design system ships (`.my-card { --spacing-100: 20px }`) is exactly this.
   *
   * Computed once, and usually tiny. It exists to keep the signature below cheap:
   * fingerprinting *every* token would mean hundreds of reads per element, and
   * fingerprinting none is the bug this replaces.
   */
  private overridableTokens(): Set<string> {
    if (this.overridable) return this.overridable;
    const root = document.documentElement;
    const isLocal = new Map<CollectedRule, boolean>();
    const local = (rule: CollectedRule): boolean => {
      // A rule we could not evaluate might apply here and not there, so treat it
      // as local rather than assume it is harmless.
      if (rule.conditional || rule.scopes) return true;
      try {
        return !root.matches(rule.selector);
      } catch {
        return true;
      }
    };
    const out = new Set<string>();
    for (const [token, rules] of this.collected.declarationsByToken) {
      for (const rule of rules) {
        let answer = isLocal.get(rule);
        if (answer === undefined) isLocal.set(rule, (answer = local(rule)));
        if (!answer) continue;
        out.add(token);
        break;
      }
    }
    this.overridable = out;
    return out;
  }

  /**
   * Whether `token` belongs to Tailwind's machinery rather than to anybody's theme.
   *
   * Its utilities pass values to each other through `--tw-*`, so on an element with several
   * of them, one utility's variable would be offered as the explanation for another's
   * value. The name alone is not enough: `prefix(tw)` puts the project's own theme under
   * `--tw-*` as well. Those are declared on `:root`, and the machinery never is.
   */
  private isMachinery(token: string): boolean {
    if (!token.startsWith('--tw-')) return false;
    const rules = this.collected.declarationsByToken.get(token) ?? [];
    return !rules.some((rule) => /:root|:host|(?<![-\w.#])html(?![-\w])/.test(rule.selector));
  }

  /**
   * Whether a token's length depends on the window, or on whatever contains the element.
   *
   * An ordinary custom property computes to its own text with every `var()` filled in, so
   * the text at the element settles it. One given a type by `@property` computes to a px
   * value, so for those the declarations have to be followed instead.
   */
  private isFluidToken(token: string, text: string): boolean {
    if (isFluid(text)) return true;
    if (!this.collected.typedTokens?.size) return false;
    const seen = new Set([token]);
    for (const name of seen) {
      // Past an untyped token whose own text is known to be absolute there is still
      // whatever typed ones it was built from, so follow them all.
      for (const rule of this.collected.declarationsByToken.get(name) ?? []) {
        const declared = rule.style.getPropertyValue(name);
        for (const [, reference] of declared.matchAll(VAR_REFERENCE)) seen.add(reference!);
        if (this.collected.typedTokens.has(name) && isFluid(declared)) return true;
      }
    }
    return false;
  }

  /** Whether any token is written in units that depend on the font of whoever reads it. */
  private fontRelative(): { size: boolean; metrics: boolean } {
    if (this.fontUnits) return this.fontUnits;
    // An unreadable sheet could be declaring anything, so assume the worst of it.
    const unknown = this.collected.skippedSheets.length > 0;
    const units = { size: unknown, metrics: unknown };
    for (const [token, rules] of this.collected.declarationsByToken) {
      if (units.size && units.metrics) break;
      for (const rule of rules) {
        const text = rule.style.getPropertyValue(token);
        units.size ||= FONT_SIZE_UNIT.test(text);
        units.metrics ||= FONT_METRIC_UNIT.test(text);
      }
    }
    this.fontUnits = units;
    return units;
  }

  /**
   * Whether switching `axis` could change `token` at all, judged from the stylesheets.
   *
   * Finding out by experiment is expensive when the answer is no. A nested probe that
   * comes back unmoved proves nothing, so it has to be followed by swapping the class on
   * the owner, and most tokens do not vary on most axes: every spacing value was
   * restyling the whole page to confirm that dark mode leaves it alone.
   *
   * So this answers "no" only when every declaration the token can be built from is one we
   * have read, none is written against the axis, and none reads anything a class could
   * change by another route. Anything short of that is a maybe, and maybes are probed.
   */
  private mayMove(token: string, axis: Axis): boolean {
    let known = this.movable.get(axis.name);
    if (!known) this.movable.set(axis.name, (known = new Map()));
    const answer = known.get(token);
    if (answer !== undefined) return answer;

    const scheme = isSchemeAxis(axis) ? this.collected.scheme : undefined;
    const names = scheme ? [] : axis.variants.filter((v) => v.kind !== 'base').map((v) => v.name);
    const seen = new Set([token]);
    const moves = () => {
      if (this.collected.skippedSheets.length) return true;
      // A Set visits what is added to it while it is being iterated.
      for (const name of seen) {
        if (scheme?.tokens.has(name)) return true;
        const rules = this.collected.declarationsByToken.get(name);
        if (!rules) return true;
        for (const rule of rules) {
          if (rule.conditional || rule.scopes || rule.selector.includes('[class')) return true;
          // Compared without escapes, since `name` has already had its own removed. A
          // substring match errs towards probing.
          const selector = unescapeClass(rule.selector);
          if (names.some((variant) => selector.includes(variant))) return true;

          const text = rule.style.getPropertyValue(name);
          if (SCHEME_DEPENDENT.test(text) || FONT_SIZE_UNIT.test(text) || FONT_METRIC_UNIT.test(text)) return true;
          for (const [, reference] of text.matchAll(VAR_REFERENCE)) seen.add(reference!);
        }
      }
      return false;
    };
    const result = moves();
    known.set(token, result);
    return result;
  }

  /** Which context `el` is in, creating it if this is the first element seen there. */
  private context(el: Element): Context {
    // `rem` and `vw` mean something new everywhere at once, and nothing on the element
    // says so.
    let environment = `${getComputedStyle(document.documentElement).fontSize}/${innerWidth}x${innerHeight}`;
    if (this.schemeAxis) environment += `/${currentScheme()}`;
    if (environment !== this.environment) {
      this.invalidate();
      this.environment = environment;
    }

    const witness = witnessOf(el);
    const seen = this.seen.get(el);
    const signature = seen?.witness === witness ? seen.signature : this.computeSignature(el);

    let context = this.contexts.get(signature);
    if (context) this.contexts.delete(signature);
    else context = { signature, index: null, across: new Map() };
    this.contexts.set(signature, context);
    if (this.contexts.size > MAX_CONTEXTS) this.contexts.delete(this.contexts.keys().next().value!);

    // The context's own copy of the string: equal, but shared, and these run to tens of
    // kilobytes each on a page with a few hundred overridable tokens.
    if (seen?.witness !== witness) this.seen.set(el, { witness, signature: context.signature });
    return context;
  }

  /**
   * A cheap fingerprint of "which theme context is this element in", used to
   * reuse an index across the (usually many) elements that share one.
   *
   * The token values matter, not just the token names. `count` was meant to catch
   * a subtree that declares its own tokens, and it does, but an override *replaces*
   * a value without changing the count, so a locally overridden token produced a
   * signature identical to the theme's and reused the theme's index. On the
   * playground that made `padding: 20px` inside `.override` report as
   * `--salt-spacing-250` (the token that happens to hold 20px at the root) and
   * then claim the element "renders wrong at high, low, mobile, touch", when the
   * override pins it to 20px at every density. A false positive at high severity,
   * in the verdict this tool exists to produce.
   *
   * `getPropertyValue` is used rather than a probe: custom properties inherit and
   * can be read straight off the element, so this costs a string read each and needs
   * no DOM insertion.
   *
   * Font size is only part of it when some token is written in `em` or similar. It used
   * to be unconditional, which split one theme into a context per font size and resolved
   * every token again for each of them, to the same answers.
   */
  private computeSignature(el: Element): string {
    const parts: string[] = [];
    for (const axis of this.axes) {
      parts.push(`${axis.name}=${activeVariant(el, axis)?.raw ?? '-'}`);
    }
    if (this.schemeAxis) parts.push(this.schemeSignature(el));
    const cs = getComputedStyle(el);
    parts.push(`cs=${cs.colorScheme}`, `count=${cs.length}`);

    let { size, metrics } = this.fontRelative();
    const overridable = this.overridableTokens();
    // Declarations we have not read: a shadow root's own sheets, or a sheet from another
    // origin. Any token could be overridden there, so none can be assumed constant.
    const blind = this.collected.skippedSheets.length > 0 || el.getRootNode() !== document;
    if (blind) {
      size = metrics = true;
      for (const token of tokenNamesInScope(el, this.collected.tokenNames)) {
        parts.push(`${token}=${cs.getPropertyValue(token)}`);
      }
    } else {
      // Values alone: these are the same tokens in the same order for every element.
      for (const token of overridable) parts.push(cs.getPropertyValue(token));
      // `style="--space-100: 20px"` overrides a token without any rule saying so.
      for (const token of inlineTokens(el)) {
        if (overridable.has(token)) continue;
        const value = cs.getPropertyValue(token);
        parts.push(`${token}=${value}`);
        size ||= FONT_SIZE_UNIT.test(value);
        metrics ||= FONT_METRIC_UNIT.test(value);
      }
    }
    if (metrics) parts.push(`font=${fontMetricsOf(cs)}`);
    else if (size) parts.push(`font=${fontSizeOf(cs)}`);
    return parts.join(';');
  }

  /** The document's rules, then those of every shadow root `el` could inherit from. */
  private stylesAbove(el: Element): Collected[] {
    const roots = new Set<ShadowRoot>();
    for (let node: Element | null = el; node; node = parentOf(node)) {
      if (node.parentNode instanceof ShadowRoot) roots.add(node.parentNode);
      // A slotted element inherits from the slot it is shown in, not from its parent.
      for (let slot = node.assignedSlot; slot; slot = slot.assignedSlot) roots.add(slot.getRootNode() as ShadowRoot);
    }
    return [this.collected, ...[...roots].map((root) => this.shadow(root))];
  }

  private shadow(root: ShadowRoot): Collected {
    let known = this.shadows.get(root);
    if (known) this.sync(known);
    else this.shadows.set(root, (known = collectRules(root)));
    return known;
  }

  /**
   * What tells two elements apart in the other colour scheme when nothing does in this one.
   *
   * `@media (prefers-color-scheme: dark) { .card { --surface: … } }` changes no value while
   * the system is in light, so a card and what surrounds it look like one context, and
   * would share an answer about dark that is only right for one of them.
   */
  private schemeSignature(el: Element): string {
    let out = '';
    for (const collected of this.stylesAbove(el)) {
      const { root } = collected;
      let rules = this.schemeRules.get(collected);
      if (!rules) {
        const { tokens, elsewhere } = collected.scheme!;
        const all = new Set([...tokens].flatMap((token) => collected.declarationsByToken.get(token) ?? []));
        for (const rule of elsewhere) if (rule.declarations.some((d) => d.prop.startsWith('--'))) all.add(rule);
        rules = [...all].filter((rule) => {
          try {
            return root !== document || !document.documentElement.matches(rule.selector);
          } catch {
            return false;
          }
        });
        this.schemeRules.set(collected, rules);
      }
      if (!rules.length) continue;
      out += ';in ';
      if (root instanceof ShadowRoot) {
        // `:host()` matches from outside, where `closest` cannot follow, so name the host.
        out += `${root.host.localName}${[...root.host.attributes].map((a) => `[${a.name}=${a.value}]`).join('')}`;
        out += rules.map((rule) => `${rule.selector}{${rule.style.cssText}}`).join('');
      }
      for (const rule of rules) {
        let hit = false;
        for (let node: Element | null = el; node && !hit; node = parentOf(node)) {
          if (node.getRootNode() !== root) continue;
          try {
            hit = node.closest(rule.selector) !== null;
          } catch {
            /* a selector this engine cannot evaluate */
          }
          break;
        }
        out += hit ? '1' : '0';
      }
    }
    return out;
  }

  /** What each piece of token text means at `at`, measuring only what is not yet known. */
  private resolve(texts: Iterable<string>, at: Element): Map<string, Resolution> {
    const cs = getComputedStyle(at);
    const out = new Map<string, Resolution>();
    const unknown = new Map<string, string>();
    for (const text of texts) {
      if (out.has(text) || unknown.has(text)) continue;
      if (text === '' || PER_ELEMENT.test(text)) {
        out.set(text, NOT_COMPARABLE);
        continue;
      }
      const key = text + dependencies(text, cs);
      const known = this.resolutions.get(key);
      if (known) out.set(text, known);
      else unknown.set(text, key);
    }
    if (!unknown.size) return out;

    // Inside the element, never beside it. A sibling changes `el`'s own
    // :nth-child/:last-child matching, which would corrupt the values we are
    // about to read off it. A child only affects `el`'s descendants, which we
    // never measure.
    //
    // An `<input>` or a component host that slots nothing does not render its children,
    // so a probe there has no style to read. The token's text has already been read from
    // the right place, so what is left to ask is what that text means, and that can be
    // asked anywhere given the same font and colour scheme.
    const list = [...unknown.keys()];
    const measured = measure(at, list) ?? measure(document.documentElement, list, cs);
    if (this.resolutions.size > MAX_RESOLUTIONS) this.resolutions.clear();
    list.forEach((text, i) => {
      const resolution = measured?.[i] ?? NOT_COMPARABLE;
      out.set(text, resolution);
      if (measured) this.resolutions.set(unknown.get(text)!, resolution);
    });
    return out;
  }

  /** Whether `index` would answer from memory. */
  hasIndex(el: Element): boolean {
    return this.context(el).index !== null;
  }

  /** Whether `acrossAxis` would answer from memory. */
  hasProbed(el: Element, token: string, axis: Axis): boolean {
    return this.context(el).across.get(axis.name)?.has(token) ?? false;
  }

  /** Resolve every token in the document, in this element's context. */
  index(el: Element): TokenIndex {
    const context = this.context(el);
    if (context.index) return context.index;

    const cs = getComputedStyle(el);
    const texts = new Map(
      tokenNamesInScope(el, this.collected.tokenNames).map((name) => [name, cs.getPropertyValue(name).trim()]),
    );
    const resolved = this.resolve(texts.values(), el);

    const tokens = new Map<string, ResolvedToken>();
    const byLength = new Map<number, string[]>();
    const fluid = new Map<string, string[]>();
    const colors: { name: string; lab: Lab }[] = [];
    const push = <K>(map: Map<K, string[]>, key: K, name: string) => {
      const bucket = map.get(key);
      if (bucket) bucket.push(name);
      else map.set(key, [name]);
    };
    for (const [name, text] of texts) {
      const resolution = resolved.get(text)!;
      tokens.set(name, { name, ...resolution });
      if (this.isMachinery(name)) continue;
      if (resolution.px !== undefined) {
        if (this.isFluidToken(name, text)) push(fluid, text, name);
        else push(byLength, round(resolution.px), name);
      } else if (resolution.lab) {
        colors.push({ name, lab: resolution.lab });
      }
    }

    context.index = { tokens, byLength, fluid, colors, signature: context.signature };
    return context.index;
  }

  /** What a length written on `el` comes to in px, before layout has its say. */
  lengthAt(el: Element, text: string): number | undefined {
    return this.resolve([text], el).get(text)?.px;
  }

  /** What each token resolves to at `el`, right now. */
  private valuesAt(el: Element, tokens: string[]): Map<string, string> {
    const cs = getComputedStyle(el);
    const texts = tokens.map((token) => cs.getPropertyValue(token).trim());
    const resolved = this.resolve(texts, el);
    return new Map(tokens.map((token, i) => [token, resolved.get(texts[i]!)!.value]));
  }

  /**
   * The same, for a nested element carrying `variant`: how a nested density or theme
   * provider works. Null when `el` does not render its children, so nothing can be nested.
   */
  private valuesNested(
    el: Element,
    owner: HTMLElement | null,
    axis: Axis,
    variant: Variant,
    tokens: string[],
  ): Map<string, string> | null {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-xray', 'probe');
    if (owner) {
      for (const attr of Array.from(owner.attributes)) {
        if (attr.name !== 'id' && attr.name !== 'style' && attr.name !== 'data-xray') {
          wrapper.setAttribute(attr.name, attr.value);
        }
      }
    }
    wrapper.style.cssText = OUT_OF_FLOW.join(';');
    for (const other of axis.variants) clearVariant(wrapper, other);
    applyVariant(wrapper, variant);
    // Read from a child of the provider, since that is where a component would be. Put in
    // before the wrapper goes in, so the page sees one insertion rather than two.
    const inner = document.createElement('div');
    wrapper.appendChild(inner);

    el.appendChild(wrapper);
    try {
      if (!getComputedStyle(inner).display) return null;
      return this.valuesAt(inner, tokens);
    } finally {
      wrapper.remove();
    }
  }

  /**
   * What this token resolves to under every value of an axis.
   *
   * Works by re-declaring the axis class on a nested probe host (the same
   * mechanism a nested density provider uses) and falls back to briefly
   * swapping the class on the owning ancestor when the tokens are declared with
   * a selector a nested element cannot match (`html.dark`, say).
   *
   * `alsoLikely` names other tokens that will probably be asked about in this context.
   * Swapping a class on `<html>` restyles the whole page twice over, which on a large app
   * costs more than everything else here put together, and it costs the same whether one
   * token is read while it is swapped or fifty. So they are all read at once. It is only
   * called when there is something to probe, and only ever fills the memo: a token it
   * misses is probed when it is asked for.
   *
   * Memoised per context, which is what makes it safe: a local override changes the
   * signature, so a scope with an override cannot read another scope's answer.
   */
  acrossAxis(el: Element, token: string, axis: Axis, alsoLikely?: () => Iterable<string>): Map<string, string> {
    const { across } = this.context(el);
    let memo = across.get(axis.name);
    if (!memo) across.set(axis.name, (memo = new Map()));
    const known = memo.get(token);
    if (known) return known;

    const wanted = new Set([token]);
    for (const other of alsoLikely?.() ?? []) if (!memo.has(other)) wanted.add(other);
    const found = this.probeAxis(el, [...wanted], axis);
    for (const [name, values] of found) memo.set(name, values);
    return found.get(token)!;
  }

  private probeAxis(el: Element, asked: string[], axis: Axis): Map<string, Map<string, string>> {
    const out = new Map(asked.map((token) => [token, new Map<string, string>()]));
    const record = (variant: Variant, values: Map<string, string>) => {
      for (const [token, value] of values) out.get(token)!.set(variant.raw, value);
    };

    // `mayMove` has only read the document's own rules, so it cannot speak for a shadow
    // root's, or for a token set in a `style` attribute.
    const unread = el.getRootNode() !== document || inlineTokens(el).size > 0;
    const fixed = unread ? [] : asked.filter((token) => !this.mayMove(token, axis));
    if (fixed.length) {
      const values = this.valuesAt(el, fixed);
      for (const variant of axis.variants) record(variant, values);
    }
    const tokens = asked.filter((token) => !fixed.includes(token));
    if (!tokens.length) return out;
    if (isSchemeAxis(axis)) {
      this.probeScheme(el, tokens, record);
      return out;
    }

    // `documentElement` when there is no owner, because a page sitting at the base
    // variant has nothing carrying the axis and still needs its other variants
    // probed. Getting this wrong is what made `padding: 20px` inside
    // `.override { --space-100: 20px }` report as locked to one density and "wrong at
    // compact, cosy", when the override pins it to 20px at every density and the
    // element renders correctly everywhere.
    const owner = this.axisOwner(el, axis);
    const target = owner ?? document.documentElement;
    const here = activeVariant(target, axis);

    // A local override between this element and wherever the axis is declared rules
    // the nested probe out entirely: the wrapper sits *inside* the element, so
    // whatever variant it carries re-declares the token underneath the override and
    // silently discards it. The variant has to be applied at or above the overriding
    // scope for the override to survive, which means swapping on an ancestor.
    //
    // Custom properties inherit, so comparing the computed value at each end answers
    // "is it re-declared in between" without touching the DOM or walking a single rule.
    const mine = getComputedStyle(el);
    const theirs = getComputedStyle(target);
    const swap = here ? tokens.filter((t) => mine.getPropertyValue(t) !== theirs.getPropertyValue(t)) : [];
    const overridden = new Set(swap);
    let nested = tokens.filter((t) => !overridden.has(t));

    for (const variant of nested.length ? axis.variants : []) {
      // Inside the element, not inside the theme provider: a component that
      // overrides a token locally (`--saltButton-height`, `--salt-spacing-100` on a
      // wrapper) must have that override reflected in every variant we report.
      const values = this.valuesNested(el, owner, axis, variant, nested);
      if (values) {
        record(variant, values);
        continue;
      }
      // Nothing renders inside this element, so ask from above for all of them.
      if (here) {
        for (const token of nested) overridden.add(token);
        swap.push(...nested);
      }
      nested = [];
      break;
    }

    // Re-declaring on a nested element did not move the value, so the token must
    // be declared against a selector only the ancestor can match (`html.dark`).
    if (owner) swap.push(...nested.filter((token) => new Set(out.get(token)!.values()).size < 2));
    if (!here || !swap.length) return out;

    const own = swap.filter((token) => overridden.has(token));
    if (own.length) record(here, this.valuesAt(el, own));

    this.swapThrough(target, axis, here, (variant) => record(variant, this.valuesAt(el, swap)));
    return out;
  }

  /**
   * Put `target` into every variant but the one it is in, calling `read` in each.
   *
   * Synchronously, so no frame is ever painted in the wrong variant, and in a `finally` so
   * a throw cannot leave the page stuck in it. Put back from a snapshot rather than by
   * re-applying `here`, which would reorder the class list, blank the value of a
   * presence-only attribute, and drop a second variant the owner also had.
   */
  private swapThrough(target: HTMLElement, axis: Axis, here: Variant, read: (variant: Variant) => void): void {
    const restore = snapshot(target, axis);
    try {
      for (const variant of axis.variants) {
        if (variant.raw === here.raw) continue;
        // An attribute about to be given another value is not taken off first, which would
        // put it back at the end of the element's attribute list.
        for (const other of axis.variants) {
          if (other.kind !== 'attr' || other.name !== variant.name) clearVariant(target, other);
        }
        applyVariant(target, variant);
        read(variant);
      }
    } finally {
      restore();
    }
  }

  /** Whether `renderedAcross` would answer from memory. */
  hasRendered(el: Element, axis: Axis): boolean {
    return this.renderedFor(el).has(axis.name);
  }

  /**
   * What `el` itself computes to for each of `props` in every variant but the current one,
   * by variant and then property.
   *
   * This is the claim a locked finding makes, measured. It restyles the page once per
   * variant, so it is for elements where some rule gives a reason to doubt the claim.
   */
  renderedAcross(el: Element, axis: Axis, props: readonly string[]): Map<string, Map<string, string>> {
    const memo = this.renderedFor(el);
    const known = memo.get(axis.name);
    if (known) return known;

    const out = new Map<string, Map<string, string>>();
    const read = (variant: Variant) => {
      const cs = getComputedStyle(el);
      const values = new Map(props.map((prop) => [prop, cs.getPropertyValue(prop)]));
      // A property that transitions still has its old value now, and says where it is going.
      for (const animation of el.getAnimations()) {
        if (!(animation instanceof CSSTransition) || !values.has(animation.transitionProperty)) continue;
        const end = (animation.effect as KeyframeEffect | null)?.getKeyframes().at(-1);
        const name = animation.transitionProperty.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        if (typeof end?.[name] === 'string') values.set(animation.transitionProperty, end[name]);
      }
      out.set(variant.raw, values);
    };

    if (isSchemeAxis(axis)) {
      const other = SCHEME_VARIANTS[opposite(currentScheme())];
      inOtherScheme(sitesIn(this.stylesAbove(el)), true, () => read(other));
    } else {
      const target = this.axisOwner(el, axis) ?? document.documentElement;
      const here = activeVariant(target, axis);
      if (here) this.swapThrough(target, axis, here, read);
    }
    memo.set(axis.name, out);
    return out;
  }

  private renderedFor(el: Element): Map<string, Map<string, Map<string, string>>> {
    const witness = `${witnessOf(el)}${el.matches(':hover')}${el.matches(':focus')}${this.schemeAxis ? currentScheme() : ''}`;
    let known = this.rendered.get(el);
    if (known?.witness !== witness) this.rendered.set(el, (known = { witness, axes: new Map() }));
    return known.axes;
  }

  /**
   * There is no element to nest that would be in the other scheme, so the page is put into
   * it for as long as the reading takes. That also means every override on the way down to
   * `el` applies as it would, with none of the reasoning an axis carried by a class needs.
   */
  private probeScheme(el: Element, tokens: string[], record: (variant: Variant, values: Map<string, string>) => void): void {
    const here = currentScheme();
    record(SCHEME_VARIANTS[here], this.valuesAt(el, tokens));

    const styles = this.stylesAbove(el);
    // Only `light-dark()` and the system colours care what `color-scheme` is.
    this.pinsRoot ??=
      this.collected.skippedSheets.length > 0 ||
      [...this.collected.declarationsByToken].some(([token, rules]) =>
        rules.some((rule) => SCHEME_DEPENDENT.test(rule.style.getPropertyValue(token))),
      );
    const values = inOtherScheme(sitesIn(styles), this.pinsRoot || styles.length > 1, () => this.valuesAt(el, tokens));
    if (values) record(SCHEME_VARIANTS[opposite(here)], values);
    else this.refused = true;
  }

  /** The nearest ancestor that carries one of an axis's variants. */
  axisOwner(el: Element, axis: Axis): HTMLElement | null {
    if (isSchemeAxis(axis)) return document.documentElement;
    for (let node: Element | null = el; node; node = parentOf(node)) {
      if (axis.variants.some((v) => matchesVariant(node!, v))) return node as HTMLElement;
    }
    return null;
  }

  /** Switch an axis in the live page so the consequence is visible, not described. */
  flip(el: Element, axis: Axis, variant: Variant): boolean {
    if (isSchemeAxis(axis)) return this.flipScheme(variant.name as Scheme);
    const owner = this.axisOwner(el, axis);
    if (!owner) return false;
    for (const other of axis.variants) clearVariant(owner, other);
    applyVariant(owner, variant);
    this.invalidate();
    return true;
  }

  private flipScheme(to: Scheme): boolean {
    // Everywhere, not just above the element that was asked about, or half the page switches.
    const roots: ShadowRoot[] = [];
    const visit = (root: Document | ShadowRoot) => {
      for (const el of root.querySelectorAll('*')) {
        if (!el.shadowRoot || isTooling(el)) continue;
        roots.push(el.shadowRoot);
        visit(el.shadowRoot);
      }
    };
    visit(document);
    const taken = holdScheme(to, sitesIn([this.collected, ...roots.map((root) => this.shadow(root))]));
    if (!taken) this.refused = true;
    this.sync(this.collected);
    this.invalidate();
    return taken;
  }

  /**
   * Undo a flip of the colour scheme, if there is one.
   *
   * A class that was flipped is the app's own, and the app can flip it back. This is xray's
   * own edit to the page's stylesheets, so xray has to undo it before it goes away.
   */
  release(): void {
    releaseScheme();
    this.sync(this.collected);
    this.invalidate();
  }

  invalidate(): void {
    this.contexts.clear();
    this.resolutions.clear();
    this.seen = new WeakMap();
    this.rendered = new WeakMap();
  }
}

const sitesIn = (styles: Collected[]): SchemeSites[] => styles.flatMap(({ scheme }) => (scheme ? [scheme] : []));

/**
 * Every class and attribute from `el` to the root, plus the inherited state a signature
 * depends on. Cheap enough to rebuild on every lookup, and different whenever the element
 * could have moved to another context by any route short of a stylesheet changing, which
 * is what `invalidate` is for.
 */
function witnessOf(el: Element): string {
  const cs = getComputedStyle(el);
  let out = `${cs.colorScheme};${cs.fontSize}`;
  for (let node: Element | null = el; node; node = parentOf(node)) {
    out += '<';
    for (const attr of node.attributes) out += `${attr.name}=${attr.value};`;
  }
  return out;
}

/** Custom properties set by a `style` attribute on `el` or anything above it. */
function inlineTokens(el: Element): Set<string> {
  const out = new Set<string>();
  for (let node: Element | null = el; node; node = parentOf(node)) {
    if (!node.getAttribute('style')?.includes('--')) continue;
    const { style } = node as HTMLElement;
    for (let i = 0; i < style.length; i++) {
      const prop = style.item(i);
      if (prop.startsWith('--')) out.add(prop);
    }
  }
  return out;
}
