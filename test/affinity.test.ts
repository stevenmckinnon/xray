import { describe, expect, it } from "vitest";
import { explainColor, isPlausible, pairedSurfaces, rankScored, rankTokens } from "../src/client/affinity";
import { parseColor } from "../src/client/color";

/** The real collision set at Salt's medium density: everything below is 8px. */
const EIGHT_PX = [
  "--salt-curve-200",
  "--salt-size-adornment",
  "--salt-size-bar-strong",
  "--salt-spacing-100",
  "--salt-spacing-fixed-800",
];

describe("rankTokens", () => {
  it("picks the spacing token for padding", () => {
    expect(rankTokens("padding-left", EIGHT_PX)[0]).toBe("--salt-spacing-100");
  });

  it("picks the curve token for a corner radius", () => {
    expect(rankTokens("border-top-left-radius", EIGHT_PX)[0]).toBe(
      "--salt-curve-200",
    );
  });

  it("picks the size token for height", () => {
    expect(
      rankTokens("height", ["--salt-spacing-350", "--salt-size-base"])[0],
    ).toBe("--salt-size-base");
  });

  it("prefers the semantic colour token over the raw palette entry", () => {
    const names = [
      "--salt-color-white",
      "--salt-palette-neutral-primary-background",
      "--salt-container-primary-background",
    ];
    expect(rankTokens("background-color", names)[0]).toBe(
      "--salt-container-primary-background",
    );
  });

  it("prefers a foreground token for text colour", () => {
    const names = [
      "--salt-color-gray-900",
      "--salt-content-primary-foreground",
    ];
    expect(rankTokens("color", names)[0]).toBe(
      "--salt-content-primary-foreground",
    );
  });

  it("keeps every candidate", () => {
    expect(rankTokens("padding-left", EIGHT_PX)).toHaveLength(EIGHT_PX.length);
  });
});

describe("isPlausible", () => {
  it("accepts a match whose name belongs to the property", () => {
    expect(isPlausible(rankScored("padding-left", EIGHT_PX))).toBe(true);
  });

  it("rejects a numeric coincidence", () => {
    // 13px really is --salt-accent-lineHeight, and that really is irrelevant to padding.
    expect(
      isPlausible(rankScored("padding-left", ["--salt-accent-lineHeight"])),
    ).toBe(false);
  });

  it("rejects a weak-keyword-only match", () => {
    // "fontSize" contains "size", which does not make it a border radius.
    expect(
      isPlausible(
        rankScored("border-top-left-radius", ["--salt-text-label-fontSize"]),
      ),
    ).toBe(false);
  });

  it("is not fooled into rejecting a legitimate palette-layer token", () => {
    expect(
      isPlausible(
        rankScored("background-color", [
          "--salt-palette-neutral-primary-background",
        ]),
      ),
    ).toBe(true);
  });

  it("rejects when there are no candidates at all", () => {
    expect(isPlausible([])).toBe(false);
  });
});

describe("veto keywords", () => {
  it("refuses a typographic token as an explanation for a box height", () => {
    // At high density 28px really is --salt-text-display2-fontSize. Reporting a
    // button's height as a display heading's font size is worse than silence.
    const ranked = rankScored("height", ["--salt-text-display2-fontSize"]);
    expect(isPlausible(ranked)).toBe(false);
  });

  it("still accepts the size token for height when both are present", () => {
    const names = ["--salt-text-display2-fontSize", "--salt-size-base"];
    expect(rankTokens("height", names)[0]).toBe("--salt-size-base");
    expect(isPlausible(rankScored("height", names))).toBe(true);
  });

  it("refuses a rounding token as an explanation for padding", () => {
    expect(isPlausible(rankScored("padding-top", ["--salt-curve-200"]))).toBe(
      false,
    );
  });

  it("refuses a spacing token as an explanation for a corner radius", () => {
    expect(
      isPlausible(rankScored("border-top-left-radius", ["--salt-spacing-100"])),
    ).toBe(false);
  });

  it("keeps font-size matching its own token", () => {
    expect(isPlausible(rankScored("font-size", ["--salt-text-fontSize"]))).toBe(
      true,
    );
  });
});

describe('spacing scales named "space"', () => {
  /**
   * `--space-100` is as plain a spacing scale as `--spacing-100`. It used to score
   * a weak hit worth 1, which can never clear `isPlausible`, so a system using
   * that name had every padding reported as untokenised.
   */
  it('explains a padding', () => {
    const ranked = rankScored('padding-left', ['--space-100', '--text-primary']);
    expect(ranked[0]!.name).toBe('--space-100');
    expect(isPlausible(ranked)).toBe(true);
  });

  it('explains a gap and a margin too', () => {
    for (const prop of ['row-gap', 'column-gap', 'margin-top']) {
      expect(isPlausible(rankScored(prop, ['--space-200'])), prop).toBe(true);
    }
  });

  it('does not double-count a token named "spacing"', () => {
    // "spacing" does not contain "space", so adding one keyword must not inflate
    // the other's score.
    const spacing = rankScored('padding-left', ['--spacing-100'])[0]!;
    const space = rankScored('padding-left', ['--space-100'])[0]!;
    expect(spacing.affinity).toBe(space.affinity);
  });

  it('still refuses a typographic token for a padding', () => {
    expect(isPlausible(rankScored('padding-left', ['--font-size-100']))).toBe(false);
  });
});

describe('short and conventional colour names', () => {
  const named = (prop: string, name: string) => isPlausible(rankScored(prop, [name]));

  it.each([
    // By hand, and Shopify Polaris.
    ['background-color', '--bg'],
    ['background-color', '--color-bg'],
    ['background-color', '--bg-2'],
    ['background-color', '--bg2'],
    ['background-color', '--badge-bg'],
    ['background-color', '--p-color-bg-inverse'],
    ['color', '--fg'],
    ['color', '--color-fg'],
    ['color', '--fg-muted'],
    // Bootstrap.
    ['background-color', '--bs-body-bg'],
    ['color', '--bs-body-color'],
    ['color', '--bs-heading-color'],
    ['color', '--bs-card-title-color'],
    ['color', '--bs-link-color'],
    ['color', '--bs-link-hover-color'],
    ['border-top-color', '--bs-border-color'],
    ['outline-color', '--bs-focus-ring-color'],
    // Primer, in camel case.
    ['background-color', '--bgColor-default'],
    ['background-color', '--button-primary-bgColor-rest'],
    ['color', '--fgColor-default'],
    ['border-top-color', '--borderColor-default'],
    // Material.
    ['background-color', '--md-sys-color-surface'],
    ['color', '--md-sys-color-on-surface'],
    ['color', '--md-sys-color-on-primary-container'],
    ['border-top-color', '--md-sys-color-outline'],
    // shadcn/ui, bare and as Tailwind v4 theme variables, and Radix Themes.
    ['background-color', '--card'],
    ['background-color', '--color-popover'],
    ['background-color', '--sidebar'],
    ['background-color', '--color-panel-solid'],
    ['color', '--card-foreground'],
    ['outline-color', '--ring'],
    ['outline-color', '--color-ring'],
    // Open Props, Fluent, Ionic.
    ['background-color', '--surface-1'],
    ['color', '--text-1'],
    ['border-top-color', '--colorNeutralStroke1'],
    ['border-top-color', '--separator-color'],
  ])('%s is what %s is for', (prop, name) => {
    expect(named(prop, name)).toBe(true);
  });

  it.each([
    // Not inside another word.
    ['background-color', '--subgrid'],
    ['background-color', '--color-tabgroup'],
    ['color', '--cfg-accent'],
    ['outline-color', '--string'],
    ['border-top-color', '--keystroke'],
    // Named for something else.
    ['background-color', '--fg'],
    ['color', '--bg'],
    ['color', '--bs-body-bg'],
    ['border-top-color', '--bg'],
    ['background-color', '--bs-body-color'],
    ['background-color', '--fg-on-bg'],
    ['background-color', '--card-shadow'],
    ['background-color', '--on-card'],
    ['color', '--button-on-primary-bg'],
    ['color', '--highlight-on-hover-color'],
    ['color', '--link-bg-color'],
    ['color', '--body-color-bg'],
    ['outline-color', '--ring-offset-color'],
    // Used for more than one property, so naming none.
    ['background-color', '--primary'],
    ['color', '--accent'],
    ['background-color', '--muted'],
    ['border-top-color', '--input'],
    ['color', '--mantine-color-body'],
    ['background-color', '--color-base-100'],
  ])('%s is not what %s is for', (prop, name) => {
    expect(named(prop, name)).toBe(false);
  });

  it('settles nothing that a full word already did', () => {
    // Which token is named decides the verdict, and these are where it was named already.
    const cases: [string, string[], string][] = [
      ['background-color', ['--bg', '--surface', '--card'], '--surface'],
      ['background-color', ['--card', '--background'], '--background'],
      ['color', ['--fg', '--text-primary'], '--text-primary'],
    ];
    for (const [prop, names, first] of cases) expect(rankTokens(prop, names)[0]).toBe(first);
    const full = rankScored('background-color', ['--bg-surface'])[0]!;
    expect(full.affinity).toBe(rankScored('background-color', ['--surface'])[0]!.affinity);
  });

  it('puts the named token before the palette entry it points at', () => {
    expect(rankTokens('background-color', ['--white', '--color-white', '--color-bg'])[0]).toBe('--color-bg');
  });

  it('leaves the vetoes on lengths alone', () => {
    expect(named('padding-top', '--bg-radius')).toBe(false);
    expect(named('height', '--body-font-size')).toBe(false);
  });
});

describe('what goes on a surface, and the surface', () => {
  const named = (prop: string, name: string) => isPlausible(rankScored(prop, [name]));

  it.each([
    '--md-sys-color-on-surface',
    '--md-sys-color-on-surface-variant',
    '--md-sys-color-on-primary-container',
    '--md-sys-color-inverse-on-surface',
    '--colorOnSurface',
    '--on-background',
    '--surface-foreground',
    '--container-text',
    '--background-content',
    '--surface-ink',
    '--surface-fg',
    '--bg-text',
  ])('%s is for text and not for a background', (name) => {
    expect(named('background-color', name)).toBe(false);
  });

  it.each(['--text-background', '--content-bg', '--text-surface', '--content-surface-2', '--textBackground'])(
    '%s is for a background and not for text',
    (name) => {
      expect(named('color', name)).toBe(false);
      expect(named('background-color', name)).toBe(true);
    },
  );

  it.each([
    ['background-color', '--salt-container-primary-background'],
    ['background-color', '--salt-content-background'],
    ['background-color', '--md-sys-color-surface-container-high'],
    ['background-color', '--on-primary-background'],
    ['color', '--salt-content-primary-foreground'],
    ['color', '--md-sys-color-on-surface'],
    ['color', '--text-on-surface'],
    ['color', '--text-on-dark-bg'],
    ['color', '--surface-text'],
    ['color', '--background-foreground'],
  ])('%s: %s is still what it says', (prop, name) => {
    expect(named(prop, name)).toBe(true);
  });

  it('names the surface where both hold the colour', () => {
    const names = ['--on-surface', '--surface', '--surface-foreground'];
    expect(rankTokens('background-color', names)[0]).toBe('--surface');
    expect(rankTokens('color', names)[0]).not.toBe('--surface');
  });
});

describe('what a name says about a colour property', () => {
  const PLAIN = parseColor('#2255ee')!;
  const basis = (prop: string, name: string, value = PLAIN, paired: string[] = []) =>
    explainColor(prop, [name], value, new Set(paired)).basis;

  /** For a background, for text, for a border. */
  it.each<[string, string, string, string]>([
    ['--card', 'named', 'none', 'none'],
    ['--surface-1', 'named', 'none', 'none'],
    ['--foreground', 'none', 'named', 'none'],
    ['--primary-foreground', 'none', 'named', 'none'],
    ['--md-sys-color-on-primary', 'none', 'named', 'none'],
    ['--accent-contrast', 'none', 'neutral', 'none'],
    ['--bs-emphasis-color', 'none', 'neutral', 'none'],
    ['--border', 'none', 'none', 'named'],
    ['--ring', 'none', 'none', 'neutral'],
    ['--card-border', 'none', 'none', 'named'],
    ['--shadow-color', 'none', 'none', 'none'],
    ['--input', 'neutral', 'none', 'neutral'],
    ['--chart-1', 'neutral', 'none', 'none'],
    ['--mantine-color-body', 'neutral', 'none', 'none'],
    ['--primary', 'neutral', 'neutral', 'neutral'],
    ['--sidebar-primary', 'neutral', 'neutral', 'neutral'],
    ['--muted', 'neutral', 'neutral', 'neutral'],
    ['--color-accent', 'neutral', 'neutral', 'neutral'],
    ['--accent-9', 'neutral', 'neutral', 'neutral'],
    ['--blue-600', 'neutral', 'neutral', 'neutral'],
    ['--md-sys-color-primary', 'neutral', 'neutral', 'neutral'],
    // Not a role word, only its letters.
    ['--cardinal', 'neutral', 'neutral', 'neutral'],
  ])('%s: background %s, text %s, border %s', (name, background, text, border) => {
    expect([basis('background-color', name), basis('color', name), basis('border-top-color', name)]).toEqual([background, text, border]);
  });

  it('asks more of the colours every page has', () => {
    const [white, near, dark] = ['#fff', '#f5f5f5', '#171717'].map((value) => parseColor(value)!);
    const paired = ['--primary'];
    expect(basis('background-color', '--primary', white)).toBe('common');
    expect(basis('background-color', '--primary', white, paired)).toBe('neutral');
    expect(basis('background-color', '--primary', near)).toBe('neutral');
    expect(basis('border-top-color', '--primary', dark)).toBe('common');
    expect(basis('border-top-color', '--primary', dark, paired)).toBe('neutral');
    expect(basis('border-top-color', '--primary', white, paired)).toBe('common');
    for (const value of [white, near, dark]) expect(basis('color', '--primary', value, paired)).toBe('common');
    expect(basis('color', '--foreground', dark)).toBe('named');
  });

  it('blames every neutral name, none that says otherwise, and one alone if it fits', () => {
    const names = ['--ring', '--primary', '--brand', '--foreground'];
    expect(explainColor('background-color', names, PLAIN, new Set())).toMatchObject({ basis: 'neutral', meant: ['--brand', '--primary'] });
    expect(explainColor('background-color', [...names, '--card'], PLAIN, new Set())).toMatchObject({ basis: 'named', meant: ['--card'] });
  });

  it('knows a surface by what is made to go on it', () => {
    const names = ['--primary-foreground', '--color-base-100', '--color-primary-content', '--md-sys-color-on-tertiary', '--on-brand', '--body-bg'];
    expect([...pairedSurfaces(names)]).toEqual(['--primary', '--color-primary', '--md-sys-color-tertiary', '--brand']);
  });
});
