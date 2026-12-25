/**
 * Colours as people read them.
 *
 * A browser converts a colour in single precision and prints all of it, so a token that a
 * bundler wrote as `lab()` comes back as `lab(96.52 -0.0000298023 0.0000119209)`. This is
 * for showing only. What is compared, and what a recording keeps to know a finding by, is
 * the browser's own text.
 */

/** Decimal places that lose nothing anyone could see, by how long the channels run. */
const PLACES: Record<string, number> = { rgb: 1, rgba: 1, hsl: 1, hsla: 1, hwb: 1, lab: 2, lch: 2, oklab: 4, oklch: 4, color: 4 };

/** One with nothing nested in it, which is how every computed colour is written. */
const COLOR = /(?<![-\w])(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([^()]*)\)/gi;

/** A number, and not the digits in `display-p3`. */
const NUMBER = /(?<![-\w.])[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

/** `text` with the channels of every colour in it rounded. */
export function roundColors(text: string): string {
  if (!text.includes('(')) return text;
  return text.replace(COLOR, (_, name: string, channels: string) => {
    const [colour, alpha] = channels.split('/');
    const places = PLACES[name.toLowerCase()]!;
    // An alpha runs from 0 to 1 whatever the space, and is the fourth number where commas are used.
    let at = 0;
    const round = (part: string, alphaOnly: boolean) =>
      part.replace(NUMBER, (number) => {
        const to = alphaOnly || (channels.includes(',') && ++at === 4) ? 3 : places;
        // Adding zero, because a small negative rounds to minus zero.
        return number.includes('.') || /e/i.test(number) ? String(+Number(number).toFixed(to) + 0) : number;
      });
    return `${name}(${round(colour!, false)}${alpha === undefined ? '' : `/${round(alpha, true)}`})`;
  });
}
