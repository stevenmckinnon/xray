import { GithubIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import Link from 'next/link';

import { REPO } from '@/lib/site';
import { Instruments } from './Instruments';

/** The bar at the top of the landing page and the 404. */
export function SiteNav() {
  return (
    <nav aria-label="Main" className="flex flex-wrap items-center justify-between gap-4 pb-14">
      <Link className="wordmark mono" href="/" prefetch={false}>
        xray<span>.</span>
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        {/* Phones get the same switches beside the bench, where they are used. */}
        <span className="hidden md:contents">
          <Instruments />
        </span>
        {/* No prefetch: it would pull the whole docs shell into the landing page's load. */}
        <Link className="btn" href="/docs" prefetch={false}>
          Docs
        </Link>
        <a className="btn" href={REPO}>
          <HugeiconsIcon icon={GithubIcon} size={12} strokeWidth={2} aria-hidden="true" />
          GitHub
        </a>
      </div>
    </nav>
  );
}
