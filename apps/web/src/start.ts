import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from "@tanstack/react-start";

const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy":
    "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'; img-src 'self' data: blob:",
};

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

const APEX_HOST = "frontierwatch.institute";
const CANONICAL_HOST = "www.frontierwatch.institute";

const canonicalHostMiddleware = createMiddleware().server(
  async ({ request, next }) => {
    const url = new URL(request.url);
    if (url.hostname === APEX_HOST) {
      url.hostname = CANONICAL_HOST;
      url.protocol = "https:";
      return new Response(null, {
        status: 301,
        headers: { Location: url.toString() },
      });
    }
    return next();
  },
);

const securityHeadersMiddleware = createMiddleware().server(async ({ next }) => {
  const result = await next();
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!result.response.headers.has(name)) {
      result.response.headers.set(name, value);
    }
  }
  return result;
});

export const startInstance = createStart(() => ({
  requestMiddleware: [
    canonicalHostMiddleware,
    securityHeadersMiddleware,
    csrfMiddleware,
  ],
}));
