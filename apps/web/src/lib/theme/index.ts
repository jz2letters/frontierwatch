export const THEME_COOKIE_NAME = "fw_theme";

export type Theme = "system" | "dark" | "light";

export const NEXT_THEME: Record<Theme, Theme> = {
  system: "dark",
  dark: "light",
  light: "system",
};

export function parseTheme(value: string | undefined): Theme {
  return value === "dark" || value === "light" ? value : "system";
}
