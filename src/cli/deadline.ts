/**
 * Limits on the stages that come after the page has loaded.
 *
 * Playwright limits navigation and `--wait` itself, but not `evaluate`, and a page whose
 * main thread never lets go would keep that waiting for ever.
 */

import { CliError } from './errors.js';

/**
 * How long to wait for a client of the page's own.
 *
 * `<Xray />` imports it from an effect, so it is never there at the load event. On
 * `playground-next` it arrives about 75ms later with Turbopack and 150ms with webpack,
 * and up to a second later with the CPU slowed six times.
 *
 * Both integrations stamp `data-xray-src` on the page's elements, in development only. A
 * page that carries it is going to load a client, so it is worth waiting for. Any other
 * page probably has none, and pays the short wait every time.
 */
export const CLIENT_WAIT = { stamped: 5000, unstamped: 1000 };

/** Long enough that only a page that is stuck, or very large, ever meets it. */
const SWEEP_LIMIT = 120_000;

/** The most `setTimeout` can hold. Anything above it fires at once. */
const LONGEST = 2 ** 31 - 1;

/** In milliseconds, from `--timeout`. */
export function stageLimits(timeout: number): { client: number; sweep: number } {
  return {
    // The wait is ours, so the page still gets the whole of --timeout to answer in.
    client: CLIENT_WAIT.stamped + timeout,
    sweep: Math.max(SWEEP_LIMIT, timeout),
  };
}

/** `work`, or a failure that says `message` once `ms` have gone by. It does not stop the work. */
export async function within<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_done, fail) => {
    timer = setTimeout(() => fail(new CliError(message)), Math.min(ms, LONGEST));
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
