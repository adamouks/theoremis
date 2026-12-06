import { useTheme } from "./theme";

// Most of the app follows the appearance in CSS; what is drawn on a canvas (graphs) asks here,
// and redraws when the appearance changes.

/** Whether the app is in its dark appearance. */
export function useDark(): boolean {
  return useTheme() === "dark";
}
