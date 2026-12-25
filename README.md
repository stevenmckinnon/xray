# xray

xray is an overlay for your dev server that maps an element's **computed** styles back to your design tokens. It flags the hardcoded values that are only right in one theme or density.

**[Live demo](https://xray-styles.vercel.app)** · **[Documentation](https://xray-styles.vercel.app/docs)** · **[Changelog](CHANGELOG.md)**

## Install

```bash
npm install -D @stevenmckinnon/xray
```

## Start in 30 seconds

**Vite** (5, 6, 7 or 8):

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import xray from '@stevenmckinnon/xray';

export default defineConfig({
  plugins: [xray(), react()],
});
```

**Next.js** (15 or later) takes two pieces:

```ts
// next.config.ts
import { withXray } from '@stevenmckinnon/xray/next';

export default withXray({
  // your config, as an object or a function
});
```

```tsx
// app/layout.tsx
import { Xray } from '@stevenmckinnon/xray/next/client';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Xray />
      </body>
    </html>
  );
}
```

Start your dev server and press `⇧⌘X` (`Ctrl+Shift+X` on Windows and Linux). Point at an element to inspect it. Click to pin it.

There is no token list to write. xray reads your stylesheets, finds your tokens and works out which themes and densities you have.

## What you see

This is what the panel says about a hand-written button in [`playground/`](playground), with three of its eight findings shown:

```
button.hand-button                6 locked · 1 drift · 1 untokenised
src/App.tsx:36:13

mode     dark  [light]
density  high  low  [medium]  mobile  touch

background-color   rgb(255, 255, 255)                         Locked
  rgb(255, 255, 255) is --salt-container-primary-background at light
  only. That token changes with mode: hardcoding it breaks dark.
  --salt-container-primary-background                           Copy
  dark wrong rgb(36, 37, 38) · light match rgb(255, 255, 255)

height             28px                                       Locked
  28px is --salt-size-base at medium only. This element is locked to
  one density: it renders wrong at high, low, mobile, touch.
  --salt-size-base                                              Copy
  high 20px wrong · low 36px wrong · medium 28px match
  mobile 44px wrong · touch 44px wrong

border-width       1px                                         Drift
  1px is exactly --salt-size-divider-strokeWidth. Same value today,
  but it will not follow the token.
  --salt-size-divider-strokeWidth                               Copy
```

A linter that reads source can tell you `28px` is not a `var()`. It cannot tell you that `28px` is `--salt-size-base`, or that the token is 20px, 28px, 36px or 44px depending on the density. That needs a resolved cascade, so xray asks the browser.

## What the verdicts mean

| Panel | CLI | JSON `kind` | Severity | Meaning |
| --- | --- | --- | --- | --- |
| **Locked** | `LOCKED` | `variant-locked` | high | Equals a token in one theme, mode or density, and is wrong in the others listed. |
| **Missing token** | `UNRESOLVED` | `unresolved` | high, medium or low | A `var()` names a token that is not in scope here. High when the declaration is dropped, medium when a fallback value renders, low when it is a setting a package leaves to you. |
| **Off-scale** | `OFF-SCALE` | `off-scale` | medium | Close to a token named for this property, but not equal to it: within 1px (or half the token's value, if that is less), or within ΔE 0.02 for a colour. |
| **Drift** | `DRIFT` | `literal` | low | Equals a token, and nothing shows that it breaks. This includes a colour that is a token only outside your base theme, such as a code block that is always dark. |
| **Untokenised** | `UNTOKENISED` | `untokenized` | low | Matches no token named for this property. This may be what you meant. |
| **Tokenised** | not listed | `tokenized` | ok | The value comes from a token. |

Only values someone wrote are reported. Browser defaults are not. Matching sides collapse, so four equal corners are one `border-radius` row.

Hardcoded colours are judged against your base theme: the values your tokens have with no theme class, attribute or media query, usually those in `:root`. They get the same verdict whichever theme you are looking at.

[More on the verdicts](https://xray-styles.vercel.app/docs/what-it-reports)

## Using the overlay

**The toolbar** stays on screen while xray is active. It shows the page totals, whether you are inspecting or have an element pinned, and an Exit button. While xray is active, clicks go to xray and not to your page.

| Input | What it does |
| --- | --- |
| `⇧⌘X` / `Ctrl+Shift+X` | Start or exit |
| Click | Pin an element. Click another to move the pin, or the same one to release it |
| `↑` `↓` | With an element pinned, go to its parent or first child |
| `←` `→` | With an element pinned, go to its previous or next sibling |
| `Tab` | Move focus into the panel, or to the page totals when nothing is pinned |
| `Esc` | Close the findings list, then unpin, then exit |
| Tap | On a touch screen, inspect and pin. Below 480px wide, the panel is a sheet at the edge of the screen |

**Copy** puts `var(--token)` on your clipboard. **The source line** opens your editor at that line, on Vite and Next.js dev servers. Anywhere else it copies the path. **The variant chips** switch the page itself to another theme or density.

**The page totals** count every finding by verdict: locked, missing, off-scale, drift and untokenised. Select them to open the findings list, grouped by source location with the worst first. Choosing an entry scrolls to that element and pins it. When the page changes, xray scans again. If it keeps changing, the toolbar offers a rescan instead.

[More on the overlay](https://xray-styles.vercel.app/docs/overlay)

## Themes and densities

xray calls each thing that varies an axis. It finds them by reading which selectors give one token different values:

- A class, such as `.dark`, or a set of density classes.
- An attribute, such as `[data-mode='dark']`.
- The system colour scheme, from `@media (prefers-color-scheme)` or `light-dark()`. This is the `scheme` axis, with the variants `light` and `dark`.

The variants of a component, such as `.callout-info`, are not a theme. xray leaves out what it cannot tell from one, such as `.ocean` on a section. Name that in `axes`.

A class or attribute has to change at least three tokens to count. If your dark mode changes only two, set `axisMinTokens: 2`. `__xray.diagnose().dismissedAxes` lists what was left out, and why.

## Options

```ts
xray({
  hotkey: 'mod+shift+x', // a string, an array of strings, or false
  source: true, // link findings to the line of JSX
  lengthTolerance: 1, // px within which a length is off-scale
  colorTolerance: 0.02, // the same for colours, as OKLab distance
  axisMinTokens: 3, // tokens a selector must change to count as an axis
  ignore: [], // CSS selectors for elements whose values are deliberate
  // axes: [['[data-mode=light]', '[data-mode=dark]']], // only if discovery misses one
});
```

In Next.js, pass them as props to `<Xray />`, except `source`, which goes in the second argument to `withXray`.

`mod` is Cmd on a Mac and Ctrl elsewhere. `'shift shift'` means tap Shift twice. The dev server prints the binding, and a binding it cannot parse is an error at startup.

## When a value is deliberate

Some values must not follow the theme: the white behind a QR code, a document preview, a "Sign in with Google" button. xray cannot tell those from a card somebody forgot to tokenise, so tell it:

```html
<div class="qr" data-xray-ignore="QR code must stay white">
```

The element and everything inside it are left out of the totals, the findings list and `xray record`. The value is optional, and is there to say why. If you would rather not touch the markup, pass selectors: `xray({ ignore: ['.qr'] })` in Vite, or `<Xray ignore={['.qr']} />` in Next.js.

Nothing is hidden silently. The panel says when an element is ignored and by what, the findings list says how many are, `__xray.diagnose().ignored` lists them, and `xray record` prints how many there were.

## In CI

`xray record` opens a page in headless Chromium, sweeps it, and compares the result with a baseline you commit. It needs [Playwright](https://playwright.dev), an optional peer dependency that nothing else in xray uses.

```bash
npm install -D playwright
npx playwright install chromium
```

With your dev server running, record the baseline once and commit it:

```bash
npx xray record http://localhost:5173 --baseline xray.baseline.json --update-baseline
```

After that, compare against it:

```bash
npx xray record http://localhost:5173 --baseline xray.baseline.json
```

```
New (1):
  + LOCKED      src/Card.tsx:5
      margin-top: 8px - 8px is --spacing-100 at medium only. This element is locked to one density: it renders wrong at high, low.

Failing: 1 new finding. Fix it, or re-record with --update-baseline.
```

| Exit code | Meaning |
| --- | --- |
| `0` | No new findings at or above `--fail-on`, which is `high` by default. Also every run without a baseline |
| `1` | New findings at or above `--fail-on` |
| `2` | The run could not happen: a bad option, a page that is unreachable, stops responding or answers with HTTP 400 or above, no browser, a missing or damaged baseline, `--update-baseline` on a page larger than `--max-elements` |

`--format json` prints JSON for a script. `--format github` prints annotations that GitHub shows on the lines of a pull request. A workflow that uses it:

```yaml
name: xray
on: pull_request

jobs:
  xray:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - name: Start the dev server
        run: |
          npm run dev -- --port 5173 &
          timeout 60 bash -c 'until curl -sf http://localhost:5173 > /dev/null; do sleep 1; done'
      - name: Check for new findings
        run: npx xray record http://localhost:5173 --wait "#root > *" --baseline xray.baseline.json --format github
```

`--wait` takes a selector that exists once your app has rendered. A page with more than 2,000 elements is swept in part, with a warning, until you raise `--max-elements`. Run `npx xray --help` for every option, or read the [CI guide](https://xray-styles.vercel.app/docs/ci).

## Console API

`window.__xray` works with the overlay open or closed:

```js
__xray.start(); // open the overlay
__xray.stop(); // close it
__xray.pin(document.querySelector('.card')); // pin the overlay to an element
__xray.unpin(); // let go of it
__xray.inspect(document.querySelector('.card')); // one element
__xray.record(); // the whole page, aggregated by source location
await __xray.recordAsync(); // the same recording, without blocking the page
__xray.report(); // record(), as text
__xray.diagnose(); // what xray can and cannot see
__xray.refresh(); // read the stylesheets again
```

`recordAsync` also takes `onProgress(done, total)` and an `AbortSignal` as `signal`. [Every option](https://xray-styles.vercel.app/docs/reference#console-api)

## Limits

- **Vite and Next.js only.** Anywhere else, load `dist/client.js` yourself and call `__xrayClient.start()`.
- **Lengths and colours only.** Shadows, gradients, transitions and font stacks are not checked. Neither are hardcoded `calc()` expressions and percentages.
- **Deliberate values** look the same as forgotten ones. A QR code that has to stay white equals your background token, so it is locked until you [mark it](#when-a-value-is-deliberate).
- **Cross-origin stylesheets** cannot be read, so values they set are not checked. The panel warns you when a page has one.
- **Closed shadow roots and iframes** cannot be entered. Pressing a frame pins the `<iframe>` itself.
- **Container query conditions** are not evaluated. A finding that depends on one carries a warning.
- **The system colour scheme** is not modelled when it is handled by a cross-origin stylesheet, or only inside a shadow root. The panel warns you about both. When a page also has a `.dark` class or similar, that is the axis xray checks.
- **Switching `scheme` in the panel** changes the page's own CSS. It does not reach `matchMedia()`, `<picture media>`, iframes or images.
- **Switching a class or attribute** in the panel edits the DOM. Your framework may undo it on the next render. Exiting xray puts back what you switched, unless the page has changed it since.

[The full list](https://xray-styles.vercel.app/docs/reference#limitations)

## Nothing reaches production

The Vite plugin only applies to the dev server. `withXray` returns your config untouched outside development, and `<Xray />` loads the client behind a `NODE_ENV` check that both Next bundlers remove from a production build. CI builds [`playground-next/`](playground-next) with Turbopack and webpack and searches the output to confirm it.

In development the client is about 340 kB (91 kB gzipped). It is not minified, so a stack trace through it can be read.

## This repo

- [`playground/`](playground): a Vite app with Salt's theme, an `oklch()` theme, a shadow root and a cross-origin stylesheet.
- [`playground-next/`](playground-next): the same idea for the Next.js App Router.
- [`site/`](site): the landing page and docs, which run xray on themselves.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): setup, checks and releases.

MIT
