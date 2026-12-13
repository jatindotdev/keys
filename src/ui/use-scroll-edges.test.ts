// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

import { useScrollEdges } from './use-scroll-edges';

function scroller(scrollWidth: number, clientWidth: number) {
  const element = document.createElement('div');
  Object.defineProperty(element, 'scrollWidth', { value: scrollWidth });
  Object.defineProperty(element, 'clientWidth', { value: clientWidth });
  return element;
}

function edges(element: HTMLElement) {
  return [element.hasAttribute('data-more-start'), element.hasAttribute('data-more-end')];
}

describe('useScrollEdges', () => {
  it('marks only the end at the start of a row that overflows', () => {
    const element = scroller(1000, 390);
    const cleanup = useScrollEdges()(element);
    expect(edges(element)).toEqual([false, true]);
    cleanup?.();
  });

  it('marks both edges in the middle and only the start at the end', () => {
    const element = scroller(1000, 390);
    const cleanup = useScrollEdges()(element);
    element.scrollLeft = 200;
    element.dispatchEvent(new Event('scroll'));
    expect(edges(element)).toEqual([true, true]);
    element.scrollLeft = 610;
    element.dispatchEvent(new Event('scroll'));
    expect(edges(element)).toEqual([true, false]);
    cleanup?.();
  });

  it('marks nothing when the row fits', () => {
    const element = scroller(300, 390);
    const cleanup = useScrollEdges()(element);
    expect(edges(element)).toEqual([false, false]);
    cleanup?.();
  });
});
