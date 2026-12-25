'use client';

import { createPortal } from 'react-dom';

import { useStranded } from '@/lib/xray-client';

/**
 * A way out of an overlay that does not bring its own.
 *
 * xray 0.4 can be left with a key or with the button that opened it. A phone has no keys, and
 * the 420px panel covers the button. 0.5 has an Exit control, so this renders nothing there.
 *
 * `data-xray` is how the client marks its own controls. It lets a tap on them through where it
 * stops every other click on the page, and it does not inspect them. The portal opens after the
 * overlay does, which puts this later in the body, and so above the panel at the same z-index.
 *
 * It is in the root layout, not beside the button, because a swipe back leaves the landing page
 * with the overlay still up.
 */
export function ExitControl() {
  const stranded = useStranded();
  if (!stranded) return null;
  return createPortal(
    <button type="button" className="btn btn-primary exit-control" data-xray="exit" onClick={() => window.__xray?.stop()}>
      Stop inspecting
    </button>,
    document.body,
  );
}
