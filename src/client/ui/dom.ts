/**
 * Element construction without `innerHTML`.
 *
 * Everything the panel prints comes from the host page: class names, authored CSS
 * values, file paths. Building nodes means none of it is ever parsed as markup,
 * and it keeps working on a page whose CSP demands Trusted Types.
 */

type Attrs = Record<string, string | boolean | null | undefined>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    el.setAttribute(name, value === true ? '' : value);
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

/**
 * A real button.
 *
 * `key` identifies the control across re-renders, so keyboard focus can be put
 * back where it was after the panel is rebuilt under it.
 */
export function button(
  attrs: Attrs & { key: string },
  onPress: (button: HTMLButtonElement) => void,
  ...children: Child[]
): HTMLButtonElement {
  const { key, ...rest } = attrs;
  const el = h('button', { type: 'button', 'data-key': key, ...rest }, ...children);
  el.addEventListener('click', () => onPress(el));
  return el;
}

/*
 * What `bare()` cannot reach on a form of the page's, being HTML's own rather than every
 * element's. A control called `focus` answers for `form.focus`.
 */
const html = <K extends keyof HTMLElement>(el: Element, name: K): HTMLElement[K] =>
  el instanceof HTMLElement ? Reflect.get(HTMLElement.prototype, name, el) : (el as HTMLElement)[name];

export const focus = (el: HTMLElement) => html(el, 'focus').call(el, { preventScroll: true });
export const blur = (el: HTMLElement) => html(el, 'blur').call(el);
export const isContentEditable = (el: HTMLElement) => html(el, 'isContentEditable');
export const popoverOf = (el: Element) => html(el, 'popover');
