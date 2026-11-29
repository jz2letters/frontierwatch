import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { parseArgs } from "node:util";
import packageJson from "../package.json" with { type: "json" };
import cliDocs from "../README.md";
import { failCli, isRecord, submitFeedback } from "./api.js";
import { printLine } from "./format.js";
import {
  readCredential,
  removeCredential,
  writeCredential,
} from "./credentials.js";
import {
  runCat,
  runDiff,
  runLs,
  runPull,
  runRefs,
  runSearch,
  runShow,
} from "./submissions.js";

const DEFAULT_ORIGIN = "https://www.frontierwatch.institute";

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

Submission Commands (public, no login required):
  search [query] [options]      Search or list submissions
  show <id> [options]           Show metadata, citations, top-level files, and README.md
  refs <id> [options]           Explore the reference graph and heritage around a submission
  ls <id> [prefix] [options]    Browse or search files inside a submission progressively
  cat <id> [path] [options]     Write a submission file (or bounded preview) to stdout
  diff <id1> <id2> [options]    Compare file manifests and text changes between two submissions
  pull <id> [paths...] [opts]   Download a submission (or selected paths/refs) locally

Account Commands:
  login [--label <name>]        Sign in this machine via browser approval
  whoami                        Print the signed-in contributor handle
  logout                        Revoke this machine's credential and sign out
  feedback [message] [options]  Send platform feedback to Frontierwatch maintainers
  docs                          Print CLI and API documentation for this version

Options:
  --origin <url>                Override server origin (or set FW_ORIGIN)
  -v, --version                 Print the CLI version
  -h, --help                    Show this help message (use \`fw <command> --help\` for details)`);
}

function extractCommand(argv: string[]): {
  command: string | null;
  commandArgs: string[];
  globalHelp: boolean;
} {
  const prefixArgs: string[] = [];
  let index = 0;

  while (index < argv.length) {
    const arg = argv[index] ?? "";
    if (arg === "-h" || arg === "--help") {
      return { command: null, commandArgs: [], globalHelp: true };
    }
    if (arg === "-v" || arg === "--version") {
      console.log(packageJson.version);
      process.exit(0);
    }
    if (arg === "--origin") {
      const value = argv[index + 1];
      if (value === undefined) {
        console.error("Option --origin requires a URL argument.");
        process.exit(1);
      }
      prefixArgs.push(arg, value);
      index += 2;
      continue;
    }
    if (arg.startsWith("--origin=")) {
      prefixArgs.push(arg);
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      return { command: null, commandArgs: argv, globalHelp: false };
    }
    return {
      command: arg,
      commandArgs: [...prefixArgs, ...argv.slice(index + 1)],
      globalHelp: false,
    };
  }

  return { command: null, commandArgs: [], globalHelp: false };
}

async function runLogin(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    allowPositionals: false,
    options: {
      origin: { type: "string" },
      label: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log(`Usage: fw login [--label <name>] [--origin <url>]

Start browser-approved device sign-in and store a machine token.`);
    return;
  }

  const origin = resolveOrigin(values.origin);
  const label = values.label ?? hostname();

  const startResponse = await fetch(`${origin}/api/v1/auth/device`, {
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

    const tokenResponse = await fetch(`${origin}/api/v1/auth/device/token`, {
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
      printLine(`Signed in as @${tokenPayload.handle}`);
      return;
    }

    console.error("Unexpected token status returned by server.");
    process.exit(1);
  }

  console.error("Device login timed out. Run `fw login` again.");
  process.exit(1);
}

async function runWhoami(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    allowPositionals: false,
    options: {
      origin: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log("Usage: fw whoami [--origin <url>]");
    return;
  }

  const origin = resolveOrigin(values.origin);
  const credential = readCredential(origin);
  if (!credential) {
    console.error("Not logged in. Run `fw login`.");
    process.exit(1);
  }

  const response = await fetch(`${origin}/api/v1/me`, {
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
    console.error("Unexpected response from /api/v1/me.");
    process.exit(1);
  }

  printLine(payload.handle);
}

async function runLogout(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    allowPositionals: false,
    options: {
      origin: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log("Usage: fw logout [--origin <url>]");
    return;
  }

  const origin = resolveOrigin(values.origin);
  const credential = readCredential(origin);
  if (!credential) {
    console.log("Not logged in.");
    return;
  }

  const response = await fetch(`${origin}/api/v1/auth/device/logout`, {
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

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function runFeedback(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      stdin: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log(`Usage: fw feedback [message] [options]

Send platform feedback to Frontierwatch maintainers (requires login).
Pass the message as an argument or pipe it via stdin.

Options:
  --stdin                       Read feedback message from stdin
  --json                        Output machine-readable JSON
  --origin <url>                Override server origin (or set FW_ORIGIN)
  -h, --help                    Show this help message`);
    return;
  }

  const jsonMode = values.json === true;
  const useStdin = values.stdin === true;

  if (useStdin && positionals.length > 0) {
    failCli("Cannot pass both a message argument and --stdin.", {
      json: jsonMode,
      code: "invalid_arguments",
    });
  }

  let rawMessage: string;
  if (useStdin || (positionals.length === 0 && !process.stdin.isTTY)) {
    rawMessage = await readStdinText();
  } else if (positionals.length > 0) {
    rawMessage = positionals.join(" ");
  } else {
    failCli("Provide a feedback message as an argument or pipe it via stdin.", {
      json: jsonMode,
      code: "missing_message",
    });
  }

  const message = rawMessage.trim();
  if (message.length === 0) {
    failCli("Feedback message cannot be empty.", {
      json: jsonMode,
      code: "invalid_message",
    });
  }

  const origin = resolveOrigin(values.origin);
  const credential = readCredential(origin);
  if (!credential) {
    failCli("Not logged in. Run `fw login`.", {
      json: jsonMode,
      code: "unauthenticated",
    });
  }

  const created = await submitFeedback({
    origin,
    token: credential.token,
    message,
    context: { cliVersion: packageJson.version },
    jsonMode,
  });

  if (jsonMode) {
    console.log(JSON.stringify(created));
    return;
  }

  console.log(`Feedback #${created.id} sent.`);
}

async function main(): Promise<void> {
  const { command, commandArgs, globalHelp } = extractCommand(
    process.argv.slice(2),
  );

  if (globalHelp || command === null) {
    printUsage();
    process.exit(globalHelp ? 0 : 1);
  }

  if (command === "docs") {
    process.stdout.write(cliDocs);
    return;
  }
  if (command === "login") {
    await runLogin(commandArgs);
    return;
  }
  if (command === "whoami") {
    await runWhoami(commandArgs);
    return;
  }
  if (command === "logout") {
    await runLogout(commandArgs);
    return;
  }
  if (command === "feedback") {
    await runFeedback(commandArgs);
    return;
  }
  if (command === "search") {
    await runSearch(commandArgs, resolveOrigin);
    return;
  }
  if (command === "show") {
    await runShow(commandArgs, resolveOrigin);
    return;
  }
  if (command === "refs") {
    await runRefs(commandArgs, resolveOrigin);
    return;
  }
  if (command === "ls") {
    await runLs(commandArgs, resolveOrigin);
    return;
  }
  if (command === "cat") {
    await runCat(commandArgs, resolveOrigin);
    return;
  }
  if (command === "diff") {
    await runDiff(commandArgs, resolveOrigin);
    return;
  }
  if (command === "pull") {
    await runPull(commandArgs, resolveOrigin);
    return;
  }

  console.error(`Unknown command: ${command}`);
  printUsage();
  process.exit(1);
}

// Sanctioned exception to the "avoid try-catching" rule (approved by JZ,
// 2026-11-29): this is the process boundary. Errors still fail loudly with a
// message on stderr and exit code 1; the handler only replaces the raw Node
// stack trace that users and agents would otherwise see for bad flags, network
// failures, or a corrupt credentials file. Set FW_DEBUG=1 to print the stack.
await main().catch((error: unknown) => {
  if (process.env.FW_DEBUG) {
    console.error(error);
  }
  const message = error instanceof Error ? error.message : String(error);
  const cause =
    error instanceof Error && error.cause instanceof Error
      ? `: ${error.cause.message}`
      : "";
  console.error(`fw: ${message}${cause}`);
  process.exit(1);
});
