import { domToBlob } from 'modern-screenshot';
import { currentLanguage, type LanguageCode } from '../ui/LanguageSwitch';

/*
 * Staff's "Report a bug" (floating button): what they see - the window, an
 * open dialog included - rendered in the browser (modern-screenshot, no
 * browser dialog) and sent to the screen review (backend
 * helper/screen_review.py save_bug_report). It lands in the day's run
 * bugs-<YYYY-MM-DD>/ - the review page then opens it for comments.
 *
 * At CSS pixels (scale 1), with the elements in the same window pixels (as
 * the e2e capture's dialogs, frontend/e2e/screenshots/capture.mjs) - the
 * comments' "Marks: ..." in PROMPT.md come from them.
 *
 * Only the window: a long page (a list of 1500 locations) took 40 s to
 * render whole. What lies outside it is left out (outsideWindow).
 */

/** As the backend's MAX_BUG_WIDTH / MAX_BUG_HEIGHT. */
export const MAX_WIDTH = 4000;
export const MAX_HEIGHT = 12000;
/** As capture.mjs ELEMENT_LIMIT and ELEMENTS_SELECTOR. */
const ELEMENT_LIMIT = 3000;
const ELEMENTS_SELECTOR =
  '[data-testid], button, a[href], input, select, textarea, [role="button"]';
/** In place of an image the browser may not read. */
const EMPTY_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export type ScreenDevice = 'pc' | 'mobile' | 'tablet' | 'tabletwide';

/** A screenshot's element: test id, test key, tag, text, [x, y, w, h]. */
export type PageElement = {
  t?: string;
  k?: string;
  g: string;
  s?: string;
  r: [number, number, number, number];
};

export type BugReportMeta = {
  url: string;
  device: ScreenDevice;
  language: LanguageCode;
  viewport: [number, number];
  view_as_user: boolean;
  /** The open dialog's name (dialogName) - null without one. */
  modal: string | null;
  elements: PageElement[];
};

/**
 * The device the review files a screenshot under: a phone up to 640 px
 * (the mobile layout), a touch screen up to 1366 px a tablet (upright or on
 * its side), else pc.
 */
export const deviceOf = (
  width: number,
  height: number,
  coarsePointer: boolean,
): ScreenDevice => {
  if (width <= 640) {
    return 'mobile';
  }
  if (coarsePointer && width <= 1366) {
    return height >= width ? 'tablet' : 'tabletwide';
  }
  return 'pc';
};

/** Marks what stays out of the screenshot and its elements (the floating button itself). */
export const SKIP_ATTRIBUTE = 'data-screenshot-skip';

const skipped = (node: Node) =>
  node instanceof Element && node.closest(`[${SKIP_ATTRIBUTE}]`) !== null;

/** A box entirely outside the window. */
const offWindow = (box: DOMRect) =>
  box.bottom <= 0 ||
  box.right <= 0 ||
  box.top >= window.innerHeight ||
  box.left >= window.innerWidth;

/**
 * An element with a size that lies entirely outside the window: its
 * content is not in the screenshot. It is rendered itself (an empty box of
 * its size - nothing beside it moves), its children are not. Not a box
 * without a size (Leaflet's panes): what it holds may be anywhere.
 */
export const outsideWindow = (element: Element) => {
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && offWindow(box);
};

/** Overlays that show wherever their parent is (the logout dialog sits in the top bar). */
const OVERLAYS =
  '.modal, .modal-backdrop, [role="dialog"], .progeo-dialog-backdrop';

/** The overlays and their ancestors - never left out, also below a parent outside the window. */
export const overlayChains = (): Set<Element> => {
  const chains = new Set<Element>();
  for (const overlay of document.querySelectorAll(OVERLAYS)) {
    for (
      let element: Element | null = overlay;
      element && !chains.has(element);
      element = element.parentElement
    ) {
      chains.add(element);
    }
  }
  return chains;
};

/**
 * The filter of what the screenshot renders: not `<noscript>`, not the
 * skipped, not the content of what is outside the window - unless it is
 * an overlay (`keep`: overlayChains) or fixed to the window.
 */
export const renderFilter =
  (keep: Set<Element> = overlayChains()) =>
  (node: Node) => {
    if (node.nodeName === 'NOSCRIPT' || skipped(node)) {
      return false;
    }
    const parent = node.parentElement;
    if (
      !parent ||
      parent === document.body ||
      parent === document.documentElement ||
      !outsideWindow(parent)
    ) {
      return true;
    }
    return (
      node instanceof Element &&
      (keep.has(node) || getComputedStyle(node).position === 'fixed')
    );
  };

/** An open dialog: Bootstrap's modal or our own (kit/ConfirmDialog) - the topmost. */
export const openDialog = (): HTMLElement | null => {
  const dialogs = [
    ...document.querySelectorAll<HTMLElement>(
      '.modal.show, [role="dialog"][aria-modal="true"]',
    ),
  ].filter((dialog) => !skipped(dialog) && dialog.getClientRects().length > 0);
  return dialogs[dialogs.length - 1] ?? null;
};

/** A dialog's name for the file: its test id (or its content's), kebab-case - null without one. */
export const dialogName = (dialog: HTMLElement): string | null => {
  const testId =
    dialog.getAttribute('data-testid') ??
    dialog
      .querySelector('.modal-content[data-testid], .modal-dialog [data-testid]')
      ?.getAttribute('data-testid') ??
    null;
  const name = (testId ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return name || null;
};

/**
 * The elements in the window with a test id plus unnamed buttons, links
 * and inputs - in window pixels. `root`: an open dialog - only its elements
 * (a comment on a dialog's screenshot means the dialog).
 */
export const pageElements = (root: ParentNode = document): PageElement[] => {
  const rows: PageElement[] = [];
  for (const node of root.querySelectorAll<HTMLElement>(ELEMENTS_SELECTOR)) {
    if (skipped(node)) {
      continue;
    }
    const box = node.getBoundingClientRect();
    if (box.width < 1 || box.height < 1 || offWindow(box)) {
      continue;
    }
    const style = getComputedStyle(node);
    if (style.visibility === 'hidden' || style.display === 'none') {
      continue;
    }
    const testId = node.getAttribute('data-testid');
    const text = (
      node.getAttribute('aria-label') ||
      node.innerText ||
      (node as HTMLInputElement).value ||
      node.getAttribute('title') ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    if (!testId && !text) {
      continue;
    }
    rows.push({
      t: testId || undefined,
      k: node.getAttribute('data-test-key') || undefined,
      g: node.tagName.toLowerCase(),
      s: text || undefined,
      r: [
        Math.round(box.x),
        Math.round(box.y),
        Math.round(box.width),
        Math.round(box.height),
      ],
    });
    if (rows.length >= ELEMENT_LIMIT) {
      break;
    }
  }
  return rows;
};

/** Where and how the report was made - the screenshot's manifest entry. */
export const reportMeta = (
  language: string | undefined,
  viewAsUser: boolean,
): BugReportMeta => {
  const { pathname, search, hash } = window.location;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const dialog = openDialog();
  return {
    url: `${pathname}${search}${hash}`,
    device: deviceOf(window.innerWidth, window.innerHeight, coarse),
    language: currentLanguage(language),
    viewport: [window.innerWidth, window.innerHeight],
    view_as_user: viewAsUser,
    modal: dialog ? (dialogName(dialog) ?? 'dialog') : null,
    elements: dialog ? pageElements(dialog) : pageElements(),
  };
};

/** The page's background - white where it has none (transparent). */
const pageBackground = () => {
  const color = getComputedStyle(document.body).backgroundColor;
  return !color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)'
    ? '#fff'
    : color;
};

/**
 * The window as PNG, at CSS pixels - rendered from `<html>` (from `<body>`
 * it moves by the body's default margin). The library renders the page
 * from its top: a scrolled page moves up by its scroll - by a margin, not a
 * transform (that would move what is fixed - dialogs - along).
 */
export const capturePage = async (): Promise<Blob> => {
  const blob = await domToBlob(document.documentElement, {
    width: Math.min(window.innerWidth, MAX_WIDTH),
    height: Math.min(window.innerHeight, MAX_HEIGHT),
    style: {
      marginTop: `${-window.scrollY}px`,
      marginLeft: `${-window.scrollX}px`,
    },
    filter: renderFilter(),
    scale: 1,
    type: 'image/png',
    backgroundColor: pageBackground(),
    timeout: 15_000,
    fetch: { placeholderImage: EMPTY_IMAGE },
  });
  if (!blob) {
    throw new Error('The page could not be rendered');
  }
  return blob;
};

/** As the backend's MAX_BUG_COMMENT. */
export const MAX_COMMENT = 5000;

/** The upload: the PNG, its meta (JSON) and the reporter's comment, if any. */
export const reportForm = (image: Blob, meta: BugReportMeta, comment = '') => {
  const form = new FormData();
  form.append('image', image, 'screen.png');
  form.append('meta', JSON.stringify(meta));
  if (comment.trim()) {
    form.append('comment', comment.trim());
  }
  return form;
};

/** The review page with the reported screenshot open for comments. */
export const reviewLink = (run: string, image: string) =>
  `/review/screens/?${new URLSearchParams({ run, image }).toString()}`;
