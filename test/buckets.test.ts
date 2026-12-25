/**
 * Rule bucketing, tested because a bug here is invisible: a dropped bucket does
 * not throw, it just silently loses findings.
 */

import { describe, expect, it } from 'vitest';
import {
  bucketRules,
  matchedRules,
  resolveNested,
  rightmostCompound,
  type Collected,
  type CollectedRule,
} from '../src/client/cssom';

function rule(selector: string, order = 0): CollectedRule {
  return {
    selector,
    specificity: [0, 1, 0],
    order,
    layer: Infinity,
    conditional: false,
    declarations: [],
    style: {} as CSSStyleDeclaration,
    sheetHref: null,
  };
}

function collected(selectors: string[]): Collected {
  const rules = selectors.map((s, i) => rule(s, i));
  return {
    rules,
    buckets: bucketRules(rules),
    tokenNames: [],
    declarationsByToken: new Map(),
    skippedSheets: [],
  };
}

/** An element that matches exactly the selectors it is told to. */
function element(opts: { tag?: string; id?: string; classes?: string[]; matches: string[] }): Element {
  return {
    tagName: (opts.tag ?? 'div').toUpperCase(),
    id: opts.id ?? '',
    classList: opts.classes ?? [],
    matches: (selector: string) => opts.matches.includes(selector),
  } as unknown as Element;
}

describe('rightmostCompound', () => {
  it('takes the last compound of a descendant selector', () => {
    expect(rightmostCompound('.card .title')).toBe('.title');
  });

  it('handles child, sibling and adjacent combinators', () => {
    expect(rightmostCompound('.a > .b')).toBe('.b');
    expect(rightmostCompound('.a + .b')).toBe('.b');
    expect(rightmostCompound('.a ~ .b')).toBe('.b');
  });

  it('does not split on a space inside an attribute value', () => {
    expect(rightmostCompound('[data-x="a b"]')).toBe('[data-x="a b"]');
  });

  it('does not split on a space inside :is()', () => {
    expect(rightmostCompound(':is(.a, .b) .c')).toBe('.c');
    expect(rightmostCompound('.x:is(.a .b)')).toBe('.x:is(.a .b)');
  });

  it('returns a lone compound unchanged', () => {
    expect(rightmostCompound('button.primary')).toBe('button.primary');
  });
});

describe('matchedRules candidate selection', () => {
  it('finds a rule keyed by class', () => {
    const c = collected(['.a', '.b']);
    const el = element({ classes: ['a'], matches: ['.a'] });
    expect(matchedRules(el, c).map((r) => r.selector)).toEqual(['.a']);
  });

  it('finds a rule whose key is the rightmost class of a descendant selector', () => {
    const c = collected(['.card .title']);
    const el = element({ classes: ['title'], matches: ['.card .title'] });
    expect(matchedRules(el, c).map((r) => r.selector)).toEqual(['.card .title']);
  });

  it('finds rules keyed by tag and by id', () => {
    const c = collected(['button', '#go', '.nope']);
    const el = element({ tag: 'button', id: 'go', matches: ['button', '#go'] });
    expect(matchedRules(el, c).map((r) => r.selector).sort()).toEqual(['#go', 'button']);
  });

  it('always considers rules with no usable key', () => {
    // `:is(...)` leaves nothing outside the parens to key on, so it must stay a
    // candidate for every element rather than being bucketed away and lost.
    const c = collected([':is(.a, .b)']);
    const el = element({ classes: ['a'], matches: [':is(.a, .b)'] });
    expect(matchedRules(el, c).map((r) => r.selector)).toEqual([':is(.a, .b)']);
  });

  it('returns matches in document order even though buckets are visited out of order', () => {
    const c = collected(['div', '.late', '.early']);
    const el = element({
      tag: 'div',
      classes: ['late', 'early'],
      matches: ['div', '.late', '.early'],
    });
    expect(matchedRules(el, c).map((r) => r.order)).toEqual([0, 1, 2]);
  });

  it('skips a selector the engine refuses to evaluate', () => {
    const c = collected(['.a::part(x)']);
    const el = {
      tagName: 'DIV',
      id: '',
      classList: ['a'],
      matches: () => {
        throw new SyntaxError('unsupported pseudo-element');
      },
    } as unknown as Element;
    expect(matchedRules(el, c)).toEqual([]);
  });
});

describe('bucket keys', () => {
  const found = (selector: string, opts: { tag?: string; classes?: string[] }) =>
    matchedRules(element({ ...opts, matches: [selector] }), collected([selector])).length;

  it('does not file a rule under a class the element must not have', () => {
    expect(found('button:not(.off)', { tag: 'button' })).toBe(1);
  });

  it('does not take a dot inside an attribute value for a class', () => {
    expect(found('a[href="x.pdf"]', { tag: 'a' })).toBe(1);
  });

  it('files :is() and :where() under every alternative', () => {
    expect(found(':is(.a, .card > .b)', { classes: ['b'] })).toBe(1);
    expect(found(':where(.a, i)', { tag: 'i' })).toBe(1);
    expect(found(':where(p):not(.plain, #x)', { tag: 'p' })).toBe(1);
    // One alternative with nothing to key on means the rule is always a candidate.
    expect(found(':is(.a, [data-x])', {})).toBe(1);
  });

  it('returns a rule once when the element has two of its keys', () => {
    expect(found(':is(.a, .b)', { classes: ['a', 'b'] })).toBe(1);
  });

  it('files an escaped class under the name classList holds', () => {
    expect(found(String.raw`.md\:p-\[13px\]:hover`, { classes: ['md:p-[13px]'] })).toBe(1);
    expect(found(String.raw`.\32 xl\:p-4`, { classes: ['2xl:p-4'] })).toBe(1);
    expect(found(String.raw`.bg-\[\#ffffff\]`, { classes: ['bg-[#ffffff]'] })).toBe(1);
  });

  it('reads the whole name of a tag, and leaves one in a namespace alone', () => {
    expect(found('x-caf\u00e9', { tag: 'x-caf\u00e9' })).toBe(1);
    expect(found('*|a', { tag: 'a' })).toBe(1);
    expect(found('svg|a', { tag: 'a' })).toBe(1);
  });
});

describe('resolveNested', () => {
  it('substitutes a simple parent', () => {
    expect(resolveNested('&.active', ['.btn'])).toBe('.btn.active');
    expect(resolveNested('& > .icon', ['.btn'])).toBe('.btn > .icon');
    expect(resolveNested('.dark &', ['.btn'])).toBe('.dark .btn');
  });

  it('adds the parent when there is no &', () => {
    expect(resolveNested('.icon', ['.btn'])).toBe('.btn .icon');
  });

  it('wraps a parent that would bind differently in its new place', () => {
    expect(resolveNested('.dark &', ['.a .b'])).toBe('.dark :is(.a .b)');
    expect(resolveNested('&:hover', ['.a', '.b'])).toBe(':is(.a, .b):hover');
    expect(resolveNested('.x&', ['button'])).toBe('.x:is(button)');
  });

  it('never runs the parent into the name that follows it', () => {
    expect(resolveNested('&div', ['.btn'])).not.toContain('.btndiv');
  });

  it('leaves an & that is not a nesting selector alone', () => {
    expect(resolveNested(String.raw`& [title="a & b"] .\&x`, ['.btn'])).toBe(String.raw`.btn [title="a & b"] .\&x`);
  });
});
