import { useSyncExternalStore } from "react";

// Theoremis follows the system's appearance. Most of it does so in CSS; what is drawn on a canvas
// (graphs) asks here, and redraws when the appearance changes.

const query = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function subscribe(onChange: () => void) {
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

/** Whether the system, and so the app, is in its dark appearance. */
export function useDark(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !!query?.matches,
    () => false,
  );
}
