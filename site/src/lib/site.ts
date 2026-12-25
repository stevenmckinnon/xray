import type { Metadata } from 'next';

/** Where the site is served from. Canonical URLs, the sitemap and share images hang off it. */
export const ORIGIN = 'https://xray-styles.vercel.app';

export const REPO = 'https://github.com/stevenmckinnon/xray';

export const NPM = 'https://www.npmjs.com/package/@stevenmckinnon/xray';

const SHARE_IMAGE = {
  // Drawn by scripts/og-image.html. See the README.
  url: '/og.png',
  width: 1200,
  height: 630,
  alt: '8px is correct at exactly one density. xray: see your design tokens in the running app.',
};

/**
 * Everything a page needs to be shared and indexed under its own URL.
 *
 * One function because Next replaces a parent's `openGraph` rather than merging into it: a
 * page that set only its own title would silently lose the image.
 */
export function shareable({
  title,
  description,
  path,
  type = 'website',
}: {
  title: string;
  description?: string;
  path: string;
  type?: 'website' | 'article';
}): Metadata {
  return {
    description,
    alternates: { canonical: path },
    openGraph: { title, description, type, url: path, siteName: 'xray', locale: 'en_GB', images: [SHARE_IMAGE] },
    twitter: { card: 'summary_large_image', title, description, images: [SHARE_IMAGE] },
  };
}
