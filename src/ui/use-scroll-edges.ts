/** How close to an edge, in px, counts as being at it (sub-pixel scroll positions). */
const EDGE_SLACK = 1;

/**
 * Marks a sideways scroller with `data-more-start` and `data-more-end` while there's more
 * to scroll that way, for `.scroll-fade-x`. Pass the result as the element's `ref`.
 */
export function useScrollEdges() {
  return (element: HTMLElement | null) => {
    if (!element) return undefined;
    const update = () => {
      const { scrollLeft, scrollWidth, clientWidth } = element;
      const start = Math.abs(scrollLeft);
      element.toggleAttribute('data-more-start', start > EDGE_SLACK);
      element.toggleAttribute('data-more-end', start + clientWidth < scrollWidth - EDGE_SLACK);
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(element);
    element.addEventListener('scroll', update, { passive: true });
    return () => {
      resize.disconnect();
      element.removeEventListener('scroll', update);
    };
  };
}
