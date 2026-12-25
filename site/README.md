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

To see the site with a client that is not published yet, build the package in the repo root
and point `XRAY_CLIENT` at the bundle. The path is relative to `site/`. Leave it unset for
anything you deploy.

```bash
XRAY_CLIENT=../dist/client.js pnpm build
```

`next start` does not serve a static export. To look at `out/`, use a server that maps
`/docs/setup` to `docs/setup.html`, such as `npx serve out`.

`vercel.json` sets the install command to `pnpm install --frozen-lockfile --ignore-workspace`.
Without it Vercel installs the workspace root, which does not include the site, and the build
fails unless Vercel restores a cached `node_modules`.

## Where things are

| | |
| --- | --- |
| `src/app/page.tsx` | The landing page |
| `src/app/globals.css` | The tokens, both axes, and all of the landing page's styles |
| `src/app/docs/` | The docs layout, and `docs.css`, which dresses Fumadocs in the same tokens |
| `content/docs/*.mdx` | The docs themselves. `meta.json` sets their order |
| `src/lib/site.ts` | The canonical origin and the share tags every page uses |
| `src/lib/appearance.ts` | The theme and density switches, which store their state on `<html>` |
| `src/lib/xray-client.ts` | Loading the client, and knowing when its overlay is on the page |
| `src/components/ExitControl.tsx` | "Stop inspecting" on a phone, only for a client with no Exit of its own (0.4) |
| `src/components/CodeBlock.tsx` | The docs' code block: Fumadocs' own, without a landmark for every sample |

## The page is the fixture

Nothing here is a mock. `src/app/globals.css` declares two real variant axes,
`[data-theme]` (blueprint / paper) and `[data-density]` (tight / regular / loose), and
every page loads the actual xray client once the browser is idle. Press `⇧⌘X`, or tap
shift twice, and you are inspecting the marketing page with the tool it markets. The
"Inspect this page" button does the same and pins the overlay to Forked.

Three things are deliberate:

- **`.btn-forked` hardcodes its values.** `height: 36px`, `padding-inline: 16px`,
  `border-radius: 3px`, `#0f131a`, `#2b3341` and `#e6e9ef` each equal a token at `regular`
  density in the `blueprint` theme, and none of them follow. xray reports six variant-locked
  findings on it at `regular`, in either theme. At `tight` and `loose` it reports three, because
  only the colours are locked from another variant. Do not "fix" it.
- **Each verdict carries a live specimen** with one value chosen to earn that verdict from
  the real engine, at every theme and density. The table in
  `src/components/VerdictSpecimen.tsx` says which, and why two of them pin a variant.
- **Token names are semantic** (`--control-height`, `--radius-control`,
  `--surface-raised`, `--text-primary`) because xray ranks candidate tokens by how well
  the name fits the property. Rename them to `--c-h` and the panel output gets noticeably
  worse, which is itself a useful thing to know.

If you change a token's value, change its hardcoded twin in the same commit and check the
result in the console, at regular:

```js
__xray.inspect(document.querySelector('.btn-forked')).counts; // high: 6
```

**The page has to pass its own tool.** Outside those deliberate elements every length and
colour is a `var()`, so add a token before you add a number. To check, at each theme and
density:

```js
__xray.record({ perSource: 1e6, maxElements: 1e6 }).totals;
```

Every high or medium finding should be on `.btn-forked` or a `.verdict-specimen`. The default
options sample three elements from each source, which can miss one.

## The output on the page is captured, not typed

The terminal output in the CI section came from `xray record` run against the playground:
record a baseline, add `style={{ marginTop: 8 }}` to `.flexy` in `playground/src/App.tsx`, and
run it again with and without `--format github`. Take it again if the CLI's wording changes.

The panel in the docs is a recording, `src/data/report.json`: what `__xray.inspect()` says
about `.hand-button` in the playground in the repo root. Take it again when xray's verdicts or
messages change. Build the client in the repo root first, because the playground runs that one:

```bash
cd ..
pnpm install && pnpm build
pnpm --filter xray-playground dev --port 5199   # leave it running

# in another terminal, from site/
node scripts/capture-report.mjs                 # or pass the playground's URL
```

Do not edit the file by hand. `PanelView.tsx` counts the verdicts and names them the way the
overlay does (`untokenized` in the JSON, "untokenised" on the page), and `SHOWN` in `mdx.tsx`
picks which findings are listed. The caption says how many that leaves out. The script opens
the page with `?xray-dump=<selector>`, a hook in `playground/src/main.tsx`.

It is drawn in HTML by `PanelView.tsx`. A screenshot was tried instead and reverted: at
this column width the panel text is illegible, a light-mode capture fights a dark page, and
it cannot follow the theme switch.

## Design notes

Engineering spec sheet, not SaaS landing page: Archivo (variable width) for display,
Newsreader for body prose, IBM Plex Mono for every measured value. Blueprint grid, paper
grain, and a CAD-style dimension line beside each of the two buttons.

The two buttons are stacked, near the left of their box, because the overlay opens to the
right of what it is pinned to. Side by side, it covered the comparison.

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
