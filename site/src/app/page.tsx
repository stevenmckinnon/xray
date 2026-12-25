import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { CopyCommand } from '@/components/CopyCommand';
import { Experiment } from '@/components/Experiment';
import { InspectButton } from '@/components/InspectButton';
import { Shortcut } from '@/components/Kbd';
import { SiteFooter } from '@/components/SiteFooter';
import { SiteNav } from '@/components/SiteNav';
import { VerdictSpecimen } from '@/components/VerdictSpecimen';
import { shareable } from '@/lib/site';

const title = 'xray: see your design tokens in the running app';

export const metadata: Metadata = {
  title: { absolute: title },
  ...shareable({
    title,
    description:
      'An overlay for your dev server. Point at any element and it names the design token behind each value, and the themes and densities where a hardcoded one breaks.',
    path: '/',
  }),
};

/** Code or terminal output, named by what it is. Wraps on a phone only where `wrap` is set. */
function Listing({ label, wrap, children }: { label: string; wrap?: boolean; children: ReactNode }) {
  return (
    <figure className="listing">
      <figcaption>{label}</figcaption>
      {/* Focusable, because it can scroll sideways and a keyboard has to reach that. */}
      <pre tabIndex={0} role="group" aria-label={label} data-wrap={wrap || undefined}>
        <code>{children}</code>
      </pre>
    </figure>
  );
}

export default function Home() {
  return (
    <>
      <SiteNav />

      <main id="main" tabIndex={-1}>
        <div className="shell hero">
          <h1 className="display">8px is correct at exactly one density.</h1>
          <div className="hero-body">
            <div className="pitch">
              <p className="lede">
                xray is an overlay for your dev server. Point at any element and it names the design token behind each
                value, and the themes and densities where a hardcoded one breaks.
              </p>
              <InspectButton />
            </div>
            <Experiment />
          </div>
        </div>

        <section className="section shell">
          <div className="section-head">
            <h2 className="section-title">What it reports, worst first.</h2>
            <p className="section-intro">
              Four of the six verdicts. Each example is a real element on this page, so you can inspect it too.
            </p>
          </div>

          <ol className="verdicts">
            <li className="verdict" data-kind="locked">
              <h3 className="verdict-name">Locked</h3>
              <VerdictSpecimen
                scope={{ 'data-density': 'regular' }}
                css={{ height: 36 }}
                code="height: 36px"
              />
              <div className="verdict-body">
                <p>
                  The value equals a token that changes with the theme or density. It looks right where you are and
                  breaks when someone switches.
                </p>
                <dl className="readings" aria-label="--control-height by density">
                  <div>
                    <dt>tight</dt>
                    <dd>28px</dd>
                  </div>
                  <div data-active="true">
                    <dt>regular</dt>
                    <dd>36px</dd>
                  </div>
                  <div>
                    <dt>loose</dt>
                    <dd>46px</dd>
                  </div>
                </dl>
              </div>
            </li>

            <li className="verdict" data-kind="off-scale">
              <h3 className="verdict-name">Off-scale</h3>
              <VerdictSpecimen
                scope={{ 'data-theme': 'blueprint' }}
                css={{ backgroundColor: '#7ed4fd' }}
                code="background: #7ed4fd"
              />
              <div className="verdict-body">
                <p>
                  A near miss. The token is <code>#7dd3fc</code>, and you would never spot the difference by eye. The
                  value will not follow a change of theme.
                </p>
              </div>
            </li>

            <li className="verdict" data-kind="drift">
              <h3 className="verdict-name">Drift</h3>
              <VerdictSpecimen css={{ borderWidth: 1 }} code="border-width: 1px" />
              <div className="verdict-body">
                <p>
                  The value equals a token that is the same everywhere. Nothing is broken today, but it will stay behind
                  when the token changes.
                </p>
              </div>
            </li>

            <li className="verdict" data-kind="ok">
              <h3 className="verdict-name">Tokenised</h3>
              <VerdictSpecimen css={{ padding: 'var(--spacing-1)' }} code="padding: var(--spacing-1)">
                <span className="specimen-fill" />
              </VerdictSpecimen>
              <div className="verdict-body">
                <p>The value comes from a token. xray lists these as well, so you know the element was checked.</p>
              </div>
            </li>
          </ol>
        </section>

        <section className="section shell split">
          <div className="section-head">
            <h2 className="section-title">It asks the browser.</h2>
            <p className="section-intro">
              A linter can see that <code>8px</code> is not a <code>var()</code>. Knowing which token it equals, and
              where that token changes, takes a rendered page.
            </p>
          </div>

          <div className="notes">
            <div>
              <h3 className="note-title">Tokens resolve where they are used</h3>
              <p>
                xray puts a probe inside the element, sets a property to <code>var(--token)</code> and reads back the
                result. If the browser can work out a <code>calc()</code> or an <code>oklch()</code>, xray can report it.
              </p>
            </div>
            <div>
              <h3 className="note-title">Themes and densities are discovered</h3>
              <p>
                When selectors give one token different values, the difference between those selectors is an axis. That
                finds a <code>.dark</code> class, Salt&rsquo;s five densities and the two switches on this page, with no
                config.
              </p>
            </div>
            <div>
              <h3 className="note-title">It finds the declaration that won</h3>
              <p>
                Computed styles hide whether you wrote <code>8px</code> or a token. xray matches the stylesheets against
                the element and sorts the rules by layer, specificity and order to see what you wrote.
              </p>
            </div>
            <div>
              <h3 className="note-title">It will not guess</h3>
              <p>
                Some token equals almost any small number. If <code>padding: 13px</code> happens to match a line height,
                xray calls it untokenised and suggests nothing.
              </p>
            </div>
          </div>
        </section>

        <section className="section shell split" id="ci">
          <div className="section-head">
            <h2 className="section-title">In CI, only new findings fail.</h2>
            <p className="section-intro">
              <code>xray record</code> opens a page in Chromium, checks it, and compares the result with a baseline you
              commit. Findings already in the baseline pass. New ones fail the build. It needs Playwright installed.
            </p>
            <dl className="codes">
              <div>
                <dt>0</dt>
                <dd>Nothing new</dd>
              </div>
              <div>
                <dt>1</dt>
                <dd>
                  New findings at or above <code>--fail-on</code>, which is <code>high</code> unless you change it
                </dd>
              </div>
              <div>
                <dt>2</dt>
                <dd>The page could not be checked</dd>
              </div>
            </dl>
            <Link className="btn" href="/docs/ci" prefetch={false}>
              Read the CI guide
            </Link>
          </div>

          {/* Captured from a run against the playground in this repository, after adding
              `marginTop: 8` to one element. See the README. */}
          <div className="listings">
            <Listing label="Record a baseline once, then compare on every pull request" wrap>
              {`npx xray record http://localhost:5173 \\
  --baseline xray.baseline.json \\
  --update-baseline

npx xray record http://localhost:5173 \\
  --baseline xray.baseline.json`}
            </Listing>
            <Listing label="A pull request that adds one margin" wrap>
              {`New (1):
  + `}
              <span className="out-locked">LOCKED</span>
              {`      src/App.tsx:56
      margin-top: 8px - 8px is --salt-spacing-100 at medium only. This element is locked to one density: it renders wrong at high, low, mobile, touch.

`}
              <span className="out-locked">Failing:</span>
              {` 1 new finding. Fix it, or re-record with --update-baseline.`}
            </Listing>
            <Listing label="With --format github, GitHub shows it on that line of the diff" wrap>
              {`::error file=src/App.tsx,line=56,col=9,title=LOCKED margin-top::margin-top: 8px - 8px is --salt-spacing-100 at medium only. This element is locked to one density: it renders wrong at high, low, mobile, touch.`}
            </Listing>
          </div>
        </section>

        <section className="section shell" id="install">
          <div className="section-head section-head-wide">
            <h2 className="section-title">Set it up.</h2>
            <CopyCommand manager="npm i" flags="-D" pkg="@stevenmckinnon/xray" />
          </div>
          <div className="setups">
            <Listing label="Vite">{`// vite.config.ts
import xray from '@stevenmckinnon/xray';

export default defineConfig({
  plugins: [xray(), react()],
});`}</Listing>
            <Listing label="Next.js 15 or later">{`// next.config.ts
import { withXray } from '@stevenmckinnon/xray/next';
export default withXray({ /* your config */ });

// app/layout.tsx, inside <body>
import { Xray } from '@stevenmckinnon/xray/next/client';
<Xray />`}</Listing>
          </div>
          <div className="setup-end">
            <p>
              Start your dev server and press <Shortcut />. xray runs in development only and adds nothing to a
              production build.
            </p>
            <Link className="btn" href="/docs/setup" prefetch={false}>
              Read the setup guide
            </Link>
          </div>
        </section>

        <section className="section shell split">
          <div className="section-head">
            <h2 className="section-title">What it cannot do yet.</h2>
          </div>
          <dl className="notes">
            <div>
              <dt className="note-title">Other bundlers</dt>
              <dd>Vite and Next.js have integrations. Anywhere else you load the client script yourself, as this page does.</dd>
            </div>
            <div>
              <dt className="note-title">Cross-origin stylesheets</dt>
              <dd>
                The browser will not let xray read their rules, so the values they set are not checked. The panel warns you
                when a page has one.
              </dd>
            </div>
            <div>
              <dt className="note-title">Container query conditions</dt>
              <dd>xray cannot evaluate them. Findings that depend on one carry a warning.</dd>
            </div>
            <div>
              <dt className="note-title">Shadows, gradients, transitions and font stacks</dt>
              <dd>Only lengths and colours are checked.</dd>
            </div>
          </dl>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}
