import { toast } from 'sonner';

/**
 * Copies a value and clears the clipboard after a while, as well as a browser
 * allows: a page can only write to the clipboard while it has focus, so when the
 * person has switched away, the clear waits until they come back. Keys can't read
 * the clipboard without a permission prompt, so it only clears when nothing else
 * was copied from Keys since.
 */

let pending: { timer: ReturnType<typeof setTimeout>; token: number } | undefined;
let nextToken = 0;
let clearOnFocus = false;

const MS_PER_SECOND = 1000;

async function clear() {
  if (!document.hasFocus()) {
    clearOnFocus = true;
    return;
  }
  clearOnFocus = false;
  try {
    await navigator.clipboard.writeText('');
  } catch {
    clearOnFocus = true;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    if (clearOnFocus) void clear();
  });
}

export async function copySecret(value: string, label: string, clearAfterSeconds: number) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    toast.error('Couldn’t copy. Your browser blocked the clipboard.');
    return;
  }
  if (pending) clearTimeout(pending.timer);
  const token = ++nextToken;
  pending = {
    token,
    timer: setTimeout(() => {
      if (pending?.token === token) void clear();
    }, clearAfterSeconds * MS_PER_SECOND),
  };
  toast.success(`${label} copied`, { description: `Clears in ${clearAfterSeconds} s.` });
}

/** Copies something that isn't secret (an env var name, a URL), with no clearing. */
export async function copyPlain(value: string, label: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${label} copied`);
  } catch {
    toast.error('Couldn’t copy. Your browser blocked the clipboard.');
  }
}
