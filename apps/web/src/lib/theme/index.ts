export const THEME_STORAGE_KEY = "fw_theme";

export type Theme = "dark" | "light";

export const NEXT_THEME: Record<Theme, Theme> = {
  dark: "light",
  light: "dark",
};

const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export const THEME_INIT_SCRIPT = `(() => {
  const apply = (value) => {
    if (value === "dark" || value === "light") {
      document.documentElement.dataset.theme = value;
    } else {
      delete document.documentElement.dataset.theme;
    }
  };
  apply(localStorage.getItem("${THEME_STORAGE_KEY}"));
  window.addEventListener("storage", (event) => {
    if (event.key === "${THEME_STORAGE_KEY}" || event.key === null) {
      apply(localStorage.getItem("${THEME_STORAGE_KEY}"));
    }
  });
})();`;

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

export function setTheme(theme: Theme): void {
  window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  document.documentElement.dataset.theme = theme;
}
