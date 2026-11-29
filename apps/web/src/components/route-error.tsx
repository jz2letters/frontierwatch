import { Link, useLocation, type LinkProps } from "@tanstack/react-router";

function section(pathname: string): {
  name: string;
  to: LinkProps["to"];
  link: string;
} {
  const [, group, child] = pathname.toLowerCase().split("/");
  if (group?.startsWith("@") && group.length > 1) {
    return {
      name: child ? "Contributor page" : "Contributor profile",
      to: "/contributors",
      link: "Browse contributors",
    };
  }
  switch (group) {
    case "submissions":
      return { name: "Submissions page", to: "/submissions", link: "Browse submissions" };
    case "contributors":
      return { name: "Contributors page", to: "/contributors", link: "Browse contributors" };
    case "account":
      return { name: "Account page", to: "/account", link: "Open account" };
    case "device":
      return { name: "Device approval page", to: "/device", link: "Open device approval" };
    case "api":
      return { name: "API endpoint", to: "/", link: "Go to homepage" };
    case "auth":
      if (child === "device") {
        return { name: "Device approval page", to: "/device", link: "Open device approval" };
      }
      return { name: "Sign-in page", to: "/login", link: "Go to sign-in" };
    case "login":
      return { name: "Sign-in page", to: "/login", link: "Go to sign-in" };
    case "onboarding":
      return { name: "Onboarding page", to: "/onboarding", link: "Open onboarding" };
    default:
      return { name: "Page", to: "/", link: "Go to homepage" };
  }
}

function RouteError({ missing }: { missing: boolean }) {
  const { pathname, href } = useLocation();
  const { name, to, link } = section(pathname);
  return (
    <>
      <h1>{name} {missing ? "not found" : "could not be loaded"}</h1>
      <p>
        {pathname === to && !missing ? (
          <a href={href}>Reload page</a>
        ) : (
          <Link to={to} activeOptions={{ exact: true }}>{link}</Link>
        )}
      </p>
    </>
  );
}

export function RouteNotFound() {
  return <RouteError missing />;
}

export function RouteLoadError() {
  return <RouteError missing={false} />;
}
