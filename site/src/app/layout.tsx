import type { Metadata, Viewport } from 'next';
import { IBM_Plex_Mono } from 'next/font/google';
import localFont from 'next/font/local';

import './globals.css';
import { ExitControl } from '@/components/ExitControl';
import { XrayClient } from '@/components/XrayClient';
import { ORIGIN } from '@/lib/site';

/**
 * Restores the saved theme and density before the body is parsed, so the page is already
 * correct at the first paint.
 *
 * Written out here as a literal rather than imported, for two reasons. It has to run
 * before anything else, and every `next/script` strategy runs after the first paint. And
 * this is a server component: Next refuses to pull any module importing
 * `useSyncExternalStore` into the server graph, which `@/lib/appearance` does.
 *
 * `data-booting` is the part that matters for how this feels. `body` transitions
 * background-color and color over 260ms, and changing the attribute here counts as a
 * change, so without suppressing it the restored theme *animates* into place on load,
 * which reads as a flash. The flag is dropped after two frames, by which point the
 * restored colours have been painted, and normal switching animates as before.
 *
 * The valid values are duplicated from `@/lib/appearance`, which is the source of truth.
 * A drift here means a saved choice silently fails to restore, not a broken page.
 */
const RESTORE_SCRIPT = `
(function () {
  try {
    var root = document.documentElement;
    var saved = JSON.parse(localStorage.getItem('xray-appearance') || '{}');
    var changed = false;
    if (['blueprint', 'paper'].indexOf(saved.theme) !== -1 && root.dataset.theme !== saved.theme) {
      root.dataset.theme = saved.theme;
      changed = true;
    }
    if (['tight', 'regular', 'loose'].indexOf(saved.density) !== -1 && root.dataset.density !== saved.density) {
      root.dataset.density = saved.density;
      changed = true;
    }
    if (changed) {
      root.dataset.booting = '';
      var clear = function () { delete root.dataset.booting; };
      // Two frames is the accurate signal: by then the restored colours are painted.
      // The timeout is the safety net: rAF does not run in a background tab, so a page
      // opened in one would otherwise keep every transition suppressed until it was
      // looked at. Whichever fires first wins; clearing twice is harmless.
      requestAnimationFrame(function () { requestAnimationFrame(clear); });
      setTimeout(clear, 300);
    }
  } catch (e) {}
})();
`.trim();

/*
 * Archivo and Newsreader are cut down from the Google Fonts files to the axis ranges this
 * site uses, which next/font/google cannot express: 90kB and 57kB become 37kB and 39kB.
 * The commands that made them are in the README.
 */

/** Industrial signage grotesque, variable width: the spec-sheet voice. */
const archivo = localFont({
  src: '../fonts/archivo-wdth100-112-wght600-700.woff2',
  weight: '600 700',
  variable: '--font-archivo',
  display: 'swap',
});

/** A serif body face, because this is a document, not a dashboard. */
const newsreader = localFont({
  src: '../fonts/newsreader-roman-wght400-600.woff2',
  weight: '400 600',
  variable: '--font-newsreader',
  display: 'swap',
  adjustFontFallback: 'Times New Roman',
});

/** Its real italic, for the handful of emphasised words. Not worth holding up the first paint for. */
const newsreaderItalic = localFont({
  src: '../fonts/newsreader-italic-400.woff2',
  weight: '400',
  style: 'italic',
  variable: '--font-newsreader-italic',
  display: 'swap',
  preload: false,
  adjustFontFallback: 'Times New Roman',
});

/** Drafting-table mono for every measured value. */
const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-plex-mono',
  display: 'swap',
});

/** No canonical or share tags: every page, the 404 included, would inherit them. Pages set their own. */
export const metadata: Metadata = {
  metadataBase: new URL(ORIGIN),
  title: { default: 'xray', template: '%s · xray' },
};

export const viewport: Viewport = {
  themeColor: '#0a0d12',
  colorScheme: 'dark light',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en-GB"
      // Next turns smooth scrolling off for route changes when this is present.
      data-scroll-behavior="smooth"
      data-theme="blueprint"
      data-density="regular"
      className={`${archivo.variable} ${newsreader.variable} ${newsreaderItalic.variable} ${plexMono.variable}`}
      // Fumadocs' provider on /docs uses next-themes, which sets `color-scheme`
      // on this element from the client. Two theme systems own <html> (this
      // page's `data-theme` axis and that one), so the first client render
      // legitimately differs from the server's, and React needs telling.
      suppressHydrationWarning
    >
      <body>
        <script dangerouslySetInnerHTML={{ __html: RESTORE_SCRIPT }} />
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        {children}
        <XrayClient />
        <ExitControl />
      </body>
    </html>
  );
}
