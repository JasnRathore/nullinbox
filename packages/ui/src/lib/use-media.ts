import { useSyncExternalStore } from "react";

/**
 * Whether the viewport matches a media query. Used to choose between the
 * desktop and mobile Notion layouts. The server snapshot assumes the desktop
 * layout so the first paint matches the hydrated tree.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => true,
  );
}

/** Whether the viewport is the desktop breakpoint or wider. */
export function useIsDesktop(): boolean {
  return useMediaQuery("(min-width: 768px)");
}
