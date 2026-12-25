# Contributing

## Local setup

You need Node 20 or later (CI uses 22), and the pnpm version named in `package.json`.

```bash
pnpm install
pnpm build                                # dist/, which the playgrounds read
pnpm exec playwright install chromium     # for the browser tests, the guard and the benchmark
```

Both playgrounds are workspace members, so the root `pnpm install` covers them. Do not
run `npm install` inside either one. It builds a second `node_modules`, and two copies of
Vite make the plugin's own types incompatible with each other.

```bash
pnpm --filter xray-playground dev              # Vite: Salt's theme, an oklch() sheet,
                                               # a shadow root, a cross-origin sheet
pnpm --filter xray-playground-next dev         # App Router, Turbopack
pnpm --filter xray-playground-next dev:webpack # App Router, next dev --webpack
```

They load `dist/`, so run `pnpm build` again after you change `src/`, or keep `pnpm dev`
running, and then restart the playground.

## Checks

These run in CI on every pull request, apart from the benchmark. Run them before you open one.

| Command | What it checks |
| --- | --- |
| `pnpm typecheck` | The package, under its Node and its browser config |
| `XRAY_REQUIRE_BROWSER=1 pnpm test` | Unit tests, and the `*.browser.test.ts` files, which drive Chromium. It builds first |
| `pnpm --filter xray-playground typecheck` | The Vite playground against the package's own types |
| `pnpm --filter xray-playground-next typecheck` | The same for the Next.js playground |
| `pnpm --filter xray-playground build` | That a production build with Vite does not contain the client |
| `pnpm --filter xray-playground-next build` | That a production build with Turbopack does not contain the client |
| `pnpm --filter xray-playground-next build:webpack` | The same with webpack, which fails in a different way |
| `pnpm guard:playground` | What a recording of the Vite playground says. It builds, and starts and stops the dev server itself |
| `pnpm changeset status --since=origin/main` | That the branch has a changeset |
| `pnpm bench` | How long the engine takes on a page of 3,000 elements. It prints numbers and does not pass or fail |

Without `XRAY_REQUIRE_BROWSER=1`, the browser tests are skipped when Chromium cannot
launch. CI sets it, so a skip there is a failure. `test/perf.browser.test.ts` holds loose
ceilings on the numbers `pnpm bench` prints.

Remove `playground-next/.next` before each production build. The check searches all of it, and
`next dev` leaves the client in there.

`guard:playground` checks properties and does not compare against a committed baseline.
A baseline fails on any change, regression or not, and one recorded on a laptop can fail
in CI for reasons unrelated to the code. Each expectation in
`scripts/guard-playground.mjs` names the regression it catches. If you change a verdict
deliberately, change the expectation and say why.

When you add a check, break the thing it guards and confirm it fails.

### The site

`site/` is not part of the workspace. It installs the published package, so it has its own
install step:

```bash
cd site
pnpm install --frozen-lockfile --ignore-workspace
pnpm typecheck
pnpm build
```

To see it with the client you have built, and not the published one:

```bash
XRAY_CLIENT=../dist/client.js pnpm build
```

Leave `XRAY_CLIENT` unset for anything you deploy. [`site/README.md`](site/README.md) has
the rest.

## Releasing

Versions are driven by [changesets](https://github.com/changesets/changesets). The
flow has three steps and none of them involve editing a version by hand:

```bash
pnpm changeset          # describe the change and pick patch/minor/major
```

Commit that file with your work. When it lands on `main`, CI opens a release PR
that bumps the version and writes the changelog. Merging that pull request publishes to
npm, then points the site at the new version, which redeploys it.

If a change needs no release, `pnpm changeset add --empty` records that
decision so CI stops asking.

### What runs where

| Workflow | Trigger | Does |
|---|---|---|
| `ci.yml` | Pull requests and `main` | Every check above except the benchmark, and the site's typecheck and build. The changeset check runs on pull requests only. |
| `release.yml` | `main` | Opens or updates the release PR, or publishes when the release PR merges, then bumps the site's dependency. Runs the package's typecheck, tests and build first. |

The site runs the real engine on itself, and copies the client bundle out of the
installed package rather than a sibling build, so the live demo is exactly what a
user installing xray would get.

### How publishing is authorised

Publishing uses npm's trusted publishing (OIDC), so there is no `NPM_TOKEN` in this repo.
`release.yml` authenticates with the token minted by `id-token: write`, and npm attaches
provenance attestations. It needs Node 22.14 or later and npm 11.5.1 or later. Node 22
ships npm 10, so the workflow upgrades npm first.

The trusted publisher is configured on npmjs.com, under the package's **Settings**:

| Field | Value |
|---|---|
| Provider | GitHub Actions |
| Repository | `stevenmckinnon/xray` |
| Workflow | `release.yml` |

If you rename the workflow or move the repository, update it there or publishing fails.
It can only be configured on a package that already exists, so a new package has to be
published once from a laptop, with `pnpm release`.

### Site deploys

The site is not deployed from CI. The host builds it from `main`, with the root directory
set to `site`. It depends on the published package like any other consumer.

So the site runs the last release and not the last commit. A package change shows up there
once it is published and `release.yml` has bumped the site's dependency. Changes to the
site's own pages go live when they reach `main`.

