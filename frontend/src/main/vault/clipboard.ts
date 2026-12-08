/**
 * Copying a secret: it does not stay in the clipboard. After
 * CLIPBOARD_SECONDS, and when the vault locks, the clipboard is emptied.
 *
 * Emptied without looking what is in it: reading the clipboard needs a
 * permission of its own (and asks for it), so something else copied in the
 * meantime goes too. Where the browser does not let the page write (tab in
 * the background), the secret stays until the next copy - the page says how
 * long it is kept.
 */

export const CLIPBOARD_SECONDS = 30;

let timer: ReturnType<typeof setTimeout> | null = null;
let holding = false;

/** Empty the clipboard now, if a secret was copied and not yet removed. */
export const clearCopied = async (): Promise<void> => {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  if (!holding) {
    return;
  }
  holding = false;
  try {
    await navigator.clipboard.writeText('');
  } catch {
    // Not allowed right now (no focus): nothing more this page can do.
  }
};

/** Copy `text` and remove it again later - false if the browser refused. */
export const copySecret = async (
  text: string,
  clearAfterMs: number = CLIPBOARD_SECONDS * 1000,
): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return false;
  }
  if (timer !== null) {
    clearTimeout(timer);
  }
  holding = true;
  timer = setTimeout(() => {
    timer = null;
    void clearCopied();
  }, clearAfterMs);
  return true;
};
