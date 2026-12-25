/**
 * Whether to colour one output stream.
 *
 * `NO_COLOR` wins over everything (https://no-color.org), then `FORCE_COLOR`,
 * where `0` means off, then whether anyone is looking at a terminal.
 */
export function wantsColor(env: Record<string, string | undefined>, isTTY: boolean): boolean {
  if (env['NO_COLOR']) return false;
  if (env['FORCE_COLOR']) return env['FORCE_COLOR'] !== '0';
  return isTTY && env['TERM'] !== 'dumb';
}
