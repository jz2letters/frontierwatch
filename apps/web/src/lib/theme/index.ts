export const THEME_STORAGE_KEY = "fw_theme";

export type Theme = "dark" | "light";

export const NEXT_THEME: Record<Theme, Theme> = {
  dark: "light",
  light: "dark",
};

const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export const THEME_INIT_SCRIPT = `(() => {
  const stored = localStorage.getItem("${THEME_STORAGE_KEY}");
  if (stored === "dark" || stored === "light") {
    document.documentElement.dataset.theme = stored;
  }
})();`;

const listeners = new Set<() => void>();

export function parseTheme(value: string | null | undefined): Theme | null {
  return value === "dark" || value === "light" ? value : null;
}

export function getStoredTheme(): Theme | null {
  return parseTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
}

export function getSystemTheme(): Theme {
  return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
}

export function getTheme(): Theme {
  return getStoredTheme() ?? getSystemTheme();
}

function applyTheme(theme: Theme | null): void {
  if (theme) {
    document.documentElement.dataset.theme = theme;
  } else {
    delete document.documentElement.dataset.theme;
  }
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function setTheme(theme: Theme): void {
  window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  applyTheme(theme);
  notifyListeners();
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);

  const mediaQuery = window.matchMedia(DARK_MEDIA_QUERY);
  const onMediaChange = () => {
    if (!getStoredTheme()) {
      listener();
    }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY || event.key === null) {
      applyTheme(getStoredTheme());
      listener();
    }
  };

  mediaQuery.addEventListener("change", onMediaChange);
  window.addEventListener("storage", onStorage);

  return () => {
    listeners.delete(listener);
    mediaQuery.removeEventListener("change", onMediaChange);
    window.removeEventListener("storage", onStorage);
  };
}
