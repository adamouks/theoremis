import { useSyncExternalStore } from "react";

// The appearance: the system's, or light or dark whatever the system is. The choice is kept on
// this computer, and the appearance it comes to is set on <html> as data-theme, which the styles
// and the avatars read. public/theme.js sets it once before the first paint, so the window never
// opens in the other one; this module takes over from there.

export type ThemeChoice = "system" | "light" | "dark";
export type Theme = "light" | "dark";

/** Where the choice is kept. public/theme.js reads the same key. */
export const THEME_KEY = "theoremis.theme";

const query = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function stored(): ThemeChoice {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

let choice: ThemeChoice = typeof window !== "undefined" ? stored() : "system";
let theme: Theme = resolve(choice);
const listeners = new Set<() => void>();

function resolve(c: ThemeChoice): Theme {
  return c === "system" ? (query?.matches ? "dark" : "light") : c;
}

function apply() {
  theme = resolve(choice);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  }
  listeners.forEach((listener) => listener());
}

if (typeof document !== "undefined") {
  apply();
  query?.addEventListener("change", () => choice === "system" && apply());
}

/** Chooses the appearance: the system's, or light or dark whatever the system is. */
export function setThemeChoice(next: ThemeChoice) {
  choice = next;
  try {
    if (next === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, next);
  } catch {
    // Kept for this session only.
  }
  apply();
}

/** Switches to the other appearance, light or dark, and keeps to it. */
export function toggleTheme() {
  setThemeChoice(theme === "dark" ? "light" : "dark");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The appearance the app is in. */
export function useTheme(): Theme {
  return useSyncExternalStore(
    subscribe,
    () => theme,
    () => "light",
  );
}

/** What was chosen: the system's appearance, or light or dark. */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(
    subscribe,
    () => choice,
    () => "system",
  );
}
