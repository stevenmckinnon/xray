import { describe, expect, it } from 'vitest';
import type { Collected, CollectedRule, Declaration } from '../src/client/cssom';
import { bucketRules } from '../src/client/cssom';
import { discoverAxes } from '../src/client/tokens';

/** Build the slice of `Collected` that axis discovery actually reads. */
function collected(blocks: [selector: string, decls: Record<string, string>][]): Collected {
  const rules: CollectedRule[] = blocks.map(([selector, decls], order) => ({
    selector,
    specificity: [0, 0, 0],
    order,
    layer: Infinity,
    conditional: false,
    declarations: Object.entries(decls).map(
      ([prop, value]): Declaration => ({ prop, value, important: false }),
    ),
    style: {} as CSSStyleDeclaration,
    sheetHref: null,
  }));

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
    skippedSheets: [],
  };
}

describe('discoverAxes', () => {
  it('finds a class-based density axis and names it', () => {
    const axes = discoverAxes(
      collected([
        ['.salt-density-high', { '--spacing-100': '4px', '--size-base': '20px', '--curve': '2px' }],
        ['.salt-density-medium', { '--spacing-100': '8px', '--size-base': '28px', '--curve': '4px' }],
        ['.salt-density-low', { '--spacing-100': '12px', '--size-base': '36px', '--curve': '6px' }],
      ]),
    );

    expect(axes).toHaveLength(1);
    expect(axes[0]!.name).toBe('density');
    expect(axes[0]!.variants.map((v) => v.label).sort()).toEqual(['high', 'low', 'medium']);
  });

  it('finds an attribute-based mode axis', () => {
    const axes = discoverAxes(
      collected([
        ['.salt-theme[data-mode=light]', { '--fg': '#000', '--bg': '#fff', '--border': '#eee' }],
        ['.salt-theme[data-mode=dark]', { '--fg': '#fff', '--bg': '#000', '--border': '#333' }],
      ]),
    );

    expect(axes).toHaveLength(1);
    expect(axes[0]!.name).toBe('mode');
    expect(axes[0]!.variants.map((v) => v.label).sort()).toEqual(['dark', 'light']);
  });

  it('treats a bare :root block as the base variant of a .dark axis', () => {
    const axes = discoverAxes(
      collected([
        ['(unmatched)', { '--unrelated': '1px' }],
        [':root', { '--background': '#fff', '--foreground': '#000', '--border': '#eee' }],
        ['.dark', { '--background': '#000', '--foreground': '#fff', '--border': '#333' }],
      ]),
    );

    expect(axes).toHaveLength(1);
    expect(axes[0]!.name).toBe('dark');
    expect(axes[0]!.variants.map((v) => v.kind)).toContain('base');
    expect(axes[0]!.variants.map((v) => v.label).sort()).toEqual(['base', 'dark']);
  });

  it('ignores conditions common to every declaring selector', () => {
    const axes = discoverAxes(
      collected([
        ['.salt-theme.salt-density-high', { '--a': '1px', '--b': '2px', '--c': '3px' }],
        ['.salt-theme.salt-density-low', { '--a': '4px', '--b': '5px', '--c': '6px' }],
      ]),
    );

    expect(axes[0]!.variants.map((v) => v.raw).sort()).toEqual([
      '.salt-density-high',
      '.salt-density-low',
    ]);
  });

  it('ignores a modifier that only moves one or two tokens', () => {
    const axes = discoverAxes(
      collected([
        [':root', { '--accent': 'red', '--x': '1px' }],
        ['.promo', { '--accent': 'blue', '--x': '2px' }],
      ]),
    );

    expect(axes).toEqual([]);
  });

  it('ignores a token redeclared with the same value', () => {
    const axes = discoverAxes(
      collected([
        ['.a', { '--x': '1px', '--y': '2px', '--z': '3px' }],
        ['.b', { '--x': '1px', '--y': '2px', '--z': '3px' }],
      ]),
    );

    expect(axes).toEqual([]);
  });

  it('folds one conceptual axis discovered as two back together', () => {
    // Salt declares some tokens under all five density classes, and others under
    // `.salt-density-mobile, .salt-density-touch` only.
    const axes = discoverAxes(
      collected([
        ['.salt-density-high', { '--a': '1px', '--b': '1px', '--c': '1px' }],
        ['.salt-density-medium', { '--a': '2px', '--b': '2px', '--c': '2px' }],
        ['.salt-density-touch', { '--a': '3px', '--b': '3px', '--c': '3px', '--d': '9px', '--e': '9px', '--f': '9px' }],
        ['.salt-density-mobile', { '--d': '8px', '--e': '8px', '--f': '8px' }],
      ]),
    );

    expect(axes).toHaveLength(1);
    expect(axes[0]!.variants.map((v) => v.label).sort()).toEqual([
      'high',
      'medium',
      'mobile',
      'touch',
    ]);
  });
});

describe('discoverAxes — small axes', () => {
  /**
   * The shape a Next.js fixture had: two real axes in one sheet, one of which
   * overrides only two tokens. Missing it is not a cosmetic gap — every value
   * matching one of those tokens is then reported as constant "drift" instead of
   * locked to a variant, which is a confident wrong answer.
   */
  const twoAxisSheet = () =>
    collected([
      [
        ':root',
        {
          '--space-100': '8px',
          '--space-200': '16px',
          '--radius-100': '4px',
          '--text-primary': '#161616',
          '--surface': '#ffffff',
        },
      ],
      ['.dark', { '--text-primary': '#f0f0f0', '--surface': '#181818' }],
      [
        "[data-density='compact']",
        { '--space-100': '4px', '--space-200': '8px', '--radius-100': '2px' },
      ],
      [
        "[data-density='cosy']",
        { '--space-100': '12px', '--space-200': '24px', '--radius-100': '6px' },
      ],
    ]);

  it('finds the density axis in that sheet', () => {
    const axes = discoverAxes(twoAxisSheet());
    expect(axes.map((a) => a.name)).toContain('density');
  });

  it('dismisses a two-token dark axis by default', () => {
    // Not a bug so much as a tie the stylesheet cannot break: this is the same
    // shape as a `.promo` modifier moving two tokens, which must stay ignored.
    // `diagnose().dismissedAxes` is what makes the choice visible.
    const axes = discoverAxes(twoAxisSheet());
    expect(axes.some((a) => a.variants.some((v) => v.raw === '.dark'))).toBe(false);
  });

  it('finds it once axisMinTokens is lowered', () => {
    const axes = discoverAxes(twoAxisSheet(), 2);
    const dark = axes.find((a) => a.variants.some((v) => v.raw === '.dark'));
    expect(dark, `axes found: ${axes.map((a) => a.name).join(', ')}`).toBeDefined();
    expect(dark!.variants.map((v) => v.label).sort()).toEqual(['base', 'dark']);
    // And the other axis is still there, unaffected.
    expect(axes.map((a) => a.name)).toContain('density');
  });

  it('still rejects a single-token state class at the lower setting', () => {
    const axes = discoverAxes(
      collected([
        [':root', { '--a': '1px', '--b': '2px', '--c': '3px', '--opacity': '1' }],
        ['.is-loading', { '--opacity': '0.5' }],
      ]),
      2,
    );
    expect(axes.some((a) => a.variants.some((v) => v.raw === '.is-loading'))).toBe(false);
  });

  it('still ignores a state class that moves a single token', () => {
    // The threshold exists to reject these, and it must keep doing so.
    const axes = discoverAxes(
      collected([
        [':root', { '--a': '1px', '--b': '2px', '--c': '3px', '--opacity': '1' }],
        ['.is-loading', { '--opacity': '0.5' }],
      ]),
    );
    expect(axes.some((a) => a.variants.some((v) => v.raw === '.is-loading'))).toBe(false);
  });
});

describe('discoverAxes — escaped class names', () => {
  /**
   * Tailwind escapes the punctuation in its variant classes. A pattern that stops
   * at the backslash read `.md\:ms-4` as a class called `md`, so unrelated
   * selectors collapsed into one condition and a page using Tailwind grew an `md`
   * axis that exists nowhere in its stylesheet.
   */
  it('does not invent an axis from responsive variant classes', () => {
    const axes = discoverAxes(
      collected([
        [':root', { '--gap': '8px', '--pad': '8px', '--lead': '1.4' }],
        ['.md\\:gap-4', { '--gap': '16px' }],
        ['.md\\:p-4', { '--pad': '16px' }],
        ['.md\\:leading-6', { '--lead': '1.6' }],
      ]),
      // Even at the permissive setting, three unrelated classes are not one axis.
      1,
    );
    expect(axes.map((a) => a.name)).not.toContain('md');
  });

  it('keeps the escaped form for matching and the plain form for the label', () => {
    const axes = discoverAxes(
      collected([
        [':root', { '--a': '1px', '--b': '2px', '--c': '3px' }],
        ['.theme\\:dark', { '--a': '9px', '--b': '9px', '--c': '9px' }],
      ]),
      2,
    );
    const variant = axes[0]?.variants.find((v) => v.kind === 'class');
    expect(variant?.raw).toBe('.theme\\:dark');
    expect(variant?.name).toBe('theme:dark');
  });

  it('still reads an ordinary class', () => {
    const axes = discoverAxes(
      collected([
        [':root', { '--a': '1px', '--b': '2px', '--c': '3px' }],
        ['.dark', { '--a': '9px', '--b': '9px', '--c': '9px' }],
      ]),
      2,
    );
    const variant = axes[0]?.variants.find((v) => v.kind === 'class');
    expect(variant?.raw).toBe('.dark');
    expect(variant?.name).toBe('dark');
  });
});

describe('discoverAxes: what variants are called', () => {
  const named = (names: string[], root = false) => {
    const axes = discoverAxes(
      collected([
        ...(root ? [[':root', { '--a': '0px', '--b': '0px', '--c': '0px' }] as [string, Record<string, string>]] : []),
        ...names.map((name, i): [string, Record<string, string>] => [name, { '--a': `${i + 1}px`, '--b': `${i + 1}px`, '--c': `${i + 1}px` }]),
      ]),
    );
    return axes.map((a) => [a.name, ...a.variants.map((v) => v.label)]);
  };

  it.each<[string[], string[]]>([
    [['.theme-dark', '.theme-dim'], ['theme', 'dark', 'dim']],
    [['.density-compact', '.density-comfortable'], ['density', 'comfortable', 'compact']],
    [['.themeDark', '.themeDim'], ['theme', 'Dark', 'Dim']],
    [['.dark', '.dim'], ['dark|dim', 'dark', 'dim']],
    [['.dark', '.darker'], ['dark|darker', 'dark', 'darker']],
    [['[data-theme="dark"]', '[data-theme="dim"]'], ['theme', 'dark', 'dim']],
    [['[data-theme="blueprint"]', '[data-theme="paper"]'], ['theme', 'blueprint', 'paper']],
    [['[data-density="tight"]', '[data-density="regular"]', '[data-density="loose"]'], ['density', 'loose', 'regular', 'tight']],
    [['.salt-density-high', '.salt-density-low', '.salt-density-medium', '.salt-density-mobile', '.salt-density-touch'], ['density', 'high', 'low', 'medium', 'mobile', 'touch']],
    [['.ui-x-dark', '.ui-x-dim'], ['ui-x', 'dark', 'dim']],
  ])('%j', (selectors, expected) => {
    expect(named(selectors)).toEqual([expected]);
  });

  it('keeps names whole beside a base variant', () => {
    expect(named(['.theme-dark', '.theme-dim'], true)).toEqual([['theme', 'base', 'theme-dark', 'theme-dim']]);
  });
});

describe('discoverAxes: conditions in selectors', () => {
  const pair = (light: string, dark: string) =>
    discoverAxes(
      collected([
        [light, { '--a': '1px', '--b': '1px', '--c': '1px' }],
        [dark, { '--a': '2px', '--b': '2px', '--c': '2px' }],
      ]),
    ).map((a) => a.variants.map((v) => v.raw));

  it.each([
    [':root:not(.dark)', '.dark', [':root', '.dark']],
    [':root:not([data-theme="dark"])', '[data-theme="dark"]', [':root', '[data-theme="dark"]']],
    ['html:not(.dark) .x', '.dark .x', [':root', '.dark']],
    [':root', ':where(.dark)', [':root', '.dark']],
    [':root', ':root:not(:not(.dark))', [':root', '.dark']],
    [':root', '.dark a[href$=".pdf"]:not([class*="x"])', [':root', '.dark', '[href]']],
  ])('%s and %s', (light, dark, raws) => {
    expect(pair(light, dark)).toEqual([raws]);
  });

  it('takes no variant from a selector that matches part of a class or style attribute', () => {
    for (const op of ['*=', '^=', '$=', '|=', '=']) {
      expect(pair(':root', `[class${op}"theme-dark"]`)).toEqual([]);
      expect(pair(':root', `[style${op}"dark"]`)).toEqual([]);
    }
    expect(pair(':root', '[class~="dark"]')).toEqual([[':root', '.dark']]);
  });
});
