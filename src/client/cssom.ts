/**
 * A working model of the cascade.
 *
 * `getComputedStyle` tells you an element's padding is `8px`. It cannot tell you
 * whether the author wrote `8px` or `var(--spacing-100)` — and that distinction is
 * the entire point of this tool. So we collect every style rule in the document,
 * match them against the element ourselves, and recover the *specified* value.
 */

import { allowsBoth, currentScheme, extendHold, isHeld, swapScheme, type Scheme, type SchemeSites } from './scheme.js';

export interface Declaration {
  prop: string;
  /** Raw authored text, e.g. `var(--salt-spacing-100)` or `8px`. */
  value: string;
  important: boolean;
}

export interface CollectedRule {
  /** One compound selector from the rule's selector list. */
  selector: string;
  specificity: Specificity;
  /** Document order; later wins ties. */
  order: number;
  /** Layer precedence: unlayered is Infinity, otherwise index in layer order. */
  layer: number;
  /** True when the rule sits inside a condition we could not evaluate (e.g. a container query). */
  conditional: boolean;
  /**
   * The `@scope` blocks around the rule, which `selector` alone says nothing about. All
   * of them have to contain an element for the rule to apply to it.
   */
  scopes?: Scope[];
  /**
   * Custom properties set by this style rule, counting the whole of it as written: the
   * CSSOM splits off what sits in a nested `@media` or after a nested rule.
   */
  ownTokens?: Set<string>;
  /** Set when the rule applies in the current colour scheme and not in the other one. */
  schemeOnly?: boolean;
  declarations: Declaration[];
  /**
   * The live declaration block. Kept because enumeration yields whatever the
   * author wrote — `padding` if they used the shorthand — while we usually need
   * to ask about a longhand.
   */
  style: CSSStyleDeclaration;
  sheetHref: string | null;
}

/** `@scope (start) to (end)`, as selectors. */
export interface Scope {
  start: string;
  end: string | null;
}

export type Specificity = [number, number, number];

export function compareSpecificity(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/**
 * Where the escape starting at the backslash `s[i]` ends.
 *
 * Tailwind puts punctuation in class names (`.md\:p-4`, `.p-\[13px\]`, `.w-1\/2`), and a
 * scanner that does not step over the escaped character reads it as syntax: a pseudo-class,
 * an attribute selector, the end of the name.
 */
function escapeEnd(s: string, i: number): number {
  const hex = /^[0-9a-f]{1,6}\s?/i.exec(s.slice(i + 1, i + 8));
  return i + 1 + (hex ? hex[0].length : 1);
}

/** The text an escaped identifier stands for, which is what `classList` holds. */
export function unescapeIdent(ident: string): string {
  return ident.replace(/\\(?:([0-9a-f]{1,6})\s?|([^]))/gi, (_, hex: string | undefined, char: string) =>
    hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char,
  );
}

/** Where the bracket opened at `s[from]` closes, stepping over quotes and escapes. */
export function bracketEnd(s: string, from: number): number {
  let depth = 0;
  let quote = '';
  for (let i = from; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\') i = escapeEnd(s, i) - 1;
    else if (quote) quote = ch === quote ? '' : quote;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && --depth === 0) return i;
  }
  return s.length;
}

/** Split a selector list on top-level commas only. */
export function splitSelectorList(selectorText: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < selectorText.length; i++) {
    const ch = selectorText[i]!;
    if (ch === '\\') {
      i = escapeEnd(selectorText, i) - 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(selectorText.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = selectorText.slice(start).trim();
  if (last) out.push(last);
  return out;
}

/** Characters that can appear in a CSS identifier as themselves (incl. non-ASCII). */
const IDENT_CHAR = /[-\w\u0080-\uffff]/;

const ZERO_SPECIFICITY_PSEUDOS = new Set(['where']);
const MAX_OF_INNER_PSEUDOS = new Set(['is', 'not', 'has', 'matches', '-webkit-any', '-moz-any']);

/**
 * Selectors Level 4 specificity. Handles :is()/:not()/:has() (max of the inner
 * list) and :where() (zero), which Tailwind v4 and most modern resets rely on.
 */
export function specificity(selector: string): Specificity {
  let a = 0;
  let b = 0;
  let c = 0;
  let i = 0;
  const s = selector;

  const readBalanced = (from: number): [string, number] => {
    const end = bracketEnd(s, from);
    return [s.slice(from + 1, end), end + 1];
  };

  const readIdent = (from: number): [string, number] => {
    let j = from;
    while (j < s.length && (s[j] === '\\' || IDENT_CHAR.test(s[j]!))) j = s[j] === '\\' ? escapeEnd(s, j) : j + 1;
    return [s.slice(from, j), j];
  };

  while (i < s.length) {
    const ch = s[i]!;
    if (ch === '#') {
      const [, next] = readIdent(i + 1);
      a++;
      i = next;
    } else if (ch === '.') {
      const [, next] = readIdent(i + 1);
      b++;
      i = next;
    } else if (ch === '[') {
      b++;
      i = bracketEnd(s, i) + 1;
    } else if (ch === ':') {
      const doubled = s[i + 1] === ':';
      const [name, afterName] = readIdent(i + (doubled ? 2 : 1));
      let next = afterName;
      let inner: string | null = null;
      if (s[next] === '(') {
        const [content, afterParen] = readBalanced(next);
        inner = content;
        next = afterParen;
      }
      const lower = name.toLowerCase();
      if (doubled) {
        c++;
      } else if (ZERO_SPECIFICITY_PSEUDOS.has(lower)) {
        // contributes nothing
      } else if (inner !== null && MAX_OF_INNER_PSEUDOS.has(lower)) {
        let best: Specificity = [0, 0, 0];
        for (const part of splitSelectorList(inner)) {
          const sp = specificity(part);
          if (compareSpecificity(sp, best) > 0) best = sp;
        }
        a += best[0];
        b += best[1];
        c += best[2];
      } else if (inner !== null && (lower === 'nth-child' || lower === 'nth-last-child')) {
        // `:nth-child(n of S)` adds the max of S on top of the pseudo-class itself.
        b++;
        const ofIndex = inner.toLowerCase().indexOf(' of ');
        if (ofIndex !== -1) {
          let best: Specificity = [0, 0, 0];
          for (const part of splitSelectorList(inner.slice(ofIndex + 4))) {
            const sp = specificity(part);
            if (compareSpecificity(sp, best) > 0) best = sp;
          }
          a += best[0];
          b += best[1];
          c += best[2];
        }
      } else {
        b++;
      }
      i = next;
    } else if (ch === '\\' || IDENT_CHAR.test(ch)) {
      const [name, next] = readIdent(i);
      if (name !== '*') c++;
      i = next;
    } else {
      i++;
    }
  }
  return [a, b, c];
}

function declarationsOf(style: CSSStyleDeclaration): Declaration[] {
  const out: Declaration[] = [];
  for (let i = 0; i < style.length; i++) {
    const prop = style.item(i);
    if (!prop) continue;
    out.push({
      prop,
      value: style.getPropertyValue(prop).trim(),
      important: style.getPropertyPriority(prop) === 'important',
    });
  }
  return out;
}

/**
 * Rules bucketed by the key of their rightmost compound selector, the way a real
 * engine does it.
 *
 * Without this, matching one element means calling `el.matches()` once per rule
 * in the document — fine for a hand-written sheet, ruinous for a Tailwind dev
 * build with tens of thousands of utility rules.
 */
export interface RuleBuckets {
  /** On a page with no doctype `.Card` matches `class="card"`, and the keys are in lower case. */
  quirks: boolean;
  byId: Map<string, CollectedRule[]>;
  byClass: Map<string, CollectedRule[]>;
  byTag: Map<string, CollectedRule[]>;
  /** Rules whose key we could not determine; always candidates. */
  unkeyed: CollectedRule[];
}

export interface Collected {
  rules: CollectedRule[];
  buckets: RuleBuckets;
  /** Every custom property name declared anywhere in the document. */
  tokenNames: string[];
  /** Where each token is declared, keyed by name. */
  declarationsByToken: Map<string, CollectedRule[]>;
  /** Sheets we could not read (cross-origin). */
  skippedSheets: string[];
  /**
   * Properties `@property` gives a type to. Their computed value is a finished length, with
   * no trace of the units it was written in.
   */
  typedTokens?: Set<string>;
  /** Where the rules were read from. */
  root?: Document | ShadowRoot;
  scheme?: SchemeFacts;
}

/** What a set of stylesheets does differently in light and dark. */
export interface SchemeFacts extends SchemeSites {
  /** The scheme showing when the rules were read, which decided what is in `rules`. */
  readIn: Scheme | null;
  /** Rules that apply only in the other scheme. Not in `rules`, since they do not apply now. */
  elsewhere: CollectedRule[];
  /** Custom properties declared by any rule that applies in only one of the two. */
  tokens: Set<string>;
  /** Custom properties some rule writes with `light-dark()`. */
  lightDark: Set<string>;
  /** Selectors of the rules whose `color-scheme` leaves the choice to the system. */
  followers: string[];
  /** True when a rule that applies in only one scheme sets `color-scheme` itself. */
  setsColorScheme: boolean;
  /** Sheets that apply in only one scheme and cannot be read. */
  unreadable: string[];
}

/** One cascade layer. Children are in order of first appearance, which is their order. */
interface Layer {
  children: Map<string, Layer>;
  rank: number;
}

const newLayer = (): Layer => ({ children: new Map(), rank: Infinity });

/** The layer called `name` inside `parent`, declaring it if this is its first mention. */
function layerIn(parent: Layer, name: string): Layer {
  let layer = parent;
  // An anonymous layer is a new one each time. No name can clash with the key, because
  // no name can contain a space.
  for (const part of name ? name.split('.') : [`anonymous ${parent.children.size}`]) {
    let child = layer.children.get(part);
    if (!child) layer.children.set(part, (child = newLayer()));
    layer = child;
  }
  return layer;
}

/** Number the layers under `parent` lowest first. What a layer holds directly beats its children. */
function rankLayers(parent: Layer, next = 0): number {
  for (const child of parent.children.values()) {
    next = rankLayers(child, next);
    child.rank = next++;
  }
  return next;
}

/** What surrounds a rule in the stylesheet. */
interface Surroundings {
  layer: Layer;
  conditional: boolean;
  href: string | null;
  /** The selectors `&` stands for, or null outside a style rule. */
  parents: string[] | null;
  /** The enclosing style rule's `ownTokens`, for the declarations split off from it. */
  own: Set<string>;
  scopes: Scope[];
  /**
   * What `:scope` means here, or `&` outside a style rule. Null inside an `@scope` with no
   * start, whose root is wherever the `<style>` element sits: not something a selector can say.
   */
  scopeRoot: string | null;
  /** Whether the conditions around the rule hold now, and whether they would in the other scheme. */
  now: boolean;
  other: boolean;
}

/** `matches(':scope')` is true of whatever element is asked, so these have to be replaced. */
const SCOPE_ROOT = /(?<!\\):scope(?![-\w])/g;
/** Escaped, it is part of a name: Tailwind's `[&>svg]:p-4` is the class `.\[\&\>svg\]\:p-4`. */
const NESTING = /(?<!\\)&/;

/**
 * Write a nested selector out in full, so it means the same thing on its own.
 *
 * `matches('&.active')` is not an error: outside a style rule `&` means the element being
 * asked about, so it matches every `.active` on the page, and `& .icon` matches none.
 * Both are wrong and neither says so.
 */
export function resolveNested(selector: string, parents: string[]): string {
  const whole = parents.length === 1 ? parents[0]! : `:is(${parents.join(', ')})`;
  // Substituting the text keeps the selector readable, and is only the same selector when
  // nothing in the parent can bind differently in its new position.
  const plain = parents.length === 1 && !/[\s>+~]/.test(whole);

  let out = '';
  let found = false;
  let quote: string | null = null;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (ch === '\\') {
      const end = escapeEnd(selector, i);
      out += selector.slice(i, end);
      i = end - 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '&') {
      found = true;
      const leading = out === '';
      const starts = leading || /[\s>+~(,]$/.test(out);
      // `&div` is legal and means `div:is(…)`; run together it would name another class.
      const joins = IDENT_CHAR.test(selector[i + 1] ?? '');
      out += starts && !joins && (leading || plain) ? whole : `:is(${parents.join(', ')})`;
      continue;
    }
    out += ch;
  }
  return found ? out : `${whole} ${selector}`;
}

const LIGHT_DARK = /\blight-dark\(/i;

/** Does this media query apply right now? Anything that cannot be asked is assumed to. */
function mediaMatches(media: string | undefined): boolean {
  if (!media) return true;
  try {
    return window.matchMedia(media).matches;
  } catch {
    return true;
  }
}

/**
 * Walk every readable stylesheet and flatten it into an ordered rule list.
 *
 * Conditional groups are unwrapped: media and supports conditions are evaluated
 * now, container queries are kept but flagged, since we cannot evaluate them
 * without knowing the element in advance.
 *
 * Accepts a shadow root as well as the document: a shadow root scopes its own
 * selectors, so an element inside one must be matched against its rules, not the
 * document's.
 */
export function collectRules(root: Document | ShadowRoot = document): Collected {
  const rules: CollectedRule[] = [];
  const layers: Layer[] = [];
  const skippedSheets: string[] = [];
  const typedTokens = new Set<string>();
  const unlayered = newLayer();
  const scheme: SchemeFacts = {
    readIn: null,
    media: [],
    styles: [],
    elsewhere: [],
    tokens: new Set(),
    lightDark: new Set(),
    followers: [],
    setsColorScheme: false,
    unreadable: [],
  };

  /** Step inside a media condition. Null when what it guards applies in neither scheme. */
  const enter = <T extends { now: boolean; other: boolean }>(media: MediaList | undefined, at: T): T | null => {
    const text = media?.mediaText;
    if (!text) return at;
    const swapped = swapScheme(text);
    const now = at.now && mediaMatches(text);
    let other = now;
    if (swapped !== text) {
      scheme.media.push(media!);
      other = at.other && mediaMatches(swapped);
    } else if (at.now !== at.other) {
      other = at.other && mediaMatches(text);
    }
    if (!now && !other) return null;
    return now === at.now && other === at.other ? at : { ...at, now, other };
  };

  const add = (style: CSSStyleDeclaration, selectors: { text: string; specificity: Specificity }[], at: Surroundings) => {
    const declarations = declarationsOf(style);
    if (!declarations.length) return;
    const oneScheme = at.now !== at.other;
    for (const { prop, value } of declarations) {
      if (prop.startsWith('--')) {
        at.own.add(prop);
        if (oneScheme) scheme.tokens.add(prop);
        if (LIGHT_DARK.test(value)) scheme.lightDark.add(prop);
      } else if (prop === 'color-scheme') {
        if (oneScheme) scheme.setsColorScheme = true;
        if (!allowsBoth(value) && !isHeld(style)) continue;
        scheme.styles.push(style);
        scheme.followers.push(...selectors.map((s) => s.text));
      }
    }
    for (const { text, specificity } of selectors) {
      if (at.now) layers.push(at.layer);
      (at.now ? rules : scheme.elsewhere).push({
        selector: text,
        specificity,
        order: rules.length,
        layer: Infinity, // Not known until every sheet has had its say.
        conditional: at.conditional,
        ...(at.scopes.length ? { scopes: at.scopes } : null),
        ownTokens: at.own,
        ...(oneScheme && at.now ? { schemeOnly: true } : null),
        declarations,
        style,
        sheetHref: at.href,
      });
    }
  };

  const walk = (list: CSSRuleList, at: Surroundings) => {
    for (let i = 0; i < list.length; i++) {
      const rule = list[i]!;
      const type = rule.constructor?.name ?? '';

      if (type === 'CSSStyleRule' || rule instanceof CSSStyleRule) {
        const styleRule = rule as CSSStyleRule;
        const selectors = splitSelectorList(styleRule.selectorText);
        const { parents, scopeRoot } = at;
        const scored: { text: string; specificity: Specificity }[] = [];
        for (const written of selectors) {
          let text = written;
          if (parents) text = resolveNested(text, parents);
          else if (NESTING.test(text)) {
            if (scopeRoot === null) continue;
            text = resolveNested(text, [scopeRoot]);
          }
          // Scored before this, because `:scope` counts as a pseudo-class whatever its root is.
          const score = specificity(text);
          if (text.search(SCOPE_ROOT) !== -1) {
            if (scopeRoot === null) continue;
            text = text.replace(SCOPE_ROOT, scopeRoot);
          }
          scored.push({ text, specificity: score });
        }
        const own = new Set<string>();
        add(styleRule.style, scored, { ...at, own });
        // Nested rules (CSS nesting, used heavily by Tailwind v4).
        const nested = (styleRule as CSSStyleRule & { cssRules?: CSSRuleList }).cssRules;
        if (nested?.length && scored.length) walk(nested, { ...at, own, parents: scored.map((s) => s.text) });
        continue;
      }

      // Declarations written after a nested rule, or directly inside a nested `@media`.
      // They belong to the enclosing style rule.
      if (type === 'CSSNestedDeclarations') {
        if (at.parents) add((rule as unknown as { style: CSSStyleDeclaration }).style, at.parents.map((text) => ({ text, specificity: specificity(text) })), at);
        continue;
      }

      if (type === 'CSSMediaRule') {
        const media = rule as CSSMediaRule;
        const inside = enter(media.media, at);
        if (inside) walk(media.cssRules, inside);
        continue;
      }

      if (type === 'CSSSupportsRule') {
        const cond = (rule as CSSSupportsRule).conditionText;
        let ok = true;
        try {
          ok = CSS.supports(cond);
        } catch {
          ok = true;
        }
        if (ok) walk((rule as CSSSupportsRule).cssRules, at);
        continue;
      }

      if (type === 'CSSLayerBlockRule') {
        const block = rule as CSSLayerBlockRule;
        // One that does not apply now has not been declared yet, and naming it here would
        // give it a place in the order it does not have.
        walk(block.cssRules, at.now ? { ...at, layer: layerIn(at.layer, block.name) } : at);
        continue;
      }

      if (type === 'CSSLayerStatementRule') {
        if (at.now) for (const name of (rule as CSSLayerStatementRule).nameList) layerIn(at.layer, name);
        continue;
      }

      if (type === 'CSSContainerRule') {
        walk((rule as unknown as { cssRules: CSSRuleList }).cssRules, { ...at, conditional: true });
        continue;
      }

      if (type === 'CSSScopeRule') {
        const block = rule as unknown as { start: string | null; end: string | null; cssRules: CSSRuleList };
        const { start, end } = block;
        walk(block.cssRules, {
          ...at,
          parents: null,
          conditional: at.conditional || !start,
          scopes: start ? [...at.scopes, { start, end }] : at.scopes,
          scopeRoot: start && `:where(${start})`,
        });
        continue;
      }

      if (type === 'CSSImportRule') {
        const imported = rule as CSSImportRule & { layerName?: string | null; supportsText?: string | null };
        const { styleSheet: sheet, layerName } = imported;
        // Null when it never loaded, which includes a `supports()` that did not hold.
        const inside = sheet && enter(imported.media, at);
        if (!inside) continue;
        readSheet(sheet, layerName == null || !inside.now ? inside : { ...inside, layer: layerIn(at.layer, layerName) });
        continue;
      }

      if (type === 'CSSPropertyRule') {
        const { name, syntax } = rule as CSSPropertyRule;
        if (syntax !== '*' && at.now) typedTokens.add(name);
        continue;
      }

      // Only in force for the instant an element first appears, so never the answer to
      // "what is this element's padding".
      if (type === 'CSSStartingStyleRule') continue;

      // Some group this was written before. Its rules may or may not apply.
      const kids = (rule as unknown as { cssRules?: CSSRuleList }).cssRules;
      if (kids?.length && type !== 'CSSKeyframesRule') walk(kids, { ...at, conditional: true });
    }
  };

  const readSheet = (sheet: CSSStyleSheet, outside: Pick<Surroundings, 'layer' | 'now' | 'other'>) => {
    // `<link media="print">` and a switched-off theme are in the list, but style nothing.
    const at = sheet.disabled ? null : enter(sheet.media, outside);
    if (!at) return;
    let list: CSSRuleList;
    try {
      list = sheet.cssRules;
    } catch {
      const name = sheet.href ?? '(inline)';
      if (at.now) skippedSheets.push(name);
      if (at.now !== at.other) scheme.unreadable.push(name);
      return;
    }
    const { layer, now, other } = at;
    walk(list, { layer, now, other, conditional: false, href: sheet.href, parents: null, own: new Set(), scopes: [], scopeRoot: ':root' });
  };

  const top = { layer: unlayered, now: true, other: true };
  for (const sheet of Array.from(root.styleSheets)) readSheet(sheet as CSSStyleSheet, top);
  for (const sheet of Array.from(root.adoptedStyleSheets ?? [])) readSheet(sheet, top);

  // A sheet that arrived while the page was flipped is still showing the system's scheme.
  // Once it has joined in, different rules apply.
  if (extendHold(scheme)) return collectRules(root);
  if (scheme.media.length) scheme.readIn = currentScheme();

  rankLayers(unlayered);
  rules.forEach((rule, i) => (rule.layer = layers[i]!.rank));

  const declarationsByToken = new Map<string, CollectedRule[]>();
  for (const rule of rules) {
    for (const decl of rule.declarations) {
      if (!decl.prop.startsWith('--')) continue;
      const bucket = declarationsByToken.get(decl.prop);
      if (bucket) bucket.push(rule);
      else declarationsByToken.set(decl.prop, [rule]);
    }
  }

  return {
    rules,
    buckets: bucketRules(rules, (root.ownerDocument ?? (root as Document)).compatMode === 'BackCompat'),
    tokenNames: [...declarationsByToken.keys()],
    declarationsByToken,
    skippedSheets,
    typedTokens,
    root,
    scheme,
  };
}

/** The rightmost compound selector — the part that has to match the element itself. */
export function rightmostCompound(selector: string): string {
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (ch === '\\') {
      i = escapeEnd(selector, i) - 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) start = i + 1;
  }
  return selector.slice(start).trim();
}

const IDENT = String.raw`(?:\\[0-9a-fA-F]{1,6}\s?|\\[^]|[-\w\u0080-\uffff])+`;
const NAME = new RegExp(IDENT, 'y');

type BucketKey = ['byId' | 'byClass' | 'byTag', string];

/**
 * What an element must have for `selector` to match it, or null when no one thing decides.
 *
 * Only what sits outside brackets counts. The class in `button:not(.off)` is one a
 * matching button does *not* have, and the one in `a[href="x.pdf"]` is not a class, so
 * filing either rule under it hides the rule from every element it applies to. `:is()` and
 * `:where()` alone are filed under each alternative, since matching takes any one of them.
 */
function keysOf(selector: string): BucketKey[] | null {
  const compound = rightmostCompound(selector);
  const nameAt = (i: number) => {
    NAME.lastIndex = i;
    return NAME.exec(compound)?.[0] ?? '';
  };

  let id = '';
  let cls = '';
  // `svg|a` is about its namespace as well, and what comes first is not the tag.
  const tag = nameAt(0);
  const typed = tag && compound[tag.length] !== '|';
  for (let i = tag.length; i < compound.length; ) {
    const ch = compound[i]!;
    if (ch === '(' || ch === '[') i = bracketEnd(compound, i) + 1;
    else if (ch === '#' || ch === '.') {
      // Read whole, or the `#` in `.bg-\[\#fff\]` is taken for the start of an id.
      const name = nameAt(i + 1);
      if (ch === '#') id ||= name;
      else cls ||= name;
      i += 1 + name.length;
    } else i++;
  }

  if (id) return [['byId', unescapeIdent(id)]];
  if (cls) return [['byClass', unescapeIdent(cls)]];
  if (typed) return [['byTag', unescapeIdent(tag).toLowerCase()]];

  // Whatever follows the list only narrows it: `:where(p):not(.plain)` still needs a `p`.
  const list = /^:(?:is|where)(?=\()/.exec(compound)?.[0].length;
  if (!list) return null;
  const alternatives = splitSelectorList(compound.slice(list + 1, bracketEnd(compound, list))).map(keysOf);
  return alternatives.every((keys) => keys !== null) ? alternatives.flat() : null;
}

export function bucketRules(rules: CollectedRule[], quirks = false): RuleBuckets {
  const buckets: RuleBuckets = {
    quirks,
    byId: new Map(),
    byClass: new Map(),
    byTag: new Map(),
    unkeyed: [],
  };

  for (const rule of rules) {
    const keys = keysOf(rule.selector);
    if (!keys) {
      buckets.unkeyed.push(rule);
      continue;
    }
    for (const [map, name] of keys) {
      const key = quirks ? name.toLowerCase() : name;
      const bucket = buckets[map].get(key);
      if (bucket) bucket.push(rule);
      else buckets[map].set(key, [rule]);
    }
  }

  return buckets;
}

export interface SpecifiedValue {
  value: string;
  important: boolean;
  origin: 'inline' | 'rule';
  selector: string | null;
  sheetHref: string | null;
  conditional: boolean;
  /** True when the rule sits in an `@scope`, whose place in the cascade is only approximated. */
  scoped?: boolean;
  /** Set when the value came from a shorthand we could not safely split, e.g. `padding: 0 var(--x)`. */
  viaShorthand: string | null;
}

/** The stylesheet a value was written in. Null for one written on the element. */
export const sheetOf = (spec: SpecifiedValue): CSSStyleSheet | null => winners.get(spec)?.style.parentRule?.parentStyleSheet ?? null;

/**
 * Shorthands we fall back to when a longhand lookup comes up empty.
 *
 * `padding: 0 var(--gap)` cannot be split by the CSSOM — var() substitution
 * happens after parsing, so the longhands hold a "pending substitution" and read
 * back as empty. Rather than guess which side got the var, we report the
 * shorthand and stop; a false silence beats a false finding.
 *
 * Every property `analyse.ts` checks that a shorthand can set has to be here. One that is
 * missing does not just go unread: the declaration it lost to is reported as the winner.
 * (`grid-gap` and its longhands need no entry, since the CSSOM reads them back as `gap`.)
 */
const SHORTHANDS: Record<string, string[]> = {
  'padding-top': ['padding'],
  'padding-right': ['padding'],
  'padding-bottom': ['padding'],
  'padding-left': ['padding'],
  'margin-top': ['margin'],
  'margin-right': ['margin'],
  'margin-bottom': ['margin'],
  'margin-left': ['margin'],
  'row-gap': ['gap'],
  'column-gap': ['gap'],
  'border-top-width': ['border-width', 'border-top', 'border'],
  'border-right-width': ['border-width', 'border-right', 'border'],
  'border-bottom-width': ['border-width', 'border-bottom', 'border'],
  'border-left-width': ['border-width', 'border-left', 'border'],
  'border-top-color': ['border-color', 'border-top', 'border'],
  'border-right-color': ['border-color', 'border-right', 'border'],
  'border-bottom-color': ['border-color', 'border-bottom', 'border'],
  'border-left-color': ['border-color', 'border-left', 'border'],
  'border-top-left-radius': ['border-radius'],
  'border-top-right-radius': ['border-radius'],
  'border-bottom-right-radius': ['border-radius'],
  'border-bottom-left-radius': ['border-radius'],
  'font-size': ['font'],
  'line-height': ['font'],
  'background-color': ['background'],
  'outline-color': ['outline'],
  'text-decoration-color': ['text-decoration'],
  'caret-color': ['caret'],
  top: ['inset'],
  right: ['inset'],
  bottom: ['inset'],
  left: ['inset'],
};

for (const axis of ['block', 'inline']) {
  for (const end of ['start', 'end']) {
    const side = `${axis}-${end}`;
    for (const box of ['padding', 'margin', 'inset']) SHORTHANDS[`${box}-${side}`] = [`${box}-${axis}`];
    for (const part of ['width', 'color']) {
      SHORTHANDS[`border-${side}-${part}`] = [`border-${axis}-${part}`, `border-${side}`, `border-${axis}`];
    }
  }
}

/** The writing mode and direction of an element, which logical properties are relative to. */
export const flowOf = (style: CSSStyleDeclaration): string => `${style.writingMode}/${style.direction}`;
const USUAL_FLOW = 'horizontal-tb/ltr';

/** For each flow, the logical property that means the same as a physical one. */
const logicalNames = new Map<string, Map<string, string>>();

/**
 * `padding-left` is `padding-inline-start` in English and `padding-inline-end` in Arabic.
 *
 * The two are one property as far as the cascade is concerned: whichever was declared last,
 * or more specifically, is the one that counts. Reading only the physical name reports
 * whatever `px-4` was put there to override.
 */
function logicalIn(flow: string): Map<string, string> {
  let names = logicalNames.get(flow);
  if (names) return names;
  logicalNames.set(flow, (names = new Map()));

  const [mode, direction] = flow.split('/') as [string, string];
  const across = mode === 'horizontal-tb';
  const block = across ? ['top', 'bottom'] : /^(?:vertical|sideways)-rl$/.test(mode) ? ['right', 'left'] : ['left', 'right'];
  const inline = across ? ['left', 'right'] : ['top', 'bottom'];
  if ((direction === 'rtl') !== (mode === 'sideways-lr')) inline.reverse();

  const ends = ['start', 'end'];
  for (const [axis, sides] of [['block', block], ['inline', inline]] as const) {
    ends.forEach((end, i) => {
      const side = sides[i]!;
      names.set(side, `inset-${axis}-${end}`);
      for (const box of ['padding', 'margin']) names.set(`${box}-${side}`, `${box}-${axis}-${end}`);
      for (const part of ['width', 'color']) names.set(`border-${side}-${part}`, `border-${axis}-${end}-${part}`);
    });
    for (const limit of ['', 'min-', 'max-']) {
      names.set(`${limit}${(axis === 'inline') === across ? 'width' : 'height'}`, `${limit}${axis}-size`);
    }
  }
  block.forEach((b, i) =>
    inline.forEach((n, j) => names.set(`border-${across ? `${b}-${n}` : `${n}-${b}`}-radius`, `border-${ends[i]}-${ends[j]}-radius`)),
  );
  return names;
}

/** The physical property a logical one is in ordinary horizontal text, for making a guess with. */
export function usuallyPhysical(prop: string): string {
  for (const [physical, logical] of logicalIn(USUAL_FLOW)) if (logical === prop) return physical;
  return prop;
}

const FLOWS = ['horizontal-tb', 'vertical-rl', 'vertical-lr', 'sideways-lr'].flatMap((mode) => [`${mode}/ltr`, `${mode}/rtl`]);
const everyName = new Map<string, string[]>();

/** Everything that can set `prop` on some element or other. */
function namesFor(prop: string): string[] {
  let names = everyName.get(prop);
  if (!names) {
    const longhands = new Set([prop, ...FLOWS.map((flow) => logicalIn(flow).get(prop) ?? prop)]);
    everyName.set(prop, (names = [...longhands].flatMap((name) => [name, ...(SHORTHANDS[name] ?? [])])));
  }
  return names;
}

/**
 * A property of `el` as the DOM defines it.
 *
 * A form answers for its controls before it answers for itself: with an
 * `<input name="style">` inside, `form.style` is that input, and `form.matches` can be one
 * too. Reading off the prototype is never answered by the page.
 */
export function native<K extends keyof Element>(el: Element, name: K): Element[K] {
  return typeof Element !== 'undefined' && el instanceof Element ? Reflect.get(Element.prototype, name, el) : el[name];
}

const matches = (el: Element, selector: string): boolean => native(el, 'matches').call(el, selector);

/** The block a `style` attribute declares, for the kinds of element that have one. */
export function inlineStyle(el: Element): CSSStyleDeclaration | undefined {
  if (typeof HTMLElement === 'undefined') return (el as HTMLElement).style;
  const kind = [HTMLElement, SVGElement, globalThis.MathMLElement].find((type) => type && el instanceof type);
  return kind && Reflect.get(kind.prototype, 'style', el);
}

/** Is `el` inside a scope: under a `start`, with no `end` on the way up to it? */
function inScope(el: Element, { start, end }: Scope): boolean {
  for (let node: Element | null = el; node; node = native(node, 'parentElement')) {
    if (matches(node, start)) return true;
    if (end && matches(node, end)) return false;
  }
  return false;
}

/**
 * Rules that might match `el`, going by what each needs an element to have.
 *
 * `extra` is classes to answer as if the element had them.
 */
function candidateRules(el: Element, { buckets }: Collected, extra: string[] = []): Set<CollectedRule> {
  const keyOf = (name: string) => (buckets.quirks ? name.toLowerCase() : name);
  const candidates: CollectedRule[] = [...buckets.unkeyed];

  const byTag = buckets.byTag.get(native(el, 'tagName').toLowerCase());
  if (byTag) candidates.push(...byTag);
  const id = native(el, 'id');
  if (id) {
    const byId = buckets.byId.get(keyOf(id));
    if (byId) candidates.push(...byId);
  }
  for (const cls of [...native(el, 'classList'), ...extra]) {
    const byClass = buckets.byClass.get(keyOf(cls));
    if (byClass) candidates.push(...byClass);
  }
  // A Set, because a rule filed under two classes turns up twice on an element with both.
  return new Set(candidates);
}

/** Every rule matching an element, in document order. Compute once per element. */
export function matchedRules(el: Element, collected: Collected): CollectedRule[] {
  const out: CollectedRule[] = [];
  for (const rule of candidateRules(el, collected)) {
    try {
      if (matches(el, rule.selector) && (rule.scopes ?? []).every((scope) => inScope(el, scope))) out.push(rule);
    } catch {
      /* a selector this engine cannot evaluate (`::part`, a pseudo-element) */
    }
  }
  // Buckets are visited out of order; the cascade needs document order back.
  return out.sort((a, b) => a.order - b.order);
}

/** Is `prop` set by this block, by itself or through any shorthand? */
function setsProperty(style: CSSStyleDeclaration, prop: string): boolean {
  return namesFor(prop).some((name) => style.getPropertyValue(name) !== '');
}

/**
 * Whether some rule sets `prop` on `el` depending on one of `variants`, so that the
 * declaration that won here might not be the one that wins under another of them.
 *
 * `.card { background: #fff }` beside `.dark .card { background: #111 }` is hardcoded twice
 * and wrong in neither. Which would win is not worked out here. This only finds the few
 * elements worth asking the browser about, so it errs towards yes.
 */
export function mayFollowAxis(
  el: Element,
  prop: string,
  collected: Collected,
  variants: { kind: string; name: string }[],
): boolean {
  const mentioning = rulesMentioning(variants, collected);
  if (!mentioning.size) return false;
  const classes = variants.filter((v) => v.kind === 'class').map((v) => v.name);
  for (const rule of candidateRules(el, collected, classes)) {
    if (mentioning.has(rule) && setsProperty(rule.style, prop)) return true;
  }
  return false;
}

/** By rule list, since a collection can be read again in place, then by the names looked for. */
const mentions = new WeakMap<CollectedRule[], Map<string, Set<CollectedRule>>>();

/** Rules written against one of `variants` that do more than declare tokens. */
function rulesMentioning(variants: { kind: string; name: string }[], { rules }: Collected): Set<CollectedRule> {
  const names = variants.filter((v) => v.kind !== 'base').map((v) => v.name);
  let byNames = mentions.get(rules);
  if (!byNames) mentions.set(rules, (byNames = new Map()));
  const key = names.join('\n');
  let found = byNames.get(key);
  if (!found) {
    found = new Set();
    for (const rule of rules) {
      const selector = unescapeIdent(rule.selector);
      if (!names.some((name) => selector.includes(name))) continue;
      if (rule.declarations.some((d) => !d.prop.startsWith('--'))) found.add(rule);
    }
    byNames.set(key, found);
  }
  return found;
}

/** The same question about the system's colour scheme, which conditions ask for and selectors do not. */
export function mayFollowScheme(el: Element, prop: string, spec: SpecifiedValue | null, collected: Collected): boolean {
  if (spec && winners.get(spec)?.schemeOnly) return true;
  return (collected.scheme?.elsewhere ?? []).some((rule) => {
    if (!setsProperty(rule.style, prop) || rule.style.getPropertyValue(prop).trim() === spec?.value) return false;
    if (spec?.origin === 'inline' && rule.style.getPropertyPriority(prop) !== 'important') return false;
    try {
      return matches(el, rule.selector);
    } catch {
      return false;
    }
  });
}

/**
 * The rule behind each answer `specifiedValue` has given.
 *
 * On the side rather than in `SpecifiedValue`, which goes into reports that get serialised.
 */
const winners = new WeakMap<SpecifiedValue, CollectedRule>();

/**
 * Custom properties set in the same block as the declaration that won.
 *
 * Tailwind compiles `tracking-[0.2em]` to `{ --tw-tracking: 0.2em; letter-spacing: 0.2em }`.
 * The two are equal because one utility wrote both, so the variable says nothing about what
 * the author could have used instead. That holds for any block, whoever generated it, and
 * for a `style` attribute as much as a rule.
 *
 * It stops at the block. `.btn { --btn-padding: 8px }` with a separate
 * `.btn { padding: 8px }` is a component token and a place that forgot to use it, which is
 * the finding, even though both rules match through the same class.
 */
export function ownTokens(el: Element, spec: SpecifiedValue): ReadonlySet<string> {
  if (spec.origin === 'inline') {
    return new Set(Array.from(inlineStyle(el) ?? []).filter((prop) => prop.startsWith('--')));
  }
  return winners.get(spec)?.ownTokens ?? new Set();
}

/** Where each property comes in a block, which decides between two names for the same side. */
type Positions = Map<string, number>;
const positionsIn = new WeakMap<Declaration[], Positions>();

function positionsOf(declarations: Declaration[]): Positions {
  let positions = positionsIn.get(declarations);
  if (!positions) {
    positions = new Map();
    declarations.forEach(({ prop }, i) => prop.startsWith('--') || positions!.set(prop, i));
    positionsIn.set(declarations, positions);
  }
  return positions;
}

interface Found {
  /** Null when the block sets the property and will not say to what. */
  value: string | null;
  important: boolean;
  viaShorthand: string | null;
}

/** Read `prop` from a declaration block, by either of its names or through a shorthand. */
function lookup(style: CSSStyleDeclaration, positions: Positions, prop: string, flow: string): Found | null {
  let found: Found | null = null;
  let foundAt = -1;
  const logical = logicalIn(flow).get(prop);
  for (const name of logical ? [prop, logical] : [prop]) {
    const shorthands = SHORTHANDS[name] ?? [];
    const listed = [name, ...shorthands, 'all'].find((n) => positions.has(n));
    if (!listed) continue;
    const at = positions.get(listed)!;

    let value: string | null = style.getPropertyValue(name).trim() || null;
    let viaShorthand: string | null = null;
    if (value === null) {
      // Left empty by a `var()` in a shorthand. If one of that shorthand's other longhands
      // was then set separately, the shorthand reads back empty as well.
      viaShorthand = shorthands.find((s) => style.getPropertyValue(s).includes('var(')) ?? null;
      if (viaShorthand) value = style.getPropertyValue(viaShorthand).trim();
    }
    const important = style.getPropertyPriority(viaShorthand ?? name) === 'important';
    if (!found || Number(important) - Number(found.important) > 0 || (important === found.important && at > foundAt)) {
      found = { value, important, viaShorthand };
      foundAt = at;
    }
  }
  return found;
}

/**
 * Recover the winning *authored* value for a property on an element.
 *
 * Precedence: importance, then origin (inline beats rules), then layer
 * (unlayered beats layered, and the reverse under `!important`), then specificity, then
 * document order. Null when nothing sets it, or when what does cannot be read.
 *
 * `flow` is the element's `flowOf`, by which a logical property is known for a physical one.
 */
export function specifiedValue(
  el: Element,
  prop: string,
  collected: Collected,
  matched?: CollectedRule[],
  flow = USUAL_FLOW,
): SpecifiedValue | null {
  let best: SpecifiedValue | null = null;
  let bestKey: [number, number, number, Specificity, number] | null = null;

  const consider = (
    { value, important, viaShorthand }: Found,
    origin: 'inline' | 'rule',
    layer: number,
    spec: Specificity,
    ord: number,
    rule: CollectedRule | null,
  ) => {
    // Higher is better in every slot. Under `!important` layers run backwards: the first
    // one wins, and any of them beats a rule in none.
    const rank = layer === Infinity ? Number.MAX_SAFE_INTEGER : layer;
    const key: [number, number, number, Specificity, number] = [
      important ? 1 : 0,
      origin === 'inline' ? 1 : 0,
      important ? -rank : rank,
      spec,
      ord,
    ];
    if (
      bestKey === null ||
      key[0] - bestKey[0] > 0 ||
      (key[0] === bestKey[0] &&
        (key[1] - bestKey[1] > 0 ||
          (key[1] === bestKey[1] &&
            (key[2] - bestKey[2] > 0 ||
              (key[2] === bestKey[2] &&
                (compareSpecificity(key[3], bestKey[3]) > 0 ||
                  (compareSpecificity(key[3], bestKey[3]) === 0 && key[4] > bestKey[4])))))))
    ) {
      bestKey = key;
      best =
        value === null
          ? null
          : {
              value,
              important,
              origin,
              selector: rule?.selector ?? null,
              sheetHref: rule?.sheetHref ?? null,
              conditional: rule?.conditional ?? false,
              viaShorthand,
              ...(rule?.scopes ? { scoped: true } : null),
            };
      if (best && rule) winners.set(best, rule);
    }
  };

  const inline = inlineStyle(el);
  if (inline?.length) {
    const found = lookup(inline, positionsOf(declarationsOf(inline)), prop, flow);
    if (found) consider(found, 'inline', Infinity, [1, 0, 0], Number.MAX_SAFE_INTEGER, null);
  }

  for (const rule of matched ?? matchedRules(el, collected)) {
    const found = lookup(rule.style, positionsOf(rule.declarations), prop, flow);
    if (found) consider(found, 'rule', rule.layer, rule.specificity, rule.order, rule);
  }

  return best;
}
