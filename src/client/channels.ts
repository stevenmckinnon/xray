/**
 * Tokens that hold the channels of a colour rather than a colour.
 *
 * shadcn/ui on Tailwind 3 writes `--background: 0 0% 100%` and uses it as
 * `hsl(var(--background))`, so that `hsl(var(--background) / 0.5)` is possible too. The
 * token's text does not say which colour it is: `240 10% 3.9%` is one colour as `hsl()` and
 * another as `rgb()`, and `0 0% 100%` could be a `background-position`. How the page uses it
 * does say, so that is what is read, and nothing is guessed for a token the page never uses
 * that way or uses in two.
 */

import type { Collected } from './cssom.js';

/** The start of a colour whose first channel is a `var()`. */
const WRAPPED = /(?<![-\w])(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*(?=var\()/gi;

/** Cheap, since it is asked of every declaration on the page and is nearly always a no. */
const MAYBE_WRAPPED = /\(\s*var\(/;

const CHANNEL = '(?:[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?(?:%|deg)?|none)';
/** Three channels, and perhaps an alpha. */
const CHANNELS = new RegExp(`^${CHANNEL}(?:(?:\\s+${CHANNEL}){2}|(?:\\s*,\\s*${CHANNEL}){2})(?:\\s*[/,]\\s*${CHANNEL})?$`, 'i');

/** Where the bracket opening at `text[open]` closes. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return text.length;
}

/** The names in `var(--a, var(--b))`, or none if there is anything besides. */
function chain(text: string): string[] {
  const [, name, fallback] = /^var\(\s*(--[^\s,)]+)\s*(?:,([^]*))?\)$/.exec(text) ?? [];
  if (!name || closing(text, 3) !== text.length - 1) return [];
  return [name, ...(fallback ? chain(fallback.trim()) : [])];
}

/** Each token that provides every channel of a colour in `text`, and the function it does so in. */
function* wrappedIn(text: string): Generator<[name: string, fn: string]> {
  for (const match of text.matchAll(WRAPPED)) {
    const open = match.index + match[1]!.length;
    const inside = text.slice(open + 1, closing(text, open)).trim();
    const end = closing(inside, 3) + 1;
    // Nothing else, or an alpha. `hsl(var(--hue) 50% 50%)` is one channel, which says nothing.
    let rest = inside.slice(end).trim();
    for (let last = ''; last !== rest; ) {
      last = rest;
      rest = rest.replace(/\([^()]*\)/g, '');
    }
    if (rest && !/^[/,][^/,]+$/.test(rest)) continue;
    const fn = match[1]!.toLowerCase().replace(/^(rgb|hsl)a$/, '$1');
    for (const name of chain(inside.slice(0, end))) yield [name, fn];
  }
}

/** The colour function each channel token is used in, by the token's name. */
export function channelTokens({ rules, declarationsByToken }: Pick<Collected, 'rules' | 'declarationsByToken'>): Map<string, string> {
  const uses = new Map<string, Set<string>>();
  const add = (name: string, fn: string): boolean => {
    const fns = uses.get(name);
    if (!fns) uses.set(name, new Set([fn]));
    else if (fns.has(fn)) return false;
    else fns.add(fn);
    return true;
  };

  const seen = new Set<CSSStyleDeclaration>();
  const texts = new Set<string>();
  const note = (text: string) => {
    if (MAYBE_WRAPPED.test(text)) texts.add(text);
  };
  for (const { style, declarations } of rules) {
    if (seen.has(style)) continue;
    seen.add(style);
    let hidden = false;
    for (const { prop, value } of declarations) {
      if (value) note(value);
      // How a longhand reads when it was set by a shorthand with a `var()` in it.
      else hidden ||= !prop.startsWith('--');
    }
    if (hidden) note(style.cssText);
  }
  for (const text of texts) for (const [name, fn] of wrappedIn(text)) add(name, fn);

  // A token that is only another by a second name holds the same channels.
  const pending = [...uses.keys()];
  for (const name of pending) {
    for (const { style } of declarationsByToken.get(name) ?? []) {
      for (const target of chain(style.getPropertyValue(name).trim())) {
        let changed = false;
        for (const fn of uses.get(name)!) if (add(target, fn)) changed = true;
        if (changed) pending.push(target);
      }
    }
  }

  const out = new Map<string, string>();
  for (const [name, [fn, another]] of uses) if (another === undefined) out.set(name, fn!);
  return out;
}

/** The colour that `text`, held by a token used in `fn`, stands for. Null if it is not channels. */
export const asColor = (fn: string, text: string): string | null => (CHANNELS.test(text) ? `${fn}(${text})` : null);
