import Link from 'next/link';

import { NPM, REPO } from '@/lib/site';

export function SiteFooter() {
  return (
    <footer className="shell site-footer">
      <p>MIT licensed. Built by Steven McKinnon.</p>
      <ul className="site-links">
        <li>
          <Link href="/docs" prefetch={false}>
            Docs
          </Link>
        </li>
        <li>
          <Link href="/docs/changelog" prefetch={false}>
            Changelog
          </Link>
        </li>
        <li>
          <a href={NPM}>npm</a>
        </li>
        <li>
          <a href={REPO}>GitHub</a>
        </li>
      </ul>
    </footer>
  );
}
