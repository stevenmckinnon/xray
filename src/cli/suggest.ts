/** Edit distance, for telling a typo from a flag that never existed. */
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * The option someone probably meant, or null when nothing is close.
 *
 * `--flag=value` is not a syntax this CLI reads, so the part before the `=` is
 * compared and the answer shows the form that works.
 */
export function suggest(arg: string, options: string[]): string | null {
  const name = arg.split('=')[0]!.toLowerCase();
  const bare = name.replace(/^-+/, '');

  let best: string | null = null;
  let bestDistance = Infinity;
  for (const option of options) {
    const d = distance(name, option);
    if (d < bestDistance) {
      best = option;
      bestDistance = d;
    }
  }
  // Two edits, and fewer than half the letters: enough for a slip of the fingers,
  // not enough to turn `-x` into `-v`.
  if (bestDistance > 2 || bestDistance * 2 > bare.length) {
    best = bare.length >= 3 ? (options.find((o) => o.startsWith(`--${bare}`)) ?? null) : null;
  }
  if (!best) return null;
  return arg.includes('=') ? `${best} ${arg.slice(arg.indexOf('=') + 1)}`.trim() : best;
}
