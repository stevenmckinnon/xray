/**
 * Put text on the clipboard, and say truthfully whether it got there.
 *
 * `navigator.clipboard` only exists in a secure context, and a dev server opened
 * from a phone over the LAN is not one. That is a normal way to use xray, so the
 * old selection-based copy is a real path here rather than a legacy courtesy.
 */
export async function copyText(text: string, root: ShadowRoot): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* permission refused, or the document is not focused: try the other way */
  }

  const focused = root.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;font-size:16px';
  root.appendChild(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}
