import type { MetadataRoute } from 'next';

import { ORIGIN } from '@/lib/site';
import { source } from '@/lib/source';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: ORIGIN }, ...source.getPages().map((page) => ({ url: `${ORIGIN}${page.url}` }))];
}
