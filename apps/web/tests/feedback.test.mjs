import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(TESTS_DIR, "..");
const CLI_BIN = resolve(WEB_DIR, "../cli/dist/cli.js");
const CLI_VERSION = JSON.parse(
  readFileSync(resolve(WEB_DIR, "../cli/package.json"), "utf8"),
).version;
const WRANGLER_BIN = resolve(WEB_DIR, "node_modules/.bin/wrangler");
const FAR_FUTURE = Date.now() + 365 * 24 * 60 * 60 * 1000;

const ALICE_TOKEN = "fw_alice-feedback-token";
const ALICE_REVOKABLE_TOKEN = "fw_alice-revokable-feedback-token";
const BOB_TOKEN = "fw_bob-feedback-token";
const NO_HANDLE_TOKEN = "fw_no-handle-feedback-token";
const SUSPENDED_TOKEN = "fw_suspended-feedback-token";
const ALICE_SESSION = "alice-feedback-session";

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate port")));
        return;
      }
      const { port } = address;
      server.close(() => resolvePort(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });
}

async function waitForWorker(origin, workerProcess, logs) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (workerProcess.exitCode !== null) {
      throw new Error(
        `Wrangler exited early (${workerProcess.exitCode}):\n${logs.join("")}`,
      );
    }
    const probe = await fetch(`${origin}/login`).then(
      (res) => res.status,
      () => 0,
    );
    if (probe === 200) {
      return;
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for worker at ${origin}:\n${logs.join("")}`);
}

describe("platform feedback", () => {
  let tmpDir;
  let persistDir;
  let workerOrigin;
  let workerProcess;
  let workerLogs;

  function runD1(sql) {
    const output = execFileSync(
      WRANGLER_BIN,
      [
        "d1",
        "execute",
        "DB",
        "--local",
        "--config",
        "wrangler.jsonc",
        "--persist-to",
        persistDir,
        "--json",
        "--command",
        sql,
      ],
      {
        cwd: WEB_DIR,
        encoding: "utf8",
        env: { ...process.env, WRANGLER_LOG_PATH: join(tmpDir, "wrangler.log") },
      },
    );
    return JSON.parse(output);
  }

  function postFeedback(payload, token = ALICE_TOKEN) {
    return fetch(`${workerOrigin}/api/v1/feedback`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    });
  }

  function runCli(args, options = {}) {
    const configHome = options.configHome ?? join(tmpDir, "empty-config");
    return spawnSync(
      process.execPath,
      [CLI_BIN, "--origin", workerOrigin, ...args],
      {
        encoding: "utf8",
        input: options.input,
        env: {
          ...process.env,
          XDG_CONFIG_HOME: configHome,
        },
      },
    );
  }

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "fw-feedback-test-"));
    persistDir = join(tmpDir, "wrangler-state");
    workerLogs = [];

    execFileSync(
      WRANGLER_BIN,
      [
        "d1",
        "migrations",
        "apply",
        "DB",
        "--local",
        "--config",
        "wrangler.jsonc",
        "--persist-to",
        persistDir,
      ],
      {
        cwd: WEB_DIR,
        stdio: "pipe",
        env: { ...process.env, WRANGLER_LOG_PATH: join(tmpDir, "wrangler.log") },
      },
    );

    const now = Date.now();
    runD1(
      [
        `INSERT INTO contributors (id, handle, suspended, created_at) VALUES ('alice-id', 'alice', 0, ${now}), ('bob-id', 'bob', 0, ${now}), ('no-handle-id', NULL, 0, ${now}), ('suspended-id', 'suspended-one', 1, ${now})`,
        `INSERT INTO device_tokens (id, token_hash, contributor_id, label, created_at, expires_at) VALUES ('alice-token', '${sha256Hex(ALICE_TOKEN)}', 'alice-id', 'test', ${now}, ${FAR_FUTURE}), ('alice-revokable-token', '${sha256Hex(ALICE_REVOKABLE_TOKEN)}', 'alice-id', 'revokable', ${now}, ${FAR_FUTURE}), ('bob-token', '${sha256Hex(BOB_TOKEN)}', 'bob-id', 'test', ${now}, ${FAR_FUTURE}), ('no-handle-token', '${sha256Hex(NO_HANDLE_TOKEN)}', 'no-handle-id', 'test', ${now}, ${FAR_FUTURE}), ('suspended-token', '${sha256Hex(SUSPENDED_TOKEN)}', 'suspended-id', 'test', ${now}, ${FAR_FUTURE})`,
        `INSERT INTO sessions (token_hash, contributor_id, expires_at) VALUES ('${sha256Hex(ALICE_SESSION)}', 'alice-id', ${FAR_FUTURE})`,
      ].join("; "),
    );

    const workerPort = await findFreePort();
    const inspectorPort = await findFreePort();
    workerOrigin = `http://127.0.0.1:${workerPort}`;

    workerProcess = spawn(
      WRANGLER_BIN,
      [
        "dev",
        "--config",
        "dist/server/wrangler.json",
        "--ip",
        "127.0.0.1",
        "--port",
        String(workerPort),
        "--inspector-port",
        String(inspectorPort),
        "--host",
        `127.0.0.1:${workerPort}`,
        "--persist-to",
        persistDir,
        "--var",
        "GITHUB_CLIENT_ID:gh-test-id",
        "--var",
        "GITHUB_CLIENT_SECRET:gh-test-secret",
        "--var",
        "GOOGLE_CLIENT_ID:google-test-id",
        "--var",
        "GOOGLE_CLIENT_SECRET:google-test-secret",
      ],
      {
        cwd: WEB_DIR,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, WRANGLER_LOG_PATH: join(tmpDir, "wrangler.log") },
      },
    );

    workerProcess.stdout.on("data", (chunk) => {
      workerLogs.push(chunk.toString("utf8"));
    });
    workerProcess.stderr.on("data", (chunk) => {
      workerLogs.push(chunk.toString("utf8"));
    });

    await waitForWorker(workerOrigin, workerProcess, workerLogs);
  });

  after(async () => {
    if (workerProcess && workerProcess.exitCode === null) {
      workerProcess.kill("SIGTERM");
      await new Promise((resolveExit) => {
        workerProcess.once("exit", resolveExit);
        setTimeout(resolveExit, 3000);
      });
    }
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("feedback is write-only and requires an active contributor with a handle", async () => {
    const getRes = await fetch(`${workerOrigin}/api/v1/feedback`, {
      headers: { Authorization: `Bearer ${ALICE_TOKEN}` },
    });
    assert.equal(getRes.status, 405);

    const anonymous = await fetch(`${workerOrigin}/api/v1/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "hello" }),
    });
    assert.equal(anonymous.status, 401);
    assert.deepEqual(await anonymous.json(), { error: "unauthenticated" });

    const unknownToken = await postFeedback({ message: "hello" }, "fw_unknown");
    assert.equal(unknownToken.status, 401);
    assert.deepEqual(await unknownToken.json(), { error: "invalid_credential" });

    const noHandle = await postFeedback({ message: "hello" }, NO_HANDLE_TOKEN);
    assert.equal(noHandle.status, 403);
    assert.deepEqual(await noHandle.json(), { error: "missing_handle" });

    const suspended = await postFeedback({ message: "hello" }, SUSPENDED_TOKEN);
    assert.equal(suspended.status, 403);
    assert.deepEqual(await suspended.json(), { error: "suspended" });

    const crossSiteSession = await fetch(`${workerOrigin}/api/v1/feedback`, {
      method: "POST",
      headers: {
        Cookie: `fw_session=${ALICE_SESSION}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: "hello" }),
    });
    assert.equal(crossSiteSession.status, 403);
    assert.deepEqual(await crossSiteSession.json(), {
      error: "cross_site_forbidden",
    });

    const validSession = await fetch(`${workerOrigin}/api/v1/feedback`, {
      method: "POST",
      headers: {
        Cookie: `fw_session=${ALICE_SESSION}`,
        Origin: workerOrigin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: "  Session feedback  " }),
    });
    assert.equal(validSession.status, 201);
    const created = await validSession.json();
    assert.equal(typeof created.id, "number");
    assert.equal(typeof created.createdAt, "number");

    const rows = runD1(
      `SELECT contributor_id, device_token_id, message, context FROM feedback WHERE id = ${created.id}`,
    )[0].results;
    assert.deepEqual(rows, [
      {
        contributor_id: "alice-id",
        device_token_id: null,
        message: "Session feedback",
        context: null,
      },
    ]);
  });

  test("validates content type, message, and context", async () => {
    const wrongType = await fetch(`${workerOrigin}/api/v1/feedback`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ALICE_TOKEN}`,
        "Content-Type": "text/plain",
      },
      body: "plain text",
    });
    assert.equal(wrongType.status, 400);
    assert.deepEqual(await wrongType.json(), {
      error: "unsupported_content_type",
    });

    for (const [payload, expectedError] of [
      ["[]", "invalid_request"],
      ["null", "invalid_request"],
      [{}, "invalid_message"],
      [{ message: 123 }, "invalid_message"],
      [{ message: "   \n\t  " }, "invalid_message"],
      [{ message: "a".repeat(16_385) }, "invalid_message"],
      [{ message: "ok", context: "not-an-object" }, "invalid_context"],
      [{ message: "ok", context: ["not-an-object"] }, "invalid_context"],
      [{ message: "ok", context: { data: "x".repeat(4_100) } }, "invalid_context"],
    ]) {
      const res = await postFeedback(payload);
      assert.equal(res.status, 400, JSON.stringify(payload));
      assert.deepEqual(await res.json(), { error: expectedError });
    }

    const withContext = await postFeedback(
      {
        message: "Search pagination cursor could include total count",
        context: { endpoint: "/api/v1/submissions", submissionId: 42 },
      },
      ALICE_REVOKABLE_TOKEN,
    );
    assert.equal(withContext.status, 201);
    const created = await withContext.json();

    const logoutRes = await fetch(`${workerOrigin}/api/v1/auth/device/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ALICE_REVOKABLE_TOKEN}` },
    });
    assert.equal(logoutRes.status, 200);

    const rows = runD1(
      `SELECT contributor_id, device_token_id, message, context FROM feedback WHERE id = ${created.id}`,
    )[0].results;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].contributor_id, "alice-id");
    assert.equal(rows[0].device_token_id, "alice-revokable-token");
    assert.equal(
      rows[0].message,
      "Search pagination cursor could include total count",
    );
    assert.deepEqual(JSON.parse(rows[0].context), {
      endpoint: "/api/v1/submissions",
      submissionId: 42,
    });
  });

  test("CLI fw feedback sends positional and stdin feedback with cliVersion context", async () => {
    const unauth = runCli(["feedback", "should fail without login", "--json"]);
    assert.equal(unauth.status, 1);
    assert.equal(JSON.parse(unauth.stderr).error, "unauthenticated");

    const configHome = join(tmpDir, "alice-config");
    const credDir = join(configHome, "frontierwatch");
    mkdirSync(credDir, { recursive: true });
    writeFileSync(
      join(credDir, "credentials.json"),
      JSON.stringify({
        [workerOrigin]: { token: ALICE_TOKEN, expiresAt: FAR_FUTURE },
      }),
    );

    const conflict = runCli(["feedback", "hello", "--stdin", "--json"], {
      configHome,
      input: "stdin body",
    });
    assert.equal(conflict.status, 1);
    assert.equal(JSON.parse(conflict.stderr).error, "invalid_arguments");

    const empty = runCli(["feedback", "   ", "--json"], { configHome });
    assert.equal(empty.status, 1);
    assert.equal(JSON.parse(empty.stderr).error, "invalid_message");

    const positional = runCli(
      ["feedback", "fw diff should support --name-only", "--json"],
      { configHome },
    );
    assert.equal(positional.status, 0, positional.stderr);
    const positionalResult = JSON.parse(positional.stdout);
    assert.equal(typeof positionalResult.id, "number");

    const piped = runCli(["feedback", "--stdin"], {
      configHome,
      input: "Line 1: docs typo\nLine 2: reproducible details\n",
    });
    assert.equal(piped.status, 0, piped.stderr);
    assert.match(piped.stdout.trim(), /^Feedback #\d+ sent\.$/);

    const rows = runD1(
      `SELECT id, contributor_id, device_token_id, message, context FROM feedback WHERE id >= ${positionalResult.id} ORDER BY id ASC`,
    )[0].results;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].contributor_id, "alice-id");
    assert.equal(rows[0].device_token_id, "alice-token");
    assert.equal(rows[0].message, "fw diff should support --name-only");
    assert.deepEqual(JSON.parse(rows[0].context), { cliVersion: CLI_VERSION });
    assert.equal(
      rows[1].message,
      "Line 1: docs typo\nLine 2: reproducible details",
    );
    assert.deepEqual(JSON.parse(rows[1].context), { cliVersion: CLI_VERSION });
  });

  test("enforces per-contributor hourly rate limit without blocking others", async () => {
    for (let i = 0; i < 10; i += 1) {
      const res = await postFeedback({ message: `Bob feedback ${i}` }, BOB_TOKEN);
      assert.equal(res.status, 201, `expected 201 on item ${i}`);
    }

    const limited = await postFeedback(
      { message: "Bob feedback 10" },
      BOB_TOKEN,
    );
    assert.equal(limited.status, 429);
    const limitedBody = await limited.json();
    assert.equal(limitedBody.error, "rate_limited");
    assert.equal(typeof limitedBody.retryAfterSeconds, "number");
    assert.ok(limitedBody.retryAfterSeconds >= 1);
    assert.equal(
      limited.headers.get("retry-after"),
      String(limitedBody.retryAfterSeconds),
    );

    const aliceStillAllowed = await postFeedback(
      { message: "Alice is not affected by Bob's rate limit" },
      ALICE_TOKEN,
    );
    assert.equal(aliceStillAllowed.status, 201);
  });
});
