/**
 * A working model of the cascade.
 *
 * `getComputedStyle` tells you an element's padding is `8px`. It cannot tell you
 * whether the author wrote `8px` or `var(--spacing-100)` — and that distinction is
 * the entire point of this tool. So we collect every style rule in the document,
 * match them against the element ourselves, and recover the *specified* value.
 */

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
function unescapeIdent(ident: string): string {
  return ident.replace(/\\(?:([0-9a-f]{1,6})\s?|([^]))/gi, (_, hex: string | undefined, char: string) =>
    hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char,
  );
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
const IDENT_CHAR = /[-\w\u00a0-\uffff]/;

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
    let depth = 0;
    let j = from;
    for (; j < s.length; j++) {
      if (s[j] === '(') depth++;
      else if (s[j] === ')') {
        depth--;
        if (depth === 0) return [s.slice(from + 1, j), j + 1];
      }
    }
    return [s.slice(from + 1), s.length];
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
      let depth = 0;
      let j = i;
      for (; j < s.length; j++) {
        if (s[j] === '[') depth++;
        else if (s[j] === ']') {
          depth--;
          if (depth === 0) break;
        }
      }
      b++;
      i = j + 1;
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

  const add = (style: CSSStyleDeclaration, selectors: { text: string; specificity: Specificity }[], at: Surroundings) => {
    const declarations = declarationsOf(style);
    if (!declarations.length) return;
    for (const { prop } of declarations) if (prop.startsWith('--')) at.own.add(prop);
    for (const { text, specificity } of selectors) {
      layers.push(at.layer);
      rules.push({
        selector: text,
        specificity,
        order: rules.length,
        layer: Infinity, // Not known until every sheet has had its say.
        conditional: at.conditional,
        ...(at.scopes.length ? { scopes: at.scopes } : null),
        ownTokens: at.own,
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
        if (mediaMatches(media.media.mediaText)) walk(media.cssRules, at);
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
        walk(block.cssRules, { ...at, layer: layerIn(at.layer, block.name) });
        continue;
      }

      if (type === 'CSSLayerStatementRule') {
        for (const name of (rule as CSSLayerStatementRule).nameList) layerIn(at.layer, name);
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
        if (!sheet || !mediaMatches(imported.media.mediaText)) continue;
        readSheet(sheet, layerName == null ? at.layer : layerIn(at.layer, layerName));
        continue;
      }

      if (type === 'CSSPropertyRule') {
        const { name, syntax } = rule as CSSPropertyRule;
        if (syntax !== '*') typedTokens.add(name);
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

  const readSheet = (sheet: CSSStyleSheet, layer: Layer) => {
    // `<link media="print">` and a switched-off theme are in the list, but style nothing.
    if (sheet.disabled || !mediaMatches(sheet.media?.mediaText)) return;
    let list: CSSRuleList;
    try {
      list = sheet.cssRules;
    } catch {
      skippedSheets.push(sheet.href ?? '(inline)');
      return;
    }
    walk(list, { layer, conditional: false, href: sheet.href, parents: null, own: new Set(), scopes: [], scopeRoot: ':root' });
  };

  for (const sheet of Array.from(root.styleSheets)) readSheet(sheet as CSSStyleSheet, unlayered);
  for (const sheet of Array.from(root.adoptedStyleSheets ?? [])) readSheet(sheet, unlayered);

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
    buckets: bucketRules(rules),
    tokenNames: [...declarationsByToken.keys()],
    declarationsByToken,
    skippedSheets,
    typedTokens,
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

const IDENT = String.raw`((?:\\[0-9a-fA-F]{1,6}\s?|\\[^]|[-\w\u00a0-\uffff])+)`;
const ID = new RegExp(`#${IDENT}`);
const CLASS = new RegExp(`\\.${IDENT}`);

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
  let outside = '';
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < compound.length; i++) {
    const ch = compound[i]!;
    if (ch === '\\') {
      const end = escapeEnd(compound, i);
      if (!depth) outside += compound.slice(i, end);
      i = end - 1;
    } else if (quote) {
      if (ch === quote) quote = null;
    } else if (depth && (ch === '"' || ch === "'")) quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (!depth) outside += ch;
  }

  const id = outside.match(ID);
  if (id) return [['byId', unescapeIdent(id[1]!)]];
  const cls = outside.match(CLASS);
  if (cls) return [['byClass', unescapeIdent(cls[1]!)]];
  const tag = outside.match(/^([a-zA-Z][-\w]*)/);
  if (tag) return [['byTag', tag[1]!.toLowerCase()]];

  const list = compound.match(/^:(?:is|where)\(([^]*)\)$/);
  if (!list) return null;
  const alternatives = splitSelectorList(list[1]!).map(keysOf);
  return alternatives.every((keys) => keys !== null) ? alternatives.flat() : null;
}

export function bucketRules(rules: CollectedRule[]): RuleBuckets {
  const buckets: RuleBuckets = {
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
    for (const [map, key] of keys) {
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

/**
 * Shorthands we fall back to when a longhand lookup comes up empty.
 *
 * `padding: 0 var(--gap)` cannot be split by the CSSOM — var() substitution
 * happens after parsing, so the longhands hold a "pending substitution" and read
 * back as empty. Rather than guess which side got the var, we report the
 * shorthand and stop; a false silence beats a false finding.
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
  top: ['inset'],
  right: ['inset'],
  bottom: ['inset'],
  left: ['inset'],
};

/** Is `el` inside a scope: under a `start`, with no `end` on the way up to it? */
function inScope(el: Element, { start, end }: Scope): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (node.matches(start)) return true;
    if (end && node.matches(end)) return false;
  }
  return false;
}

/** Every rule matching an element, in document order. Compute once per element. */
export function matchedRules(el: Element, collected: Collected): CollectedRule[] {
  const { buckets } = collected;
  const candidates: CollectedRule[] = [...buckets.unkeyed];

  const byTag = buckets.byTag.get(el.tagName.toLowerCase());
  if (byTag) candidates.push(...byTag);
  // Not `el.id`: a form exposes its controls as properties, so one with an
  // `<input name="id">` inside answers with that input.
  const id = el.id && (typeof el.id === 'string' ? el.id : el.getAttribute('id'));
  if (id) {
    const byId = buckets.byId.get(id);
    if (byId) candidates.push(...byId);
  }
  for (const cls of el.classList) {
    const byClass = buckets.byClass.get(cls);
    if (byClass) candidates.push(...byClass);
  }

  const out: CollectedRule[] = [];
  // A Set, because a rule filed under two classes turns up twice on an element with both.
  for (const rule of new Set(candidates)) {
    try {
      if (el.matches(rule.selector) && (rule.scopes ?? []).every((scope) => inScope(el, scope))) out.push(rule);
    } catch {
      /* a selector this engine cannot evaluate (`::part`, a pseudo-element) */
    }
  }
  // Buckets are visited out of order; the cascade needs document order back.
  return out.sort((a, b) => a.order - b.order);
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
    const { style } = el as HTMLElement;
    return new Set(Array.from(style).filter((prop) => prop.startsWith('--')));
  }
  return winners.get(spec)?.ownTokens ?? new Set();
}

/**
 * Recover the winning *authored* value for a property on an element.
 *
 * Precedence: importance, then origin (inline beats rules), then layer
 * (unlayered beats layered), then specificity, then document order.
 */
export function specifiedValue(
  el: Element,
  prop: string,
  collected: Collected,
  matched?: CollectedRule[],
): SpecifiedValue | null {
  let best: SpecifiedValue | null = null;
  let bestKey: [number, number, number, Specificity, number] | null = null;

  const consider = (
    value: string,
    important: boolean,
    origin: 'inline' | 'rule',
    layer: number,
    spec: Specificity,
    ord: number,
    selector: string | null,
    sheetHref: string | null,
    conditional: boolean,
    viaShorthand: string | null,
    rule: CollectedRule | null,
  ) => {
    // Higher is better in every slot. Layers invert under !important, which we
    // ignore here — it is vanishingly rare in token-driven CSS.
    const key: [number, number, number, Specificity, number] = [
      important ? 1 : 0,
      origin === 'inline' ? 1 : 0,
      layer === Infinity ? Number.MAX_SAFE_INTEGER : layer,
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
      best = { value, important, origin, selector, sheetHref, conditional, viaShorthand, ...(rule?.scopes ? { scoped: true } : null) };
      if (rule) winners.set(best, rule);
    }
  };

  /** Read `prop` from a declaration block, falling back to a containing shorthand. */
  const lookup = (style: CSSStyleDeclaration): [string, boolean, string | null] | null => {
    const direct = style.getPropertyValue(prop);
    if (direct) return [direct.trim(), style.getPropertyPriority(prop) === 'important', null];
    for (const shorthand of SHORTHANDS[prop] ?? []) {
      const v = style.getPropertyValue(shorthand);
      if (v && v.includes('var(')) {
        return [v.trim(), style.getPropertyPriority(shorthand) === 'important', shorthand];
      }
    }
    return null;
  };

  const inline = (el as HTMLElement).style;
  if (inline) {
    const found = lookup(inline);
    if (found) {
      consider(found[0], found[1], 'inline', Infinity, [1, 0, 0], Number.MAX_SAFE_INTEGER, null, null, false, found[2], null);
    }
  }

  for (const rule of matched ?? matchedRules(el, collected)) {
    const found = lookup(rule.style);
    if (!found) continue;
    consider(
      found[0],
      found[1],
      'rule',
      rule.layer,
      rule.specificity,
      rule.order,
      rule.selector,
      rule.sheetHref,
      rule.conditional,
      found[2],
      rule,
    );
  }

  return best;
}
