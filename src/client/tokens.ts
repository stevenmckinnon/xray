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

import { asColor, channelTokens } from './channels.js';
import { colorDistance, parseColor, type Lab } from './color.js';
import { collectRules, inlineStyle, native, rightmostCompound, specifiedValue, splitSelectorList, type Collected, type CollectedRule } from './cssom.js';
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
import { keepScroll, listenForScrolling, stopListeningForScrolling, untilSettled, type Hold } from './scroll.js';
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
  /** The code that uses this token, where `var(--name)` alone is not a value: `hsl(var(--name))`. */
  usage?: string;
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

/** A value written in a stylesheet, to look for among the tokens. */
export type Literal = { px: number } | { lab: Lab };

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
  /** The system's scheme that its tokens are written for when no condition asks for another. */
  unasked?: Scheme;
}

/**
 * The variant of `axis` that holds when nothing asks for another, if it has one.
 *
 * On the system's own axis that is the scheme no override is written for, since `:root {}
 * @media (prefers-color-scheme: dark) { :root {} }` is light as much as `:root {} .dark {}` is.
 *
 * A page with a class for each and the system for a default has the second kind inside the
 * first: take the classes away with the system in dark, and what is left is dark. There the
 * variant that says it is light stands in.
 */
export function baseOf(axis: Axis): Variant | undefined {
  if (isSchemeAxis(axis)) return axis.unasked && axis.variants.find((v) => v.name === axis.unasked);
  const base = axis.variants.find((v) => v.kind === 'base');
  if (!base || !axis.unasked || axis.unasked === currentScheme()) return base;
  const said = new RegExp(`(?:^|[^a-z])${axis.unasked}(?:[^a-z]|$)`, 'i');
  return axis.variants.find((v) => v !== base && said.test(v.value ?? v.name)) ?? base;
}

/** The two values of `prefers-color-scheme`, written as the condition each stands for. */
const SCHEME_VARIANTS: Record<Scheme, Variant> = {
  light: { raw: '(prefers-color-scheme: light)', kind: 'scheme', name: 'light', value: null, label: 'light' },
  dark: { raw: '(prefers-color-scheme: dark)', kind: 'scheme', name: 'dark', value: null, label: 'dark' },
};

export const isSchemeAxis = (axis: Axis): boolean => axis.variants[0]?.kind === 'scheme';

/**
 * `el`, safe to read any number of properties off: `native` for the whole element.
 *
 * Only a form answers for something other than itself, so only a form is wrapped. For
 * reading and calling methods on, not for handing to the browser as an element.
 */
export function bare<T extends Element>(el: T): T {
  if (!(el instanceof HTMLFormElement)) return el;
  return new Proxy(el, {
    get(form, key) {
      const value: unknown = key === 'style' ? inlineStyle(form) : native(form, key as keyof Element);
      return typeof value === 'function' ? value.bind(form) : value;
    },
  });
}

/**
 * The next element up, stepping over shadow boundaries onto the host.
 *
 * `parentElement` returns null at the top of a shadow root, so a web component's
 * internals would never find the theme provider that wraps the component.
 */
export function parentOf(el: Element): Element | null {
  const { parentElement, parentNode } = bare(el);
  if (parentElement) return parentElement;
  return parentNode instanceof ShadowRoot ? parentNode.host : null;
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
  return Element.prototype.hasAttribute.call(el, 'data-xray') || DEV_HOSTS.has(bare(el).localName);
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
  if (variant.kind === 'class') bare(el).classList.add(variant.name);
  else bare(el).setAttribute(variant.name, variant.value ?? '');
}

export function clearVariant(el: HTMLElement, variant: Variant): void {
  if (variant.kind === 'base' || variant.kind === 'scheme') return;
  if (variant.kind === 'class') bare(el).classList.remove(variant.name);
  else bare(el).removeAttribute(variant.name);
}

/** What a flipped element's attributes said, by what they come to, so it can say it again. */
const spellings = new WeakMap<Element, Map<string, string | null>>();

/**
 * Put `owner` into `variant` of `axis` for the person to look at.
 *
 * Taking a class out and adding it again moves it to the end of the list and tidies the
 * spaces, and a presence-only attribute loses its value. So each state the element has been
 * seen in is kept as it was written, and going back to one puts that back.
 */
export function wearVariant(owner: HTMLElement, axis: Axis, variant: Variant): void {
  const node = bare(owner);
  const known = spellings.get(owner) ?? new Map<string, string | null>();
  spellings.set(owner, known);
  const worn = axis.variants.find((v) => matchesVariant(owner, v)) ?? BASE_VARIANT;

  // An attribute goes by the variant it was seen in. `data-theme="light"` is one that no rule
  // need mention, and is what to go back to all the same.
  for (const name of new Set(axis.variants.flatMap((v) => (v.kind === 'attr' ? [v.name] : [])))) {
    const now = node.getAttribute(name);
    known.set(`${worn.raw} ${name}`, now);
    const before = known.get(`${variant.raw} ${name}`);
    const next = before !== undefined ? before : variant.kind === 'attr' && variant.name === name ? (variant.value ?? '') : null;
    if (next === now) continue;
    if (next === null) node.removeAttribute(name);
    else node.setAttribute(name, next);
  }

  const classes = axis.variants.filter((v) => v.kind === 'class');
  if (!classes.length) return;
  const meaning = () => `class ${[...node.classList].sort().join(' ')}`;
  known.set(meaning(), node.getAttribute('class'));
  for (const other of classes) if (other.name !== variant.name) clearVariant(owner, other);
  if (variant.kind === 'class') applyVariant(owner, variant);
  const before = known.get(meaning());
  if (before === undefined || before === node.getAttribute('class')) return;
  if (before === null) node.removeAttribute('class');
  else node.setAttribute('class', before);
}

export function matchesVariant(el: Element, variant: Variant): boolean {
  if (variant.kind === 'base' || variant.kind === 'scheme') return false;
  try {
    return bare(el).matches(variant.raw);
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
const CLASS_IN_SELECTOR = /\.((?:\\.|[-_a-zA-Z\u00a0-\uffff])(?:\\.|[-\w\u00a0-\uffff])*)/y;

/**
 * `md\:ms-4` \u2192 `md:ms-4`.
 *
 * The escaped form is what a selector needs; the plain form is what `classList`
 * needs. Only single-character escapes are unwound, which is what CSS tooling
 * emits \u2014 a numeric escape like `\3a ` would survive as-is and simply fail to
 * match, rather than matching the wrong thing.
 */
const unescapeClass = (name: string) => name.replace(/\\(.)/g, '$1');
const ATTR_IN_SELECTOR = /\[\s*([-\w]+)\s*(?:([~^$*|]?=)\s*("[^"]*"|'[^']*'|[^\]\s]*))?\s*[iIsS]?\s*\]/y;
const PSEUDO_IN_SELECTOR = /::?([-\w]+)(\()?/y;

const classVariant = (escaped: string): Variant => {
  // `raw` keeps the escapes, because that is what `matches()` needs; `name` and
  // `label` drop them, because that is what `classList` and a human need.
  const plain = unescapeClass(escaped);
  return { raw: `.${escaped}`, kind: 'class', name: plain, value: null, label: plain };
};

function attrVariant(name: string, op: string | undefined, rawValue: string | undefined): Variant | null {
  const pinned = rawValue?.replace(/^["']|["']$/g, '');
  // These two hold more than one thing, and most of it is not the theme's. Applying a
  // variant that set or removed either would take the rest of it away, so nothing written
  // against the whole attribute can be one. `~=` names a single class, which can.
  if (/^(?:class|style)$/i.test(name)) {
    return op === '~=' && pinned && /^[-_a-z][-\w]*$/i.test(pinned) ? classVariant(pinned) : null;
  }
  // Only equality pins a value we can reproduce; `[data-x]` alone is presence.
  const value = op === '=' && pinned ? pinned : null;
  return {
    raw: value === null ? `[${name}]` : `[${name}="${value}"]`,
    kind: 'attr',
    name,
    value,
    label: value ?? name,
  };
}

/** The class and attribute conditions a selector imposes. */
interface Conditions {
  /** Those that have to hold. */
  on: Map<string, Variant>;
  /** Those that must not: the `.dark` in `:root:not(.dark)`. */
  off: Map<string, Variant>;
  /** The part of `on` that is about the element the rule applies to. */
  subject: Map<string, Variant>;
  /** Pairs of `on` that one element has to meet at once, as in `.btn.active`. */
  together: [string, string][];
}

/** Where the bracket opened at `s[from]` closes, stepping over quotes and escapes. */
function closing(s: string, from: number): number {
  let depth = 0;
  let quote = '';
  for (let i = from; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\') i++;
    else if (quote) quote = ch === quote ? '' : quote;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && --depth === 0) return i;
  }
  return s.length;
}

function conditionsIn(selector: string): Conditions {
  const out: Conditions = { on: new Map(), off: new Map(), subject: new Map(), together: [] };
  // What the compound being read asks for. The options of an `:is()` are one entry between
  // them, because meeting one of them says nothing about the others.
  let compound: Variant[][] = [];
  const ask = (options: Variant[]) => {
    for (const earlier of compound.flat()) {
      for (const v of options) if (v.raw !== earlier.raw) out.together.push([earlier.raw, v.raw]);
    }
    compound.push(options);
  };
  const at = (pattern: RegExp, i: number) => {
    pattern.lastIndex = i;
    return pattern.exec(selector);
  };

  for (let i = 0; i < selector.length; ) {
    const ch = selector[i]!;
    let next = i + 1;
    if (ch === '\\') {
      next = i + 2;
    } else if (ch === '.') {
      const m = at(CLASS_IN_SELECTOR, i);
      if (m) {
        const variant = classVariant(m[1]!);
        out.on.set(variant.raw, variant);
        ask([variant]);
        next = i + m[0].length;
      }
    } else if (ch === '[') {
      const m = at(ATTR_IN_SELECTOR, i);
      const variant = m && attrVariant(m[1]!, m[2], m[3]);
      if (variant) {
        out.on.set(variant.raw, variant);
        ask([variant]);
      }
      next = m ? i + m[0].length : closing(selector, i) + 1;
    } else if (ch === ':') {
      const m = at(PSEUDO_IN_SELECTOR, i);
      if (m) next = i + m[0].length;
      if (m?.[2]) {
        const end = closing(selector, next - 1);
        const pseudo = m[1]!.toLowerCase();
        const inner = splitSelectorList(selector.slice(next, end)).map(conditionsIn);
        const [on, off] = pseudo === 'not' ? [out.off, out.on] : [out.on, out.off];
        for (const part of inner) {
          for (const [raw, v] of part.on) on.set(raw, v);
          for (const [raw, v] of part.off) off.set(raw, v);
          // `:has()` is about something further down.
          if (pseudo !== 'not' && pseudo !== 'has') out.together.push(...part.together);
        }
        if (pseudo !== 'not' && pseudo !== 'has') ask(inner.flatMap((part) => [...part.subject.values()]));
        next = end + 1;
      }
    } else if (/[\s>+~]/.test(ch)) {
      while (next < selector.length && /[\s>+~]/.test(selector[next]!)) next++;
      if (next < selector.length) compound = [];
    }
    i = next;
  }
  for (const v of compound.flat()) out.subject.set(v.raw, v);
  return out;
}

/**
 * Parse a user-supplied axis value: `dark`, `.dark`, `html.dark`, `[data-mode=dark]`, or
 * `:root` for the absence of the others. Null for one that names no single class or
 * attribute xray could switch.
 */
export function parseVariant(raw: string): Variant | null {
  const trimmed = raw.trim();
  if (trimmed === ':root') return { ...BASE_VARIANT };
  if (/[.[\s]/.test(trimmed)) {
    const { on } = conditionsIn(trimmed);
    return on.size === 1 ? [...on.values()][0]! : null;
  }
  return trimmed ? classVariant(trimmed.replace(/[^-\w\\\u00a0-\uffff]/g, '\\$&')) : null;
}

/** An axis the user described, one string per variant. */
export function configuredAxis(name: string, values: string[], tokens: Iterable<string>): Axis {
  const variants = new Map<string, Variant>();
  for (const value of values) {
    const variant = parseVariant(value);
    if (variant) variants.set(variant.raw, variant);
  }
  // `['dark']` means dark or not. One variant has nothing to differ from.
  if (variants.size === 1 && !variants.has(BASE_VARIANT.raw)) {
    return { name, variants: [{ ...BASE_VARIANT }, ...variants.values()], tokens: new Set(tokens) };
  }
  return { name, variants: [...variants.values()], tokens: new Set(tokens) };
}

/** The variants of `axis` that no rule in `collected` is written against. */
export function unmentioned(axis: Axis, collected: Collected): Variant[] {
  const missing = new Map(axis.variants.filter((v) => v.kind !== 'base').map((v) => [v.raw, v]));
  for (const { selector } of collected.rules) {
    if (!missing.size) break;
    if (!/[.[]/.test(selector)) continue;
    const { on, off } = conditionsIn(selector);
    for (const raw of missing.keys()) if (on.has(raw) || off.has(raw)) missing.delete(raw);
  }
  return [...missing.values()];
}

const SEPARATOR = /[-_:]/;

/**
 * What every name starts with, cut back to where a word ends. `theme-dark` and `theme-dim`
 * share `theme-` and not `theme-d`; `dark` and `dim` share nothing.
 */
function sharedStem(names: string[]): string {
  const first = names[0] ?? '';
  let end = first.length;
  for (const name of names) {
    let i = 0;
    while (i < end && name[i] === first[i]) i++;
    end = i;
  }
  for (; end > 0; end--) {
    if (SEPARATOR.test(first[end - 1]!)) break;
    // `themeDark` and `themeDim`, or `theme` and `theme-dark`.
    const word = /[^A-Z]/.test(first[end - 1]!);
    if (names.every((n) => n.length === end || SEPARATOR.test(n[end]!) || (word && /[A-Z]/.test(n[end]!)))) break;
  }
  return first.slice(0, end);
}

/** What to call the axis: the attribute its variants set, or what their names share. */
function axisLabel(variants: Variant[]): string {
  if (variants.length === 1) return variants[0]!.label;
  const attr = variants.find((v) => v.kind === 'attr');
  if (attr) return attr.name.replace(/^data-/, '');
  const common = sharedStem(variants.map((v) => v.label)).replace(/[-_:]+$/, '');
  if (common.length < 3) return variants.map((v) => v.label).join('|');
  const last = common.split(/[-_:]/).pop()!;
  return last.length > 1 ? last : common;
}

/** Trim a shared prefix off each label so chips read `high` not `salt-density-high`. */
function shortenLabels(variants: Variant[]): Variant[] {
  if (variants.length < 2 || variants.some((v) => v.kind !== 'class')) return variants;
  const stem = sharedStem(variants.map((v) => v.label)).length;
  if (stem < 3) return variants;
  return variants.map((v) => ({ ...v, label: v.label.slice(stem).replace(/^[-_:]+/, '') || v.label }));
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
  return surveyAxes(collected, minTokens).axes;
}

/** Something that looked like an axis, and why it is not treated as one. */
export interface DismissedAxis {
  axis: Axis;
  why: string;
}

/** The axes in a document, and what was taken for one until it was looked at closely. */
export function surveyAxes(
  collected: Collected,
  minTokens = AXIS_MIN_TOKENS,
): { axes: Axis[]; dismissed: DismissedAxis[] } {
  const byClassSet = new Map<string, Candidate>();
  /** Axes some rule selects whatever the colour scheme is. */
  const anchored = new Set<Axis>();

  // Both answers are properties of the rule, not of the token, and a theme block declares
  // hundreds of tokens under one selector. Working them out per token made this quadratic
  // in the size of a theme.
  const conditions = new Map<CollectedRule, Conditions>();
  const declared = new Map<CollectedRule, Map<string, string[]>>();
  const conditionsOf = (rule: CollectedRule) => {
    let found = conditions.get(rule);
    if (!found) conditions.set(rule, (found = conditionsIn(rule.selector)));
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

  let alone: Set<string> | null = null;
  /** Whether a condition gives some token a value by itself, with nothing else asked for. */
  const standsAlone = (raw: string): boolean => {
    if (!alone) {
      alone = new Set();
      for (const rules of collected.declarationsByToken.values()) {
        if (rules.length < 2) continue;
        for (const { on } of rules.map(conditionsOf)) if (on.size === 1) alone.add([...on.keys()][0]!);
      }
    }
    return alone.has(raw);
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
    const shared = new Set(conditionSets[0]?.on.keys() ?? []);
    for (const { on } of conditionSets.slice(1)) {
      for (const raw of [...shared]) if (!on.has(raw)) shared.delete(raw);
    }
    const distinguishing = new Map<string, Variant>();
    let hasBase = false;
    // So is the `.card` of `.card.compact`, beside a `:root` that has neither.
    const beside = companionsIn(conditionSets, shared, standsAlone);
    const context = new Set(shared);
    for (const raw of beside) if (conditionSets.every(({ on }) => on.size === shared.size || on.has(raw))) context.add(raw);
    for (const { on, off } of conditionSets) {
      let distinguishingHere = 0;
      for (const [raw, variant] of on) {
        if (shared.has(raw) || beside.has(raw)) continue;
        distinguishing.set(raw, variant);
        distinguishingHere++;
      }
      // `:root:not(.dark)` says that `.dark` is an axis as plainly as `.dark` does, and
      // that this is what the page looks like without it.
      for (const [raw, variant] of off) if (!shared.has(raw)) distinguishing.set(raw, variant);
      // This rule is the unqualified one: `:root`, or `.salt-theme` alone.
      if (distinguishingHere === 0) hasBase = true;
    }
    if (distinguishing.size === 0) continue;
    if (distinguishing.size + (hasBase ? 1 : 0) < 2) continue; // a modifier, not an axis

    const variants = [...distinguishing.values()].sort((a, b) => a.raw.localeCompare(b.raw));
    if (hasBase) variants.unshift({ ...BASE_VARIANT });
    const key = variants.map((v) => v.raw).join('|');
    let axis = byClassSet.get(key);
    if (axis) {
      axis.tokens.add(token);
      for (const raw of axis.context) if (!context.has(raw)) axis.context.delete(raw);
    } else {
      axis = {
        name: axisLabel(variants.filter((v) => v.kind !== 'base')),
        variants: shortenLabels(variants),
        tokens: new Set([token]),
        context,
      };
      byClassSet.set(key, axis);
    }
    // The class in `@media (prefers-color-scheme: dark) { :root:not(.light) { … } }` is a
    // way out of the system setting, not a theme. On its own it is not an axis, and would
    // only be mistaken for one with the system in dark.
    if (anchored.has(axis)) continue;
    const names = ({ on, off }: Conditions) => on.size > shared.size || [...off.keys()].some((raw) => !shared.has(raw));
    if (rules.some((rule, i) => !rule.schemeOnly && names(conditionSets[i]!))) anchored.add(axis);
  }

  const bulky = [...byClassSet.values()]
    .filter((a) => a.tokens.size >= minTokens && anchored.has(a))
    .sort((a, b) => b.tokens.size - a.tokens.size);

  const overlaps = findOverlaps(bulky, collected, conditionsOf, declaredBy);
  const real: Axis[] = [];
  const components = new Map<string, Axis[]>();
  const dismiss = (axis: Axis, why: string) => {
    const others = components.get(why);
    if (others) others.push(axis);
    else components.set(why, [axis]);
  };
  const readers = readersIn(collected.rules);
  for (const { theme, others } of sortVariants(bulky, collected, conditionsOf)) {
    for (const [why, axis] of others) dismiss(axis, why);
    if (!theme) continue;
    if (isComponent(theme, collected, readers, overlaps, conditionsOf)) {
      dismiss(theme, 'only the component that sets these tokens reads them, so they are its variants and not a theme');
    } else real.push(...separate(theme, bulky, overlaps));
  }

  const axes = mergeOverlapping(real, overlaps);
  const dismissed = [...components].flatMap(([why, found]) => mergeOverlapping(found, NO_OVERLAPS).map((axis) => ({ axis, why })));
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
  const named = dedupeNames(axes);
  for (const axis of named) {
    const unasked = unaskedScheme(collected, axis.tokens);
    if (unasked) axis.unasked = unasked;
  }
  return { axes: named, dismissed };
}

/** A set of conditions that disagree about some tokens, before anything has been made of it. */
interface Candidate extends Axis {
  /** Conditions every rule for a variant has: `.btn` in `.btn[data-variant=danger]`. */
  context: Set<string>;
}

/**
 * Conditions that are only there to say which element a variant goes on: the `.card` of
 * `.card.compact`, where the page has no `.card` or `.compact` that sets the token alone.
 *
 * Taken for a variant, `.card` would be offered as an alternative to `.compact`, and choosing
 * either would take off the other, which is no state that the stylesheet has a rule for.
 */
function companionsIn(sets: Conditions[], shared: Set<string>, elsewhere: (raw: string) => boolean): Set<string> {
  const out = new Set<string>();
  /** Whether a rule for this token asks for nothing else, apart from what they all ask for. */
  const isOnly = (only: string) => sets.some(({ on }) => on.has(only) && [...on.keys()].every((raw) => raw === only || shared.has(raw)));
  const standsAlone = (raw: string) => isOnly(raw) || elsewhere(raw);
  // Once each: a theme can be hundreds of rules under one `.app.dark`.
  const found = new Map<string, [Variant, Variant]>();
  for (const { on, together } of sets) {
    for (const [a, b] of together) {
      if (!shared.has(a) && !shared.has(b) && on.has(a) && on.has(b)) found.set(`${a} ${b}`, [on.get(a)!, on.get(b)!]);
    }
  }
  const pairs = [...found.values()];
  /** `.blue.dark` and `.red.dark` make `.blue` one of a set, unless there is a `.dark` with neither. */
  const varies = (a: Variant, b: Variant): boolean =>
    pairs.some((pair) => pair.some((v) => v.raw === b.raw) && pair.every((v) => v.raw !== a.raw)) && !isOnly(b.raw);

  for (const [first, second] of pairs) {
    const worded = [first, second].filter(themeWording);
    if (worded.length === 2) continue;
    if (worded.length === 1) {
      const other = worded[0] === first ? second : first;
      if (!standsAlone(other.raw) && !varies(other, worded[0]!)) out.add(other.raw);
    } else if (!standsAlone(first.raw) && !standsAlone(second.raw)) {
      // Nothing in the names to go by, so by which has others like it, or else by the order
      // they are written in.
      const [a, b] = [varies(first, second), varies(second, first)];
      if (a !== b) out.add((a ? second : first).raw);
      else if (!a) out.add(first.raw);
    }
  }
  return out;
}

/** Pairs of variants, by `raw`, that can be in force at once and so are not alternatives. */
type Overlaps = Map<string, Set<string>>;
const NO_OVERLAPS: Overlaps = new Map();

/**
 * Which variants one element carries together.
 *
 * `<html class="dark compact">` settles that `.dark` and `.compact` are two axes, however
 * many tokens they share, and `<button class="btn btn-primary">` that `.btn` is not an
 * alternative to `.btn-primary`. A selector that asks for both of one element says so too.
 *
 * Two spellings of one variant are the exception. `class="dark" data-theme="dark"` is what
 * a page looks like when its libraries disagree about how to say it.
 */
function findOverlaps(
  candidates: Axis[],
  collected: Collected,
  conditionsOf: (rule: CollectedRule) => Conditions,
  declaredBy: (rule: CollectedRule, token: string) => string[],
): Overlaps {
  const overlaps: Overlaps = new Map();
  const variants = new Map<string, Variant>();
  const tokens = new Set<string>();
  for (const candidate of candidates) {
    for (const v of candidate.variants) if (v.kind !== 'base') variants.set(v.raw, v);
    for (const token of candidate.tokens) tokens.add(token);
  }

  /** What each condition gives each token. */
  const given = new Map<string, Map<string, Set<string>>>([...variants.keys()].map((raw) => [raw, new Map()]));
  const rules = new Set<CollectedRule>();
  for (const token of tokens) {
    for (const rule of collected.declarationsByToken.get(token) ?? []) {
      rules.add(rule);
      for (const raw of conditionsOf(rule).on.keys()) {
        const values = given.get(raw);
        if (!values) continue;
        let set = values.get(token);
        if (!set) values.set(token, (set = new Set()));
        for (const value of declaredBy(rule, token)) set.add(value);
      }
    }
  }
  const synonyms = (a: Variant, b: Variant): boolean => {
    if ((a.value ?? a.name) === (b.value ?? b.name)) return true;
    const [forA, forB] = [given.get(a.raw)!, given.get(b.raw)!];
    if (!forA.size || forA.size !== forB.size) return false;
    for (const [token, values] of forA) {
      const others = forB.get(token);
      if (others?.size !== values.size || [...values].some((value) => !others.has(value))) return false;
    }
    return true;
  };
  const judged = new Set<string>();
  const direct: [Variant, Variant][] = [];
  const mark = (a: string, b: string) => {
    for (const [from, to] of [[a, b], [b, a]] as const) {
      const known = overlaps.get(from);
      if (known) known.add(to);
      else overlaps.set(from, new Set([to]));
    }
  };
  const together = (a: string, b: string) => {
    if (a === b || judged.has(`${a} ${b}`) || !variants.has(a) || !variants.has(b)) return;
    judged.add(`${a} ${b}`).add(`${b} ${a}`);
    const pair: [Variant, Variant] = [variants.get(a)!, variants.get(b)!];
    if (synonyms(...pair)) return;
    mark(a, b);
    direct.push(pair);
  };

  for (const rule of rules) for (const [a, b] of conditionsOf(rule).together) together(a, b);

  const carried = new Map<Element, string[]>();
  for (const { raw } of variants.values()) {
    for (const el of carriers(raw, collected)) {
      const others = carried.get(el);
      if (!others) carried.set(el, [raw]);
      else {
        for (const other of others) together(raw, other);
        others.push(raw);
      }
    }
  }

  // The page shows one value of each axis at a time. If `.light` is worn with `.compact`,
  // then `.dark` could be too, and so could `.cosy`.
  const worn = new Map([...overlaps].map(([raw, others]) => [raw, new Set(others)]));
  const stems = new Map<string, [Variant, number][]>();
  const alternatives = (v: Variant, beside: Variant): Variant[] => {
    if (v.kind === 'attr') return [...variants.values()].filter((o) => o.kind === 'attr' && o.name === v.name);
    let kin = stems.get(v.raw);
    if (!kin) {
      kin = [...variants.values()]
        .filter((o) => o.kind === 'class' && o !== v)
        .map((o): [Variant, number] => [o, sharedStem([v.name, o.name]).length]);
      stems.set(v.raw, kin);
    }
    const common = beside.kind === 'class' ? sharedStem([v.name, beside.name]).length : 0;
    const alike = kin.filter(([, stem]) => stem >= 3 && stem > common);
    const mode = MODE_NAME.test(v.name) && !MODE_NAME.test(beside.name);
    // Classes that share a stem and are worn together anyway, as modifiers are, are not
    // the values of one thing.
    const loose = alike.some(([o]) => worn.get(v.raw)?.has(o.raw));
    return [
      v,
      ...kin
        .filter(([o, stem]) => (mode && MODE_NAME.test(o.name)) || (!loose && stem >= 3 && stem > common))
        .map(([o]) => o),
    ];
  };
  for (const [a, b] of direct) {
    if (a.kind === 'attr' && b.kind === 'attr' && a.name === b.name) continue;
    const beside = alternatives(b, a);
    for (const x of alternatives(a, b)) {
      const known = overlaps.get(x.raw);
      for (const y of beside) if (x !== y && !known?.has(y.raw) && !synonyms(x, y)) mark(x.raw, y.raw);
    }
  }
  return overlaps;
}

/** The elements that meet a condition now. None where there is no page, as in a unit test. */
function carriers(raw: string, { root }: Collected): Iterable<Element> {
  try {
    return root?.querySelectorAll(raw) ?? [];
  } catch {
    return [];
  }
}

/** Whether a class is written as a kind of `block`: `btn-primary` and `btn--primary` are, of `btn`. */
const isKindOf = (name: string, block: string) => name.startsWith(block) && /^[-_]/.test(name.slice(block.length));

/** The part of a class name before its first separator: `dropdown` for `dropdown-item`. */
const firstWord = (name: string) => name.split(/[-_]/)[0]!;

/** `darkMode`, `dark-mode` and `dark_mode` are the words `dark` and `mode`. */
const wordsOf = (name: string): string[] =>
  name
    .replace(/([a-z\d])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z\d\u00a0-\uffff]+/)
    .filter(Boolean);

/** Words for a theme or a density itself: `density` in `.salt-density-high`. */
const AXIS_WORD = /theme|scheme|density/;
/** Words that are only that where something follows. `.btn-brand` is a button, `.brand-acme` is not. */
const AXIS_LEAD = new Set(['appearance', 'brand', 'contrast', 'mode', 'palette', 'skin']);
/** Words for one state of a theme or a density, wherever they stand. */
const STATE_WORD = new Set([
  'light', 'lighter', 'dark', 'darker', 'day', 'night', 'dim', 'dimmed', 'sepia',
  'compact', 'comfortable', 'condensed', 'cosy', 'cozy', 'dense', 'relaxed', 'spacious', 'touch',
]);
/** What a token is for. `.color-dark` is not a variant of a component called `color`. */
const PURPOSE_WORD = new Set([
  'accent', 'background', 'border', 'color', 'colour', 'font', 'foreground', 'primary', 'radius', 'root',
  'secondary', 'shadow', 'size', 'space', 'spacing', 'surface', 'text',
]);

/** How plainly a condition is written as a theme or density: by naming the axis, by naming a state of it, or not. */
function themeWording({ kind, name, value }: Variant): 'axis' | 'state' | null {
  const words = wordsOf(name);
  const lead = kind === 'attr' ? words : words.slice(0, -1);
  if (words.some((w) => AXIS_WORD.test(w)) || lead.some((w) => AXIS_LEAD.has(w))) return 'axis';
  const all = value === null ? words : [...words, ...wordsOf(value)];
  return all.some((w) => STATE_WORD.has(w) || AXIS_LEAD.has(w)) ? 'state' : null;
}

/** A selector that puts a condition on the page element itself: `html.ocean`, `:root:not(.ocean)`. */
const PAGE_COMPOUND = /(?:^|[\s>+~,(])(?::root|html|body)(?=[.:[])((?:\[[^\]]*\]|[^\s>+~,])*)/g;

/** Fewer tokens than this, however large a part of the palette, could be a component's. */
const PALETTE_SIZE = 6;
/** On a page with less than this in it, being round most of it says nothing. */
const WRAPPER_SIZE = 20;

export const UNSURE =
  'nothing shows whether these are a theme or the variants of a component, so no value is reported against them. ' +
  'If it is a theme, name it in the `axes` option, along with every other axis you want checked';

/**
 * Tell the variants of the page from those of its components, condition by condition.
 *
 * One candidate can hold both: a callout whose colours also change in dark mode is declared
 * under `.callout-info`, `.callout-warn` and `.dark`. Being wrong costs more one way than the
 * other. A component taken for a theme makes a false alarm of every hardcoded value in it,
 * and a theme taken for a component can be put right with the `axes` option. So a condition
 * is a theme's only where something says so:
 *
 * - it is on `<html>` or `<body>`, or a selector puts it there;
 * - it is written in the words for a theme or a density, and the tokens are not named after
 *   the component it is a kind of, as in `.navbar-dark { --navbar-bg: … }`;
 * - it sets `color-scheme` with the tokens, or gives them what the system's setting does;
 * - or it resets most of the palette, or is round most of the page, with no other like it
 *   on show at the same time.
 *
 * Who reads the tokens is no help here: `.title` and `.body` read what `.card-blue` sets,
 * and look no different from things that read a theme. What sits on the page together is
 * only used against a condition that has no wording to go by, because a page can show a
 * light section and a dark one at once.
 */
function sortVariants(
  candidates: Candidate[],
  collected: Collected,
  conditionsOf: (rule: CollectedRule) => Conditions,
): { theme: Candidate | null; others: [why: string, axis: Axis][] }[] {
  const { root, tokenNames, declarationsByToken } = collected;
  const page = (root && 'body' in root ? [root.documentElement, root.body] : []).filter((el) => !!el);

  let written: Set<string> | null = null;
  const isPages = (v: Variant): boolean => {
    if (page.some((el) => matchesVariant(el, v))) return true;
    if (!written) {
      written = new Set();
      for (const rule of new Set([...declarationsByToken.values()].flat())) {
        for (const [, rest] of rule.selector.matchAll(PAGE_COMPOUND)) {
          const { on, off } = conditionsIn(rest!);
          for (const raw of [...on.keys(), ...off.keys()]) written.add(raw);
        }
      }
    }
    return written.has(v.raw);
  };

  /** How many tokens have each word in their name. */
  let common: Map<string, number> | null = null;
  // `acme` in `--acme-background`, where every token starts that way.
  const isLibrary = (word: string): boolean => {
    if (!common) {
      common = new Map();
      for (const name of tokenNames) for (const w of new Set(wordsOf(name))) common.set(w, (common.get(w) ?? 0) + 1);
    }
    return (common.get(word) ?? 0) * 2 > tokenNames.length;
  };

  /** How many tokens each condition sets, and how many the page sets on itself. */
  let reach: Map<string, Set<string>> | null = null;
  const reachOf = (raw: string): number => {
    if (!reach) {
      reach = new Map();
      for (const [token, rules] of declarationsByToken) {
        for (const rule of rules) {
          const { on } = conditionsOf(rule);
          const under = on.size ? on.keys() : /^(?::root|:host|html|body)\b/.test(rule.selector) ? [BASE_VARIANT.raw] : [];
          for (const key of under) {
            const set = reach.get(key);
            if (set) set.add(token);
            else reach.set(key, new Set([token]));
          }
        }
      }
    }
    return reach.get(raw)?.size ?? 0;
  };

  /** What each token is given for one colour scheme only, by the system's setting. */
  let bySystem: Map<string, Set<string>> | null = null;
  /** Whether a condition is about light and dark by what it sets, whatever it is called. */
  const isScheme = (v: Variant, { tokens }: Candidate): boolean => {
    if (!bySystem) {
      bySystem = new Map();
      for (const rule of [...collected.rules.filter((r) => r.schemeOnly), ...(collected.scheme?.elsewhere ?? [])]) {
        for (const { prop, value } of rule.declarations) {
          const values = bySystem.get(prop);
          if (values) values.add(value);
          else bySystem.set(prop, new Set([value]));
        }
      }
    }
    return [...tokens].every((token) =>
      (declarationsByToken.get(token) ?? []).some(
        (rule) =>
          !rule.schemeOnly &&
          conditionsOf(rule).on.has(v.raw) &&
          rule.declarations.some(({ prop, value }) => prop === 'color-scheme' || (prop === token && bySystem!.get(token)?.has(value))),
      ),
    );
  };

  /** Whether an unnamed condition is on enough, or sets enough, to be the page's. */
  const isBroad = (v: Variant, { variants }: Candidate): boolean => {
    const worn = [...carriers(v.raw, collected)];
    const apart = variants.some(
      (o) => o !== v && o.kind !== 'base' && !themeWording(o) && [...carriers(o.raw, collected)].some((el) => !worn.includes(el)),
    );
    if (apart && worn.length) return false;
    const palette = Math.max(...variants.filter((o) => o.kind === 'base' || themeWording(o)).map((o) => reachOf(o.raw)), 0);
    if (palette && reachOf(v.raw) >= Math.max(PALETTE_SIZE, palette / 2)) return true;
    const all = root?.querySelectorAll('body *').length ?? 0;
    return worn.some((el) => {
      const inside = el.getElementsByTagName('*').length;
      return inside >= WRAPPER_SIZE && (inside + 1) * 2 > all;
    });
  };

  // First what each candidate's tokens are named after, because a class that is a component's
  // in one is so in all of them, whatever else it sets.
  const known = new Map<string, string>();
  const named = candidates.map(({ variants, tokens, context }) => {
    const counts = new Map<string, number>();
    for (const token of tokens) for (const w of new Set(wordsOf(token))) counts.set(w, (counts.get(w) ?? 0) + 1);
    const owner = (v: Variant): string | null =>
      wordsOf(v.name).find(
        (w) =>
          w.length > 2 && !PURPOSE_WORD.has(w) && !STATE_WORD.has(w) && !AXIS_LEAD.has(w) && !AXIS_WORD.test(w) &&
          (counts.get(w) ?? 0) * 2 > tokens.size,
      ) ?? null;
    const owners = new Map<string, string>();
    for (const v of variants) {
      const word = v.kind === 'base' ? null : owner(v);
      if (!word) continue;
      owners.set(v.raw, word);
      if (!themeWording(v) && !isPages(v)) known.set(v.raw, word);
    }
    for (const raw of context) {
      const word = raw.startsWith('.') ? owner(classVariant(raw.slice(1))) : null;
      if (word) owners.set(raw, word);
    }
    return owners;
  });

  return candidates.map((candidate, i) => {
    const owners = named[i]!;
    const conditions = candidate.variants.filter((v) => v.kind !== 'base');
    const rules = new Set([...candidate.tokens].flatMap((token) => declarationsByToken.get(token) ?? []));

    const judge = (v: Variant): string | null => {
      if (isPages(v)) return null;
      const wording = themeWording(v);
      const word = owners.get(v.raw);
      const after = (name: string) => `these tokens are named after the \`${name}\` component, so they are taken for its variants and not for a theme`;
      if (!wording) {
        const name = word ?? known.get(v.raw);
        if (name) return after(name);
        // `.forest`, which nothing wears, where the page is `.ocean` and has to be one of them.
        const alternative =
          conditions.length === candidate.variants.length &&
          conditions.some((o) => o !== v && !themeWording(o) && isPages(o)) &&
          ![...carriers(v.raw, collected)].length;
        return alternative || isScheme(v, candidate) || isBroad(v, candidate) ? null : UNSURE;
      }
      if (word) {
        // `.btn-dark` beside `.btn-primary`.
        const beside = conditions.some((o) => o !== v && !themeWording(o) && owners.get(o.raw) === word && wordsOf(o.name).length > 1);
        if (beside) return after(word);
        // With no other token to go by, two states and no plain one are as likely a component's.
        const library = isLibrary(word);
        const alone = [...candidate.tokens].filter((t) => wordsOf(t).includes(word)).length === common?.get(word);
        const started = candidate.variants.length > conditions.length || conditions.some((o) => o !== v && isKindOf(v.name, o.name));
        if (!library || (wording === 'state' && alone && !started)) {
          if (wording === 'state') return after(word);
          // `class="card card-theme-blue"` is a card. Nothing is only a `salt`.
          for (const o of conditions) {
            if (owners.get(o.raw) !== word) continue;
            for (const el of carriers(o.raw, collected)) if (bare(el).classList.contains(word)) return after(word);
          }
        }
        return null;
      }
      // `.card.dark { --card-bg: … }` is a dark card, and `.dark .card { … }` a card in the dark.
      let owned: string | null = null;
      for (const rule of rules) {
        const { on, subject } = conditionsOf(rule);
        if (!on.has(v.raw)) continue;
        const block = subject.has(v.raw) ? [...subject.keys()].map((raw) => owners.get(raw)).find((w) => w && !isLibrary(w)) : null;
        if (!block) return null;
        owned = block;
      }
      return owned && after(owned);
    };

    const verdicts = new Map(conditions.map((v) => [v, judge(v)]));
    // `.acme`, where `.acme-dark` is a theme, is what there is without it.
    for (const v of conditions) {
      if (v.kind !== 'class' || !verdicts.get(v)) continue;
      if (conditions.some((o) => o.kind === 'class' && !verdicts.get(o) && isKindOf(o.name, v.name))) verdicts.set(v, null);
    }

    const only = (kept: Variant[]) => ({
      ...candidate,
      name: axisLabel(kept),
      variants: shortenLabels(kept.map((v) => (v.kind === 'class' ? { ...v, label: v.name } : v))),
    });
    const theme = conditions.filter((v) => !verdicts.get(v));
    if (theme.length === conditions.length) return { theme: candidate, others: [] };
    const groups = new Map<string, Variant[]>();
    for (const v of conditions) {
      const why = verdicts.get(v);
      if (!why) continue;
      const group = groups.get(why);
      if (group) group.push(v);
      else groups.set(why, [v]);
    }
    const others = [...groups].map(([why, group]): [string, Axis] => [why, only(group)]);
    if (!theme.length) return { theme: null, others };
    // A rule for a component alone is what there is without the theme.
    const plain =
      candidate.variants.length > conditions.length ||
      theme.length === 1 ||
      [...rules].some((rule) => !theme.some((v) => conditionsOf(rule).on.has(v.raw)));
    const kept = only(theme);
    return { theme: plain ? { ...kept, variants: [{ ...BASE_VARIANT }, ...kept.variants] } : kept, others };
  });
}

/** A rule that reads tokens, with the ones it reads. */
type Reader = [rule: CollectedRule, tokens: Set<string>];

/** Every rule that reads a token. Worked out as far as it is asked for, since a theme's are soon found. */
function readersIn(rules: CollectedRule[]): () => Iterable<Reader> {
  const known: Reader[] = [];
  let next = 0;
  let style: CSSStyleDeclaration | null = null;
  let tokens = new Set<string>();
  const advance = () => {
    const rule = rules[next++]!;
    // The selectors of a list share one block.
    if (rule.style !== style) {
      style = rule.style;
      tokens = new Set();
      // A shorthand with a `var()` in it lists its longhands as empty, and only the text of
      // the whole block says what was written.
      const values = rule.declarations.map((d) => d.value);
      const text = values.includes('') ? (style.cssText ?? '') : values.join(';');
      if (text.includes('var(')) for (const [, name] of text.matchAll(VAR_REFERENCE)) tokens.add(name!);
    }
    if (tokens.size) known.push([rule, tokens]);
  };
  return function* () {
    for (let i = 0; ; i++) {
      while (i >= known.length && next < rules.length) advance();
      if (i >= known.length) return;
      yield known[i]!;
    }
  };
}

/**
 * Whether these are the variants of a component and not of the page.
 *
 * `.btn { --btn-bg: …; background: var(--btn-bg) }` with a `.btn-primary` that sets
 * `--btn-bg` again has exactly the shape of a theme: classes that disagree about a handful
 * of tokens. Every such button would then be told it is locked to being a button. What
 * gives it away is who reads the tokens. A theme sets them for whatever is inside it, and a
 * component sets them for itself.
 */
function isComponent(
  { variants, tokens, context }: Candidate,
  collected: Collected,
  readers: () => Iterable<Reader>,
  overlaps: Overlaps,
  conditionsOf: (rule: CollectedRule) => Conditions,
): boolean {
  const named = variants.filter((v) => v.kind !== 'base');
  const raws = new Set(named.map((v) => v.raw));
  const classes = named.filter((v) => v.kind === 'class').map((v) => v.name);
  // The plain `.btn` among them, where the rest are either kinds of it or worn with it.
  const plain = named.find(
    (v) =>
      v.kind === 'class' &&
      classes.some((c) => isKindOf(c, v.name)) &&
      named.every((o) => o === v || (o.kind === 'class' && isKindOf(o.name, v.name)) || overlaps.get(v.raw)?.has(o.raw)),
  );

  // On `<html>` or `<body>`, it is the page's.
  const { root } = collected;
  const page = root && 'body' in root ? [root.documentElement, root.body] : [];
  const telling = plain ? [plain] : named;
  if (page.some((el) => el && telling.some((v) => matchesVariant(el, v)))) return false;

  /** The class these are all kinds of, or an element of it as BEM writes one. */
  const isBlock = (name: string) => {
    const block = name.split('__')[0]!;
    return classes.length > 0 && classes.every((c) => c === block || isKindOf(c, block));
  };

  let read = false;
  /** Set when a reader could belong to a theme as well as to a component. */
  let unsure = false;
  const parts = new Set<string>();
  for (const [rule, names] of readers()) {
    if (![...names].some((name) => tokens.has(name))) continue;
    read = true;
    const { on, subject } = conditionsOf(rule);
    if ([...subject.values()].some((v) => raws.has(v.raw) || (v.kind === 'class' && isBlock(v.name)))) continue;
    // `.table > * > *` is still the table's own business.
    if (plain && [...on.values()].some((v) => v.kind === 'class' && (v === plain || v.name === plain.name || isKindOf(v.name, plain.name)))) {
      if (![...subject.values()].some((v) => v.kind === 'class' && isKindOf(v.name, plain.name))) continue;
      parts.add(firstWord(plain.name));
    } else if ([...subject.keys()].some((raw) => context.has(raw))) {
      unsure = true;
    } else {
      // `.page-link` is a part of `.pagination`, going by it being the only thing that
      // reads what `.pagination` sets. What a theme sets is read by all sorts.
      const part = plain && [...subject.values()].find((v) => v.kind === 'class');
      if (!part) return false;
      parts.add(firstWord(part.name));
    }
    if (parts.size > 1) return false;
  }
  if (!read) return false; // Nothing we can read reads them, which proves nothing.

  // `.acme-button` could equally be what `.acme` and `.acme-dark` are there to theme, and
  // `.acme` have a background of its own. A theme is round most of the page.
  if (unsure || parts.size) {
    const all = root?.querySelectorAll('body *').length ?? 0;
    const worn = telling.flatMap(({ raw }) => [...carriers(raw, collected)]);
    if (unsure && !worn.length) return false;
    if (worn.some((el) => el.firstElementChild && (el.getElementsByTagName('*').length + 1) * 2 > all)) return false;
  }

  // Styles written on the elements themselves are in no rule.
  for (const el of carriers('[style*="var("]', collected)) {
    if (named.some((v) => matchesVariant(el, v)) || [...bare(el).classList].some(isBlock)) continue;
    if ([...(bare(el).getAttribute('style') ?? '').matchAll(VAR_REFERENCE)].some(([, name]) => tokens.has(name!))) return false;
  }
  return true;
}

/**
 * Split a candidate whose variants are not alternatives into ones whose variants are.
 *
 * Tokens that `.dark` and `.compact` both set say nothing about which of the two a class
 * they share the tokens with belongs beside, so what the others are written like and what
 * else they are declared with decides that.
 */
function separate(candidate: Candidate, all: Axis[], overlaps: Overlaps): Axis[] {
  const { variants, tokens } = candidate;
  const clash = (a: Variant, b: Variant) => overlaps.get(a.raw)?.has(b.raw) ?? false;
  // `.theme { … } .theme-dark { … }` on `class="theme theme-dark"`: the first is what there
  // is without the second. Where `:root` already says that, `.theme` is one more variant.
  const rooted = variants.some((v) => v.kind === 'base');
  const isPlain = (v: Variant) =>
    !rooted && v.kind === 'class' && variants.some((o) => o.kind === 'class' && isKindOf(o.name, v.name) && clash(v, o));
  const named = variants.filter((v) => v.kind !== 'base' && !isPlain(v));
  const hasBase = named.length < variants.length;
  const clashing = named.filter((v) => named.some((o) => clash(v, o)));
  if (!clashing.length && !variants.some(isPlain)) return [candidate];

  const affinity = (a: Variant, b: Variant): number => {
    if (a.kind === 'attr' && b.kind === 'attr' && a.name === b.name) return 4;
    if (a.kind === 'class' && b.kind === 'class' && sharedStem([a.name, b.name]).length >= 3) return 3;
    const has = (axis: Axis, v: Variant) => axis.variants.some((o) => o.raw === v.raw);
    if (all.some((axis) => axis !== candidate && has(axis, a) && has(axis, b))) return 2;
    return MODE_NAME.test(a.value ?? a.name) === MODE_NAME.test(b.value ?? b.name) ? 1 : 0;
  };
  const groups: Variant[][] = [];
  for (const v of new Set([...clashing, ...named])) {
    let best: Variant[] | null = null;
    let score = -1;
    for (const group of groups) {
      if (group.some((o) => clash(v, o))) continue;
      const here = Math.max(...group.map((o) => affinity(v, o)));
      if (here > score) [best, score] = [group, here];
    }
    if (best) best.push(v);
    else groups.push([v]);
  }
  return groups.map((group) => ({
    name: axisLabel(group),
    // Without this one there is still what the others set, or nothing at all.
    variants: hasBase || group.length === 1 ? [{ ...BASE_VARIANT }, ...group] : group,
    tokens: new Set(tokens),
  }));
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

/**
 * The scheme that `tokens` are written for where no condition asks for one, or null when
 * there is no telling.
 *
 * Decided for all of them together, by what most of them say. One that is only ever declared
 * under a condition says nothing.
 */
function unaskedScheme({ rules, scheme, declarationsByToken }: Collected, tokens: Set<string>): Scheme | null {
  if (!scheme || (!scheme.tokens.size && !scheme.lightDark.size)) return null;
  const now = scheme.readIn ?? currentScheme();
  const valuesThere = new Map<string, Set<string>>();
  let styledThere = false;
  const styledHere = scheme.setsColorScheme && rules.some((rule) => rule.schemeOnly && rule.declarations.some(({ prop }) => prop === 'color-scheme'));
  for (const rule of scheme.elsewhere) {
    for (const { prop, value } of rule.declarations) {
      if (prop === 'color-scheme') styledThere = true;
      if (!tokens.has(prop)) continue;
      const known = valuesThere.get(prop);
      if (known) known.add(value);
      else valuesThere.set(prop, new Set([value]));
    }
  }

  let score = 0;
  const vote = (scheme: Scheme) => (score += scheme === 'light' ? 1 : -1);
  for (const token of tokens) {
    const always = new Set<string>();
    const here = new Set<string>();
    for (const rule of declarationsByToken.get(token) ?? []) {
      for (const { prop, value } of rule.declarations) if (prop === token) (rule.schemeOnly ? here : always).add(value);
    }
    if (!always.size) continue;
    const there = valuesThere.get(token);
    if (here.size && there) {
      // Overridden for each. It is written for the one that says the same again.
      const [isHere, isThere] = [here, there].map((values) => [...values].some((value) => always.has(value)));
      if (isHere !== isThere) vote(isHere ? now : opposite(now));
    } else if (here.size) vote(opposite(now));
    else if (there) vote(now);
    // Light unless `color-scheme` says otherwise, which some rule may say for one scheme only.
    else if (scheme.lightDark.has(token)) vote(styledThere === styledHere ? 'light' : styledThere ? now : opposite(now));
  }
  return score > 0 ? 'light' : score < 0 ? 'dark' : null;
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
function mergeOverlapping(axes: Axis[], overlaps: Overlaps): Axis[] {
  const merged: Axis[] = [];

  for (const axis of axes) {
    const host = merged.find((candidate) => {
      const shared = axis.variants.filter((v) => candidate.variants.some((c) => c.raw === v.raw));
      if (!shared.length) return false;
      // However many tokens they share, two that hold at once are not one axis.
      if (axis.variants.some((v) => candidate.variants.some((c) => overlaps.get(v.raw)?.has(c.raw)))) return false;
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
/** Units that resolve against the font of `<html>`, which a variant can change. */
const ROOT_FONT_UNIT = /[\d.]r(?:em|ex|ch|cap|ic|lh)\b/i;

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

const ONE_REFERENCE = /^var\(\s*(--[^\s,)]+)\s*\)$/i;
const VAR_REFERENCE = /var\(\s*(--[^\s,)]+)/gi;

const fontSizeOf = (cs: CSSStyleDeclaration) => cs.fontSize;
const fontMetricsOf = (cs: CSSStyleDeclaration) => `${cs.fontSize}/${cs.lineHeight}/${cs.fontWeight}/${cs.fontFamily}`;

/** Everything about where text is read, besides the text itself, that decides what it means. */
function dependencies(text: string, cs: CSSStyleDeclaration): string {
  let out = '';
  if (FONT_METRIC_UNIT.test(text)) out += `|${fontMetricsOf(cs)}`;
  else if (FONT_SIZE_UNIT.test(text)) out += `|${fontSizeOf(cs)}`;
  if (ROOT_FONT_UNIT.test(text)) out += `|root ${fontMetricsOf(getComputedStyle(document.documentElement))}`;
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
 *
 * It goes in `<head>`, with the font and colour scheme of the element the text was read
 * from. The text has every `var()` filled in already, so nothing else about the element
 * matters, and there no `:last-child`, `:empty` or `:has()` on the page can match
 * differently for it, no component hears a `slotchange`, and nothing is laid out.
 */
function measure(texts: string[], context: CSSStyleDeclaration): Resolution[] | null {
  const host = document.createElement('div');
  host.setAttribute('data-xray', 'probe');
  // Out of flow as well, for a page that displays its `<head>`.
  host.style.cssText = [
    ...OUT_OF_FLOW,
    `letter-spacing:${LENGTH_SENTINEL} !important`,
    `color:${COLOR_SENTINEL} !important`,
  ].join(';');
  for (const prop of ['font-size', 'line-height', 'font-weight', 'font-family', 'color-scheme']) {
    host.style.setProperty(prop, context.getPropertyValue(prop));
  }

  const spans = texts.map((text) => {
    const span = document.createElement('span');
    span.style.cssText = `letter-spacing:var(${PROBE_PROPERTY}) !important;color:var(${PROBE_PROPERTY}) !important`;
    span.style.setProperty(PROBE_PROPERTY, text);
    host.appendChild(span);
    return span;
  });

  (document.head ?? document.documentElement).appendChild(host);
  try {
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
  const node = bare(el);
  const names = new Set(axis.variants.flatMap((v) => (v.kind === 'base' ? [] : [v.kind === 'class' ? 'class' : v.name])));
  const before = [...names].map((name) => [name, node.getAttribute(name)] as const);
  return () => {
    for (const [name, value] of before) {
      if (node.getAttribute(name) === value) continue;
      if (value === null) node.removeAttribute(name);
      else node.setAttribute(name, value);
    }
  };
}

/**
 * What a selector asks of the element that carries `raw`, besides carrying it: `html` for
 * `html.dark`, and `*` for `.dark .card`. Null when it does not simply ask for `raw`.
 */
function carrierOf(selector: string, raw: string): string | null {
  let depth = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    // Not `.dark` in `.dark-blue`.
    const whole = raw.startsWith('[') || !/[-\w\\\u00a0-\uffff]/.test(selector[i + raw.length] ?? '');
    if (!depth && whole && selector.startsWith(raw, i)) {
      let end = i + raw.length;
      for (let inside = 0; end < selector.length; end++) {
        const next = selector[end]!;
        if (next === '\\') end++;
        else if (next === '(' || next === '[') inside++;
        else if (next === ')' || next === ']') inside--;
        else if (!inside && /[\s>+~]/.test(next)) break;
      }
      const rest = selector.slice(0, i) + selector.slice(i + raw.length, end);
      return /(?:^|[\s>+~])$/.test(rest) ? `${rest}*` : rest;
    }
    if (ch === '\\') i++;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
  }
  return null;
}

/**
 * Properties whose computed style is measured off the page rather than read off the
 * cascade, so that asking for one lays the page out.
 */
const LAID_OUT = /^(?:(?:min-|max-)?(?:width|height)|top|right|bottom|left|(?:margin|padding)-.*)$/;

/** Anchor positioning, which the cascade can need a layout to work out. */
const ANCHORED = /\banchor(?:-size)?\(|^position-(?:try|area)/;

/** What `el` comes to in another variant, for one property. Null when there is no telling. */
type Rendered = string | null;

/** One element to read in the other variants of an axis, and what to read off it. */
export interface RenderWant {
  el: Element;
  axis: Axis;
  props: string[];
}

/** A `RenderWant` being worked on. */
interface RenderJob {
  el: Element;
  props: string[];
  state: string;
  values: Map<string, Map<string, Rendered>>;
}

/** How many elements to look over between yields, when it is not restyling that takes the time. */
const RENDER_CHUNK = 200;

/** An element as it was when something was remembered about it. */
interface Mark {
  /** The parent's `id`, so that a change anywhere above shows here. */
  above: number;
  /** Every attribute but `style`, names and values alternating. */
  attributes: (string | null)[];
  style: string | null;
  id: number;
  /** The rules that set tokens and could apply to this element, in this variant or another. */
  setters: Setter[];
  /** The same for everything from here to the root, to tell two places apart by. */
  path: string;
}

/** A rule that sets tokens somewhere other than on the whole document. */
interface Setter {
  id: number;
  /** What it asks of the element itself, less any condition a variant could be one of. */
  compound: string;
  tokens: Set<string>;
  rule: CollectedRule;
}

/** One theme context: every element in it sees the same tokens with the same values. */
/** Token names by the values they are declared with, and those there is no telling about. */
interface DeclaredValues {
  colors: { lab: Lab; names: string[] }[];
  lengths: Map<number, string[]>;
  open: string[];
}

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
/** The longest attribute to copy into a signature. */
const MAX_SPELT_OUT = 200;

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
  /** By the rules they were read from, which are replaced and never added to. */
  private channels = new WeakMap<CollectedRule[], Map<string, string>>();
  /** Axis name, then token: the answers `mayMove` has given. */
  private movable = new Map<string, Map<string, boolean>>();
  /** Axis name, then what `declaredAs` looks things up in. */
  private declared = new Map<string, DeclaredValues>();
  private everFluid = new Map<string, boolean>();
  /** Root font size and viewport, as of everything remembered below. */
  private environment = '';
  /** Rules of the shadow roots seen so far, for the colour scheme axis. */
  private shadows = new Map<Node, Collected>();
  private schemeRules = new WeakMap<Collected, CollectedRule[]>();
  private pinsRoot: boolean | null = null;
  /** Set when the browser would not let a stylesheet be put into the other colour scheme. */
  private refused = false;
  /** Why the page was last left as it was, when it should have been put into another variant. */
  private held: Hold | null = null;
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
  /** What `render` has read, by axis, variant and property. */
  private rendered = new WeakMap<Element, { witness: string; style: string | null; axes: Map<string, Map<string, Map<string, Rendered>>> }>();
  private marks = new WeakMap<Element, Mark>();
  private lastMark = 0;
  private setters = new WeakMap<Collected, { all: Setter[]; any: string }>();
  private lastSetter = 0;
  /** Axis name, then what its rules ask of the element they expect to carry it, commonest first. */
  private carriers = new Map<string, string[]>();
  /** Whether a set of stylesheets has styles that take a layout to work out, and which kind. */
  private needsLayout = new WeakMap<Collected, { containers: boolean; anchors: boolean }>();

  private readonly schemeAxis: Axis | null;

  constructor(
    private collected: Collected,
    readonly axes: Axis[],
  ) {
    this.schemeAxis = axes.find(isSchemeAxis) ?? null;
    listenForScrolling();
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
    this.declared.clear();
    this.everFluid.clear();
    this.carriers.clear();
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

  /**
   * For a report just made that leaves something out for a reason that passes by itself:
   * whether the reason still stands. Null for any other report.
   */
  get passing(): (() => boolean) | null {
    return this.held?.passes ? this.held.stands : null;
  }

  /** What a report about an element styled by `collected` should say was not checked. */
  warningsFor(collected: Collected): string[] {
    const warnings = this.schemeWarningsFor(collected);
    if (!this.held) return warnings;
    return [
      ...warnings,
`Some variants were not checked, because ${this.held.why}. A value that is only right in one of them may be missed.`,
    ];
  }

  /** `unmodelledScheme`, for the reader. */
  private schemeWarningsFor(collected: Collected): string[] {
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

  /**
   * Whether `token`, set somewhere between `el` and `top`, is the same there in every variant
   * of `axis`: all that could set it does so now, whatever the variant, and in plain terms.
   */
  private isPinned(token: string, el: Element, top: Element, axis: Axis): boolean {
    for (let node: Element | null = el; node && node !== top; node = parentOf(node)) {
      const setters = this.marks.get(node)!.setters.filter(({ tokens }) => tokens.has(token));
      if (!setters.length) continue;
      if (inlineTokens(el).has(token)) return false;
      return setters.every(({ rule }) => {
        const text = rule.style.getPropertyValue(token);
        if (rule.conditional || rule.scopes || [VAR_REFERENCE, SCHEME_DEPENDENT, FONT_SIZE_UNIT, FONT_METRIC_UNIT].some((test) => text.search(test) >= 0)) return false;
        const selector = unescapeClass(rule.selector);
        if (axis.variants.some((variant) => variant.name && selector.includes(variant.name))) return false;
        try {
          return bare(node!).matches(rule.selector);
        } catch {
          return false;
        }
      });
    }
    return false;
  }

  /** Tokens that something from `el` up to, and not including, `top` could set, whatever the variant. */
  private setBetween(el: Element, top: Element): Set<string> {
    const out = new Set<string>();
    this.markOf(el);
    for (let node: Element | null = el; node && node !== top; node = parentOf(node)) {
      for (const { tokens } of this.marks.get(node)!.setters) for (const token of tokens) out.add(token);
      const styled = bare(node as HTMLElement);
      if (!styled.getAttribute('style')?.includes('--')) continue;
      for (const prop of Array.from(styled.style)) if (prop.startsWith('--')) out.add(prop);
    }
    return out;
  }

  private settersOn(el: Element): Setter[] {
    const root = bare(el).getRootNode();
    const collected = root instanceof ShadowRoot ? this.shadow(root) : this.collected;
    let known = this.setters.get(collected);
    if (!known) {
      const all: Setter[] = [];
      for (const rule of new Set([...collected.declarationsByToken.values()].flat())) {
        const compound = withoutPseudoClasses(rightmostCompound(rule.selector));
        // One for the whole document, or a component's host, is not on the way down to anything.
        if (/^(?:html\b.*)?$/i.test(compound) && /:root|:host|html/i.test(rule.selector)) continue;
        const tokens = new Set(rule.declarations.map((d) => d.prop).filter((prop) => prop.startsWith('--')));
        all.push({ id: ++this.lastSetter, compound: compound || '*', tokens, rule });
      }
      known = { all, any: `:is(${all.map((setter) => setter.compound).join()})` };
      this.setters.set(collected, known);
    }
    const matches = (selector: string) => {
      try {
        return bare(el).matches(selector);
      } catch {
        return true;
      }
    };
    return known.all.length && matches(known.any) ? known.all.filter((setter) => matches(setter.compound)) : [];
  }

  /** Which context `el` is in, creating it if this is the first element seen there. */
  private context(el: Element): Context {
    // `rem` and `vw` mean something new everywhere at once, and nothing on the element
    // says so.
    let environment = `${getComputedStyle(document.documentElement).fontSize}/${innerWidth}x${innerHeight}`;
    if (this.schemeAxis) environment += `/${currentScheme()}`;
    const released = this.held !== null && !this.held.stands();
    if (released) this.held = null;
    if (environment !== this.environment || released) {
      this.invalidate();
      this.environment = environment;
    }

    const witness = this.witnessOf(el);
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
    // Two places can agree on every value until the variant changes.
    this.markOf(el);
    parts.push(`set=${this.marks.get(el)!.path}`, `inline=${[...inlineTokens(el)].join()}`);

    let { size, metrics } = this.fontRelative();
    const overridable = this.overridableTokens();
    // Declarations we have not read: a shadow root's own sheets, or a sheet from another
    // origin. Any token could be overridden there, so none can be assumed constant.
    const blind = this.collected.skippedSheets.length > 0 || bare(el).getRootNode() !== document;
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
      const { parentNode, assignedSlot } = bare(node);
      if (parentNode instanceof ShadowRoot) roots.add(parentNode);
      // A slotted element inherits from the slot it is shown in, not from its parent.
      for (let slot = assignedSlot; slot; slot = slot.assignedSlot) roots.add(slot.getRootNode() as ShadowRoot);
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
        out += `${root.host.localName}${[...root.host.attributes]
          .map((a) => `[${a.name}=${a.value.length > MAX_SPELT_OUT ? `#${this.markOf(root.host)}` : a.value}]`)
          .join('')}`;
        out += rules.map((rule) => `${rule.selector}{${rule.style.cssText}}`).join('');
      }
      for (const rule of rules) {
        let hit = false;
        for (let node: Element | null = el; node && !hit; node = parentOf(node)) {
          if (bare(node).getRootNode() !== root) continue;
          try {
            hit = bare(node).closest(rule.selector) !== null;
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

    const list = [...unknown.keys()];
    const measured = measure(list, cs);
    if (this.resolutions.size > MAX_RESOLUTIONS) this.resolutions.clear();
    list.forEach((text, i) => {
      const resolution = measured?.[i] ?? NOT_COMPARABLE;
      out.set(text, resolution);
      if (measured) this.resolutions.set(unknown.get(text)!, resolution);
    });
    return out;
  }

  /** The colour function the page uses `token` in, if what it holds is the channels of a colour. */
  private wrapperOf(token: string): string | undefined {
    const { rules } = this.collected;
    let known = this.channels.get(rules);
    if (!known) this.channels.set(rules, (known = channelTokens(this.collected)));
    return known.get(token);
  }

  /** A token's text as a value of its own, which for channels means as the page would use them. */
  private valueText(token: string, text: string): string {
    const fn = this.wrapperOf(token);
    return (fn && asColor(fn, text)) ?? text;
  }

  /** Whether `index` would answer from memory. */
  hasIndex(el: Element): boolean {
    return this.context(el).index !== null;
  }

  /** Whether `acrossAxis` would answer from memory. */
  hasProbed(el: Element, tokens: string[], axis: Axis): boolean {
    const known = this.context(el).across.get(axis.name);
    return tokens.every((token) => known?.has(token));
  }

  /**
   * The tokens in scope at `el` that `axis` may move, and that may come to one of `values` in
   * some variant of it.
   *
   * What a token holds elsewhere takes a restyle of the page to find out, so this is about
   * leaving out the ones that need no finding out: `--muted: #f5f5f5` and `#222` is never
   * `#fafafa`. One that is computed, or that some rule could set unread, may be anything.
   */
  couldBe(el: Element, axis: Axis, values: Literal[]): string[] {
    const { tokens } = this.index(el);
    const isUnread = this.collected.skippedSheets.length > 0 || bare(el).getRootNode() !== document || inlineTokens(el).size > 0;
    const names = isUnread ? tokens.keys() : new Set(values.flatMap((value) => this.declaredAs(axis, value)));
    const kinds = new Set(values.map((value) => ('lab' in value ? 'color' : 'length')));
    return [...names].filter((name) => {
      const kind = tokens.get(name)?.kind;
      return (kind === 'color' || kind === 'length') && kinds.has(kind) && !this.isMachinery(name) && !(kind === 'length' && this.isEverFluid(name));
    });
  }

  private declaredAs(axis: Axis, value: Literal): string[] {
    let known = this.declared.get(axis.name);
    if (!known) this.declared.set(axis.name, (known = this.declaredValues(axis)));
    const { colors, lengths, open } = known;
    if ('px' in value) return [...open, ...(lengths.get(round(value.px)) ?? [])];
    // Looser than calling two colours the same, for what the browser makes of one when it computes it.
    return [...open, ...colors.filter(({ lab }) => colorDistance(lab, value.lab) < 0.005).flatMap(({ names }) => names)];
  }

  /** Every token `axis` may move, by what it is declared as anywhere, through any other token. */
  private declaredValues(axis: Axis): DeclaredValues {
    const texts = new Map<string, string[]>();
    const open: string[] = [];
    const scheme = isSchemeAxis(axis) ? this.collected.scheme : undefined;
    for (const token of this.collected.declarationsByToken.keys()) {
      if (!this.mayMove(token, axis)) continue;
      const own: string[] = [];
      const seen = new Set([token]);
      let isOpen = false;
      for (const name of seen) {
        const rules = this.collected.declarationsByToken.get(name);
        if (!rules || scheme?.tokens.has(name) || this.collected.typedTokens?.has(name)) isOpen = true;
        for (const rule of rules ?? []) {
          const text = rule.style.getPropertyValue(name).trim();
          const reference = ONE_REFERENCE.exec(text)?.[1];
          if (reference) seen.add(reference);
          else own.push(text);
        }
        if (isOpen) break;
      }
      if (isOpen) open.push(token);
      else for (const text of own) texts.set(text, [...(texts.get(text) ?? []), token]);
    }
    const colors: DeclaredValues['colors'] = [];
    const lengths: DeclaredValues['lengths'] = new Map();
    for (const [text, names] of texts) {
      const px = /^-?[\d.]+px$/i.test(text) ? round(parseFloat(text)) : null;
      const lab = px === null ? parseColor(text) : null;
      if (px !== null) lengths.set(px, [...(lengths.get(px) ?? []), ...names]);
      else if (lab) colors.push({ lab, names });
      else open.push(...names);
    }
    return { colors, lengths, open };
  }

  /** Whether any declaration of `token`, or of one it is built from, depends on the window or a container. */
  private isEverFluid(token: string): boolean {
    const known = this.everFluid.get(token);
    if (known !== undefined) return known;
    const seen = new Set([token]);
    let answer = false;
    for (const name of seen) {
      for (const rule of this.collected.declarationsByToken.get(name) ?? []) {
        const declared = rule.style.getPropertyValue(name);
        answer ||= isFluid(declared);
        for (const [, reference] of declared.matchAll(VAR_REFERENCE)) seen.add(reference!);
      }
      if (answer) break;
    }
    this.everFluid.set(token, answer);
    return answer;
  }

  /** Resolve every token in the document, in this element's context. */
  index(el: Element): TokenIndex {
    const context = this.context(el);
    if (context.index) return context.index;

    const cs = getComputedStyle(el);
    const usages = new Map<string, string>();
    const texts = new Map(
      tokenNamesInScope(el, this.collected.tokenNames).map((name) => {
        const written = cs.getPropertyValue(name).trim();
        const text = this.valueText(name, written);
        if (text !== written) usages.set(name, `${this.wrapperOf(name)}(var(${name}))`);
        return [name, text];
      }),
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
      const usage = resolution.lab && usages.get(name);
      tokens.set(name, { name, ...resolution, ...(usage && { usage }) });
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

  /**
   * What each token resolves to at `el`, right now.
   *
   * Given a type by `@property`, a token can transition, and just after a change of theme it
   * still has its old value, there and in everything built from it. The transition says
   * where it is going.
   */
  private valuesAt(el: Element, tokens: string[]): Map<string, string> {
    const cs = getComputedStyle(el);
    const moving = this.transitioningTokens(el);
    const texts = tokens.map((token) => {
      let text = cs.getPropertyValue(token).trim();
      const own = moving.get(token);
      if (own) text = text === own.now ? own.end : text;
      else {
        for (const [name, { now, end }] of moving) {
          if (text.includes(now) && this.isBuiltFrom(token, name)) text = text.replaceAll(now, end);
        }
      }
      return this.valueText(token, text);
    });
    const resolved = this.resolve(texts, el);
    return new Map(tokens.map((token, i) => [token, resolved.get(texts[i]!)!.value]));
  }

  /** Tokens in transition at `el` or above it: the value they have, and the one they will. */
  private transitioningTokens(el: Element): Map<string, { now: string; end: string }> {
    const out = new Map<string, { now: string; end: string }>();
    if (!this.collected.typedTokens?.size) return out;
    for (let node: Element | null = el; node; node = parentOf(node)) {
      for (const { prop, end } of transitionsOn(node)) {
        if (!prop.startsWith('--') || out.has(prop)) continue;
        out.set(prop, { now: getComputedStyle(node).getPropertyValue(prop).trim(), end });
      }
    }
    return out;
  }

  /** Whether `token` is declared in terms of `other`, directly or through more tokens. */
  private isBuiltFrom(token: string, other: string): boolean {
    const names = new Set([token]);
    for (const name of names) {
      for (const rule of this.collected.declarationsByToken.get(name) ?? []) {
        for (const [, reference] of rule.style.getPropertyValue(name).matchAll(VAR_REFERENCE)) names.add(reference!);
      }
    }
    return names.has(other);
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
      for (const attr of Array.from(bare(owner).attributes)) {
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

    // Inside the element, never beside it. A sibling changes `el`'s own
    // :nth-child/:last-child matching. A child only affects `el`'s descendants, which are
    // never measured.
    bare(el).appendChild(wrapper);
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
   * swapping the class on the owning ancestor for whatever a nested element cannot
   * show: tokens declared with a selector it does not match (`html.dark`, say), and
   * the base variant, which it cannot be in while something above it is in another.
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
    return this.allAcrossAxis(el, [token], axis, alsoLikely).get(token)!;
  }

  /** `acrossAxis` for several tokens. What comes back may have others in it. */
  allAcrossAxis(el: Element, tokens: string[], axis: Axis, alsoLikely?: () => Iterable<string>): ReadonlyMap<string, Map<string, string>> {
    const { across } = this.context(el);
    let memo = across.get(axis.name);
    if (!memo) across.set(axis.name, (memo = new Map()));
    const wanted = new Set(tokens.filter((token) => !memo.has(token)));
    if (!wanted.size) return memo;

    for (const other of alsoLikely?.() ?? []) if (!memo.has(other)) wanted.add(other);
    for (const [name, values] of this.probeAxis(el, [...wanted], axis)) memo.set(name, values);
    return memo;
  }

  private probeAxis(el: Element, asked: string[], axis: Axis): Map<string, Map<string, string>> {
    const out = new Map(asked.map((token) => [token, new Map<string, string>()]));
    const record = (variant: Variant, values: Map<string, string>) => {
      for (const [token, value] of values) out.get(token)!.set(variant.raw, value);
    };

    // `mayMove` has only read the document's own rules, so it cannot speak for a shadow
    // root's, or for a token set in a `style` attribute.
    const unread = bare(el).getRootNode() !== document || inlineTokens(el).size > 0;
    const fixed = unread ? [] : asked.filter((token) => !this.mayMove(token, axis));
    if (fixed.length) {
      const values = this.valuesAt(el, fixed);
      for (const variant of axis.variants) record(variant, values);
    }
    let tokens = asked.filter((token) => !fixed.includes(token));
    if (!tokens.length) return out;
    if (isSchemeAxis(axis)) {
      this.probeScheme(el, tokens, record);
      return out;
    }

    const owner = this.axisOwner(el, axis);
    const target = owner ?? this.carrierFor(el, axis);
    const here = activeVariant(target, axis);
    if (here) record(here, this.valuesAt(el, tokens));

    // A local override between this element and wherever the axis is declared rules
    // the nested probe out entirely: the wrapper sits *inside* the element, so
    // whatever variant it carries re-declares the token underneath the override and
    // silently discards it. The variant has to be applied at or above the overriding
    // scope for the override to survive, which means swapping on an ancestor.
    //
    // Custom properties inherit, so comparing the computed value at each end answers
    // "is it re-declared in between" without touching the DOM or walking a single rule.
    // Getting this wrong is what made `padding: 20px` inside `.override { --space-100:
    // 20px }` report as "wrong at compact, cosy", when it renders correctly everywhere.
    const mine = getComputedStyle(el);
    const theirs = getComputedStyle(target);
    // A component would hear about a node put inside it, through its slot.
    const isComponent = !!bare(el).shadowRoot || bare(el).localName.includes('-');
    // They can also be equal by chance: a panel that keeps its light colours looks like
    // any other until the page goes dark.
    const pinned = here ? this.setBetween(el, target) : new Set<string>();
    const same = tokens.filter((token) => pinned.has(token) && this.isPinned(token, el, target, axis));
    if (same.length) {
      const values = this.valuesAt(el, same);
      for (const variant of axis.variants) record(variant, values);
      tokens = tokens.filter((token) => !same.includes(token));
      if (!tokens.length) return out;
    }
    let nested = here
      ? tokens.filter((t) => !isComponent && !pinned.has(t) && mine.getPropertyValue(t) === theirs.getPropertyValue(t))
      : tokens;

    const swaps = new Map<Variant, string[]>();
    for (const variant of axis.variants) {
      if (variant.raw === here?.raw) continue;
      // Taking the variant off a nested element leaves it in whatever is above it, so with
      // a theme applied there is no nesting that shows the page without one.
      const values =
        nested.length && !(owner && variant.kind === 'base') ? this.valuesNested(el, owner, axis, variant, nested) : new Map<string, string>();
      if (values) record(variant, values);
      else nested = []; // Nothing renders inside this element.
      if (!here) continue;
      // One that did not move may be declared against a selector only the ancestor matches.
      const current = (token: string) => out.get(token)!.get(here.raw);
      const unproven = tokens.filter((t) => !values?.has(t) || values.get(t) === current(t));
      if (unproven.length) swaps.set(variant, unproven);
    }
    if (!here) return out;

    for (const [variant, unproven] of swaps) {
      const swapped = this.swapThrough(target, axis, variant, () => record(variant, this.valuesAt(el, unproven)));
      if (!swapped) record(variant, new Map(unproven.map((token) => [token, ''])));
    }
    return out;
  }

  /**
   * Run `swap`, which puts the page into another variant and back, without moving anything
   * that is scrolled. False, without having run it, where that cannot be promised.
   */
  private inPlace(swap: () => boolean): boolean {
    const elements = this.laidOutBySwap();
    if (!elements) return swap();
    // Again, for a console call after `stop()`.
    listenForScrolling();
    const kept = keepScroll(elements);
    if (typeof kept !== 'function') {
      this.held = kept;
      return false;
    }
    try {
      return swap();
    } finally {
      kept();
    }
  }

  /** Every element, where a swap can lay the page out. Null where it cannot. */
  private laidOutBySwap(): Element[] | null {
    if (!this.mayNeedLayout()) return null;
    const elements = everyElement();
    const isLaidOut = this.layoutNeeds().anchors || elements.some((el) => (getComputedStyle(el).containerType || 'normal') !== 'normal');
    return isLaidOut ? elements : null;
  }

  /**
   * For a sweep that can wait: what to wait for before looking at other variants, so that it
   * does not have to leave them out. Null when there is nothing to wait for.
   */
  untilSettled(): Promise<void> | null {
    const elements = this.laidOutBySwap();
    return elements && untilSettled(elements);
  }

  private mayNeedLayout(): boolean {
    const { containers, anchors } = this.layoutNeeds();
    return containers || anchors || document.querySelector('[style*="container-type"]') !== null;
  }

  /** What there could be in the page's rules that makes the browser lay it out to answer for style. */
  private layoutNeeds(): { containers: boolean; anchors: boolean } {
    let containers = false;
    let anchors = false;
    for (const collected of [this.collected, ...this.shadows.values()]) {
      let found = this.needsLayout.get(collected);
      if (!found) {
        // An unreadable sheet could be doing either, but only the first is common.
        found = { containers: collected.skippedSheets.length > 0, anchors: false };
        for (const { declarations } of collected.rules) {
          found.containers ||= declarations.some((d) => d.prop === 'container' || d.prop === 'container-type');
          found.anchors ||= declarations.some((d) => ANCHORED.test(d.prop) || ANCHORED.test(d.value));
        }
        this.needsLayout.set(collected, found);
      }
      containers ||= found.containers;
      anchors ||= found.anchors;
    }
    return { containers, anchors };
  }

  private carrierFor(el: Element, axis: Axis): HTMLElement {
    return this.axisHome(el, axis) ?? document.documentElement;
  }

  /**
   * Where a variant of `axis` would go on a page showing the base one, which nothing
   * carries: on `<body>` for `body.dark`, and on `<html>` for a selector that does not say.
   * Null when it says, and there is nothing like that around `el`.
   */
  axisHome(el: Element, axis: Axis): HTMLElement | null {
    let asked = this.carriers.get(axis.name);
    if (!asked) {
      const counts = new Map<string, number>();
      const rules = new Set([...axis.tokens].flatMap((token) => this.collected.declarationsByToken.get(token) ?? []));
      for (const rule of rules) {
        for (const variant of axis.variants) {
          const carrier = variant.kind === 'base' ? null : carrierOf(rule.selector, variant.raw);
          if (carrier) counts.set(carrier, (counts.get(carrier) ?? 0) + rule.declarations.filter((d) => axis.tokens.has(d.prop)).length);
        }
      }
      asked = [...counts].sort((a, b) => b[1] - a[1]).map(([selector]) => selector);
      this.carriers.set(axis.name, asked);
    }
    for (const selector of asked) {
      let found: Element | null = null;
      // The outermost, so that whatever overrides a token on the way down still does.
      for (let node: Element | null = selector === '*' ? null : el; node; node = parentOf(node)) {
        try {
          if (bare(node).matches(selector)) found = node;
        } catch {
          break; // a selector that means nothing without what was taken out of it
        }
      }
      if (found) return found as HTMLElement;
      if (selector === '*') return document.documentElement;
    }
    return asked.length ? null : document.documentElement;
  }

  /**
   * Put `target` into `variant` for as long as `read` takes.
   *
   * Synchronously, so no frame is ever painted in the wrong variant, and in a `finally` so
   * a throw cannot leave the page stuck in it. Put back from a snapshot rather than by
   * re-applying what was there, which would reorder the class list, blank the value of a
   * presence-only attribute, and drop a second variant the owner also had.
   */
  private swapThrough(target: HTMLElement, axis: Axis, variant: Variant, read: () => void): boolean {
    return this.inPlace(() => {
      const carriers = [target];
      // Base is the absence of the others, so nothing further up can be in one of them either.
      for (let node = variant.kind === 'base' ? parentOf(target) : null; node; node = parentOf(node)) {
        if (axis.variants.some((v) => matchesVariant(node!, v))) carriers.push(node as HTMLElement);
      }
      const restore = carriers.map((carrier) => snapshot(carrier, axis));
      try {
        for (const carrier of carriers) {
          // An attribute about to be given another value is not taken off first, which would
          // put it back at the end of the element's attribute list.
          for (const other of axis.variants) {
            if (other.kind !== 'attr' || other.name !== variant.name) clearVariant(carrier, other);
          }
        }
        applyVariant(target, variant);
        read();
      } finally {
        for (const undo of restore) undo();
      }
      return true;
    });
  }

  /** Whether `renderedAcross` would answer from memory. */
  hasRendered(el: Element, axis: Axis, prop: string): boolean {
    const known = this.renderedFor(el).get(axis.name);
    return !!known && [...known.values()].every((values) => values.has(prop));
  }

  /**
   * What `el` itself computes to for each of `props` in every variant, by variant and then
   * property. Null for one there is no telling.
   *
   * This is the claim a locked finding makes, measured. It restyles the page once per
   * variant, so it is for elements where some rule gives a reason to doubt the claim, and
   * for more than a few of those at a time there is `render`.
   */
  renderedAcross(el: Element, axis: Axis, props: string[]): Map<string, Map<string, Rendered>> {
    if (!props.every((prop) => this.hasRendered(el, axis, prop))) {
      for (const _ of this.render([{ el, axis, props }])) continue;
    }
    return this.renderedFor(el).get(axis.name) ?? new Map();
  }

  /**
   * Work out `renderedAcross` for many elements, restyling the page once per variant rather
   * than once per variant for each of them.
   *
   * Yields between pieces of work, with the page as it was: true after one that restyled it.
   * With a `budgetMs`, a restyle is not asked to serve more elements than it can in that
   * time, or in the time the restyle itself took if that is longer. The restyles then never
   * cost more than the reading, so the whole stays in proportion to the number of elements.
   * An element that changes between two yields, or whose theme does, is left out, and has to
   * be asked about again.
   */
  *render(wants: Iterable<RenderWant>, budgetMs = Infinity): Generator<boolean> {
    const groups = new Map<Axis, Map<HTMLElement, RenderJob[]>>();
    let handled = 0;
    for (const { el, axis, props } of wants) {
      const target = this.axisOwner(el, axis) ?? this.carrierFor(el, axis);
      let targets = groups.get(axis);
      if (!targets) groups.set(axis, (targets = new Map()));
      let jobs = targets.get(target);
      if (!jobs) targets.set(target, (jobs = []));
      jobs.push({ el, props, state: this.stateOf(el), values: new Map() });
      if (++handled % RENDER_CHUNK === 0) yield false;
    }

    for (const [axis, targets] of groups) {
      for (const [target, jobs] of targets) {
        const here = activeVariant(target, axis);
        const styles = isSchemeAxis(axis) ? new Set(jobs.flatMap(({ el }) => this.stylesAbove(el))) : [];
        for (const variant of here ? axis.variants : []) {
          for (let from = 0; from < jobs.length && activeVariant(target, axis)?.raw === here!.raw; ) {
            const read = () => {
              // Which rules there are depends on the scheme, and those are the ones of this scheme.
              const rulesHold = !isSchemeAxis(axis) || variant.raw === here!.raw;
              from = this.renderSome(jobs, from, variant, rulesHold, budgetMs);
              return true;
            };
            if (variant.raw === here!.raw) read();
            else if (!(isSchemeAxis(axis) ? this.schemeThrough([...styles], true, read) : this.swapThrough(target, axis, variant, read))) {
              from = jobs.length; // Not to be had.
            }
            yield true;
          }
        }

        for (const { el, props, state, values } of jobs) {
          if (++handled % RENDER_CHUNK === 0) yield false;
          if (!here || this.stateOf(el) !== state) continue;
          const axes = this.renderedFor(el);
          let known = axes.get(axis.name);
          if (!known) axes.set(axis.name, (known = new Map()));
          for (const { raw } of axis.variants) {
            const found = values.get(raw);
            let into = known.get(raw);
            if (!into) known.set(raw, (into = new Map()));
            for (const prop of props) into.set(prop, found?.get(prop) ?? null);
          }
        }
      }
    }
  }

  /** Read `jobs` from `from` on, with the page in `variant`, and say how far that got. */
  private renderSome(jobs: RenderJob[], from: number, { raw }: Variant, rulesHold: boolean, budgetMs: number): number {
    const start = performance.now();
    let restyled: number | null = null;
    for (let i = from; i < jobs.length; i++) {
      const { el, props, values } = jobs[i]!;
      values.set(raw, this.computedNow(el, props, rulesHold));
      const now = performance.now();
      restyled ??= now; // The first one paid for it.
      if (now - restyled > Math.max(budgetMs, restyled - start)) return i + 1;
    }
    return jobs.length;
  }

  /** What `el` computes to for each of `props`, as the page stands, without laying it out. */
  private computedNow(el: Element, props: string[], rulesHold: boolean): Map<string, Rendered> {
    const out = new Map<string, Rendered>();
    const cs = getComputedStyle(el);
    const node = bare(el);
    // The value the cascade came to, before layout has had a say in it.
    const map = typeof node.computedStyleMap === 'function' ? node.computedStyleMap() : null;
    for (const prop of props) {
      if (!LAID_OUT.test(prop)) out.set(prop, cs.getPropertyValue(prop));
      else if (map) out.set(prop, map.get(prop)?.toString() ?? null);
      else out.set(prop, rulesHold ? this.authoredNow(el, prop) : null);
    }
    // A property that transitions still has its old value now, and says where it is going.
    for (const { prop, end } of transitionsOn(el)) if (out.has(prop)) out.set(prop, end);
    // One that reads a token in transition has its old value too, and does not.
    for (const { now } of this.transitioningTokens(el).values()) {
      for (const [prop, value] of out) if (value !== null && this.meansTheSame(value, now, el)) out.set(prop, null);
    }
    return out;
  }

  /** Whether some token's text comes to `computed`. */
  private meansTheSame(computed: string, text: string, el: Element): boolean {
    return computed === text || this.resolve([text], el).get(text)!.value === computed;
  }

  /**
   * The value the page's rules give `el`, where that can be said without asking the browser
   * for the element's style: a colour or a length, written out.
   */
  private authoredNow(el: Element, prop: string): Rendered {
    const root = bare(el).getRootNode();
    const spec = specifiedValue(el, prop, root instanceof ShadowRoot ? this.shadow(root) : this.collected);
    // Whether a container query holds is what there is no asking.
    if (!spec || spec.conditional) return null;
    const { value } = spec;
    const rem = /^(-?[\d.]+)rem$/i.exec(value);
    if (rem) return `${round(parseFloat(rem[1]!) * parseFloat(getComputedStyle(document.documentElement).fontSize))}px`;
    return /^-?[\d.]+px$/i.test(value) || parseColor(value) ? value : null;
  }

  private renderedFor(el: Element): Map<string, Map<string, Map<string, Rendered>>> {
    const witness = this.stateOf(el);
    const { style } = this.marks.get(el)!;
    let known = this.rendered.get(el);
    if (known?.witness !== witness || known.style !== style) this.rendered.set(el, (known = { witness, style, axes: new Map() }));
    return known.axes;
  }

  /** `witnessOf`, and what else decides which rules apply to the element itself. */
  private stateOf(el: Element): string {
    const node = bare(el);
    return `${this.markOf(el)};${node.matches(':hover')}${node.matches(':focus')}${this.schemeAxis ? currentScheme() : ''}`;
  }

  /**
   * Something that is different whenever the element could have moved to another context by
   * any route short of a stylesheet changing, which is what `invalidate` is for: every class
   * and attribute from `el` to the root, and the inherited state a signature depends on.
   */
  private witnessOf(el: Element): string {
    const cs = getComputedStyle(el);
    return `${this.markOf(el)};${cs.colorScheme};${cs.fontSize}`;
  }

  /**
   * A number that stands for every attribute from `el` to the root.
   *
   * The attributes are remembered as the strings the DOM holds, not copied out into one of
   * our own: a page can keep half a megabyte of state in an attribute on its outermost
   * element, and everything on the page is inside that.
   *
   * A `style` attribute counts only if it sets something a descendant could inherit as a
   * token or a colour scheme, since scripts animate a page by writing to it every frame.
   */
  private markOf(el: Element): number {
    const path: Element[] = [];
    for (let node: Element | null = el; node; node = parentOf(node)) path.push(node);
    let above = 0;
    for (const element of path.reverse()) {
      const node = bare(element);
      const known = this.marks.get(element);
      const attributes: (string | null)[] = [];
      let style: string | null = null;
      for (const name of node.getAttributeNames()) {
        if (name === 'style') style = node.getAttribute(name);
        else attributes.push(name, node.getAttribute(name));
      }
      if (
        known &&
        known.above === above &&
        known.attributes.length === attributes.length &&
        known.attributes.every((value, i) => value === attributes[i]) &&
        (known.style === style || (!isInherited(known.style) && !isInherited(style)))
      ) {
        known.style = style;
        above = known.id;
        continue;
      }
      const id = ++this.lastMark;
      const setters = this.settersOn(element);
      const parent = parentOf(element);
      const before = (parent && this.marks.get(parent)?.path) ?? '';
      const own = `/${setters.map((setter) => setter.id).join()}`;
      // A run of the same is as good as one, or a rule for `*` would make every depth a place of its own.
      const path = setters.length && !before.endsWith(own) ? before + own : before;
      this.marks.set(element, { above, attributes, style, id, setters, path });
      above = id;
    }
    return above;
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
    const there = SCHEME_VARIANTS[opposite(here)];
    if (!this.schemeThrough(styles, this.pinsRoot || styles.length > 1, () => record(there, this.valuesAt(el, tokens)))) {
      record(there, new Map(tokens.map((token) => [token, ''])));
    }
  }

  /** Run `read` with the page in the other colour scheme. False, without having run it, if it cannot be. */
  private schemeThrough(styles: Collected[], pinRoot: boolean, read: () => void): boolean {
    return this.inPlace(() => {
      const done = inOtherScheme(sitesIn(styles), pinRoot, () => (read(), true)) ?? false;
      if (!done) this.refused = true;
      return done;
    });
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
    wearVariant(owner, axis, variant);
    this.invalidate();
    return true;
  }

  private flipScheme(to: Scheme): boolean {
    // Everywhere, not just above the element that was asked about, or half the page switches.
    const roots: ShadowRoot[] = [];
    const visit = (root: Document | ShadowRoot) => {
      for (const el of root.querySelectorAll('*')) {
        const { shadowRoot } = bare(el);
        if (!shadowRoot || isTooling(el)) continue;
        roots.push(shadowRoot);
        visit(shadowRoot);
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
   *
   * Shadow roots go too, since holding on to one keeps a component alive that the page may
   * have thrown away. Any that is still there is found again when something in it is read.
   * The scroll listeners go as well, and come back if xray is asked again.
   */
  release(): void {
    releaseScheme();
    stopListeningForScrolling();
    this.shadows.clear();
    this.sync(this.collected);
    this.invalidate();
  }

  invalidate(): void {
    this.contexts.clear();
    this.resolutions.clear();
    this.seen = new WeakMap();
    this.rendered = new WeakMap();
    this.marks = new WeakMap();
    this.setters = new WeakMap();
  }
}

const sitesIn = (styles: Collected[]): SchemeSites[] => styles.flatMap(({ scheme }) => (scheme ? [scheme] : []));

/** Everything on the page, shadow roots included. Not xray's own. */
function everyElement(root: Document | ShadowRoot = document): Element[] {
  return [...root.querySelectorAll('*')].flatMap((el) => {
    const { shadowRoot } = bare(el);
    return shadowRoot && !isTooling(el) ? [el, ...everyElement(shadowRoot)] : [el];
  });
}

/** `button:not(.off):is(.dark *)` to `button`. */
function withoutPseudoClasses(compound: string): string {
  let out = compound;
  // From the inside out, since they nest.
  for (let last = ''; last !== out; ) {
    last = out;
    out = out.replace(/(?<!\\):{1,2}[-\w]+\([^()]*\)/g, '');
  }
  return out.replace(/(?<!\\):{1,2}[-\w]+/g, '');
}

/** Whether a `style` attribute can change what tokens mean further down. */
const isInherited = (style: string | null) => style !== null && /--|color-scheme/i.test(style);

/** The properties in transition on `el`, and the value each will end at. */
function transitionsOn(el: Element): { prop: string; end: string }[] {
  const out: { prop: string; end: string }[] = [];
  for (const animation of bare(el).getAnimations()) {
    if (!(animation instanceof CSSTransition)) continue;
    const prop = animation.transitionProperty;
    const last = (animation.effect as KeyframeEffect | null)?.getKeyframes().at(-1);
    const end = last?.[prop.startsWith('--') ? prop : prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())];
    if (typeof end === 'string') out.push({ prop, end: end.trim() });
  }
  return out;
}

/** Custom properties set by a `style` attribute on `el` or anything above it. */
function inlineTokens(el: Element): Set<string> {
  const out = new Set<string>();
  for (let node: Element | null = el; node; node = parentOf(node)) {
    const styled = bare(node as HTMLElement);
    if (!styled.getAttribute('style')?.includes('--')) continue;
    const { style } = styled;
    for (let i = 0; i < style.length; i++) {
      const prop = style.item(i);
      if (prop.startsWith('--')) out.add(prop);
    }
  }
  return out;
}
