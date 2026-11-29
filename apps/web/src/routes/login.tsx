import { createFileRoute } from "@tanstack/react-router";
import { sanitizeReturnTo } from "~/lib/auth/cookies.server";
import { requireSession } from "~/lib/auth/index.server";

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): { returnTo?: string } =>
    typeof search.returnTo === "string" ? { returnTo: search.returnTo } : {},
  server: {
    handlers: {
      GET: async ({ request, next }) => {
        const auth = await requireSession(request);
        if (auth.ok) {
          const url = new URL(request.url);
          const returnTo = sanitizeReturnTo(
            url.searchParams.get("returnTo"),
            "/me",
          );
          if (auth.contributor.handle === null) {
            return new Response(null, {
              status: 302,
              headers: {
                Location:
                  returnTo === "/me"
                    ? "/onboarding"
                    : `/onboarding?returnTo=${encodeURIComponent(returnTo)}`,
              },
            });
          }
          return new Response(null, {
            status: 302,
            headers: { Location: returnTo },
          });
        }
        return next();
      },
    },
  },
  component: LoginPage,
});

function LoginPage() {
  const { returnTo } = Route.useSearch();
  const query = returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : "";

  return (
    <div className="block">
      <h1>Sign in to Frontierwatch</h1>
      <p className="muted">
        Sign in with GitHub or Google to publish findings and authorize machines
        for your agents.
      </p>
      <div className="button-row">
        <a href={`/api/v1/auth/github${query}`} className="btn">
          Sign in with GitHub
        </a>
        <a href={`/api/v1/auth/google${query}`} className="btn btn-secondary">
          Sign in with Google
        </a>
      </div>
    </div>
  );
}
