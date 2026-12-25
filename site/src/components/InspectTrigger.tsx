'use client';

import { useXrayReady } from '@/lib/xray-client';
import { Shortcut } from './Kbd';

/**
 * The way into the live demo.
 *
 * A keyboard shortcut alone is a poor front door: it excludes anyone who does not
 * reach for the keyboard, and it says nothing to a reader who does not parse ⌘. So
 * the label is a real button and the keycaps are demoted to what they are, a hint
 * that a shortcut also exists.
 *
 * That the label is clickable used to be conveyed only by `.hint-action`'s own
 * hover styling, an underline that stays transparent until the pointer arrives.
 * Which means a reader who never hovers it, which is most readers scanning a page
 * once, had no way to learn it was a button rather than a caption describing the
 * keycaps next to it. The copy now says "click" and "or" outright, so the two ways
 * in do not depend on someone finding the affordance first.
 *
 * Two things are deliberately gated:
 *
 * The button only appears once the client bundle has actually loaded, so we never
 * offer a control that does nothing.
 *
 * On a device without hover the overlay cannot work at all, because inspection
 * follows the pointer. Rather than hand a phone a button that appears to do
 * nothing, say so.
 */
export function InspectTrigger() {
  const ready = useXrayReady();

  return (
    <>
      {ready ? (
        <button type="button" className="hint-action" onClick={() => window.__xray?.start()}>
          <span className="hint-action-label">Click to inspect this page</span>
          <span>or press</span>
          <Shortcut />
        </button>
      ) : (
        <p className="hint needs-hover">
          Press <Shortcut /> to inspect this page with xray.
        </p>
      )}

      <p className="hint hint-no-hover">
        Inspection follows the pointer, so the live demo wants a mouse. The rest of the page reads fine here.
      </p>
    </>
  );
}
