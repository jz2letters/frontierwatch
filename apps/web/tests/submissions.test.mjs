import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(TESTS_DIR, "..");
const CLI_BIN = resolve(WEB_DIR, "../cli/dist/cli.js");
const WRANGLER_BIN = resolve(WEB_DIR, "node_modules/.bin/wrangler");
const FAR_FUTURE = Date.now() + 365 * 24 * 60 * 60 * 1000;

const ALICE_TOKEN = "fw_alice-submissions-token";
const BOB_TOKEN = "fw_bob-submissions-token";
const NO_HANDLE_TOKEN = "fw_no-handle-submissions-token";
const SUSPENDED_TOKEN = "fw_suspended-submissions-token";
const ALICE_SESSION = "alice-submissions-session";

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

function submissionForm(files, metadata) {
  const form = new FormData();
  if (metadata !== undefined) {
    form.append(
      "metadata",
      typeof metadata === "string" ? metadata : JSON.stringify(metadata),
    );
  }
  for (const file of files) {
    form.append(
      `file:${file.path}`,
      new Blob([file.content], file.type === undefined ? {} : { type: file.type }),
      file.path.split("/").at(-1) || "file",
    );
  }
  return form;
}

const README = { path: "README.md", content: "# Findings\n", type: "text/markdown" };

describe("submission publication and retrieval", () => {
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

  function countRows(table) {
    return runD1(`SELECT COUNT(*) AS n FROM ${table}`)[0].results[0].n;
  }

  function publish(form, token = ALICE_TOKEN) {
    return fetch(`${workerOrigin}/api/v1/submissions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
  }

  async function expectRejected(form, expected) {
    const response = await publish(form);
    assert.equal(response.status, 400, JSON.stringify(expected));
    assert.deepEqual(await response.json(), expected);
  }

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "fw-submissions-test-"));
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
        `INSERT INTO contributors (id, handle, suspended, created_at) VALUES ('aaron-id', 'aaron', 0, ${now}), ('alice-id', 'alice', 0, ${now}), ('bob-id', 'bob', 0, ${now}), ('no-handle-id', NULL, 0, ${now}), ('suspended-id', 'suspended-one', 1, ${now})`,
        `INSERT INTO device_tokens (id, token_hash, contributor_id, label, created_at, expires_at) VALUES ('alice-token', '${sha256Hex(ALICE_TOKEN)}', 'alice-id', 'test', ${now}, ${FAR_FUTURE}), ('bob-token', '${sha256Hex(BOB_TOKEN)}', 'bob-id', 'test', ${now}, ${FAR_FUTURE}), ('no-handle-token', '${sha256Hex(NO_HANDLE_TOKEN)}', 'no-handle-id', 'test', ${now}, ${FAR_FUTURE}), ('suspended-token', '${sha256Hex(SUSPENDED_TOKEN)}', 'suspended-id', 'test', ${now}, ${FAR_FUTURE})`,
        `INSERT INTO sessions (token_hash, contributor_id, expires_at) VALUES ('${sha256Hex(ALICE_SESSION)}', 'alice-id', ${FAR_FUTURE})`,
      ].join("; "),
    );

    const workerPort = await findFreePort();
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

  test("publishing requires an active contributor with a handle and a same-origin browser session", async () => {
    const anonymous = await fetch(`${workerOrigin}/api/v1/submissions`, {
      method: "POST",
      body: submissionForm([README]),
    });
    assert.equal(anonymous.status, 401);
    assert.deepEqual(await anonymous.json(), { error: "unauthenticated" });

    const unknownToken = await publish(submissionForm([README]), "fw_unknown");
    assert.equal(unknownToken.status, 401);
    assert.deepEqual(await unknownToken.json(), { error: "invalid_credential" });

    const noHandle = await publish(submissionForm([README]), NO_HANDLE_TOKEN);
    assert.equal(noHandle.status, 403);
    assert.deepEqual(await noHandle.json(), { error: "missing_handle" });

    const suspended = await publish(submissionForm([README]), SUSPENDED_TOKEN);
    assert.equal(suspended.status, 403);
    assert.deepEqual(await suspended.json(), { error: "suspended" });

    const sessionWithoutOrigin = await fetch(`${workerOrigin}/api/v1/submissions`, {
      method: "POST",
      headers: { Cookie: `fw_session=${ALICE_SESSION}` },
      body: submissionForm([README]),
    });
    assert.equal(sessionWithoutOrigin.status, 403);
    assert.deepEqual(await sessionWithoutOrigin.json(), { error: "cross_site_forbidden" });

    const sessionCrossOrigin = await fetch(`${workerOrigin}/api/v1/submissions`, {
      method: "POST",
      headers: { Cookie: `fw_session=${ALICE_SESSION}`, Origin: "https://evil.example" },
      body: submissionForm([README]),
    });
    assert.equal(sessionCrossOrigin.status, 403);

    const jsonBody = await fetch(`${workerOrigin}/api/v1/submissions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ALICE_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ files: [] }),
    });
    assert.equal(jsonBody.status, 400);
    assert.deepEqual(await jsonBody.json(), { error: "unsupported_content_type" });

    assert.equal(countRows("submissions"), 0);

    const sessionSameOrigin = await fetch(`${workerOrigin}/api/v1/submissions`, {
      method: "POST",
      headers: { Cookie: `fw_session=${ALICE_SESSION}`, Origin: workerOrigin },
      body: submissionForm([README], { title: "From the browser" }),
    });
    assert.equal(sessionSameOrigin.status, 201);
    const created = await sessionSameOrigin.json();
    assert.equal(created.createdBy, "alice");
    assert.equal(created.title, "From the browser");
  });

  test("invalid directories, parts, and metadata are rejected without committing anything", async () => {
    const submissionsBefore = countRows("submissions");
    const filesBefore = countRows("submission_files");

    await expectRejected(submissionForm([]), { error: "missing_readme" });
    await expectRejected(
      submissionForm([{ path: "readme.md", content: "lowercase" }]),
      { error: "missing_readme" },
    );
    await expectRejected(
      submissionForm([{ path: "docs/README.md", content: "nested" }]),
      { error: "missing_readme" },
    );

    const boundary = "fw-test-boundary";
    const escapedBackslash = await fetch(`${workerOrigin}/api/v1/submissions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ALICE_TOKEN}`,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body: [
        `--${boundary}`,
        'Content-Disposition: form-data; name="file:README.md"; filename="README.md"',
        "",
        "# Findings",
        `--${boundary}`,
        'Content-Disposition: form-data; name="file:docs\\\\notes.md"; filename="notes.md"',
        "",
        "x",
        `--${boundary}--`,
        "",
      ].join("\r\n"),
    });
    assert.equal(escapedBackslash.status, 400);
    assert.deepEqual(await escapedBackslash.json(), { error: "invalid_path", path: "docs\\notes.md" });

    for (const path of [
      "/README.md",
      "docs//notes.md",
      "docs/",
      "./notes.md",
      "docs/../notes.md",
      "..",
      "",
    ]) {
      await expectRejected(
        submissionForm([README, { path, content: "x" }]),
        { error: "invalid_path", path },
      );
    }

    await expectRejected(
      submissionForm([README, { path: "README.md", content: "again" }]),
      { error: "duplicate_path", path: "README.md" },
    );
    await expectRejected(
      submissionForm([
        README,
        { path: "notes/café.md", content: "composed" },
        { path: "notes/café.md", content: "decomposed" },
      ]),
      { error: "duplicate_path", path: "notes/café.md" },
    );

    await expectRejected(
      submissionForm([README, { path: "docs", content: "file" }, { path: "docs/a.md", content: "child" }]),
      { error: "path_conflict", path: "docs/a.md" },
    );
    await expectRejected(
      submissionForm([README, { path: "a/b/c.md", content: "child" }, { path: "a/b", content: "file" }]),
      { error: "path_conflict", path: "a/b/c.md" },
    );

    const unknownPart = submissionForm([README]);
    unknownPart.append("title", "not a known part");
    await expectRejected(unknownPart, { error: "invalid_part", part: "title" });

    const textFilePart = submissionForm([]);
    textFilePart.append("file:README.md", "# sent as text, not binary");
    await expectRejected(textFilePart, { error: "invalid_part", part: "file:README.md" });

    const binaryMetadata = submissionForm([README]);
    binaryMetadata.append("metadata", new Blob(["{}"]), "metadata.json");
    await expectRejected(binaryMetadata, { error: "invalid_part", part: "metadata" });

    const duplicateMetadata = submissionForm([README], {});
    duplicateMetadata.append("metadata", "{}");
    await expectRejected(duplicateMetadata, { error: "invalid_part", part: "metadata" });

    for (const metadata of [
      [],
      "{not json",
      "null",
      { title: 42 },
      { references: "1" },
      { references: [0] },
      { references: [1.5] },
      { references: ["1"] },
      { references: [1, 1] },
    ]) {
      await expectRejected(submissionForm([README], metadata), { error: "invalid_metadata" });
    }

    await expectRejected(
      submissionForm([README], { references: [999_999] }),
      { error: "unknown_reference" },
    );

    assert.equal(countRows("submissions"), submissionsBefore);
    assert.equal(countRows("submission_files"), filesBefore);
  });

  test("a published directory round-trips through detail and file downloads", async () => {
    const files = [
      README,
      { path: "data/results.csv", content: "model,score\na,1\n", type: "text/csv" },
      { path: "notes/café.md", content: "normalized to NFC", type: "text/markdown" },
      { path: "docs/100%.md", content: "percent in name", type: "text/markdown" },
      { path: "docs/my file (1).txt", content: "spaces and parentheses", type: "text/plain" },
      { path: "copies/readme-copy.md", content: README.content, type: "text/markdown" },
      { path: "empty.bin", content: "" },
    ];

    const response = await publish(
      submissionForm(files, { title: "  Frontier eval results  " }),
    );
    assert.equal(response.status, 201);
    const created = await response.json();
    assert.equal(response.headers.get("location"), `/api/v1/submissions/${created.id}`);

    assert.deepEqual(Object.keys(created), [
      "id",
      "title",
      "createdBy",
      "createdBySuspended",
      "createdAt",
      "fileCount",
      "totalBytes",
      "referenceCount",
      "referencedByCount",
      "references",
      "referencedBy",
      "entries",
      "entriesTruncated",
    ]);
    assert.equal(created.title, "Frontier eval results");
    assert.equal(created.createdBy, "alice");
    assert.equal(created.createdBySuspended, false);
    assert.equal(typeof created.createdAt, "number");
    assert.equal(created.fileCount, files.length);
    assert.equal(
      created.totalBytes,
      files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0),
    );
    assert.equal(created.referenceCount, 0);
    assert.equal(created.referencedByCount, 0);
    assert.deepEqual(created.references, []);
    assert.deepEqual(created.referencedBy, []);
    assert.equal(created.entriesTruncated, false);
    assert.deepEqual(
      created.entries.map((entry) => ({
        type: entry.type,
        path: entry.path,
      })),
      [
        { type: "file", path: "README.md" },
        { type: "dir", path: "copies/" },
        { type: "dir", path: "data/" },
        { type: "dir", path: "docs/" },
        { type: "file", path: "empty.bin" },
        { type: "dir", path: "notes/" },
      ],
    );

    const detail = await fetch(`${workerOrigin}/api/v1/submissions/${created.id}`);
    assert.equal(detail.status, 200);
    assert.deepEqual(await detail.json(), created);

    const detailWithReadme = await (
      await fetch(`${workerOrigin}/api/v1/submissions/${created.id}?include=readme`)
    ).json();
    assert.equal(detailWithReadme.readme, README.content);
    assert.equal(detailWithReadme.readmeTruncated, false);

    const badInclude = await fetch(
      `${workerOrigin}/api/v1/submissions/${created.id}?include=files`,
    );
    assert.equal(badInclude.status, 400);
    assert.deepEqual(await badInclude.json(), { error: "invalid_query" });

    const allFilesRes = await fetch(
      `${workerOrigin}/api/v1/submissions/${created.id}/files?recursive=true`,
    );
    const allFilesPage = await allFilesRes.json();
    assert.equal(allFilesRes.status, 200, JSON.stringify(allFilesPage));
    assert.equal(allFilesPage.submissionId, created.id);
    assert.equal(allFilesPage.prefix, "");
    assert.equal(allFilesPage.recursive, true);
    assert.equal(allFilesPage.nextAfter, null);

    const expectedFiles = files
      .map((file) => ({
        type: "file",
        path: file.path.normalize("NFC"),
        mediaType: file.type ?? "application/octet-stream",
        bytes: Buffer.byteLength(file.content),
        sha256: sha256Hex(file.content),
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    assert.deepEqual(
      allFilesPage.entries.map(({ url, ...file }) => file),
      expectedFiles,
    );
    for (const file of allFilesPage.entries) {
      assert.deepEqual(Object.keys(file), [
        "type",
        "path",
        "url",
        "mediaType",
        "bytes",
        "sha256",
      ]);
      assert.equal(
        file.url,
        `${workerOrigin}/api/v1/submissions/${created.id}/files/${file.path.split("/").map(encodeURIComponent).join("/")}`,
      );
    }

    for (const file of allFilesPage.entries) {
      const head = await fetch(file.url, { method: "HEAD" });
      assert.equal(head.status, 200, file.path);
      assert.equal(head.headers.get("content-type"), file.mediaType);
      assert.equal(head.headers.get("content-length"), String(file.bytes));
      assert.equal(head.headers.get("accept-ranges"), "bytes");
      assert.equal(head.headers.get("etag"), `"${file.sha256}"`);

      const download = await fetch(file.url);
      assert.equal(download.status, 200, file.path);
      const body = Buffer.from(await download.arrayBuffer());
      assert.equal(sha256Hex(body), file.sha256);
      assert.equal(body.length, file.bytes);
      assert.equal(download.headers.get("content-type"), file.mediaType);
      assert.equal(
        download.headers.get("content-disposition"),
        `attachment; filename*=UTF-8''${encodeURIComponent(file.path.split("/").at(-1)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      );
      assert.equal(download.headers.get("x-content-type-options"), "nosniff");
      assert.equal(download.headers.get("accept-ranges"), "bytes");
      assert.equal(download.headers.get("etag"), `"${file.sha256}"`);
    }

    const csvUrl = `${workerOrigin}/api/v1/submissions/${created.id}/files/data/results.csv`;
    const partial = await fetch(csvUrl, { headers: { Range: "bytes=0-4" } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), "bytes 0-4/16");
    assert.equal(partial.headers.get("content-length"), "5");
    assert.equal(await partial.text(), "model");

    const suffixRange = await fetch(csvUrl, { headers: { Range: "bytes=-4" } });
    assert.equal(suffixRange.status, 206);
    assert.equal(suffixRange.headers.get("content-range"), "bytes 12-15/16");
    assert.equal(await suffixRange.text(), "a,1\n");

    const oobRange = await fetch(csvUrl, { headers: { Range: "bytes=100-200" } });
    assert.equal(oobRange.status, 416);
    assert.equal(oobRange.headers.get("content-range"), "bytes */16");

    const emptyRange = await fetch(
      `${workerOrigin}/api/v1/submissions/${created.id}/files/empty.bin`,
      { headers: { Range: "bytes=0-0" } },
    );
    assert.equal(emptyRange.status, 416);
    assert.equal(emptyRange.headers.get("content-range"), "bytes */0");

    const decomposedRequest = await fetch(
      `${workerOrigin}/api/v1/submissions/${created.id}/files/notes/${encodeURIComponent("café.md")}`,
    );
    assert.equal(decomposedRequest.status, 200);
    assert.equal(await decomposedRequest.text(), "normalized to NFC");

    for (const missing of [
      `/api/v1/submissions/${created.id}/files/readme.md`,
      `/api/v1/submissions/${created.id}/files/data`,
      `/api/v1/submissions/${created.id}/files/data/results.csv/extra`,
      `/api/v1/submissions/${created.id}/files/docs%2F100%25.md`,
      `/api/v1/submissions/999999/files/README.md`,
      `/api/v1/submissions/abc/files/README.md`,
      `/api/v1/submissions/0/files/README.md`,
      `/api/v1/submissions/999999`,
      `/api/v1/submissions/abc`,
      `/api/v1/submissions/01`,
    ]) {
      const res = await fetch(`${workerOrigin}${missing}`);
      assert.equal(res.status, 404, missing);
      assert.deepEqual(await res.json(), { error: "not_found" });
    }

    for (const malformed of ["docs/%ZZ.md", "docs/%FF.md"]) {
      const res = await fetch(`${workerOrigin}/api/v1/submissions/${created.id}/files/${malformed}`);
      assert.equal(res.status, 400, malformed);
    }

    const sharedBlobRows = runD1(
      `SELECT COUNT(DISTINCT sha256) AS n FROM submission_files WHERE submission_id = ${created.id}`,
    )[0].results[0].n;
    assert.equal(sharedBlobRows, files.length - 1);
  });

  test("references cite earlier submissions and listings page, search, and filter", async () => {
    const first = await (
      await publish(submissionForm([README], { title: "Scaling update" }))
    ).json();
    const secondReadme = {
      path: "README.md",
      content: [
        "# Findings",
        "",
        "See [the table](data/table.csv) and **verified** numbers.",
        "",
        "| metric | value |",
        "| --- | --- |",
        "| score | 42 |",
        "",
        "<script>alert(1)</script>",
        "[bad](javascript:alert(1))",
        "",
      ].join("\n"),
      type: "text/markdown",
    };
    const second = await (
      await publish(
        submissionForm(
          [
            secondReadme,
            { path: "data/table.csv", content: "metric,value\nscore,42\n", type: "text/csv" },
          ],
          { title: "Correction to SCALING update", references: [first.id] },
        ),
        BOB_TOKEN,
      )
    ).json();
    assert.deepEqual(
      second.references.map((ref) => ref.id),
      [first.id],
    );
    assert.equal(second.createdBy, "bob");

    const third = await (
      await publish(submissionForm([README], { references: [second.id, first.id] }))
    ).json();
    assert.equal(third.title, null);
    assert.deepEqual(
      third.references.map((ref) => ref.id),
      [first.id, second.id],
    );

    const firstDetailAfter = await (
      await fetch(`${workerOrigin}/api/v1/submissions/${first.id}`)
    ).json();
    assert.equal(firstDetailAfter.referencedByCount, 2);
    assert.deepEqual(
      firstDetailAfter.referencedBy.map((ref) => ref.id),
      [third.id, second.id],
    );

    const all = await (await fetch(`${workerOrigin}/api/v1/submissions`)).json();
    assert.equal(all.nextBefore, null);
    assert.equal(all.nextAfter, null);
    assert.equal(all.nextCursor, null);
    assert.deepEqual(
      all.submissions.map((s) => s.id),
      [...all.submissions.map((s) => s.id)].sort((a, b) => b - a),
    );
    assert.deepEqual(all.submissions[0], {
      id: third.id,
      title: null,
      excerpt: "Findings",
      createdBy: "alice",
      createdBySuspended: false,
      createdAt: third.createdAt,
      fileCount: 1,
      totalBytes: Buffer.byteLength(README.content),
      referenceCount: 2,
      referencedByCount: 0,
      snippet: null,
    });

    const pageOne = await (await fetch(`${workerOrigin}/api/v1/submissions?limit=2`)).json();
    assert.deepEqual(pageOne.submissions.map((s) => s.id), [third.id, second.id]);
    assert.equal(pageOne.nextBefore, second.id);
    assert.equal(pageOne.nextCursor, null);
    const pageTwo = await (
      await fetch(`${workerOrigin}/api/v1/submissions?limit=2&before=${pageOne.nextBefore}`)
    ).json();
    assert.deepEqual(pageTwo.submissions.map((s) => s.id), all.submissions.slice(2, 4).map((s) => s.id));

    const search = await (
      await fetch(`${workerOrigin}/api/v1/submissions?q=scaling%20UPDATE&sort=recent`)
    ).json();
    assert.deepEqual(search.submissions.map((s) => s.id), [second.id, first.id]);
    assert.ok(search.submissions[0].snippet.includes("[[SCALING]]"));

    const searchRelevance = await (
      await fetch(`${workerOrigin}/api/v1/submissions?q=scaling%20UPDATE`)
    ).json();
    assert.deepEqual(
      new Set(searchRelevance.submissions.map((s) => s.id)),
      new Set([first.id, second.id]),
    );
    assert.equal(searchRelevance.nextBefore, null);

    const wildcard = await (await fetch(`${workerOrigin}/api/v1/submissions?q=%25`)).json();
    assert.deepEqual(wildcard.submissions, []);

    const byBob = await (await fetch(`${workerOrigin}/api/v1/submissions?createdBy=bob`)).json();
    assert.deepEqual(byBob.submissions.map((s) => s.id), [second.id]);

    const combined = await (
      await fetch(`${workerOrigin}/api/v1/submissions?createdBy=alice&q=scaling`)
    ).json();
    assert.deepEqual(combined.submissions.map((s) => s.id), [first.id]);

    for (const query of ["bob", "@bob", "BOB"]) {
      const byHandle = await (
        await fetch(`${workerOrigin}/api/v1/submissions?q=${encodeURIComponent(query)}`)
      ).json();
      assert.deepEqual(byHandle.submissions.map((s) => s.id), [second.id], query);
    }

    const handleAndTitle = await (
      await fetch(`${workerOrigin}/api/v1/submissions?q=alice%20correction`)
    ).json();
    assert.deepEqual(handleAndTitle.submissions.map((s) => s.id), []);

    const ascending = [...all.submissions.map((s) => s.id)].sort((a, b) => a - b);
    const oldestOne = await (
      await fetch(`${workerOrigin}/api/v1/submissions?sort=oldest&limit=2`)
    ).json();
    assert.deepEqual(oldestOne.submissions.map((s) => s.id), ascending.slice(0, 2));
    assert.equal(oldestOne.nextAfter, ascending[1]);
    assert.equal(oldestOne.nextBefore, null);
    assert.equal(oldestOne.nextCursor, null);
    const oldestTwo = await (
      await fetch(`${workerOrigin}/api/v1/submissions?sort=oldest&limit=2&after=${oldestOne.nextAfter}`)
    ).json();
    assert.deepEqual(oldestTwo.submissions.map((s) => s.id), ascending.slice(2, 4));

    const searchOldest = await (
      await fetch(`${workerOrigin}/api/v1/submissions?q=scaling%20UPDATE&sort=oldest`)
    ).json();
    assert.deepEqual(searchOldest.submissions.map((s) => s.id), [first.id, second.id]);

    for (const query of [
      "limit=0",
      "limit=101",
      "limit=abc",
      "limit=",
      "before=0",
      "before=-1",
      "before=abc",
      "sort=relevance",
      "sort=unknown",
      "q=scaling&before=2",
      "after=0",
      "after=abc",
      "after=2",
      "sort=recent&after=2",
      "sort=oldest&before=2",
      "sort=oldest&cursor=djE6NTA",
      "q=scaling&after=2",
      "cursor=not-valid-base64!!!",
      "references=0",
      "referencedBy=abc",
      "sha256=deadbeef",
      "since=-1",
      "until=abc",
    ]) {
      const res = await fetch(`${workerOrigin}/api/v1/submissions?${query}`);
      assert.equal(res.status, 400, query);
      assert.deepEqual(await res.json(), { error: "invalid_query" });
    }

    const homePage = await (await fetch(`${workerOrigin}/`)).text();
    assert.ok(homePage.includes("Correction to SCALING update"));
    assert.ok(homePage.includes(`href="/submissions/${second.id}"`));
    assert.ok(homePage.includes(`href="/submissions/${third.id}"`));

    const submissionsPage = await (await fetch(`${workerOrigin}/submissions`)).text();
    assert.ok(submissionsPage.includes(`href="/submissions/${first.id}"`));
    assert.ok(submissionsPage.includes(`href="/submissions/${second.id}"`));
    assert.ok(submissionsPage.includes(`href="/submissions/${third.id}"`));

    const profilePage = await (await fetch(`${workerOrigin}/@bob`)).text();
    assert.ok(profilePage.includes("Correction to SCALING update"));
    assert.ok(profilePage.includes(`href="/submissions/${second.id}"`));
    assert.ok(!profilePage.includes("Frontier eval results"));

    const contributorsPage = await (await fetch(`${workerOrigin}/contributors`)).text();
    assert.deepEqual(
      Array.from(contributorsPage.matchAll(/href="\/@([^"]+)"/g), (match) => match[1]),
      ["alice", "bob", "aaron", "suspended-one"],
    );

    const secondPageRes = await fetch(`${workerOrigin}/submissions/${second.id}`);
    assert.equal(secondPageRes.status, 200);
    const secondPage = await secondPageRes.text();
    assert.ok(secondPage.includes("Correction to SCALING update"));
    assert.ok(secondPage.includes('href="/@bob"'));
    assert.ok(secondPage.includes("<h1>Findings</h1>"));
    assert.ok(secondPage.includes("<strong>verified</strong>"));
    assert.ok(secondPage.includes("<table>"));
    assert.ok(secondPage.includes(`<a href="/submissions/${second.id}/files/data/table.csv">the table</a>`));
    assert.ok(!secondPage.includes("<script>alert(1)</script>"));
    assert.ok(!secondPage.includes('href="javascript:'));
    assert.ok(secondPage.includes(`href="/submissions/${second.id}/files/README.md"`));
    assert.ok(secondPage.includes(`href="/api/v1/submissions/${second.id}/files/README.md"`));
    assert.ok(secondPage.includes(`href="/submissions/${first.id}"`));
    assert.ok(secondPage.includes(`href="/submissions/${third.id}"`));

    const thirdPageRes = await fetch(`${workerOrigin}/submissions/${third.id}`);
    assert.equal(thirdPageRes.status, 200);
    const thirdPage = await thirdPageRes.text();
    assert.ok(thirdPage.includes("Untitled submission"));
    assert.ok(thirdPage.includes(`Submission #${third.id}`));
    assert.ok(thirdPage.includes(`href="/submissions/${first.id}"`));
    assert.ok(thirdPage.includes(`href="/submissions/${second.id}"`));

    for (const missingPath of [
      "/submissions/999999",
      "/submissions/abc",
      "/submissions/01",
    ]) {
      const missingRes = await fetch(`${workerOrigin}${missingPath}`);
      assert.equal(missingRes.status, 404, missingPath);
      const missingHtml = await missingRes.text();
      assert.ok(missingHtml.includes("Submission not found"), missingPath);
    }
  });

  test("file preview pages render supported formats and reject missing paths", async () => {
    const csvRows = [
      'model,note,score',
      '"model-a","quoted, ""value""",91',
      ...Array.from({ length: 205 }, (_, index) => `model-${index + 1},ok,${index}`),
    ].join("\n");

    const previewSubmission = await (
      await publish(
        submissionForm(
          [
            {
              path: "README.md",
              content:
                "# Overview\n\n![chart](figures/chart.svg)\n\nSee [method](notes/method.md#seeds).\n",
              type: "text/markdown",
            },
            {
              path: "notes/method.md",
              content:
                "# Method\n\nSee [results](../data/results.csv) and ![plot](../figures/chart.svg).\n\n<script>alert(1)</script>\n[bad](javascript:alert(1))\n",
              type: "text/markdown",
            },
            {
              path: "data/results.csv",
              content: `${csvRows}\n`,
              type: "text/csv",
            },
            {
              path: "data/metrics.tsv",
              content: "metric\tvalue\nacc\t0.95\n",
              type: "text/tab-separated-values",
            },
            {
              path: "src/eval.py",
              content: 'print("<script>alert(1)</script>")\n',
              type: "application/octet-stream",
            },
            {
              path: "results/summary.json",
              content: '{\n  "reproduced": 2\n}\n',
              type: "application/json",
            },
            {
              path: "web/index.html",
              content: "<html><body><script>alert(1)</script></body></html>",
              type: "text/html",
            },
            {
              path: "figures/chart.svg",
              content: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>',
              type: "image/svg+xml",
            },
            {
              path: "paper/report.pdf",
              content: "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n",
              type: "application/pdf",
            },
            {
              path: "paper/fake.pdf",
              content: "<html><script>alert(1)</script></html>",
              type: "application/pdf",
            },
            {
              path: "docs/100%.md",
              content: "# Full score\n",
              type: "text/markdown",
            },
            {
              path: "notes/café.md",
              content: "# Normalized\n",
              type: "text/markdown",
            },
            {
              path: "empty.txt",
              content: "",
              type: "text/plain",
            },
            {
              path: "big.txt",
              content: "a".repeat(520 * 1024),
              type: "text/plain",
            },
            {
              path: "blob.bin",
              content: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
              type: "application/octet-stream",
            },
            {
              path: "bad-utf8.txt",
              content: new Uint8Array([0xff, 0xfe, 0x41]),
              type: "text/plain",
            },
          ],
          { title: "Preview coverage" },
        ),
      )
    ).json();

    const detailHtml = await (
      await fetch(`${workerOrigin}/submissions/${previewSubmission.id}`)
    ).text();
    assert.ok(
      detailHtml.includes(
        `<img src="/api/v1/submissions/${previewSubmission.id}/files/figures/chart.svg" alt="chart"`,
      ),
    );
    assert.ok(
      detailHtml.includes(
        `<a href="/submissions/${previewSubmission.id}/files/notes/method.md#seeds">method</a>`,
      ),
    );

    const nestedMdRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/notes/method.md`,
    );
    assert.equal(nestedMdRes.status, 200);
    const nestedMdHtml = await nestedMdRes.text();
    assert.ok(nestedMdHtml.includes("<h1>Method</h1>"));
    assert.ok(
      nestedMdHtml.includes(
        `<a href="/submissions/${previewSubmission.id}/files/data/results.csv">results</a>`,
      ),
    );
    assert.ok(
      nestedMdHtml.includes(
        `<img src="/api/v1/submissions/${previewSubmission.id}/files/figures/chart.svg" alt="plot"`,
      ),
    );
    assert.ok(!nestedMdHtml.includes("<script>alert(1)</script>"));
    assert.ok(!nestedMdHtml.includes('href="javascript:'));

    const csvRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/data/results.csv`,
    );
    assert.equal(csvRes.status, 200);
    const csvHtml = await csvRes.text();
    assert.ok(csvHtml.includes("<th>model</th>"));
    assert.ok(csvHtml.includes("<td>quoted, &quot;value&quot;</td>"));
    assert.ok(csvHtml.includes("Showing first 200 of 206 rows."));

    const tsvRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/data/metrics.tsv`,
    );
    assert.equal(tsvRes.status, 200);
    const tsvHtml = await tsvRes.text();
    assert.ok(tsvHtml.includes("<th>metric</th>"));
    assert.ok(tsvHtml.includes("<td>0.95</td>"));

    const pyRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/src/eval.py`,
    );
    assert.equal(pyRes.status, 200);
    const pyHtml = await pyRes.text();
    assert.ok(pyHtml.includes('<pre class="preview-code">'));
    assert.ok(!pyHtml.includes("<script>alert(1)</script>"));
    assert.ok(pyHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

    const jsonRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/results/summary.json`,
    );
    assert.equal(jsonRes.status, 200);
    const jsonHtml = await jsonRes.text();
    assert.ok(jsonHtml.includes('<pre class="preview-code">'));
    assert.ok(jsonHtml.includes("&quot;reproduced&quot;: 2"));

    const htmlFileRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/web/index.html`,
    );
    assert.equal(htmlFileRes.status, 200);
    const htmlFilePage = await htmlFileRes.text();
    assert.ok(htmlFilePage.includes('<pre class="preview-code">'));
    assert.ok(!htmlFilePage.includes("<script>alert(1)</script>"));

    const imgRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/figures/chart.svg`,
    );
    assert.equal(imgRes.status, 200);
    const imgHtml = await imgRes.text();
    assert.ok(
      imgHtml.includes(
        `<img src="/api/v1/submissions/${previewSubmission.id}/files/figures/chart.svg" alt="figures/chart.svg"`,
      ),
    );

    const pdfRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/paper/report.pdf`,
    );
    assert.equal(pdfRes.status, 200);
    const pdfHtml = await pdfRes.text();
    assert.ok(pdfHtml.includes("Loading PDF preview…"));
    assert.ok(
      pdfHtml.includes(
        `href="/api/v1/submissions/${previewSubmission.id}/files/paper/report.pdf"`,
      ),
    );

    const fakePdfRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/paper/fake.pdf`,
    );
    assert.equal(fakePdfRes.status, 200);
    const fakePdfHtml = await fakePdfRes.text();
    assert.ok(fakePdfHtml.includes("Preview is not available"));
    assert.ok(!fakePdfHtml.includes("Loading PDF preview…"));

    const percentRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/docs/100%25.md`,
    );
    assert.equal(percentRes.status, 200);
    assert.ok((await percentRes.text()).includes("<h1>Full score</h1>"));

    const nfdRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/notes/${encodeURIComponent("café.md")}`,
    );
    assert.equal(nfdRes.status, 200);
    assert.ok((await nfdRes.text()).includes("<h1>Normalized</h1>"));

    const emptyRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/empty.txt`,
    );
    assert.equal(emptyRes.status, 200);
    assert.ok((await emptyRes.text()).includes("Empty file."));

    const bigRes = await fetch(
      `${workerOrigin}/submissions/${previewSubmission.id}/files/big.txt`,
    );
    assert.equal(bigRes.status, 200);
    assert.ok((await bigRes.text()).includes("File is too large to preview"));

    for (const unsupported of ["blob.bin", "bad-utf8.txt"]) {
      const res = await fetch(
        `${workerOrigin}/submissions/${previewSubmission.id}/files/${unsupported}`,
      );
      assert.equal(res.status, 200, unsupported);
      assert.ok((await res.text()).includes("Preview is not available"), unsupported);
    }

    for (const missingFilePath of [
      `/submissions/${previewSubmission.id}/files/readme.md`,
      `/submissions/${previewSubmission.id}/files/data`,
      `/submissions/${previewSubmission.id}/files/docs%2F100%25.md`,
      `/submissions/999999/files/README.md`,
      `/submissions/abc/files/README.md`,
      `/submissions/01/files/README.md`,
    ]) {
      const res = await fetch(`${workerOrigin}${missingFilePath}`);
      assert.equal(res.status, 404, missingFilePath);
      const html = await res.text();
      assert.ok(html.includes("Submission file not found"), missingFilePath);
    }
  });

  test("FTS5 search, heritage graph, progressive file browser, and fw CLI work end to end", async () => {
    const sharedCsvContent = "model,compute_flops\nmodel-b,2e25\n";
    const sharedCsvSha = sha256Hex(sharedCsvContent);

    const s1 = await (
      await publish(
        submissionForm(
          [
            {
              path: "README.md",
              content:
                "# Compute disclosures 2026\n\nWe reviewed model cards for training compute and hardware disclosures.\n",
              type: "text/markdown",
            },
            {
              path: "data/disclosures.csv",
              content: sharedCsvContent,
              type: "text/csv",
            },
            {
              path: "figures/chart.bin",
              content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
              type: "application/octet-stream",
            },
          ],
          { title: "Training compute disclosures across 2026 model cards" },
        ),
      )
    ).json();

    const s2 = await (
      await publish(
        submissionForm(
          [
            {
              path: "README.md",
              content:
                "# Coding benchmark reproduction\n\nWe reran the published harness on three checkpoints.\n",
              type: "text/markdown",
            },
            {
              path: "results/summary.json",
              content: '{"reproduced":2,"diverged":1}\n',
              type: "application/json",
            },
            {
              path: "results/notes/method.md",
              content: "# Method\n\nThree seeds: 11, 23, 47.\n",
              type: "text/markdown",
            },
            {
              path: "traces/run-1.log",
              content: "line1\nline2\nline3\nline4\nline5\n",
              type: "text/plain",
            },
          ],
          { title: "Reproducing reported coding benchmark scores" },
        ),
        BOB_TOKEN,
      )
    ).json();

    const s3 = await (
      await publish(
        submissionForm(
          [
            {
              path: "README.md",
              content:
                "# Correction for model-b\n\nAn appendix published after review discloses training compute for model-b at 50% higher FLOPs.\n",
              type: "text/markdown",
            },
            {
              path: "data/disclosures.csv",
              content: "model,compute_flops\nmodel-b,3e25\n",
              type: "text/csv",
            },
          ],
          { title: "Correction: compute disclosure for model-b", references: [s1.id] },
        ),
      )
    ).json();

    const s4 = await (
      await publish(
        submissionForm(
          [
            {
              path: "README.md",
              content:
                "# Safety frameworks\n\nComparing evaluation thresholds across submissions.\n",
              type: "text/markdown",
            },
            {
              path: "data/disclosures.csv",
              content: sharedCsvContent,
              type: "text/csv",
            },
          ],
          {
            title: "Safety framework updates and evaluation thresholds",
            references: [s1.id, s2.id],
          },
        ),
        BOB_TOKEN,
      )
    ).json();

    const s5 = await (
      await publish(
        submissionForm(
          [
            {
              path: "README.md",
              content:
                "Follow-up seeds and quartz-telemetry verification for the benchmark reproduction.\n",
              type: "text/markdown",
            },
          ],
          { references: [s2.id] },
        ),
      )
    ).json();

    const largeReadme = `# Large\n\n${"x".repeat(70 * 1024)}\n`;
    const sLarge = await (
      await publish(
        submissionForm(
          [{ path: "README.md", content: largeReadme, type: "text/markdown" }],
          { title: "Large readme submission" },
        ),
      )
    ).json();

    const largeDetail = await (
      await fetch(`${workerOrigin}/api/v1/submissions/${sLarge.id}?include=readme`)
    ).json();
    assert.equal(largeDetail.readmeTruncated, true);
    assert.equal(Buffer.byteLength(largeDetail.readme, "utf8"), 64 * 1024);

    const untitledSearch = await (
      await fetch(`${workerOrigin}/api/v1/submissions?q=quartz-telemetry`)
    ).json();
    assert.deepEqual(
      untitledSearch.submissions.map((s) => s.id),
      [s5.id],
    );
    assert.ok(untitledSearch.submissions[0].snippet.includes("[[quartz-telemetry]]"));

    const prefixSearch = await (
      await fetch(`${workerOrigin}/api/v1/submissions?q=${encodeURIComponent("alic quartz-tele")}`)
    ).json();
    assert.deepEqual(
      prefixSearch.submissions.map((s) => s.id),
      [s5.id],
    );

    const exactPhraseMiss = await (
      await fetch(`${workerOrigin}/api/v1/submissions?q=${encodeURIComponent('"quartz-tele"')}`)
    ).json();
    assert.deepEqual(exactPhraseMiss.submissions, []);

    const hyphenAndPercent = await (
      await fetch(
        `${workerOrigin}/api/v1/submissions?q=${encodeURIComponent('"training compute" model-b 50%')}`,
      )
    ).json();
    assert.deepEqual(
      hyphenAndPercent.submissions.map((s) => s.id),
      [s3.id],
    );

    const relevancePage1 = await (
      await fetch(`${workerOrigin}/api/v1/submissions?q=compute&limit=1`)
    ).json();
    assert.equal(relevancePage1.submissions.length, 1);
    assert.equal(relevancePage1.nextBefore, null);
    assert.ok(typeof relevancePage1.nextCursor === "string");

    const relevancePage2 = await (
      await fetch(
        `${workerOrigin}/api/v1/submissions?q=compute&limit=1&cursor=${encodeURIComponent(relevancePage1.nextCursor)}`,
      )
    ).json();
    assert.equal(relevancePage2.submissions.length, 1);
    assert.notEqual(
      relevancePage2.submissions[0].id,
      relevancePage1.submissions[0].id,
    );

    const citingS1 = await (
      await fetch(`${workerOrigin}/api/v1/submissions?references=${s1.id}`)
    ).json();
    assert.deepEqual(
      citingS1.submissions.map((s) => s.id),
      [s4.id, s3.id],
    );

    const citedByS4 = await (
      await fetch(`${workerOrigin}/api/v1/submissions?referencedBy=${s4.id}`)
    ).json();
    assert.deepEqual(
      citedByS4.submissions.map((s) => s.id),
      [s2.id, s1.id],
    );

    const bySha = await (
      await fetch(`${workerOrigin}/api/v1/submissions?sha256=${sharedCsvSha}`)
    ).json();
    assert.deepEqual(
      bySha.submissions.map((s) => s.id),
      [s4.id, s1.id],
    );

    const timeBounded = await (
      await fetch(
        `${workerOrigin}/api/v1/submissions?since=${s3.createdAt}&until=${s5.createdAt}`,
      )
    ).json();
    assert.ok(timeBounded.submissions.some((s) => s.id === s4.id));

    const heritageRes = await fetch(
      `${workerOrigin}/api/v1/submissions/${s4.id}/references?direction=both&depth=all&includeAncestorCitations=true`,
    );
    assert.equal(heritageRes.status, 200);
    const heritage = await heritageRes.json();
    assert.equal(heritage.rootId, s4.id);
    assert.equal(heritage.direction, "both");
    assert.equal(heritage.depth, "all");
    assert.equal(heritage.includeAncestorCitations, true);
    assert.equal(heritage.truncated, false);
    assert.deepEqual(
      heritage.nodes.map((node) => ({
        id: node.id,
        relation: node.relation,
        distance: node.distance,
      })),
      [
        { id: s1.id, relation: "ancestor", distance: 1 },
        { id: s2.id, relation: "ancestor", distance: 1 },
        { id: s3.id, relation: "ancestor_citation", distance: 2 },
        { id: s4.id, relation: "root", distance: 0 },
        { id: s5.id, relation: "ancestor_citation", distance: 2 },
      ],
    );
    assert.deepEqual(heritage.edges, [
      { source: s3.id, target: s1.id },
      { source: s4.id, target: s1.id },
      { source: s4.id, target: s2.id },
      { source: s5.id, target: s2.id },
    ]);

    const limitedGraph = await (
      await fetch(`${workerOrigin}/api/v1/submissions/${s4.id}/references?limit=2`)
    ).json();
    assert.equal(limitedGraph.truncated, true);
    assert.equal(limitedGraph.nodes.length, 2);

    for (const badRefQuery of [
      "direction=sideways",
      "depth=0",
      "depth=51",
      "includeAncestorCitations=yes",
      "limit=201",
    ]) {
      const res = await fetch(
        `${workerOrigin}/api/v1/submissions/${s4.id}/references?${badRefQuery}`,
      );
      assert.equal(res.status, 400, badRefQuery);
    }

    const lsTop = await (
      await fetch(`${workerOrigin}/api/v1/submissions/${s2.id}/files`)
    ).json();
    assert.equal(lsTop.recursive, false);
    assert.deepEqual(
      lsTop.entries.map((entry) =>
        entry.type === "dir"
          ? { type: "dir", path: entry.path, fileCount: entry.fileCount }
          : { type: "file", path: entry.path },
      ),
      [
        { type: "file", path: "README.md" },
        { type: "dir", path: "results/", fileCount: 2 },
        { type: "dir", path: "traces/", fileCount: 1 },
      ],
    );

    const lsResults = await (
      await fetch(`${workerOrigin}/api/v1/submissions/${s2.id}/files?prefix=results`)
    ).json();
    assert.equal(lsResults.prefix, "results/");
    assert.deepEqual(
      lsResults.entries.map((entry) => ({ type: entry.type, path: entry.path })),
      [
        { type: "dir", path: "results/notes/" },
        { type: "file", path: "results/summary.json" },
      ],
    );

    const lsFind = await (
      await fetch(`${workerOrigin}/api/v1/submissions/${s2.id}/files?q=method`)
    ).json();
    assert.equal(lsFind.recursive, true);
    assert.deepEqual(
      lsFind.entries.map((entry) => entry.path),
      ["results/notes/method.md"],
    );

    const lsText = await (
      await fetch(
        `${workerOrigin}/api/v1/submissions/${s2.id}/files?recursive=true&mediaType=text/&limit=2`,
      )
    ).json();
    assert.deepEqual(
      lsText.entries.map((entry) => entry.path),
      ["README.md", "results/notes/method.md"],
    );
    assert.equal(lsText.nextAfter, "results/notes/method.md");

    const lsTextPage2 = await (
      await fetch(
        `${workerOrigin}/api/v1/submissions/${s2.id}/files?recursive=true&mediaType=text/&limit=2&after=${encodeURIComponent(lsText.nextAfter)}`,
      )
    ).json();
    assert.deepEqual(
      lsTextPage2.entries.map((entry) => entry.path),
      ["traces/run-1.log"],
    );
    assert.equal(lsTextPage2.nextAfter, null);

    for (const badFilesQuery of [
      "prefix=../etc",
      "prefix=/abs",
      "recursive=maybe",
      "mediaType=invalid",
      "limit=201",
    ]) {
      const res = await fetch(
        `${workerOrigin}/api/v1/submissions/${s2.id}/files?${badFilesQuery}`,
      );
      assert.equal(res.status, 400, badFilesQuery);
    }

    function runCli(args) {
      return execFileSync(process.execPath, [CLI_BIN, "--origin", workerOrigin, ...args], {
        encoding: "utf8",
      });
    }

    const cliSearchJson = JSON.parse(runCli(["search", "quartz-telemetry", "--json"]));
    assert.deepEqual(
      cliSearchJson.submissions.map((s) => s.id),
      [s5.id],
    );

    const cliSearchText = runCli(["search", "--refs", String(s1.id)]);
    assert.ok(cliSearchText.includes(`#${s3.id}`));
    assert.ok(cliSearchText.includes(`#${s4.id}`));

    const cliShow = runCli(["show", String(s1.id)]);
    assert.ok(cliShow.includes("Referenced by (2):"));
    assert.ok(cliShow.includes("--- README.md ---"));
    assert.ok(cliShow.includes("data/"));

    const cliRefsTimeline = runCli([
      "refs",
      String(s4.id),
      "--depth",
      "all",
      "--check-deps",
      "--timeline",
    ]);
    assert.ok(cliRefsTimeline.includes(`[cites #${s1.id}]`));
    assert.ok(cliRefsTimeline.includes(`[cites #${s2.id}]`));
    assert.ok(cliRefsTimeline.includes("[root]"));

    const cliRefsTree = runCli(["refs", String(s4.id), "--depth", "all", "--check-deps"]);
    assert.ok(cliRefsTree.includes("References (2):"));

    const cliLs = runCli(["ls", String(s2.id), "results/"]);
    assert.ok(cliLs.includes("results/notes/"));
    assert.ok(cliLs.includes("results/summary.json"));

    const cliCatLines = runCli(["cat", String(s2.id), "traces/run-1.log", "--lines", "2"]);
    assert.equal(cliCatLines, "line1\nline2\n");

    const cliCatBytes = runCli(["cat", String(s2.id), "traces/run-1.log", "--bytes", "5"]);
    assert.equal(cliCatBytes, "line1");

    const binaryBlocked = spawnSync(
      process.execPath,
      [CLI_BIN, "--origin", workerOrigin, "cat", String(s1.id), "figures/chart.bin"],
      { encoding: "utf8" },
    );
    assert.equal(binaryBlocked.status, 1);
    assert.ok(binaryBlocked.stderr.includes("Refusing to write binary file"));

    const cliCatRaw = execFileSync(
      process.execPath,
      [CLI_BIN, "--origin", workerOrigin, "cat", String(s1.id), "figures/chart.bin", "--raw"],
    );
    assert.deepEqual(
      cliCatRaw,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
    );

    const cliDiff = runCli(["diff", String(s1.id), String(s3.id)]);
    assert.ok(cliDiff.includes("M  data/disclosures.csv"));
    assert.ok(cliDiff.includes("-model-b,2e25"));
    assert.ok(cliDiff.includes("+model-b,3e25"));
    assert.ok(cliDiff.includes("D  figures/chart.bin"));

    const pullSingleDir = join(tmpDir, "pull-single");
    const pullSingleOut = runCli([
      "pull",
      String(s2.id),
      "results/",
      "-o",
      pullSingleDir,
    ]);
    assert.ok(pullSingleOut.includes("2 downloaded, 0 skipped"));
    assert.equal(
      readFileSync(join(pullSingleDir, "results/summary.json"), "utf8"),
      '{"reproduced":2,"diverged":1}\n',
    );
    assert.equal(existsSync(join(pullSingleDir, "README.md")), false);

    const pullRepeatOut = runCli([
      "pull",
      String(s2.id),
      "results/",
      "-o",
      pullSingleDir,
    ]);
    assert.ok(pullRepeatOut.includes("0 downloaded, 2 skipped"));

    const pullRefsDir = join(tmpDir, "pull-refs");
    runCli([
      "pull",
      String(s4.id),
      "--with-refs",
      "--depth",
      "all",
      "--check-deps",
      "-o",
      pullRefsDir,
    ]);
    assert.equal(existsSync(join(pullRefsDir, "manifest.json")), true);
    assert.equal(existsSync(join(pullRefsDir, String(s4.id), "data/disclosures.csv")), true);
    assert.equal(existsSync(join(pullRefsDir, String(s1.id), "README.md")), true);
    assert.equal(existsSync(join(pullRefsDir, String(s1.id), "data/disclosures.csv")), false);
    assert.equal(existsSync(join(pullRefsDir, String(s3.id), "README.md")), true);

    function runCliResult(args) {
      return spawnSync(process.execPath, [CLI_BIN, "--origin", workerOrigin, ...args], {
        encoding: "utf8",
      });
    }

    writeFileSync(join(pullSingleDir, "results/summary.json"), "locally edited\n");
    const pullConflict = runCliResult(["pull", String(s2.id), "results/", "-o", pullSingleDir]);
    assert.equal(pullConflict.status, 1);
    assert.match(pullConflict.stderr, /already exists with different contents\. Pass --force/);
    assert.equal(
      readFileSync(join(pullSingleDir, "results/summary.json"), "utf8"),
      "locally edited\n",
    );
    const pullForced = runCli(["pull", String(s2.id), "results/", "-o", pullSingleDir, "--force"]);
    assert.ok(pullForced.includes("1 downloaded, 1 skipped"));
    assert.equal(
      readFileSync(join(pullSingleDir, "results/summary.json"), "utf8"),
      '{"reproduced":2,"diverged":1}\n',
    );

    const symlinkTarget = join(tmpDir, "outside-pull");
    const pullSymlinkDir = join(tmpDir, "pull-symlink");
    mkdirSync(symlinkTarget);
    mkdirSync(pullSymlinkDir);
    symlinkSync(symlinkTarget, join(pullSymlinkDir, "results"));
    const pullSymlink = runCliResult([
      "pull",
      String(s2.id),
      "results/",
      "-o",
      pullSymlinkDir,
      "--force",
    ]);
    assert.equal(pullSymlink.status, 1);
    assert.match(pullSymlink.stderr, /Refusing to write through symlink/);
    assert.deepEqual(readdirSync(symlinkTarget), []);

    const oddNames = await (
      await publish(
        submissionForm(
          [README, { path: "..notes/a.md", content: "dotted directory\n" }],
          { title: "Escape \u001b[2J\u001b]0;owned\u0007 title" },
        ),
      )
    ).json();
    const pullOddDir = join(tmpDir, "pull-odd");
    runCli(["pull", String(oddNames.id), "-o", pullOddDir]);
    assert.equal(
      readFileSync(join(pullOddDir, "..notes/a.md"), "utf8"),
      "dotted directory\n",
    );
    const oddShown = runCli(["show", String(oddNames.id)]);
    assert.ok(oddShown.includes("Escape [2J]0;owned title"));
    assert.equal(oddShown.includes("\u001b"), false);
    assert.equal(oddShown.includes("\u0007"), false);
    assert.ok(
      JSON.parse(runCli(["show", String(oddNames.id), "--json"])).title.includes("\u001b[2J"),
    );

    assert.match(runCli(["--version"]), /^\d+\.\d+\.\d+\n$/);
    const unknownFlag = runCliResult(["search", "--bogus"]);
    assert.equal(unknownFlag.status, 1);
    assert.match(unknownFlag.stderr, /^fw: Unknown option '--bogus'/);
    assert.equal(unknownFlag.stderr.includes("    at "), false);
    const yearSearch = JSON.parse(runCli(["search", "--since", "2020", "--until", "2020", "--json"]));
    assert.deepEqual(yearSearch.submissions, []);
  });

  test("search matches word forms, partial words, misspellings, and synonyms", async () => {
    const probes = await (
      await publish(
        submissionForm(
          [
            {
              path: "README.md",
              content:
                "# Zephyrine probes\n\nInterpretability probes for large language models. We measured sycophancy regressions.\n",
              type: "text/markdown",
            },
          ],
          { title: "Zephyrine probes" },
        ),
      )
    ).json();
    const evals = await (
      await publish(
        submissionForm(
          [
            {
              path: "README.md",
              content: "# Zephyrine scores\n\nLLM evals on held-out tasks.\n",
              type: "text/markdown",
            },
          ],
          { title: "Zephyrine scores" },
        ),
      )
    ).json();

    async function search(query) {
      const page = await (
        await fetch(
          `${workerOrigin}/api/v1/submissions?sort=oldest&q=${encodeURIComponent(query)}`,
        )
      ).json();
      return page.submissions;
    }

    for (const [query, expected] of [
      ["zephyrine", [probes.id, evals.id]],
      ["zephyrine measuring", [probes.id]],
      ["zephyrine regression", [probes.id]],
      ["zephyrine interpretabil", [probes.id]],
      ["zephyrine sycophncy", [probes.id]],
      ["zephyrine sycohpancy", [probes.id]],
      ["zephyrine interpretabilty probs", [probes.id]],
      ["zephyrine interp", [probes.id]],
      ["zephyrine llms", [probes.id, evals.id]],
      ["zephyrine large language model", [probes.id, evals.id]],
      ["zephyrine language large", [probes.id]],
      ["zephyrine large language model evaluations", [evals.id]],
      ['zephyrine "sycophncy"', []],
      ["zephyrine xqzvkwj", []],
    ]) {
      assert.deepEqual(
        (await search(query)).map((s) => s.id),
        expected,
        query,
      );
    }

    const [corrected] = await search("zephyrine sycophncy");
    assert.ok(corrected.snippet.includes("[[sycophancy]]"));
  });

  test("responses carry security headers and file downloads are sandboxed", async () => {
    const published = await publish(
      submissionForm([
        README,
        { path: "page.html", content: "<script>alert(1)</script>", type: "text/html" },
      ]),
    );
    assert.equal(published.status, 201);
    const { id } = await published.json();

    for (const path of ["/", `/submissions/${id}`, "/api/v1/submissions", "/missing-page"]) {
      const response = await fetch(`${workerOrigin}${path}`);
      assert.equal(response.headers.get("x-frame-options"), "DENY", path);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
      assert.equal(
        response.headers.get("referrer-policy"),
        "strict-origin-when-cross-origin",
        path,
      );
      assert.match(response.headers.get("strict-transport-security"), /max-age=31536000/, path);
      const policy = response.headers.get("content-security-policy");
      assert.match(policy, /frame-ancestors 'none'/, path);
      assert.match(policy, /img-src 'self' data: blob:/, path);
    }

    const download = await fetch(
      `${workerOrigin}/api/v1/submissions/${id}/files/page.html`,
    );
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "text/html");
    assert.equal(
      download.headers.get("content-security-policy"),
      "sandbox; default-src 'none'",
    );
    assert.match(download.headers.get("content-disposition"), /^attachment;/);
    assert.equal(download.headers.get("x-content-type-options"), "nosniff");
  });

  test("size limits and the per-contributor publish quota are enforced", async () => {
    const QUOTA_TOKEN = "fw_quota-submissions-token";
    const now = Date.now();
    const dayAgo = now - 25 * 60 * 60 * 1000;
    runD1(
      [
        `INSERT INTO contributors (id, handle, suspended, created_at) VALUES ('quota-id', 'quota-tester', 0, ${now})`,
        `INSERT INTO device_tokens (id, token_hash, contributor_id, label, created_at, expires_at) VALUES ('quota-token', '${sha256Hex(QUOTA_TOKEN)}', 'quota-id', 'test', ${now}, ${FAR_FUTURE})`,
      ].join("; "),
    );
    const submissionsBefore = countRows("submissions");

    await expectRejected(
      submissionForm(
        Array.from({ length: 501 }, (_, index) =>
          index === 0 ? README : { path: `data/${index}.txt`, content: "x" },
        ),
      ),
      { error: "too_many_files", maxFiles: 500 },
    );

    const longPath = `${"é".repeat(255)}.txt`;
    await expectRejected(
      submissionForm([README, { path: longPath, content: "x" }]),
      { error: "path_too_long", path: longPath, maxBytes: 512 },
    );

    await expectRejected(
      submissionForm([{ path: "README.md", content: "x".repeat(1024 * 1024 + 1) }]),
      { error: "readme_too_large", maxBytes: 1024 * 1024 },
    );

    await expectRejected(
      submissionForm([README], { title: "t".repeat(201) }),
      { error: "invalid_metadata" },
    );
    await expectRejected(
      submissionForm([README], {
        references: Array.from({ length: 101 }, (_, index) => index + 1),
      }),
      { error: "invalid_metadata" },
    );

    const oversized = await new Promise((resolveResponse, rejectResponse) => {
      const request = httpRequest(
        `${workerOrigin}/api/v1/submissions`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ALICE_TOKEN}`,
            "Content-Type": "multipart/form-data; boundary=fw-oversized",
            "Content-Length": String(25 * 1024 * 1024 + 1),
          },
        },
        (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () => {
            request.destroy();
            resolveResponse({
              status: response.statusCode,
              body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
            });
          });
        },
      );
      request.on("error", rejectResponse);
      request.flushHeaders();
    });
    assert.equal(oversized.status, 413);
    assert.deepEqual(oversized.body, {
      error: "request_too_large",
      maxBytes: 25 * 1024 * 1024,
    });

    const boundary = "fw-stream-boundary";
    const streamed = await fetch(`${workerOrigin}/api/v1/submissions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ALICE_TOKEN}`,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body: new Blob([
        [
          `--${boundary}`,
          'Content-Disposition: form-data; name="file:README.md"; filename="README.md"',
          "",
          "# Findings",
          `--${boundary}--`,
          "",
        ].join("\r\n"),
      ]).stream(),
      duplex: "half",
    });
    assert.equal(streamed.status, 411);
    assert.deepEqual(await streamed.json(), { error: "length_required" });

    assert.equal(countRows("submissions"), submissionsBefore);

    const boundaryPath = `${"a".repeat(508)}.txt`;
    const atLimits = await publish(
      submissionForm(
        [
          { path: "README.md", content: "x".repeat(1024 * 1024) },
          { path: boundaryPath, content: "x" },
        ],
        { title: "t".repeat(200) },
      ),
      QUOTA_TOKEN,
    );
    assert.equal(atLimits.status, 201, await atLimits.clone().text());
    const first = await atLimits.json();

    runD1(
      `INSERT INTO submissions (title, created_at, createdBy) VALUES ${Array.from(
        { length: 19 },
        () => `('quota filler', ${now}, 'quota-id')`,
      ).join(", ")}`,
    );
    const overCount = await publish(submissionForm([README]), QUOTA_TOKEN);
    assert.equal(overCount.status, 429);
    const overCountBody = await overCount.json();
    assert.equal(overCountBody.error, "quota_exceeded");
    assert.equal(overCountBody.maxSubmissions, 20);
    assert.equal(overCountBody.maxBytes, 250 * 1024 * 1024);
    assert.equal(overCountBody.windowSeconds, 24 * 60 * 60);
    assert.ok(
      overCountBody.retryAfterSeconds > 0 &&
        overCountBody.retryAfterSeconds <= 24 * 60 * 60,
    );
    assert.equal(
      overCount.headers.get("retry-after"),
      String(overCountBody.retryAfterSeconds),
    );

    runD1(
      `UPDATE submissions SET created_at = ${dayAgo} WHERE createdBy = 'quota-id'`,
    );
    const afterWindow = await publish(submissionForm([README]), QUOTA_TOKEN);
    assert.equal(afterWindow.status, 201);
    const recent = await afterWindow.json();

    runD1(
      `INSERT INTO submission_files (submission_id, path, media_type, bytes, sha256) VALUES (${recent.id}, 'filler.bin', 'application/octet-stream', ${250 * 1024 * 1024 - README.content.length}, '${"0".repeat(64)}')`,
    );
    const overBytes = await publish(submissionForm([README]), QUOTA_TOKEN);
    assert.equal(overBytes.status, 429);
    assert.equal((await overBytes.json()).error, "quota_exceeded");

    const otherContributor = await publish(submissionForm([README]), BOB_TOKEN);
    assert.equal(otherContributor.status, 201);
    assert.ok(first.id < recent.id);
  });
});
