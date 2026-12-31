import { useCallback, useSyncExternalStore } from "react";

/**
 * Tells whether a media query matches, and renders again when that changes.
 * Only for what CSS can't do, such as another order of the elements.
 *
 * @param query - Such as `(max-height: 480px)`.
 * @returns Whether it matches now. Always `false` on the server.
 */
export function useMediaQuery(query: string) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query]
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false
  );
}
