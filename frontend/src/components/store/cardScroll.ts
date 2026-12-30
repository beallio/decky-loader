// Fork: keep a focused card's title below the Steam tab bar and its control above the footer.

export interface CardScrollRects {
  titleTop: number;
  controlTop: number;
  controlBottom: number;
  visibleTop: number;
  visibleBottom: number;
}

export interface CardScrollClasses {
  tabPage: string;
  tabHeader: string;
  footers: readonly string[];
}

/** Positive scrolls the container down; show the title and focused control, scrolling only as needed. */
export function cardScrollDelta({
  titleTop,
  controlTop,
  controlBottom,
  visibleTop,
  visibleBottom,
}: CardScrollRects): number {
  if (visibleBottom <= visibleTop) return 0;
  if (titleTop < visibleTop) return titleTop - visibleTop;
  if (controlBottom > visibleBottom) {
    // Do not push the title above the visible top on a card taller than the visible area.
    return Math.min(controlBottom - visibleBottom, Math.max(0, titleTop - visibleTop));
  }
  if (controlTop < visibleTop) return controlTop - visibleTop;
  return 0;
}

export function scrollParent(element: HTMLElement): HTMLElement | null {
  const view = element.ownerDocument.defaultView;
  if (!view) return null;
  let parent = element.parentElement;
  while (parent) {
    if (/^(auto|scroll|overlay)$/.test(view.getComputedStyle(parent).overflowY)) return parent;
    parent = parent.parentElement;
  }
  return null;
}

function footerTop(card: HTMLElement, classNames: readonly string[]): number | null {
  const view = card.ownerDocument.defaultView;
  let top: number | null = null;
  for (const className of classNames) {
    if (!className) continue;
    for (const element of card.ownerDocument.querySelectorAll(`.${className}`)) {
      const rect = element.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > 0 && (!view || rect.top < view.innerHeight)) {
        top = top === null ? rect.top : Math.min(top, rect.top);
      }
    }
  }
  return top;
}

/** Scroll the card's container just enough to show its title and the focused control. */
export function scrollFocusedCard(card: HTMLElement, control: Element | null, classes: CardScrollClasses): void {
  if (!card.isConnected) return;
  const container = scrollParent(card);
  const title = card.querySelector<HTMLElement>('.deckyStoreCardTitle');
  if (!container || !title) return;
  const containerRect = container.getBoundingClientRect();
  let visibleTop = containerRect.top;
  let visibleBottom = containerRect.bottom;
  if (classes.tabHeader) {
    const page = classes.tabPage ? card.closest(`.${classes.tabPage}`) : null;
    const header = page?.querySelector(`.${classes.tabHeader}`);
    if (header) {
      const rect = header.getBoundingClientRect();
      if (rect.height > 0) visibleTop = Math.max(visibleTop, rect.bottom);
    }
  }
  const footer = footerTop(card, classes.footers);
  if (footer !== null && footer > containerRect.top) visibleBottom = Math.min(visibleBottom, footer);
  const titleRect = title.getBoundingClientRect();
  const controlRect = (control ?? card).getBoundingClientRect();
  const delta = cardScrollDelta({
    titleTop: titleRect.top,
    controlTop: controlRect.top,
    controlBottom: controlRect.bottom,
    visibleTop,
    visibleBottom,
  });
  if (delta) container.scrollTop += delta;
}
