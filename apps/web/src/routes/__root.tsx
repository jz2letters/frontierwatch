import { HeadContent, Link, Outlet, Scripts, createRootRoute } from "@tanstack/react-router";
import { useSyncExternalStore, type ReactNode } from "react";
import { RouteNotFound } from "~/components/route-error";
import {
  NEXT_THEME,
  THEME_INIT_SCRIPT,
  getTheme,
  setTheme,
  subscribeTheme,
  type Theme,
} from "~/lib/theme";
import stylesUrl from "~/styles.css?url";

export const Route = createRootRoute({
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

function getServerTheme(): Theme | null {
  return null;
}

function ThemeSwitcher() {
  const theme = useSyncExternalStore(subscribeTheme, getTheme, getServerTheme);

  function onSwitch() {
    if (!theme) {
      return;
    }
    setTheme(NEXT_THEME[theme]);
  }

  return (
    <button
      type="button"
      className="theme-switcher"
      aria-label={
        theme
          ? `Theme: ${theme}. Switch to ${NEXT_THEME[theme]}.`
          : "Switch theme"
      }
      onClick={onSwitch}
    >
      {theme ? `[${theme}]` : "\u00a0"}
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
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
