import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface StoredCredential {
  token: string;
  expiresAt: number;
}

type CredentialStore = Record<string, StoredCredential>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStoredCredential(value: unknown): value is StoredCredential {
  return (
    isRecord(value) &&
    typeof value.token === "string" &&
    value.token.length > 0 &&
    typeof value.expiresAt === "number"
  );
}

export function getCredentialsPath(): string {
  const xdgConfigHome = process.env.XDG_CONFIG_HOME;
  const baseDir =
    xdgConfigHome && xdgConfigHome.length > 0
      ? xdgConfigHome
      : join(homedir(), ".config");
  return join(baseDir, "frontierwatch", "credentials.json");
}

function readStore(filePath: string): CredentialStore {
  if (!existsSync(filePath)) {
    return {};
  }
  const raw = readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    return {};
  }
  const store: CredentialStore = {};
  for (const [origin, entry] of Object.entries(parsed)) {
    if (isStoredCredential(entry)) {
      store[origin] = entry;
    }
  }
  return store;
}

function writeStore(filePath: string, store: CredentialStore): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(filePath, 0o600);
}

export function readCredential(origin: string): StoredCredential | null {
  const store = readStore(getCredentialsPath());
  return store[origin] ?? null;
}

export function writeCredential(
  origin: string,
  credential: StoredCredential,
): void {
  const filePath = getCredentialsPath();
  const store = readStore(filePath);
  store[origin] = credential;
  writeStore(filePath, store);
}

export function removeCredential(origin: string): boolean {
  const filePath = getCredentialsPath();
  const store = readStore(filePath);
  if (!(origin in store)) {
    return false;
  }
  delete store[origin];
  writeStore(filePath, store);
  return true;
}
