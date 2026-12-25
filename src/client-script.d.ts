/**
 * `@stevenmckinnon/xray/client` is a script and not a module. It exports nothing, and
 * importing it does nothing.
 *
 * Serve `dist/client.js`, load it with a `<script>` tag, and call `__xrayClient.start()`.
 * With Vite use the plugin, and with Next.js use `<Xray />`, which load it for you.
 */
import type { ClientConfig } from './shared/types.js';

declare global {
  /** There once the script has loaded. */
  var __xrayClient: {
    /** Set up the overlay and its hotkey, and put the console API on `window.__xray`. */
    start(config?: ClientConfig): unknown;
  };
}

export {};
