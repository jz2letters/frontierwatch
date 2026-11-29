import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { parseArgs } from "node:util";
import {
  readCredential,
  removeCredential,
  writeCredential,
} from "./credentials.js";

const DEFAULT_ORIGIN = "https://www.frontierwatch.institute";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveOrigin(flagOrigin: string | undefined): string {
  const candidate = flagOrigin ?? process.env.FW_ORIGIN ?? DEFAULT_ORIGIN;
  if (!URL.canParse(candidate)) {
    console.error(`Invalid origin URL: ${candidate}`);
    process.exit(1);
  }
  return new URL(candidate).origin;
}

function openBrowser(url: string): void {
  if (!process.stdout.isTTY || process.env.FW_NO_BROWSER === "1") {
    return;
  }
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args =
    process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
  });
  child.on("error", () => {});
  child.unref();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function printUsage(): void {
  console.log(`Usage: fw <command> [options]

Commands:
  login [--label <name>]   Sign in this machine via browser approval
  whoami                   Print the signed-in contributor handle
  logout                   Revoke this machine's credential and sign out

Options:
  --origin <url>           Override server origin (or set FW_ORIGIN)
  -h, --help               Show this help message`);
}

async function runLogin(origin: string, label: string): Promise<void> {
  const startResponse = await fetch(`${origin}/auth/device`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label }),
  });

  if (!startResponse.ok) {
    console.error(`Failed to start device login (${startResponse.status}).`);
    process.exit(1);
  }

  const startPayload: unknown = await startResponse.json();
  if (
    !isRecord(startPayload) ||
    typeof startPayload.deviceCode !== "string" ||
    typeof startPayload.userCode !== "string" ||
    typeof startPayload.verificationUrl !== "string" ||
    typeof startPayload.verificationUrlComplete !== "string" ||
    typeof startPayload.expiresIn !== "number" ||
    typeof startPayload.interval !== "number"
  ) {
    console.error("Unexpected response from device login endpoint.");
    process.exit(1);
  }

  console.log(`Open ${startPayload.verificationUrlComplete}`);
  console.log(
    `Or visit ${startPayload.verificationUrl} and enter code: ${startPayload.userCode}`,
  );
  openBrowser(startPayload.verificationUrlComplete);

  const deadline = Date.now() + startPayload.expiresIn * 1000;
  const pollIntervalMs = Math.max(startPayload.interval, 1) * 1000;

  while (Date.now() < deadline) {
    await sleep(pollIntervalMs);

    const tokenResponse = await fetch(`${origin}/auth/device/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceCode: startPayload.deviceCode }),
    });

    const tokenPayload: unknown = await tokenResponse.json();

    if (!tokenResponse.ok) {
      const errorCode =
        isRecord(tokenPayload) && typeof tokenPayload.error === "string"
          ? tokenPayload.error
          : `HTTP ${tokenResponse.status}`;
      console.error(`Device login failed: ${errorCode}`);
      process.exit(1);
    }

    if (!isRecord(tokenPayload) || typeof tokenPayload.status !== "string") {
      console.error("Unexpected response while polling for device token.");
      process.exit(1);
    }

    if (tokenPayload.status === "authorization_pending") {
      continue;
    }

    if (tokenPayload.status === "access_denied") {
      console.error("Device login was denied.");
      process.exit(1);
    }

    if (tokenPayload.status === "expired_token") {
      console.error("Device login expired. Run `fw login` again.");
      process.exit(1);
    }

    if (
      tokenPayload.status === "approved" &&
      typeof tokenPayload.token === "string" &&
      typeof tokenPayload.expiresAt === "number" &&
      typeof tokenPayload.handle === "string"
    ) {
      writeCredential(origin, {
        token: tokenPayload.token,
        expiresAt: tokenPayload.expiresAt,
      });
      console.log(`Signed in as @${tokenPayload.handle}`);
      return;
    }

    console.error("Unexpected token status returned by server.");
    process.exit(1);
  }

  console.error("Device login timed out. Run `fw login` again.");
  process.exit(1);
}

async function runWhoami(origin: string): Promise<void> {
  const credential = readCredential(origin);
  if (!credential) {
    console.error("Not logged in. Run `fw login`.");
    process.exit(1);
  }

  const response = await fetch(`${origin}/api/me`, {
    headers: {
      Authorization: `Bearer ${credential.token}`,
    },
  });

  if (!response.ok) {
    console.error(`Not authenticated (${response.status}).`);
    process.exit(1);
  }

  const payload: unknown = await response.json();
  if (!isRecord(payload) || typeof payload.handle !== "string") {
    console.error("Unexpected response from /api/me.");
    process.exit(1);
  }

  console.log(payload.handle);
}

async function runLogout(origin: string): Promise<void> {
  const credential = readCredential(origin);
  if (!credential) {
    console.log("Not logged in.");
    return;
  }

  const response = await fetch(`${origin}/auth/device/logout`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${credential.token}`,
    },
  });

  if (!response.ok && response.status !== 401) {
    console.error(`Failed to revoke device token (${response.status}).`);
    process.exit(1);
  }

  removeCredential(origin);
  console.log("Signed out.");
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      label: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help || positionals.length === 0) {
    printUsage();
    process.exit(values.help ? 0 : 1);
  }

  const command = positionals[0];
  const origin = resolveOrigin(values.origin);

  if (command === "login") {
    const label = values.label ?? hostname();
    await runLogin(origin, label);
    return;
  }

  if (command === "whoami") {
    await runWhoami(origin);
    return;
  }

  if (command === "logout") {
    await runLogout(origin);
    return;
  }

  console.error(`Unknown command: ${command}`);
  printUsage();
  process.exit(1);
}

await main();
