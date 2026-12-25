'use client';

import Script from 'next/script';

import { startClient } from '@/lib/xray-client';

/**
 * The real client bundle, copied out of the installed package at build time.
 *
 * The page is instrumented with the same engine the plugin injects: the demo cannot
 * drift from the tool because it is the tool.
 *
 * `lazyOnload` waits for the load event and then for an idle moment. The bundle is not
 * needed to read the page, so it should not compete with first paint or hydration. It
 * still arrives without being asked for, which is what turns the hero panel live.
 */
export function XrayClient() {
  return <Script src="/xray-client.js" strategy="lazyOnload" onLoad={startClient} />;
}
