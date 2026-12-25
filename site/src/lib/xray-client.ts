'use client';

/**
 * Loading the real xray client, and knowing when its overlay is up.
 *
 * The page never keeps its own idea of whether xray is running. The overlay can be opened
 * by the button, the shortcut or the console, and closed by its own Exit, Esc or the button
 * again, so the one honest source is whether the overlay is in the document.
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
  readonly active: boolean;
  start(): void;
  stop(): void;
}

let loading: Promise<XrayApi> | null = null;

/** Fetch and boot the client once, however many times it is asked for. */
export function loadClient(): Promise<XrayApi> {
  if (window.__xray) return Promise.resolve(window.__xray);
  loading ??= new Promise<XrayApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/xray-client.js';
    script.onload = () => {
      window.__xrayClient?.start({ hotkeys: ['mod+shift+x', 'shift shift'] });
      if (window.__xray) resolve(window.__xray);
      else reject(new Error('The xray client loaded but did not start.'));
    };
    script.onerror = () => {
      // Forgotten, so the next press of the button tries again.
      loading = null;
      script.remove();
      reject(new Error('The xray client could not be fetched.'));
    };
    document.head.append(script);
  });
  return loading;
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

/** Both the published 0.4 client and 0.5 mark their host this way, as a child of the body. */
const overlayIsUp = () => document.querySelector('body > [data-xray="overlay"]') !== null;

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { childList: true });
  return () => observer.disconnect();
}

/** True while xray's overlay is on the page, whoever opened it. */
export function useInspecting(): boolean {
  return useSyncExternalStore(subscribe, overlayIsUp, () => false);
}

/**
 * Pin the overlay to an element, the way a person would: point at it, then click.
 *
 * Real events rather than a private method, so it works with any version of the client. 0.4
 * pins whatever the pointer last moved over, and 0.5 pins what was clicked.
 */
export function pin(el: Element): void {
  const { left, top, width, height } = el.getBoundingClientRect();
  const at = { bubbles: true, composed: true, cancelable: true, clientX: left + width / 2, clientY: top + height / 2 };
  el.dispatchEvent(new MouseEvent('mousemove', at));
  el.dispatchEvent(new MouseEvent('click', at));
}
