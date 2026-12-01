"use client";
import * as React from "react";
import { usePathname } from "next/navigation";
import { getTheme, type ThemeDef, type ThemeMode } from "@/lib/themes";

/**
 * One theme for all boards. The chosen theme is stored per device in localStorage
 * under one key, THEME_KEY: every board (/p/<projectId>) and the launcher read it,
 * and setTheme and toggle write it. A key per board made the user set dark mode
 * again on each board, and agentwatch serves every board on one origin
 * (/board/p/<projectId>), so one key reaches them all. Other tabs follow through
 * the storage event; this tab through THEME_EVENT.
 *
 * Until the first choice writes THEME_KEY, a page reads the key that the older
 * per-board scheme wrote for it (`bmus.theme.<projectId>`, the launcher
 * `bmus.theme`), then the older single key `bmus-theme`, then the default, so no
 * board changes its theme at the update. Those keys are read, never written.
 * THEME_KEY does not start with `bmus.theme.`, so no project id can produce it.
 */
const THEME_KEY = "bmus.theme-all";
const LEGACY_KEY = "bmus-theme";
const THEME_EVENT = "bmus:theme";

function subscribe(callback: () => void) {
  window.addEventListener(THEME_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(THEME_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

function serverSnapshot(): string {
  return "light";
}

/** The key the older per-board scheme wrote for this page (read only). */
function boardKey(projectId: string | null): string {
  return projectId ? `bmus.theme.${projectId}` : "bmus.theme";
}

/**
 * localStorage when in a browser, else undefined. Reached via `globalThis` on
 * purpose: a `typeof window === "undefined"` guard gets constant-folded to `true`
 * in the server bundle, which dead-code-eliminates the project-keyed read and
 * leaves the minifier emitting a temp before its declaration (TDZ during SSR).
 *
 * Node >= 22 exposes a `globalThis.localStorage` stub during SSR that lacks the
 * Storage methods unless the process was started with `--localstorage-file`
 * (calling `getItem` on it throws "is not a function"), so the object is only
 * usable if it actually implements Storage. Both methods are checked, not just
 * `getItem`: the read path and the two `setItem` writers share this one guard,
 * so a partial stub would still throw on save.
 */
function getStore(): Storage | undefined {
  const store = (globalThis as { localStorage?: Storage }).localStorage;
  return typeof store?.getItem === "function" && typeof store.setItem === "function"
    ? store
    : undefined;
}

function projectIdFromPath(pathname: string | null): string | null {
  const m = pathname?.match(/^\/p\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * Reads the saved theme id: the one key, else this page's old per-board key, else
 * the legacy key, else the default. An unknown id gives the default.
 */
function readThemeId(projectId: string | null): string {
  try {
    const store = getStore();
    const stored = store
      ? (store.getItem(THEME_KEY) ??
        store.getItem(boardKey(projectId)) ??
        store.getItem(LEGACY_KEY))
      : null;
    return getTheme(stored).id;
  } catch {
    return "light";
  }
}

interface ThemeContextValue {
  theme: ThemeDef;
  mode: ThemeMode;
  setTheme: (id: string) => void;
  toggle: () => void;
}

// Plain-literal default (no module-load-time function call — keeps the bundler's
// scope-hoisting from tripping a TDZ during SSR). Only used if a consumer renders
// with no provider mounted, which doesn't happen in practice.
const ThemeContext = React.createContext<ThemeContextValue>({
  theme: { id: "light", name: "Light", mode: "light", swatch: ["#f6f6f8", "#ffffff", "#6d5ef0"] },
  mode: "light",
  setTheme: () => {},
  toggle: () => {},
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const projectId = projectIdFromPath(pathname);

  // Hydration must match the server's light snapshot before reading browser
  // preferences. React then applies the saved theme and subscribes to changes.
  const themeId = React.useSyncExternalStore(
    subscribe,
    () => readThemeId(projectId),
    serverSnapshot,
  );

  // Apply to <html>: data-theme drives the palette; .dark drives Tailwind/shadcn.
  React.useEffect(() => {
    const theme = getTheme(themeId);
    document.documentElement.dataset.theme = theme.id;
    document.documentElement.classList.toggle("dark", theme.mode === "dark");
  }, [themeId]);

  // Plain handlers (no manual memoization — React Compiler handles it, and the
  // provider updates from the external store). Notify this tab after saving;
  // the native storage event handles other tabs.
  function setTheme(id: string) {
    getStore()?.setItem(THEME_KEY, getTheme(id).id);
    window.dispatchEvent(new Event(THEME_EVENT));
  }
  // Quick Light<->Dark switch (sidebar button, T shortcut, launcher).
  function toggle() {
    const next = getTheme(readThemeId(projectId)).mode === "dark" ? "light" : "dark";
    getStore()?.setItem(THEME_KEY, next);
    window.dispatchEvent(new Event(THEME_EVENT));
  }

  const theme = getTheme(themeId);

  return (
    <ThemeContext.Provider value={{ theme, mode: theme.mode, setTheme, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => React.useContext(ThemeContext);
