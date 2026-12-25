'use client';

/**
 * Whether the real xray client is on the page yet.
 *
 * The bundle is loaded when the browser is idle (see `XrayClient`), so anything that
 * depends on it has to wait. One event replaces the polling loops that used to do that,
 * which gave up after two or three seconds: on a slow phone that was before the bundle
 * arrived, and the panel then stayed on its captured report for good.
 */
import { useSyncExternalStore } from 'react';

declare global {
  interface Window {
    /** What the bundle defines when it is evaluated. */
    __xrayClient?: { start(options: { hotkeys: string[] }): void };
    /** What `start()` defines: the console API. */
    __xray?: XrayApi;
  }
}

/** Only what this site calls. */
export interface XrayApi {
  start(): void;
  /** Drop every cached rule and token value. */
  refresh(): void;
  inspect(el: Element): {
    tag: string;
    source: string | null;
    findings: {
      prop: string;
      computed: string;
      kind: string;
      message: string;
      tokens: string[];
      variants: { values: { label: string; value: string; active: boolean; wrong: boolean }[] } | null;
    }[];
  };
  diagnose(): { axes: { name: string; variants: string[] }[] };
}

/** Run when the main thread is free. Safari has no `requestIdleCallback`. Returns a cancel. */
export function whenIdle(callback: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(callback, { timeout: 1000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(callback, 1);
  return () => clearTimeout(id);
}

const READY = 'xray-site:ready';

export function startClient(): void {
  window.__xrayClient?.start({ hotkeys: ['mod+shift+x', 'shift shift'] });
  window.dispatchEvent(new Event(READY));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(READY, onChange);
  return () => window.removeEventListener(READY, onChange);
}

export function useXrayReady(): boolean {
  return useSyncExternalStore(subscribe, () => Boolean(window.__xray), () => false);
}
