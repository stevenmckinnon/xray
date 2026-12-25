import Link from 'next/link';

import { NPM, REPO } from '@/lib/site';

/** The bar at the top of the landing page and the 404. */
export function SiteNav() {
  return (
    <header className="shell site-header">
      <nav aria-label="Main" className="site-nav">
        <Link className="wordmark" href="/" prefetch={false}>
          xray<span>.</span>
        </Link>
        <ul className="site-links">
          <li>
            {/* No prefetch: it would pull the whole docs shell into the landing page's load. */}
            <Link href="/docs" prefetch={false}>
              Docs
            </Link>
          </li>
          <li>
            <a href={NPM}>npm</a>
          </li>
          <li>
            <a href={REPO}>GitHub</a>
          </li>
        </ul>
      </nav>
    </header>
  );
}
