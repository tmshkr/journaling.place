import { type RefObject, useEffect, useState } from "react";

/** Whether an element that scrolls has more below than what is in view. */
export function useHasMoreBelow(scroller: RefObject<HTMLElement>) {
  const [hasMore, setHasMore] = useState(false);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const check = () => {
      const { scrollHeight, scrollTop, clientHeight } = element;
      setHasMore(scrollHeight - scrollTop - clientHeight > 8);
    };
    const observer = new ResizeObserver(check);
    for (const observed of [element, ...element.children]) {
      observer.observe(observed);
    }
    element.addEventListener("scroll", check, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", check);
    };
  }, [scroller]);

  return hasMore;
}
