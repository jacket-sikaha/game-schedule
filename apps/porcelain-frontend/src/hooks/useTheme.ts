import { useCallback, useEffect, useState } from "react";
import type { ThemeMode } from "@/types";

const THEME_STORAGE_KEY = "gebc-color-theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

const readSavedTheme = (): ThemeMode | null => {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
};

const getSystemTheme = (): ThemeMode =>
  window.matchMedia?.(DARK_QUERY).matches ? "dark" : "light";

export const useTheme = (): {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
} => {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const saved = readSavedTheme();
    return saved ?? getSystemTheme();
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (meta) {
      meta.content = theme === "dark" ? "#061426" : "#efece3";
    }
  }, [theme]);

  useEffect(() => {
    if (readSavedTheme()) return;

    const media = window.matchMedia(DARK_QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      setThemeState(event.matches ? "dark" : "light");
    };

    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  const setTheme = useCallback((nextTheme: ThemeMode) => {
    setThemeState(nextTheme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch {
      // Theme still applies for the current session if storage is unavailable.
    }
  }, []);

  return { theme, setTheme };
};
