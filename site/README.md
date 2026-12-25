# xray site

The landing page and docs for [xray](../README.md), at <https://xray-styles.vercel.app>.
Next.js as a static export, with [Fumadocs](https://fumadocs.dev) for the docs.

```bash
pnpm install --ignore-workspace
pnpm dev         # http://localhost:5300
pnpm typecheck
pnpm build       # static export to out/
```

`site/` is not part of the repo's pnpm workspace, which is what `--ignore-workspace` is
for. Use pnpm, not npm or yarn: the lockfile is pnpm's.

Before `dev` and `build`, two scripts generate files that git ignores:

- `scripts/changelog-page.mjs` turns the root `CHANGELOG.md` into `content/docs/changelog.mdx`.
- `scripts/copy-client.mjs` copies the client bundle out of the installed
  `@stevenmckinnon/xray` package into `public/xray-client.js`. It is the published package,
  not the source next door, so the demo runs what a user would install.

`next start` does not serve a static export. To look at `out/`, use a server that maps
`/docs/setup` to `docs/setup.html`, such as `npx serve out`.

## Where things are

| | |
| --- | --- |
| `src/app/page.tsx` | The landing page |
| `src/app/globals.css` | The tokens, both axes, and all of the landing page's styles |
| `src/app/docs/` | The docs layout, and `docs.css`, which dresses Fumadocs in the same tokens |
| `content/docs/*.mdx` | The docs themselves. `meta.json` sets their order |
| `src/lib/site.ts` | The canonical origin and the share tags every page uses |
| `src/lib/appearance.ts` | The theme and density switches, which store their state on `<html>` |
| `src/lib/xray-client.ts` | Knowing when the client bundle has arrived |

## The page is the fixture

Nothing here is a mock. `src/app/globals.css` declares two real variant axes,
`[data-theme]` (blueprint / paper) and `[data-density]` (tight / regular / loose), and
every page loads the actual xray client once the browser is idle. Press `⇧⌘X`, or tap
shift twice, and you are inspecting the marketing page with the tool it markets.

Three things are deliberate:

- **`.btn-forked` hardcodes its values.** `height: 36px`, `border-radius: 3px`,
  `#0f131a`, `#2b3341` and `#e6e9ef` each equal a token at `regular` density in the
  `blueprint` theme, and none of them follow. xray reports five variant-locked findings on
  it. Do not "fix" it.
- **Each verdict card carries a live specimen** with one value chosen to earn that verdict
  from the real engine. The table in `src/components/VerdictSpecimen.tsx` says which.
- **Token names are semantic** (`--control-height`, `--radius-control`,
  `--surface-raised`, `--text-primary`) because xray ranks candidate tokens by how well
  the name fits the property. Rename them to `--c-h` and the panel output gets noticeably
  worse, which is itself a useful thing to know.

If you change a token's value, change its hardcoded twin in the same commit and check the
result in the console, at blueprint and regular:

```js
__xray.inspect(document.querySelector('.btn-forked')).counts; // high: 5
```

Because the demo *is* the tool, it cannot drift from it.

## The panels are generated, not typed

The hero panel is live: `LivePanel.tsx` inspects `.btn-forked` and renders the answer, and
takes it again whenever the theme or density changes. Until the client arrives it shows
`src/data/landing-report.json`, a capture of the same report. To refresh the capture after
changing the fixture or upgrading the package, run `pnpm dev`, open the page at blueprint
and regular, and copy the JSON that `LivePanel` logs (`[xray site] panel report`, at the
console's verbose level).

The panel in the docs is a recording, `src/data/report.json`, lifted out of the playground
in the repo root. With the playground running on :5199:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --disable-gpu --virtual-time-budget=8000 --dump-dom \
  "http://localhost:5199/?xray-dump=.hand-button" > /tmp/dom.html
# then lift the <pre id="xray-dump"> payload into src/data/report.json
```

The `?xray-dump=<selector>` hook lives in `playground/src/main.tsx`.

Both are drawn in HTML by `PanelView.tsx`. A screenshot was tried instead and reverted: at
this column width the panel text is illegible, a light-mode capture fights a dark page, and
it cannot follow the theme switch.

## Design notes

Engineering spec sheet, not SaaS landing page: Archivo (variable width) for display,
Newsreader for body prose, IBM Plex Mono for every measured value. Blueprint grid, paper
grain, and CAD-style dimension lines, including the delta bracket between the two buttons,
which measures the disputed pixels rather than describing them.

Text colours are checked against every surface they sit on, in both themes, at WCAG AA. The
faintest one, `--text-faint`, is close to the line on purpose: do not lighten it in paper or
darken it in blueprint without measuring.

### Fonts

Archivo and Newsreader live in `src/fonts`, cut down from the Google Fonts latin files to
the axis ranges the site uses (their licences are alongside). To rebuild them, with
`pip install fonttools brotli`:

```bash
fonttools varLib.instancer archivo.woff2 wdth=100:112 wght=600:700 -o archivo-wdth100-112-wght600-700.woff2
fonttools varLib.instancer newsreader.woff2 opsz=16 wght=400:600 -o newsreader-roman-wght400-600.woff2
fonttools varLib.instancer newsreader-italic.woff2 opsz=16 wght=400 -o newsreader-italic-400.woff2
```

A weight or width outside those ranges needs a new cut.

### Share image

`public/og.png` is a 1200x630 capture of `scripts/og-image.html`:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --allow-file-access-from-files --window-size=1200,630 \
  --virtual-time-budget=5000 --screenshot=public/og.png scripts/og-image.html
```
