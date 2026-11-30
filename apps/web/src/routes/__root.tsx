import {
  HeadContent,
  Link,
  Scripts,
  createRootRoute,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { RouteNotFound } from "~/components/route-error";
import {
  NEXT_THEME,
  THEME_INIT_SCRIPT,
  getTheme,
  setTheme,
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
          "A collaborative, AI-native research institute and platform working to understand AI capabilities for safety purposes and publish findings.",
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
  shellComponent: RootDocument,
  notFoundComponent: RouteNotFound,
});

function ThemeSwitcher() {
  function onSwitch() {
    setTheme(NEXT_THEME[getTheme()]);
  }

  return (
    <button type="button" className="theme-switcher" onClick={onSwitch}>
      <span data-theme-label="light">
        [light]<span className="theme-switcher-action"> Switch to dark theme</span>
      </span>
      <span data-theme-label="dark">
        [dark]<span className="theme-switcher-action"> Switch to light theme</span>
      </span>
    </button>
  );
}

function SiteHeader() {
  return (
    <header className="site-header">
      <Link to="/" activeOptions={{ exact: true }} className="site-brand">
        <img src="/logo.svg" alt="" width={32} height={32} />
        Frontierwatch
      </Link>
      <nav className="site-nav" aria-label="Primary">
        <Link to="/publications">publications</Link>
        <Link to="/submissions">submissions</Link>
        <Link to="/contributors">contributors</Link>
        <Link to="/me">me</Link>
        <a href="https://github.com/jz2letters/frontierwatch">github</a>
      </nav>
      <ThemeSwitcher />
    </header>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        <SiteHeader />
        <main className="page">{children}</main>
        <Scripts />
      </body>
    </html>
  );
}
