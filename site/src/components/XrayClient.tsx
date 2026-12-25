'use client';

import { useEffect } from 'react';

import { loadClient, whenIdle } from '@/lib/xray-client';

/**
 * Fetches the real client bundle once the page has loaded and the browser is idle.
 *
 * It is the same engine the plugin injects, copied out of the installed package at build
 * time. Nothing needs it to read the page, so it does not compete with first paint, but it
 * arrives without being asked for so that the shortcut works. Pressing "Inspect this page"
 * sooner than that fetches it there and then.
 */
export function XrayClient() {
  useEffect(() => {
    let cancel = () => {};
    const load = () => {
      cancel = whenIdle(() => {
        // The button reports a failure if anyone presses it. Until then there is nothing to say.
        loadClient().catch(() => {});
      });
    };
    if (document.readyState === 'complete') load();
    else window.addEventListener('load', load, { once: true });
    return () => {
      window.removeEventListener('load', load);
      cancel();
    };
  }, []);
  return null;
}
