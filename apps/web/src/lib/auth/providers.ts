export type OAuthProvider = "github" | "google";

export const ALL_OAUTH_PROVIDERS: readonly OAuthProvider[] = [
  "github",
  "google",
];

export function isOAuthProvider(value: string): value is OAuthProvider {
  return value === "github" || value === "google";
}
