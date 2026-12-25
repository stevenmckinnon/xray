/**
 * A page the size of a real application, generated rather than committed.
 *
 * The playground is small enough that every cost in the engine rounds to nothing, so
 * it cannot say whether xray is usable on an app with thousands of elements. This
 * builds one that can: about 3,000 elements and 1,500 tokens on two axes, plus the
 * shapes that make the engine work hard. In particular:
 *
 * - The mode axis is declared as `:root` / `html.dark`, which a nested probe cannot
 *   reproduce. It forces the fallback that swaps the class on `<html>`, and on a page
 *   this size every swap restyles the whole document.
 * - The density axis sits on a provider inside the page, with one nested provider and a
 *   few component-level overrides, so there is more than one token context to resolve.
 * - Aliases and `calc()` tokens are declared on `.app-theme` rather than `:root`, as
 *   several design systems do, so they are tokens that *can* differ between elements.
 *
 * Seeded, so two runs (and two commits) measure exactly the same page.
 */

/** mulberry32: a few lines, no dependency, and the same sequence on every machine. */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DENSITIES = [
  ['high', 4],
  ['medium', 8],
  ['low', 12],
  ['touch', 16],
];

const HUES = ['gray', 'blue', 'teal', 'green', 'amber', 'orange', 'red', 'purple', 'pink', 'cyan'];

function tokenSheet(rand) {
  const root = [];
  const dark = [];
  const theme = [];
  const density = DENSITIES.map(() => []);

  // 400 raw palette entries: one value everywhere.
  const palette = [];
  HUES.forEach((hue, h) => {
    for (let step = 1; step <= 40; step++) {
      const name = `--palette-${hue}-${step * 25}`;
      palette.push(name);
      const light = 98 - step * 2.2;
      root.push(
        hue === 'gray'
          ? `${name}: hsl(220 6% ${light.toFixed(1)}%);`
          : `${name}: oklch(${light.toFixed(1)}% 0.12 ${h * 36});`,
      );
    }
  });

  // 300 semantic colours, each a reference into the palette that dark mode repoints.
  const roles = ['background', 'foreground', 'borderColor', 'content', 'container', 'outline'];
  const semantic = [];
  for (let i = 0; i < 300; i++) {
    const name = `--semantic-${HUES[i % 10]}-${Math.floor(i / 60)}-${roles[i % 6]}-${i}`;
    semantic.push(name);
    root.push(`${name}: var(${palette[Math.floor(rand() * 400)]});`);
    dark.push(`${name}: var(${palette[Math.floor(rand() * 400)]});`);
  }
  // The handful a stylesheet's literals will actually collide with.
  root.push('--surface-background: #ffffff;', '--surface-foreground: #161616;', '--separable-borderColor: #d4d4d8;');
  dark.push('--surface-background: #101014;', '--surface-foreground: #f4f4f5;', '--separable-borderColor: #3f3f46;');

  // 200 tokens declared per density, as multiples of that density's unit.
  const scales = ['spacing', 'size', 'curve', 'fontSize', 'lineHeight'];
  for (let i = 0; i < 200; i++) {
    const scale = scales[i % 5];
    const step = Math.floor(i / 5) + 1;
    const name = `--${scale}-${step * 100}`;
    DENSITIES.forEach(([, unit], d) => {
      const px = { spacing: unit * step, size: unit * 2 + step * 4, curve: unit / 4 + step, fontSize: 10 + unit / 4 + step, lineHeight: 14 + unit / 4 + step }[scale];
      density[d].push(`${name}: ${px}px;`);
    });
  }
  DENSITIES.forEach(([, unit], d) => density[d].push(`--density-unit: ${unit}px;`));

  // 250 calc() tokens and 250 component aliases, declared once on the theme class. They
  // vary with density or mode only through what they reference.
  for (let i = 0; i < 250; i++) {
    theme.push(`--calc-${['padding', 'gap', 'height', 'width', 'inset'][i % 5]}-${i}: calc(var(--density-unit) * ${(i % 24) + 1} + ${i % 4}px);`);
    theme.push(
      i % 2
        ? `--component-${i}-padding: var(--spacing-${((i % 40) + 1) * 100});`
        : `--component-${i}-background: var(${semantic[i]});`,
    );
  }

  // 94 that are neither a length nor a colour.
  for (let i = 0; i < 94; i++) {
    root.push(
      i % 3 === 0
        ? `--shadow-${i}: 0 ${i % 5}px ${i % 11}px rgb(0 0 0 / 0.${10 + (i % 40)});`
        : i % 3 === 1
          ? `--duration-${i}: ${i * 10}ms;`
          : `--font-${i}: "Inter Variable", ui-sans-serif, system-ui, sans-serif;`,
    );
  }

  return [
    `:root { ${root.join('\n')} }`,
    `html.dark { ${dark.join('\n')} }`,
    `.app-theme { ${theme.join('\n')} }`,
    ...DENSITIES.map(([name], d) => `.app-density-${name} { ${density[d].join('\n')} }`),
  ].join('\n');
}

function componentSheet(rand, count) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const length = (scale) =>
    rand() < 0.5
      ? `var(--${scale}-${(1 + Math.floor(rand() * 8)) * 100})`
      : `${pick([2, 4, 6, 7, 8, 8, 12, 13, 16, 16, 20, 24, 28, 32])}px`;
  const colour = () =>
    rand() < 0.5
      ? `var(--semantic-gray-0-background-0)`
      : pick(['#ffffff', '#161616', '#d4d4d8', '#fefefe', 'rgb(12, 80, 160)', '#c026d3']);
  const block = () => {
    const out = [];
    if (rand() < 0.7) out.push(`padding: ${length('spacing')} ${length('spacing')}`);
    if (rand() < 0.3) out.push(`margin-top: ${length('spacing')}`);
    if (rand() < 0.4) out.push(`gap: ${length('spacing')}`);
    if (rand() < 0.4) out.push(`border-radius: ${length('curve')}`);
    if (rand() < 0.3) out.push(`border: 1px solid ${colour()}`);
    if (rand() < 0.5) out.push(`background-color: ${colour()}`);
    if (rand() < 0.5) out.push(`color: ${colour()}`);
    if (rand() < 0.3) out.push(`font-size: ${length('fontSize')}`);
    if (rand() < 0.2) out.push(`min-height: ${length('size')}`);
    if (!out.length) out.push('display: block');
    return `${out.join('; ')};`;
  };

  const layered = [];
  const plain = [];
  for (let i = 0; i < count; i++) {
    const nested = i % 6 === 0 ? ` &:hover { ${block()} } .c-${i}-icon { ${block()} } @media (min-width: 10px) { ${block()} }` : '';
    const extra = i % 9 === 0 ? `\n.c-${i}:not(.is-off) > span:first-child { ${block()} }` : '';
    (i % 4 === 0 ? plain : layered).push(`.c-${i} { ${block()}${nested} }${extra}`);
  }
  const utilities = Array.from({ length: 60 }, (_, i) => `.u-p-${i} { padding: calc(0.25rem * ${i}); }`);

  return [
    '@layer reset, components, utilities;',
    `@layer reset { *, ::before, ::after { box-sizing: border-box; } body { margin: 0; } button { border: 0; font: inherit; } }`,
    `body { font: 14px/1.4 system-ui, sans-serif; background: var(--surface-background); color: var(--surface-foreground); }`,
    `.app { display: grid; grid-template-columns: 240px 1fr; }`,
    `.grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: var(--spacing-200); }`,
    `.row { display: flex; gap: 8px; } .row:nth-child(even) { background-color: #fefefe; } .row > .cell:last-child { color: #161616; }`,
    `.compact-panel { --spacing-100: 20px; --spacing-200: 22px; }`,
    `@layer components { ${layered.join('\n')} }`,
    plain.join('\n'),
    `@layer utilities { ${utilities.join('\n')} }`,
  ].join('\n');
}

/**
 * @param {{ seed?: number, rows?: number, components?: number }} [options]
 * @returns {string} a complete HTML document
 */
export function buildFixture({ seed = 20260, rows = 230, components = 320 } = {}) {
  const rand = random(seed);
  const css = `${tokenSheet(rand)}\n${componentSheet(rand, components)}`;

  // One source location per JSX line: list rows share theirs, as they would in an app,
  // and roughly one element in five comes from inside a component and has none.
  const src = (file, line) => (rand() < 0.2 ? '' : ` data-xray-src="src/${file}.tsx:${line}:7"`);
  const at = (file, line) => ` data-xray-src="src/${file}.tsx:${line}:7"`;
  const c = () => `c-${Math.floor(rand() * components)}`;

  const nav = Array.from(
    { length: 60 },
    (_, i) => `<li${at('Nav', 12)}><a href="#" class="c-7 u-p-2"${at('Nav', 13)}><i class="c-12-icon"></i><span>Item ${i}</span></a></li>`,
  ).join('');

  const cards = Array.from({ length: 80 }, (_, i) => {
    const panel = i % 10 === 0 ? ' compact-panel' : '';
    return (
      `<section class="${c()}${panel}"${src('Cards', 20 + i)}><header class="${c()}"${src('Cards', 200 + i)}>` +
      `<h3 class="${c()}">Card ${i}</h3><button type="button" class="${c()} u-p-${i % 8}"${src('Cards', 400 + i)}><span class="${c()}">Open</span></button></header>` +
      `<p class="${c()}"${i % 7 === 0 ? ' style="padding: 8px; color: #161616"' : ''}>Body copy</p>` +
      `<footer class="${c()}"${src('Cards', 600 + i)}><em class="${c()}">meta</em><i class="c-${(i % 50) * 6}-icon"></i></footer></section>`
    );
  }).join('');

  const table = Array.from(
    { length: rows },
    (_, i) =>
      `<div class="row"${at('Table', 40)}>` +
      Array.from({ length: 4 }, (_, j) => `<div class="cell c-${j * 9}"${at('Table', 42 + j)}><span class="c-${100 + j}">${i}:${j}</span></div>`).join('') +
      '</div>',
  ).join('');

  return `<!doctype html>
<html class="js"><head><meta charset="utf-8"><title>xray bench</title><style>${css}</style></head>
<body>
<div class="app app-theme app-density-medium" id="root"${at('App', 5)}>
  <nav class="${c()}"${at('Nav', 8)}><ul>${nav}</ul></nav>
  <main class="${c()}"${at('App', 9)}>
    <div class="grid"${at('Cards', 10)}>${cards}</div>
    <div class="table"${at('Table', 38)}>${table}</div>
    <div class="app-density-high"${at('App', 30)}>
      <button type="button" class="c-8" id="nested"${at('App', 31)}><span class="c-16">nested provider</span></button>
    </div>
    <bench-card${at('App', 40)}></bench-card>
  </main>
</div>
<script>
  customElements.define('bench-card', class extends HTMLElement {
    connectedCallback() {
      this.attachShadow({ mode: 'open' }).innerHTML =
        '<style>.inner { padding: 8px; border-radius: var(--curve-100); color: #161616; }</style><div class="inner"><span>shadow</span></div>';
    }
  });
</script>
</body></html>`;
}

/**
 * A list of cards that each have a rule of their own for dark: `bg-white dark:bg-ink`, as
 * Tailwind writes it. Every one of them has to be seen in the other theme before anything
 * can be said about it, so what this measures is whether the page is restyled for each.
 *
 * @param {number} cards
 * @param {{ themed?: boolean }} [options] without the dark rules, for something to compare with
 * @returns {string} a complete HTML document
 */
export function buildCards(cards, { themed = true } = {}) {
  const dark = themed ? '.dark .dark\\:bg-ink { background: #111 }' : '';
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>xray bench, cards</title><style>
  :root { --background: #fff; --foreground: #111; --border: #ccc }
  .dark { --background: #111; --foreground: #eee; --border: #333 }
  .bg-white { background: #fff } ${dark}
</style></head>
<body>${'<div class="bg-white dark:bg-ink">card</div>'.repeat(cards)}</body></html>`;
}
