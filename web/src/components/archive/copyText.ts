/**
 * Puts text on the clipboard. The modern API only exists on secure pages (https, localhost); TDZ
 * is often opened over plain http on a private network, so the old "select a hidden box and copy"
 * way is tried next. False when neither worked — the caller then shows the text to copy by hand.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // refused (no permission, not focused): try the other way
  }
  const focused = document.activeElement;
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  // inside an open dialog when there is one: a modal dialog makes everything outside it inert, selections included
  (document.querySelector('dialog[open]') ?? document.body).append(box);
  box.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  box.remove();
  if (focused instanceof HTMLElement && document.activeElement !== focused) focused.focus(); // (Safari puts it into the box)
  return copied;
}
