import { HeadContent, Link, Outlet, Scripts, createRootRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { createContext, use, useState, type ReactNode } from "react";
import { RouteNotFound } from "~/components/route-error";
import { parseCookies } from "~/lib/auth/cookies.server";
import {
  NEXT_THEME,
  THEME_COOKIE_NAME,
  parseTheme,
  type Theme,
} from "~/lib/theme";
import stylesUrl from "~/styles.css?url";

const THEME_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

const loadTheme = createServerFn({ method: "GET" }).handler(() =>
  parseTheme(parseCookies(getRequest()).get(THEME_COOKIE_NAME)),
);

const ThemeContext = createContext<{
  theme: Theme;
  setTheme: (theme: Theme) => void;
}>({ theme: "system", setTheme: () => {} });

export const Route = createRootRoute({
  loader: () => loadTheme(),
  staleTime: Infinity,
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Frontierwatch" },
      {
        name: "description",
        content:
          "A collaborative, AI-native research institute and platform that tracks frontier AI developments, publishes findings, and issues alerts on major shifts.",
      },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", sizes: "any", href: "/logo.svg" },
      {
        rel: "preload",
        href: "/fonts/lmmono10-regular.otf",
        as: "font",
        type: "font/otf",
        crossOrigin: "anonymous",
      },
      {
        rel: "preload",
        href: "/fonts/lmmonolt10-bold.otf",
        as: "font",
        type: "font/otf",
        crossOrigin: "anonymous",
      },
      { rel: "stylesheet", href: stylesUrl },
    ],
  }),
  component: RootLayout,
  shellComponent: RootDocument,
  notFoundComponent: RouteNotFound,
});

function ThemeSwitcher() {
  const { theme, setTheme } = use(ThemeContext);

  function onSwitch() {
    const next = NEXT_THEME[theme];
    document.cookie = `${THEME_COOKIE_NAME}=${next}; Path=/; Max-Age=${THEME_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
    setTheme(next);
  }

  return (
    <button
      type="button"
      className="theme-switcher"
      aria-label={`Theme: ${theme}. Switch to ${NEXT_THEME[theme]}.`}
      onClick={onSwitch}
    >
      [{theme}]
    </button>
  );
}

function RootLayout() {
  return (
    <>
      <header className="site-header">
        <Link to="/" className="site-brand">
          <img src="/logo.svg" alt="" width={32} height={32} />
          Frontierwatch
        </Link>
        <nav className="site-nav">
          <Link to="/submissions">submissions</Link>
          <Link to="/contributors">contributors</Link>
          <Link to="/about">about</Link>
          <Link to="/account">account</Link>
          <ThemeSwitcher />
        </nav>
      </header>
      <main className="page">
        <Outlet />
      </main>
    </>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(Route.useLoaderData());

  return (
    <html lang="en" data-theme={theme === "system" ? undefined : theme}>
      <head>
        <HeadContent />
      </head>
      <body>
        <ThemeContext value={{ theme, setTheme }}>{children}</ThemeContext>
        <Scripts />
      </body>
    </html>
  );
}
