/**
 * Showing the page in the colour scheme the operating system is not set to.
 *
 * A page cannot change `prefers-color-scheme`, but it can change what its own stylesheets
 * ask. With the system in light, `(prefers-color-scheme: light)` holds exactly when
 * `(prefers-color-scheme: dark)` would hold in dark, so exchanging the two words in every
 * condition makes the browser compute the other scheme, whatever else the condition says:
 * `and (min-width: 600px)` is still asked, and so is every `not` and `or` around it.
 *
 * `light-dark()` and the system colours follow the `color-scheme` property instead, so
 * where that allows both schemes it is narrowed to the one wanted.
 *
 * Every write is checked by reading it back, and undone only while it is still ours. No
 * sheet is added, removed or reparsed, and no `media` attribute changes: these are the
 * parsed conditions, not the markup they came from.
 */

export type Scheme = 'light' | 'dark';

const FEATURE = /(\(\s*prefers-color-scheme\s*:\s*)(light|dark)(\s*\))/gi;

export const opposite = (scheme: Scheme): Scheme => (scheme === 'dark' ? 'light' : 'dark');

/** A media query that holds in one scheme exactly when `media` holds in the other. */
export function swapScheme(media: string): string {
  return media.replace(FEATURE, (_, before: string, scheme: string, after: string) =>
    `${before}${opposite(scheme.toLowerCase() as Scheme)}${after}`,
  );
}

/** Whether a `color-scheme` value leaves the choice to the system. */
export function allowsBoth(colorScheme: string): boolean {
  const words = colorScheme.toLowerCase().split(/\s+/);
  return words.includes('light') && words.includes('dark');
}

/** The same question of `<html>` as it stands, where `normal` defers to the page's `<meta>`. */
function rootAllowsBoth(): boolean {
  const { colorScheme } = getComputedStyle(document.documentElement);
  if (colorScheme !== 'normal') return allowsBoth(colorScheme);
  return allowsBoth(document.querySelector<HTMLMetaElement>('meta[name="color-scheme" i]')?.content ?? '');
}

/** Everything in some set of stylesheets that has to change for the scheme to. */
export interface SchemeSites {
  /** Conditions that mention the scheme, on rules, imports and whole sheets. */
  media: MediaList[];
  /** Declaration blocks whose `color-scheme` allows both. */
  styles: CSSStyleDeclaration[];
}

interface Edit {
  /** False when the browser did not take the change. */
  apply(): boolean;
  undo(): void;
}

function editMedia(list: MediaList): Edit {
  let before = '';
  let written: string | null = null;
  return {
    apply() {
      before = list.mediaText;
      const wanted = swapScheme(before);
      if (wanted === before) return true;
      written = wanted;
      list.mediaText = wanted;
      written = list.mediaText;
      return written === wanted;
    },
    undo() {
      // Anything else there now was put there by the page, and is not ours to replace.
      if (written !== null && list.mediaText === written) list.mediaText = before;
      written = null;
    },
  };
}

function editStyle(style: CSSStyleDeclaration, to: Scheme): Edit {
  let before = '';
  let priority = '';
  let written: string | null = null;
  return {
    apply() {
      before = style.getPropertyValue('color-scheme');
      priority = style.getPropertyPriority('color-scheme');
      if (!allowsBoth(before)) return true;
      written = to;
      style.setProperty('color-scheme', to, priority);
      written = style.getPropertyValue('color-scheme');
      return written === to;
    },
    undo() {
      if (written !== null && style.getPropertyValue('color-scheme') === written) {
        style.setProperty('color-scheme', before, priority);
      }
      written = null;
    },
  };
}

/**
 * For a `color-scheme` that no rule we can edit is responsible for: one from a `<meta>`, a
 * `style` attribute, a `var()`, or a sheet from another origin.
 */
function editRoot(to: Scheme): Edit {
  const root = document.documentElement;
  let attribute: string | null = null;
  let previous: [string, string] = ['', ''];
  let written: string | null = null;
  return {
    apply() {
      if (!rootAllowsBoth()) return true;
      attribute = root.getAttribute('style');
      previous = [root.style.getPropertyValue('color-scheme'), root.style.getPropertyPriority('color-scheme')];
      root.style.setProperty('color-scheme', to, 'important');
      written = root.getAttribute('style');
      return !rootAllowsBoth();
    },
    undo() {
      if (written === null) return;
      if (root.getAttribute('style') === written) {
        if (attribute === null) root.removeAttribute('style');
        else root.setAttribute('style', attribute);
      } else if (root.style.getPropertyValue('color-scheme') === to) {
        // The page has set something else inline since. Take back only what was added.
        if (previous[0]) root.style.setProperty('color-scheme', ...previous);
        else root.style.removeProperty('color-scheme');
      }
      written = null;
    },
  };
}

/** What an edit is of, so that nothing is edited twice: a sheet can be adopted by many roots. */
type Edits = Map<object, Edit>;

function addEdits(edits: Edits, to: Scheme, sites: Iterable<SchemeSites>): Edit[] {
  const added: Edit[] = [];
  const add = (key: object, edit: Edit) => {
    edits.set(key, edit);
    added.push(edit);
  };
  for (const { media, styles } of sites) {
    for (const list of media) if (!edits.has(list)) add(list, editMedia(list));
    for (const style of styles) if (!edits.has(style)) add(style, editStyle(style, to));
  }
  return added;
}

function applyAll(edits: Iterable<Edit>): boolean {
  let taken = true;
  for (const edit of edits) if (!edit.apply()) taken = false;
  return taken;
}

function undoAll(edits: Edits): void {
  for (const edit of [...edits.values()].reverse()) {
    try {
      edit.undo();
    } catch {
      /* One that cannot be undone must not leave the rest in place. */
    }
  }
}

/** A flip somebody asked for, which stays until they flip back. Never to the system's own scheme. */
let held: { to: Scheme; edits: Edits } | null = null;

let query: MediaQueryList | null = null;
const systemQuery = () => (query ??= matchMedia('(prefers-color-scheme: dark)'));
const systemScheme = (): Scheme => (systemQuery().matches ? 'dark' : 'light');

/** The scheme the page is showing. */
export function currentScheme(): Scheme {
  return held?.to ?? systemScheme();
}

/** Whether `style` allows both schemes when nobody is holding it to one. */
export const isHeld = (style: CSSStyleDeclaration): boolean => held?.edits.has(style) ?? false;

/** Whether the scheme `<html>` is in is the system's to decide, or would be but for a flip. */
export function rootFollowsSystem(): boolean {
  if (rootAllowsBoth()) return true;
  const { style } = document.documentElement;
  return held !== null && style.getPropertyValue('color-scheme') === held.to && style.getPropertyPriority('color-scheme') === 'important';
}

export const schemeIsHeld = (): boolean => held !== null;

/**
 * Put the page back to the system's scheme.
 *
 * Also what happens when the system setting changes under a flip. The conditions are
 * exchanged relative to the setting, so left alone they would now show the other one.
 */
export function releaseScheme(): void {
  if (!held) return;
  systemQuery().removeEventListener('change', releaseScheme);
  const { edits } = held;
  held = null;
  undoAll(edits);
}

/** Show the page in `to` until told otherwise. False, with nothing changed, if it cannot be. */
export function holdScheme(to: Scheme, sites: Iterable<SchemeSites>): boolean {
  releaseScheme();
  if (to === systemScheme()) return true;
  const edits: Edits = new Map();
  addEdits(edits, to, sites);
  edits.set(document.documentElement, editRoot(to));
  let taken = false;
  try {
    taken = applyAll(edits.values());
  } finally {
    if (!taken) undoAll(edits);
  }
  if (!taken) return false;
  held = { to, edits };
  systemQuery().addEventListener('change', releaseScheme);
  return true;
}

/** Bring stylesheets that arrived during a flip into it. True when there were any. */
export function extendHold(sites: SchemeSites): boolean {
  if (!held) return false;
  const added = addEdits(held.edits, held.to, [sites]);
  applyAll(added);
  return added.length > 0;
}

/**
 * Run `read` with the page in the scheme it is not showing, then put everything back.
 *
 * Synchronous, so no frame is painted in between, and undone in a `finally`, so a throw
 * cannot leave it half done. Null, without reading, if the browser refused any of it.
 */
export function inOtherScheme<T>(sites: Iterable<SchemeSites>, pinRoot: boolean, read: () => T): T | null {
  if (held) {
    // A flip is always away from the system's scheme, so the other one is the page as it was.
    const { edits } = held;
    try {
      undoAll(edits);
      return read();
    } finally {
      applyAll(edits.values());
    }
  }
  const to = opposite(systemScheme());
  const edits: Edits = new Map();
  addEdits(edits, to, sites);
  if (pinRoot) edits.set(document.documentElement, editRoot(to));
  try {
    return applyAll(edits.values()) ? read() : null;
  } finally {
    undoAll(edits);
  }
}
