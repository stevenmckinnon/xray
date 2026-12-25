/**
 * Turning what Playwright throws into something a person can act on.
 *
 * Kept pure so each case can be tested with a fabricated message. The original
 * error always travels as `cause`, and `--debug` prints it.
 */

/** A failure already explained in our own words, safe to print as it stands. */
export class CliError extends Error {}

export interface FailureContext {
  url: string;
  wait: string | null;
  timeout: number;
}

export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

const INSTALL_BROWSER = 'pnpm exec playwright install chromium';

export function describeFailure(raw: string, context: FailureContext): string {
  // Everything from the call log on describes Playwright's internals.
  const message = stripAnsi(raw).split(/\n\s*Call log:/)[0]!.trim();
  const { url, wait, timeout } = context;

  if (/Executable doesn't exist/i.test(message)) {
    return `Playwright is installed but its Chromium is not.\nRun: ${INSTALL_BROWSER}`;
  }
  if (/missing dependencies|error while loading shared libraries/i.test(message)) {
    return `Chromium is installed but this system lacks libraries it needs.\nRun: pnpm exec playwright install --with-deps chromium`;
  }

  const net = /net::(ERR_[A-Z0-9_]+)/.exec(message)?.[1];
  if (net === 'ERR_NAME_NOT_RESOLVED') {
    return `Could not find the host ${hostOf(url)}. Check the url for a typo.`;
  }
  if (net === 'ERR_CONNECTION_TIMED_OUT' || net === 'ERR_TIMED_OUT') {
    return `Could not reach ${url}: the connection timed out. Check the host and any firewall or VPN.`;
  }
  if (net && /^ERR_(SSL|CERT)_/.test(net)) {
    return `Could not open a secure connection to ${url} (${net}). If the server speaks plain http, use http:// instead.`;
  }
  if (net && /^ERR_(CONNECTION|ADDRESS|EMPTY_RESPONSE|INTERNET)/.test(net)) {
    return `Could not reach ${url}. Is the dev server running?`;
  }
  if (net) return `Could not load ${url} (${net}). Check that it opens in a browser.`;

  if (/Timeout \d+(\.\d+)?ms exceeded/i.test(message)) {
    if (/waitForSelector/.test(message) && wait) {
      return `Nothing matching "${wait}" became visible within ${timeout}ms. Check the --wait selector, or raise --timeout.`;
    }
    if (/goto/.test(message)) {
      return `${url} did not finish loading within ${timeout}ms. Raise --timeout to wait longer.`;
    }
  }
  if (/waitForSelector/.test(message) && wait && /valid|parsing|Unexpected|Unknown engine/i.test(message)) {
    return `"${wait}" is not a selector the browser understands. Check --wait.`;
  }
  if (/Content Security Policy/i.test(message)) {
    return `The page's Content Security Policy blocked xray's script.\nAllow inline scripts in the build you test, or point at a dev server running the xray plugin.`;
  }
  if (/Execution context was destroyed/i.test(message)) {
    return `The page navigated away while it was being swept. Pass the final url, or --wait with a selector from the final page.`;
  }

  const first = message.split('\n')[0]!.replace(/^[a-zA-Z]+\.[a-zA-Z]+: /, '');
  return `${first || 'The run failed with no message.'}\nRun again with --debug for the full error.`;
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname : url;
}
