import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark" | "system";

const KEY = "nuhealth.theme";
const listeners = new Set<() => void>();
const media = window.matchMedia("(prefers-color-scheme: dark)");

export function getTheme(): Theme {
  const saved = localStorage.getItem(KEY);
  return saved === "light" || saved === "dark" ? saved : "system";
}

function isDark(theme: Theme): boolean {
  return theme === "dark" || (theme === "system" && media.matches);
}

function apply() {
  document.documentElement.classList.toggle("dark", isDark(getTheme()));
}

export function setTheme(theme: Theme) {
  if (theme === "system") localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, theme);
  apply();
  listeners.forEach((fn) => fn());
}

media.addEventListener("change", () => {
  apply();
  listeners.forEach((fn) => fn());
});

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useTheme(): { theme: Theme; dark: boolean } {
  const theme = useSyncExternalStore(subscribe, getTheme);
  const dark = useSyncExternalStore(subscribe, () => isDark(getTheme()));
  return { theme, dark };
}
