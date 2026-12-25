'use client';

import { useEffect, useRef, useState } from 'react';

import { loadClient, pin, useInspecting } from '@/lib/xray-client';
import { EXPERIMENT_ID } from './Experiment';
import { Shortcut } from './Kbd';

/** Resolves when a smooth scroll has landed, or soon after where `scrollend` is not supported. */
function settled(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('scrollend', done);
      resolve();
    };
    const timer = setTimeout(done, 900);
    window.addEventListener('scrollend', done);
  });
}

/** Bring the two buttons on screen. On a phone they go to the top, clear of the bottom sheet. */
async function reveal(section: Element): Promise<void> {
  const { top, bottom } = section.getBoundingClientRect();
  const narrow = window.innerWidth < 640;
  if (!narrow && top >= 0 && bottom <= window.innerHeight) return;
  if (narrow && Math.abs(top) < 24) return;
  section.scrollIntoView({ block: 'start' });
  await settled();
}

/**
 * The page's one primary action: start the real overlay, on the button that has something to say.
 *
 * Opening it on nothing would leave the visitor to find the interesting element, and the panel
 * for whatever they crossed on the way would be sitting on top of it. So it opens pinned to
 * Forked, and from there every click and key is the overlay's own.
 */
export function InspectButton() {
  const inspecting = useInspecting();
  const button = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');

  const start = async () => {
    setState('loading');
    try {
      const xray = await loadClient();
      setState('idle');
      xray.start();
      const section = document.getElementById(EXPERIMENT_ID);
      const forked = document.querySelector('.btn-forked');
      if (!section || !forked) return;
      await reveal(section);
      // A frame for the page to notice that the overlay is up, so the cue follows the pin.
      await new Promise(requestAnimationFrame);
      if (xray.active) pin(forked);
    } catch {
      setState('failed');
    }
  };

  // The overlay takes every click on the page while it is up, this one included. A listener that
  // was on the window before the overlay started still gets there first, so this one is always
  // on, and the button that opened the overlay can also close it. Where the panel can cover this
  // button and has no Exit, `ExitControl` is the way out.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!window.__xray?.active || !button.current?.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.__xray.stop();
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, []);

  return (
    <div className="action">
      <button
        ref={button}
        type="button"
        className="btn btn-primary btn-large"
        aria-disabled={state === 'loading' || undefined}
        onClick={state === 'loading' ? undefined : start}
      >
        {inspecting ? 'Stop inspecting' : 'Inspect this page'}
      </button>
      <span className="action-key">
        or press <Shortcut />
      </span>
      <p className="action-status" role="status">
        {state === 'failed' && 'xray did not load. Check your connection and press the button again.'}
      </p>
    </div>
  );
}
