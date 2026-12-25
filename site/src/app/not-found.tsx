import type { Metadata } from 'next';
import Link from 'next/link';

import { SiteNav } from '@/components/SiteNav';

export const metadata: Metadata = {
  title: 'Page not found',
  description: 'There is no page at this address.',
};

/** Exported as 404.html, which is what the host serves for any unknown path. */
export default function NotFound() {
  return (
    <>
      <header className="shell pt-8">
        <SiteNav />
      </header>
      <main id="main" tabIndex={-1} className="shell flex flex-col items-start gap-6 pb-24">
        <p className="mono text-[12px]">
          <span className="badge" data-kind="unresolved">
            404 unresolved
          </span>
        </p>
        <h1 className="display text-[clamp(2.6rem,1.2rem+5.2vw,5rem)]">Nothing is declared at this address.</h1>
        <p className="lede">The page may have moved, or the link may have a typo in it.</p>
        <div className="flex flex-wrap gap-3">
          <Link className="btn btn-primary" href="/">
            Go to the home page
          </Link>
          <Link className="btn" href="/docs" prefetch={false}>
            Read the docs
          </Link>
        </div>
      </main>
    </>
  );
}
