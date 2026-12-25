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
      <SiteNav />
      <main id="main" tabIndex={-1} className="shell hero not-found">
        <h1 className="display">Nothing is declared at this address.</h1>
        <p className="lede">The page may have moved, or the link may have a typo in it.</p>
        <div className="action">
          <Link className="btn btn-primary btn-large" href="/">
            Go to the home page
          </Link>
          <Link className="btn btn-large" href="/docs" prefetch={false}>
            Read the docs
          </Link>
        </div>
      </main>
    </>
  );
}
