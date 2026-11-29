import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(TESTS_DIR, "..");
const CLI_BIN = resolve(WEB_DIR, "../cli/dist/cli.js");
const WRANGLER_BIN = resolve(WEB_DIR, "node_modules/.bin/wrangler");

function sha256Base64Url(value) {
  return createHash("sha256")
    .update(value)
    .digest("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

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

function createFakeOAuthServer() {
  const issuedCodes = new Map();
  const issuedTokens = new Map();
  const authorizeRequests = [];
  let sequence = 0;

  const state = {
    nextGithubUser: { id: 1001, login: "Alice" },
    nextGoogleUser: { sub: "google-sub-1001" },
    nextError: null,
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (
      req.method === "GET" &&
      (url.pathname === "/github/authorize" ||
        url.pathname === "/google/authorize")
    ) {
      const provider = url.pathname.startsWith("/github") ? "github" : "google";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const oauthState = url.searchParams.get("state") ?? "";
      const codeChallenge = url.searchParams.get("code_challenge") ?? "";
      const codeChallengeMethod =
        url.searchParams.get("code_challenge_method") ?? "";
      const scope = url.searchParams.get("scope");

      authorizeRequests.push({
        provider,
        scope,
        codeChallengeMethod,
      });

      const callbackUrl = new URL(redirectUri);
      callbackUrl.searchParams.set("state", oauthState);

      if (state.nextError) {
        callbackUrl.searchParams.set("error", state.nextError);
        state.nextError = null;
      } else {
        sequence += 1;
        const code = `${provider}-code-${sequence}`;
        const profile =
          provider === "github"
            ? { ...state.nextGithubUser }
            : { ...state.nextGoogleUser };
        issuedCodes.set(code, {
          provider,
          codeChallenge,
          profile,
        });
        callbackUrl.searchParams.set("code", code);
      }

      res.writeHead(302, { Location: callbackUrl.toString() });
      res.end();
      return;
    }

    if (
      req.method === "POST" &&
      (url.pathname === "/github/token" || url.pathname === "/google/token")
    ) {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const code = params.get("code") ?? "";
      const codeVerifier = params.get("code_verifier") ?? "";
      const record = issuedCodes.get(code);

      if (!record || sha256Base64Url(codeVerifier) !== record.codeChallenge) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }

      issuedCodes.delete(code);
      const accessToken = `provider-access-${code}`;
      issuedTokens.set(accessToken, record.profile);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access_token: accessToken, token_type: "bearer" }));
      return;
    }

    if (
      req.method === "GET" &&
      (url.pathname === "/github/user" || url.pathname === "/google/userinfo")
    ) {
      const authorization = req.headers.authorization ?? "";
      const token = authorization.replace(/^Bearer /, "");
      const profile = issuedTokens.get(token);
      if (!profile) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(profile));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  return { server, state, authorizeRequests };
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  capture(response) {
    const setCookies = response.headers.getSetCookie();
    for (const raw of setCookies) {
      const [pair, ...attrs] = raw.split(";").map((part) => part.trim());
      const separator = pair.indexOf("=");
      if (separator === -1) {
        continue;
      }
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      const expired = attrs.some(
        (attr) => attr.toLowerCase() === "max-age=0",
      );
      if (expired || value === "") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  header() {
    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  get(name) {
    return this.cookies.get(name);
  }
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

describe("auth and device login integration", () => {
  let tmpDir;
  let persistDir;
  let workerOrigin;
  let workerProcess;
  let workerLogs;
  let fakeOAuth;
  let fakePort;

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

  async function oauthFlow(provider, jar, options = {}) {
    const startUrl = new URL(`${workerOrigin}/auth/${provider}`);
    if (options.intent) {
      startUrl.searchParams.set("intent", options.intent);
    }
    if (options.returnTo) {
      startUrl.searchParams.set("returnTo", options.returnTo);
    }

    const startRes = await fetch(startUrl, {
      redirect: "manual",
      headers: jar.header() ? { Cookie: jar.header() } : {},
    });
    jar.capture(startRes);
    assert.equal(startRes.status, 302);

    const authorizeLocation = startRes.headers.get("location");
    assert.ok(authorizeLocation);

    const providerRes = await fetch(authorizeLocation, { redirect: "manual" });
    assert.equal(providerRes.status, 302);
    const callbackLocation = providerRes.headers.get("location");
    assert.ok(callbackLocation);

    const callbackRes = await fetch(callbackLocation, {
      redirect: "manual",
      headers: jar.header() ? { Cookie: jar.header() } : {},
    });
    jar.capture(callbackRes);
    return callbackRes;
  }

  async function signInAndOnboard(provider, profile, handle) {
    const jar = new CookieJar();
    if (provider === "github") {
      fakeOAuth.state.nextGithubUser = profile;
    } else {
      fakeOAuth.state.nextGoogleUser = profile;
    }
    const callbackRes = await oauthFlow(provider, jar);
    assert.equal(callbackRes.status, 302);

    const onboardingRes = await fetch(`${workerOrigin}/onboarding`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({ handle }),
    });
    assert.equal(onboardingRes.status, 200);
    return jar;
  }

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "fw-auth-test-"));
    persistDir = join(tmpDir, "wrangler-state");
    workerLogs = [];

    fakeOAuth = createFakeOAuthServer();
    await new Promise((resolveListen) => {
      fakeOAuth.server.listen(0, "127.0.0.1", resolveListen);
    });
    const fakeAddress = fakeOAuth.server.address();
    assert.ok(fakeAddress && typeof fakeAddress !== "string");
    fakePort = fakeAddress.port;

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

    const workerPort = await findFreePort();
    workerOrigin = `http://127.0.0.1:${workerPort}`;
    const fakeOrigin = `http://127.0.0.1:${fakePort}`;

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
        "--var",
        `GITHUB_AUTHORIZE_URL:${fakeOrigin}/github/authorize`,
        "--var",
        `GITHUB_TOKEN_URL:${fakeOrigin}/github/token`,
        "--var",
        `GITHUB_USER_URL:${fakeOrigin}/github/user`,
        "--var",
        `GOOGLE_AUTHORIZE_URL:${fakeOrigin}/google/authorize`,
        "--var",
        `GOOGLE_TOKEN_URL:${fakeOrigin}/google/token`,
        "--var",
        `GOOGLE_USERINFO_URL:${fakeOrigin}/google/userinfo`,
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
    if (fakeOAuth) {
      await new Promise((resolveClose) => {
        fakeOAuth.server.close(resolveClose);
      });
    }
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("OAuth scopes, state checks, cancellation, and onboarding flow", async () => {
    const missingStateRes = await fetch(
      `${workerOrigin}/auth/github/callback?code=abc`,
      { redirect: "manual" },
    );
    assert.equal(missingStateRes.status, 400);

    const mismatchJar = new CookieJar();
    const startMismatch = await fetch(`${workerOrigin}/auth/github`, {
      redirect: "manual",
    });
    mismatchJar.capture(startMismatch);
    const mismatchedRes = await fetch(
      `${workerOrigin}/auth/github/callback?code=abc&state=wrong-state`,
      {
        redirect: "manual",
        headers: { Cookie: mismatchJar.header() },
      },
    );
    assert.equal(mismatchedRes.status, 400);

    const cancelJar = new CookieJar();
    fakeOAuth.state.nextError = "access_denied";
    const cancelRes = await oauthFlow("github", cancelJar);
    assert.equal(cancelRes.status, 302);
    assert.equal(cancelRes.headers.get("location"), "/login");

    const jar = new CookieJar();
    fakeOAuth.state.nextGithubUser = { id: 2001, login: "Alice-Dev" };
    const firstCallback = await oauthFlow("github", jar, {
      returnTo: "/device?code=ABCD-EFGH",
    });
    assert.equal(firstCallback.status, 302);
    const onboardingLocation = firstCallback.headers.get("location");
    assert.ok(onboardingLocation);
    const onboardingUrl = new URL(onboardingLocation, workerOrigin);
    assert.equal(onboardingUrl.pathname, "/onboarding");
    assert.equal(onboardingUrl.searchParams.get("suggested"), "alice-dev");
    assert.equal(
      onboardingUrl.searchParams.get("returnTo"),
      "/device?code=ABCD-EFGH",
    );

    const lastAuthReq = fakeOAuth.authorizeRequests.at(-1);
    assert.equal(lastAuthReq.provider, "github");
    assert.equal(lastAuthReq.scope, null);
    assert.equal(lastAuthReq.codeChallengeMethod, "S256");

    const meWithoutHandle = await fetch(`${workerOrigin}/api/me`, {
      headers: { Cookie: jar.header() },
    });
    assert.equal(meWithoutHandle.status, 403);

    const deviceGetNoHandle = await fetch(`${workerOrigin}/device?code=WXYZ-2345`, {
      redirect: "manual",
      headers: { Cookie: jar.header() },
    });
    assert.equal(deviceGetNoHandle.status, 302);
    assert.equal(
      deviceGetNoHandle.headers.get("location"),
      `/onboarding?returnTo=${encodeURIComponent("/device?code=WXYZ-2345")}`,
    );

    const devicePostNoHandle = await fetch(`${workerOrigin}/device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({ userCode: "WXYZ-2345", decision: "approve" }),
    });
    assert.equal(devicePostNoHandle.status, 403);

    for (const [handle, error] of [
      ["jz", "invalid_format"],
      ["-bad-", "invalid_format"],
      ["anthropic", "reserved"],
    ]) {
      const response = await fetch(`${workerOrigin}/onboarding`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: workerOrigin,
          Cookie: jar.header(),
        },
        body: JSON.stringify({ handle }),
      });
      assert.equal(response.status, 400, handle);
      assert.deepEqual(await response.json(), { error }, handle);
    }

    const validHandle = await fetch(`${workerOrigin}/onboarding`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({ handle: "alice-dev" }),
    });
    assert.equal(validHandle.status, 200);

    const secondHandleAttempt = await fetch(`${workerOrigin}/onboarding`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({ handle: "alice-other" }),
    });
    assert.equal(secondHandleAttempt.status, 409);

    const meRes = await fetch(`${workerOrigin}/api/me`, {
      headers: { Cookie: jar.header() },
    });
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.handle, "alice-dev");

    const secondLoginJar = new CookieJar();
    fakeOAuth.state.nextGithubUser = { id: 2001, login: "Alice-Dev" };
    const secondCallback = await oauthFlow("github", secondLoginJar);
    assert.equal(secondCallback.status, 302);
    assert.equal(secondCallback.headers.get("location"), "/");

    const secondMeRes = await fetch(`${workerOrigin}/api/me`, {
      headers: { Cookie: secondLoginJar.header() },
    });
    assert.equal(secondMeRes.status, 200);
    const secondMeData = await secondMeRes.json();
    assert.equal(secondMeData.id, meData.id);
    assert.equal(secondMeData.handle, "alice-dev");

    const bobJar = new CookieJar();
    fakeOAuth.state.nextGithubUser = { id: 2002, login: "admin" };
    const bobCallback = await oauthFlow("github", bobJar);
    const bobOnboardingUrl = new URL(
      bobCallback.headers.get("location"),
      workerOrigin,
    );
    assert.equal(bobOnboardingUrl.pathname, "/onboarding");
    assert.equal(bobOnboardingUrl.searchParams.get("suggested"), null);

    const takenHandle = await fetch(`${workerOrigin}/onboarding`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: bobJar.header(),
      },
      body: JSON.stringify({ handle: "alice-dev" }),
    });
    assert.equal(takenHandle.status, 409);
  });

  test("provider linking succeeds for unused identity and fails when owned by another contributor", async () => {
    const aliceJar = await signInAndOnboard(
      "github",
      { id: 3001, login: "link-alice" },
      "link-alice",
    );
    const aliceMe = await (
      await fetch(`${workerOrigin}/api/me`, {
        headers: { Cookie: aliceJar.header() },
      })
    ).json();

    fakeOAuth.state.nextGoogleUser = { sub: "google-alice-3001" };
    const linkRes = await oauthFlow("google", aliceJar, {
      intent: "link",
      returnTo: "/account",
    });
    assert.equal(linkRes.status, 302);
    assert.equal(linkRes.headers.get("location"), "/account");

    const googleAuthReq = fakeOAuth.authorizeRequests.at(-1);
    assert.equal(googleAuthReq.provider, "google");
    assert.equal(googleAuthReq.scope, "openid");

    const googleSignInJar = new CookieJar();
    fakeOAuth.state.nextGoogleUser = { sub: "google-alice-3001" };
    const googleCallback = await oauthFlow("google", googleSignInJar);
    assert.equal(googleCallback.status, 302);
    const googleMe = await (
      await fetch(`${workerOrigin}/api/me`, {
        headers: { Cookie: googleSignInJar.header() },
      })
    ).json();
    assert.equal(googleMe.id, aliceMe.id);

    const bobJar = await signInAndOnboard(
      "github",
      { id: 3002, login: "link-bob" },
      "link-bob",
    );
    fakeOAuth.state.nextGoogleUser = { sub: "google-alice-3001" };
    const conflictRes = await oauthFlow("google", bobJar, {
      intent: "link",
      returnTo: "/account",
    });
    assert.equal(conflictRes.status, 409);

    const verifyGoogleStillAliceJar = new CookieJar();
    fakeOAuth.state.nextGoogleUser = { sub: "google-alice-3001" };
    await oauthFlow("google", verifyGoogleStillAliceJar);
    const verifyMe = await (
      await fetch(`${workerOrigin}/api/me`, {
        headers: { Cookie: verifyGoogleStillAliceJar.header() },
      })
    ).json();
    assert.equal(verifyMe.id, aliceMe.id);
  });

  test("device flow states, credentials, cross-origin, suspension, and token isolation", async () => {
    const jar = await signInAndOnboard(
      "github",
      { id: 4001, login: "device-owner" },
      "device-owner",
    );

    const unauthAccount = await fetch(`${workerOrigin}/account`, {
      redirect: "manual",
    });
    assert.equal(unauthAccount.status, 302);
    assert.equal(
      unauthAccount.headers.get("location"),
      "/login?returnTo=%2Faccount",
    );

    const unauthDevice = await fetch(`${workerOrigin}/device?code=ABCD-EFGH`, {
      redirect: "manual",
    });
    assert.equal(unauthDevice.status, 302);
    assert.equal(
      unauthDevice.headers.get("location"),
      `/login?returnTo=${encodeURIComponent("/device?code=ABCD-EFGH")}`,
    );

    const unauthMe = await fetch(`${workerOrigin}/api/me`);
    assert.equal(unauthMe.status, 401);

    const malformedAuth = await fetch(`${workerOrigin}/api/me`, {
      headers: { Authorization: "Basic dGVzdDp0ZXN0" },
    });
    assert.equal(malformedAuth.status, 401);

    const unknownBearerWithCookie = await fetch(`${workerOrigin}/api/me`, {
      headers: {
        Authorization: "Bearer fw_does_not_exist",
        Cookie: jar.header(),
      },
    });
    assert.equal(unknownBearerWithCookie.status, 401);

    const crossOriginLogout = await fetch(`${workerOrigin}/auth/logout`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        Cookie: jar.header(),
      },
    });
    assert.equal(crossOriginLogout.status, 403);

    const missingOriginLogout = await fetch(`${workerOrigin}/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: jar.header(),
      },
    });
    assert.equal(missingOriginLogout.status, 403);

    const start1 = await (
      await fetch(`${workerOrigin}/auth/device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "workstation-1" }),
      })
    ).json();
    assert.match(start1.userCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const pendingPoll = await (
      await fetch(`${workerOrigin}/auth/device/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: start1.deviceCode }),
      })
    ).json();
    assert.equal(pendingPoll.status, "authorization_pending");

    const deviceGet = await fetch(
      `${workerOrigin}/device?code=${encodeURIComponent(start1.userCode)}`,
      { headers: { Cookie: jar.header() } },
    );
    assert.equal(deviceGet.status, 200);

    const stillPendingPoll = await (
      await fetch(`${workerOrigin}/auth/device/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: start1.deviceCode }),
      })
    ).json();
    assert.equal(stillPendingPoll.status, "authorization_pending");

    const crossOriginApprove = await fetch(`${workerOrigin}/device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
        Cookie: jar.header(),
      },
      body: JSON.stringify({ userCode: start1.userCode, decision: "approve" }),
    });
    assert.equal(crossOriginApprove.status, 403);

    const approveRes = await fetch(`${workerOrigin}/device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({ userCode: start1.userCode, decision: "approve" }),
    });
    assert.equal(approveRes.status, 200);
    assert.equal((await approveRes.json()).status, "approved");

    const claim1 = await (
      await fetch(`${workerOrigin}/auth/device/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: start1.deviceCode }),
      })
    ).json();
    assert.equal(claim1.status, "approved");
    assert.ok(claim1.token.startsWith("fw_"));
    assert.equal(claim1.handle, "device-owner");

    const claimAgain = await (
      await fetch(`${workerOrigin}/auth/device/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: start1.deviceCode }),
      })
    ).json();
    assert.equal(claimAgain.status, "expired_token");

    const bearerMe = await fetch(`${workerOrigin}/api/me`, {
      headers: { Authorization: `Bearer ${claim1.token}` },
    });
    assert.equal(bearerMe.status, 200);
    assert.equal((await bearerMe.json()).handle, "device-owner");

    const bearerOnAccount = await fetch(`${workerOrigin}/account`, {
      headers: { Authorization: `Bearer ${claim1.token}` },
    });
    assert.equal(bearerOnAccount.status, 403);

    const bearerOnRevoke = await fetch(
      `${workerOrigin}/account/devices/some-id/revoke`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${claim1.token}` },
      },
    );
    assert.equal(bearerOnRevoke.status, 403);

    const bearerOnDeviceGet = await fetch(`${workerOrigin}/device`, {
      headers: { Authorization: `Bearer ${claim1.token}` },
    });
    assert.equal(bearerOnDeviceGet.status, 403);

    const bearerOnDevicePost = await fetch(`${workerOrigin}/device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${claim1.token}`,
      },
      body: JSON.stringify({ userCode: "ABCD-EFGH", decision: "approve" }),
    });
    assert.equal(bearerOnDevicePost.status, 403);

    const startDeny = await (
      await fetch(`${workerOrigin}/auth/device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "untrusted-machine" }),
      })
    ).json();
    const denyRes = await fetch(`${workerOrigin}/device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({ userCode: startDeny.userCode, decision: "deny" }),
    });
    assert.equal(denyRes.status, 200);
    assert.equal((await denyRes.json()).status, "denied");

    const deniedPoll = await (
      await fetch(`${workerOrigin}/auth/device/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: startDeny.deviceCode }),
      })
    ).json();
    assert.equal(deniedPoll.status, "access_denied");

    const startExpired = await (
      await fetch(`${workerOrigin}/auth/device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "expired-machine" }),
      })
    ).json();
    runD1(
      `UPDATE device_authorizations SET expires_at = ${Date.now() - 1000} WHERE user_code = '${startExpired.userCode}'`,
    );

    const approveExpired = await fetch(`${workerOrigin}/device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({
        userCode: startExpired.userCode,
        decision: "approve",
      }),
    });
    assert.equal(approveExpired.status, 410);

    const pollExpired = await (
      await fetch(`${workerOrigin}/auth/device/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: startExpired.deviceCode }),
      })
    ).json();
    assert.equal(pollExpired.status, "expired_token");

    runD1(
      "UPDATE contributors SET suspended = 1 WHERE handle = 'device-owner'",
    );

    const suspendedCookieMe = await fetch(`${workerOrigin}/api/me`, {
      headers: { Cookie: jar.header() },
    });
    assert.equal(suspendedCookieMe.status, 403);

    const suspendedBearerMe = await fetch(`${workerOrigin}/api/me`, {
      headers: { Authorization: `Bearer ${claim1.token}` },
    });
    assert.equal(suspendedBearerMe.status, 403);

    const suspendedLoginJar = new CookieJar();
    fakeOAuth.state.nextGithubUser = { id: 4001, login: "device-owner" };
    const suspendedCallback = await oauthFlow("github", suspendedLoginJar);
    assert.equal(suspendedCallback.status, 403);

    runD1(
      "UPDATE contributors SET suspended = 0 WHERE handle = 'device-owner'",
    );

    const restoredCookieMe = await fetch(`${workerOrigin}/api/me`, {
      headers: { Cookie: jar.header() },
    });
    assert.equal(restoredCookieMe.status, 200);

    const restoredBearerMe = await fetch(`${workerOrigin}/api/me`, {
      headers: { Authorization: `Bearer ${claim1.token}` },
    });
    assert.equal(restoredBearerMe.status, 200);

    const start2 = await (
      await fetch(`${workerOrigin}/auth/device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "workstation-2" }),
      })
    ).json();
    await fetch(`${workerOrigin}/device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({ userCode: start2.userCode, decision: "approve" }),
    });
    const claim2 = await (
      await fetch(`${workerOrigin}/auth/device/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: start2.deviceCode }),
      })
    ).json();

    const logoutDevice1 = await fetch(`${workerOrigin}/auth/device/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${claim1.token}` },
    });
    assert.equal(logoutDevice1.status, 200);

    const device1AfterLogout = await fetch(`${workerOrigin}/api/me`, {
      headers: { Authorization: `Bearer ${claim1.token}` },
    });
    assert.equal(device1AfterLogout.status, 401);

    const device2StillValid = await fetch(`${workerOrigin}/api/me`, {
      headers: { Authorization: `Bearer ${claim2.token}` },
    });
    assert.equal(device2StillValid.status, 200);

    const token2Hash = sha256Hex(claim2.token);
    const token2Query = runD1(
      `SELECT id, last_used_at FROM device_tokens WHERE token_hash = '${token2Hash}'`,
    );
    const token2Row = token2Query[0]?.results?.[0];
    assert.ok(token2Row);
    assert.equal(typeof token2Row.last_used_at, "number");

    const accountHtmlRes = await fetch(`${workerOrigin}/account`, {
      headers: { Cookie: jar.header() },
    });
    assert.equal(accountHtmlRes.status, 200);
    const accountHtml = await accountHtmlRes.text();
    assert.match(accountHtml, /workstation-2/);

    const crossOriginRevoke = await fetch(
      `${workerOrigin}/account/devices/${token2Row.id}/revoke`,
      {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          Cookie: jar.header(),
        },
      },
    );
    assert.equal(crossOriginRevoke.status, 403);

    const revokeRes = await fetch(
      `${workerOrigin}/account/devices/${token2Row.id}/revoke`,
      {
        method: "POST",
        headers: {
          Origin: workerOrigin,
          Cookie: jar.header(),
        },
      },
    );
    assert.equal(revokeRes.status, 200);

    const revokedDevice2 = await fetch(`${workerOrigin}/api/me`, {
      headers: { Authorization: `Bearer ${claim2.token}` },
    });
    assert.equal(revokedDevice2.status, 401);

    const start3 = await (
      await fetch(`${workerOrigin}/auth/device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "workstation-3" }),
      })
    ).json();
    await fetch(`${workerOrigin}/device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({ userCode: start3.userCode, decision: "approve" }),
    });
    const claim3 = await (
      await fetch(`${workerOrigin}/auth/device/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: start3.deviceCode }),
      })
    ).json();
    const token3Hash = sha256Hex(claim3.token);
    runD1(
      `UPDATE device_tokens SET expires_at = ${Date.now() - 1000} WHERE token_hash = '${token3Hash}'`,
    );
    const expiredDevice3 = await fetch(`${workerOrigin}/api/me`, {
      headers: { Authorization: `Bearer ${claim3.token}` },
    });
    assert.equal(expiredDevice3.status, 401);

    const sessionCookie = jar.get("fw_session");
    assert.ok(sessionCookie);
    const sessionHash = sha256Hex(sessionCookie);
    runD1(
      `UPDATE sessions SET expires_at = ${Date.now() - 1000} WHERE token_hash = '${sessionHash}'`,
    );
    const expiredSessionRes = await fetch(`${workerOrigin}/api/me`, {
      headers: { Cookie: jar.header() },
    });
    assert.equal(expiredSessionRes.status, 401);

    const freshJar = new CookieJar();
    fakeOAuth.state.nextGithubUser = { id: 4001, login: "device-owner" };
    await oauthFlow("github", freshJar);
    const oldSessionHeader = freshJar.header();
    const logoutRes = await fetch(`${workerOrigin}/auth/logout`, {
      method: "POST",
      headers: {
        Origin: workerOrigin,
        Cookie: oldSessionHeader,
      },
    });
    assert.equal(logoutRes.status, 200);
    const revokedSessionRes = await fetch(`${workerOrigin}/api/me`, {
      headers: { Cookie: oldSessionHeader },
    });
    assert.equal(revokedSessionRes.status, 401);
  });

  test("CLI end-to-end: fw login -> fw whoami -> fw logout", async () => {
    const jar = await signInAndOnboard(
      "github",
      { id: 5001, login: "cli-tester" },
      "cli-tester",
    );

    const xdgDir = join(tmpDir, "xdg-config");
    const cliEnv = {
      ...process.env,
      XDG_CONFIG_HOME: xdgDir,
      FW_ORIGIN: workerOrigin,
      FW_NO_BROWSER: "1",
    };

    const loginProcess = spawn(
      process.execPath,
      [CLI_BIN, "login", "--label", "test-laptop"],
      {
        env: cliEnv,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let loginStdout = "";
    let loginStderr = "";
    const userCodePromise = new Promise((resolveCode, rejectCode) => {
      loginProcess.stdout.on("data", (chunk) => {
        loginStdout += chunk.toString("utf8");
        const match = /enter code:\s+([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(loginStdout);
        if (match && match[1]) {
          resolveCode(match[1]);
        }
      });
      loginProcess.stderr.on("data", (chunk) => {
        loginStderr += chunk.toString("utf8");
      });
      loginProcess.once("exit", (code) => {
        rejectCode(
          new Error(`fw login exited (${code}) before printing code: ${loginStderr}`),
        );
      });
    });

    const userCode = await userCodePromise;

    const approveRes = await fetch(`${workerOrigin}/device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: workerOrigin,
        Cookie: jar.header(),
      },
      body: JSON.stringify({ userCode, decision: "approve" }),
    });
    assert.equal(approveRes.status, 200);

    const loginExitCode = await new Promise((resolveExit) => {
      loginProcess.once("exit", resolveExit);
    });
    assert.equal(loginExitCode, 0, `fw login failed: ${loginStderr}`);
    assert.match(loginStdout, /Signed in as @cli-tester/);

    const credentialsFile = join(xdgDir, "frontierwatch", "credentials.json");
    assert.ok(existsSync(credentialsFile));
    assert.equal(statSync(credentialsFile).mode & 0o777, 0o600);

    const whoamiOutput = execFileSync(process.execPath, [CLI_BIN, "whoami"], {
      env: cliEnv,
      encoding: "utf8",
    });
    assert.equal(whoamiOutput.trim(), "cli-tester");

    const logoutOutput = execFileSync(process.execPath, [CLI_BIN, "logout"], {
      env: cliEnv,
      encoding: "utf8",
    });
    assert.match(logoutOutput, /Signed out/);

    const whoamiAfterLogout = spawn(process.execPath, [CLI_BIN, "whoami"], {
      env: cliEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const whoamiExitCode = await new Promise((resolveExit) => {
      whoamiAfterLogout.once("exit", resolveExit);
    });
    assert.notEqual(whoamiExitCode, 0);
  });
});
