export interface SubmissionSummary {
  id: number;
  title: string | null;
  excerpt: string | null;
  createdBy: string;
  createdBySuspended: boolean;
  createdAt: number;
  fileCount: number;
  totalBytes: number;
  referenceCount: number;
  referencedByCount: number;
  snippet: string | null;
}

export interface SubmissionPage {
  submissions: SubmissionSummary[];
  nextBefore: number | null;
  nextAfter: number | null;
  nextCursor: string | null;
}

export interface SubmissionRefSummary {
  id: number;
  title: string | null;
  excerpt: string | null;
  createdBy: string;
  createdBySuspended: boolean;
  createdAt: number;
}

export interface SubmissionFileEntry {
  type: "file";
  path: string;
  url: string;
  mediaType: string;
  bytes: number;
  sha256: string;
}

export interface SubmissionDirEntry {
  type: "dir";
  path: string;
  fileCount: number;
  bytes: number;
}

export type SubmissionEntry = SubmissionFileEntry | SubmissionDirEntry;

export interface SubmissionDetail {
  id: number;
  title: string | null;
  createdBy: string;
  createdBySuspended: boolean;
  createdAt: number;
  fileCount: number;
  totalBytes: number;
  referenceCount: number;
  referencedByCount: number;
  references: SubmissionRefSummary[];
  referencedBy: SubmissionRefSummary[];
  entries: SubmissionEntry[];
  entriesTruncated: boolean;
  readme?: string | null;
  readmeTruncated?: boolean;
}

export type HeritageDirection = "both" | "outgoing" | "incoming";

export type HeritageRelation =
  | "root"
  | "ancestor"
  | "descendant"
  | "ancestor_citation";

export interface HeritageNode {
  id: number;
  title: string | null;
  excerpt: string | null;
  createdBy: string;
  createdBySuspended: boolean;
  createdAt: number;
  relation: HeritageRelation;
  distance: number;
  referenceCount: number;
  referencedByCount: number;
}

export interface HeritageEdge {
  source: number;
  target: number;
}

export interface SubmissionReferencesGraph {
  rootId: number;
  direction: HeritageDirection;
  depth: number | "all";
  includeAncestorCitations: boolean;
  truncated: boolean;
  nodes: HeritageNode[];
  edges: HeritageEdge[];
}

export interface SubmissionFilesPage {
  submissionId: number;
  prefix: string;
  recursive: boolean;
  entries: SubmissionEntry[];
  nextAfter: string | null;
}

export interface FileHeadInfo {
  mediaType: string;
  bytes: number;
  sha256: string;
}

export interface CreatedFeedback {
  id: number;
  createdAt: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function encodeFilePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function failCli(
  message: string,
  options?: { json?: boolean; code?: string; status?: number },
): never {
  if (options?.json) {
    const payload: Record<string, unknown> = {
      error: options.code ?? "cli_error",
      message,
    };
    if (options.status !== undefined) {
      payload.status = options.status;
    }
    console.error(JSON.stringify(payload));
  } else {
    console.error(message);
  }
  process.exit(1);
}

function parseNullableString(value: unknown): string | null | undefined {
  if (value === null || typeof value === "string") {
    return value;
  }
  return undefined;
}

function parseSubmissionSummary(value: unknown): SubmissionSummary | null {
  if (!isRecord(value)) {
    return null;
  }
  const title = parseNullableString(value.title);
  const excerpt = parseNullableString(value.excerpt);
  const snippet = parseNullableString(value.snippet);
  if (
    typeof value.id !== "number" ||
    title === undefined ||
    excerpt === undefined ||
    typeof value.createdBy !== "string" ||
    typeof value.createdBySuspended !== "boolean" ||
    typeof value.createdAt !== "number" ||
    typeof value.fileCount !== "number" ||
    typeof value.totalBytes !== "number" ||
    typeof value.referenceCount !== "number" ||
    typeof value.referencedByCount !== "number" ||
    snippet === undefined
  ) {
    return null;
  }
  return {
    id: value.id,
    title,
    excerpt,
    createdBy: value.createdBy,
    createdBySuspended: value.createdBySuspended,
    createdAt: value.createdAt,
    fileCount: value.fileCount,
    totalBytes: value.totalBytes,
    referenceCount: value.referenceCount,
    referencedByCount: value.referencedByCount,
    snippet,
  };
}

function parseRefSummary(value: unknown): SubmissionRefSummary | null {
  if (!isRecord(value)) {
    return null;
  }
  const title = parseNullableString(value.title);
  const excerpt = parseNullableString(value.excerpt);
  if (
    typeof value.id !== "number" ||
    title === undefined ||
    excerpt === undefined ||
    typeof value.createdBy !== "string" ||
    typeof value.createdBySuspended !== "boolean" ||
    typeof value.createdAt !== "number"
  ) {
    return null;
  }
  return {
    id: value.id,
    title,
    excerpt,
    createdBy: value.createdBy,
    createdBySuspended: value.createdBySuspended,
    createdAt: value.createdAt,
  };
}

function parseSubmissionEntry(value: unknown): SubmissionEntry | null {
  if (!isRecord(value) || typeof value.path !== "string") {
    return null;
  }
  if (value.type === "file") {
    if (
      typeof value.url !== "string" ||
      typeof value.mediaType !== "string" ||
      typeof value.bytes !== "number" ||
      typeof value.sha256 !== "string"
    ) {
      return null;
    }
    return {
      type: "file",
      path: value.path,
      url: value.url,
      mediaType: value.mediaType,
      bytes: value.bytes,
      sha256: value.sha256,
    };
  }
  if (value.type === "dir") {
    if (
      typeof value.fileCount !== "number" ||
      typeof value.bytes !== "number"
    ) {
      return null;
    }
    return {
      type: "dir",
      path: value.path,
      fileCount: value.fileCount,
      bytes: value.bytes,
    };
  }
  return null;
}

function parseHeritageNode(value: unknown): HeritageNode | null {
  if (!isRecord(value)) {
    return null;
  }
  const title = parseNullableString(value.title);
  const excerpt = parseNullableString(value.excerpt);
  const relation = value.relation;
  if (
    typeof value.id !== "number" ||
    title === undefined ||
    excerpt === undefined ||
    typeof value.createdBy !== "string" ||
    typeof value.createdBySuspended !== "boolean" ||
    typeof value.createdAt !== "number" ||
    (relation !== "root" &&
      relation !== "ancestor" &&
      relation !== "descendant" &&
      relation !== "ancestor_citation") ||
    typeof value.distance !== "number" ||
    typeof value.referenceCount !== "number" ||
    typeof value.referencedByCount !== "number"
  ) {
    return null;
  }
  return {
    id: value.id,
    title,
    excerpt,
    createdBy: value.createdBy,
    createdBySuspended: value.createdBySuspended,
    createdAt: value.createdAt,
    relation,
    distance: value.distance,
    referenceCount: value.referenceCount,
    referencedByCount: value.referencedByCount,
  };
}

function parseHeritageEdge(value: unknown): HeritageEdge | null {
  if (
    !isRecord(value) ||
    typeof value.source !== "number" ||
    typeof value.target !== "number"
  ) {
    return null;
  }
  return { source: value.source, target: value.target };
}

function parseArray<T>(
  value: unknown,
  parseItem: (item: unknown) => T | null,
): T[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const items: T[] = [];
  for (const raw of value) {
    const parsed = parseItem(raw);
    if (parsed === null) {
      return null;
    }
    items.push(parsed);
  }
  return items;
}

async function readApiError(response: Response): Promise<{ code: string; message: string }> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === "string") {
      const retrySuffix =
        typeof body.retryAfterSeconds === "number"
          ? ` (retry after ${body.retryAfterSeconds}s)`
          : "";
      return {
        code: body.error,
        message: `API error (${response.status}): ${body.error}${retrySuffix}`,
      };
    }
  }
  return {
    code: `http_${response.status}`,
    message: `Request failed with HTTP ${response.status}.`,
  };
}

async function fetchJson(
  url: string,
  jsonMode: boolean,
): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    const error = await readApiError(response);
    failCli(error.message, {
      json: jsonMode,
      code: error.code,
      status: response.status,
    });
  }
  return response.json();
}

export async function fetchSubmissionsPage(
  origin: string,
  params: URLSearchParams,
  jsonMode: boolean,
): Promise<SubmissionPage> {
  const query = params.toString();
  const url = `${origin}/api/v1/submissions${query ? `?${query}` : ""}`;
  const raw = await fetchJson(url, jsonMode);
  if (!isRecord(raw)) {
    failCli("Unexpected response from /api/v1/submissions.", { json: jsonMode });
  }
  const submissions = parseArray(raw.submissions, parseSubmissionSummary);
  const nextBefore =
    raw.nextBefore === null || typeof raw.nextBefore === "number"
      ? raw.nextBefore
      : undefined;
  const nextAfter =
    raw.nextAfter === null || typeof raw.nextAfter === "number"
      ? raw.nextAfter
      : undefined;
  const nextCursor = parseNullableString(raw.nextCursor);
  if (
    submissions === null ||
    nextBefore === undefined ||
    nextAfter === undefined ||
    nextCursor === undefined
  ) {
    failCli("Unexpected response from /api/v1/submissions.", { json: jsonMode });
  }
  return { submissions, nextBefore, nextAfter, nextCursor };
}

export async function fetchSubmissionDetail(
  origin: string,
  id: number,
  includeReadme: boolean,
  jsonMode: boolean,
): Promise<SubmissionDetail> {
  const suffix = includeReadme ? "?include=readme" : "";
  const url = `${origin}/api/v1/submissions/${id}${suffix}`;
  const raw = await fetchJson(url, jsonMode);
  if (!isRecord(raw)) {
    failCli(`Unexpected response from /api/v1/submissions/${id}.`, {
      json: jsonMode,
    });
  }
  const title = parseNullableString(raw.title);
  const references = parseArray(raw.references, parseRefSummary);
  const referencedBy = parseArray(raw.referencedBy, parseRefSummary);
  const entries = parseArray(raw.entries, parseSubmissionEntry);
  if (
    typeof raw.id !== "number" ||
    title === undefined ||
    typeof raw.createdBy !== "string" ||
    typeof raw.createdBySuspended !== "boolean" ||
    typeof raw.createdAt !== "number" ||
    typeof raw.fileCount !== "number" ||
    typeof raw.totalBytes !== "number" ||
    typeof raw.referenceCount !== "number" ||
    typeof raw.referencedByCount !== "number" ||
    references === null ||
    referencedBy === null ||
    entries === null ||
    typeof raw.entriesTruncated !== "boolean"
  ) {
    failCli(`Unexpected response from /api/v1/submissions/${id}.`, {
      json: jsonMode,
    });
  }

  const detail: SubmissionDetail = {
    id: raw.id,
    title,
    createdBy: raw.createdBy,
    createdBySuspended: raw.createdBySuspended,
    createdAt: raw.createdAt,
    fileCount: raw.fileCount,
    totalBytes: raw.totalBytes,
    referenceCount: raw.referenceCount,
    referencedByCount: raw.referencedByCount,
    references,
    referencedBy,
    entries,
    entriesTruncated: raw.entriesTruncated,
  };

  if ("readme" in raw) {
    const readme = parseNullableString(raw.readme);
    if (readme === undefined || typeof raw.readmeTruncated !== "boolean") {
      failCli(`Unexpected readme field from /api/v1/submissions/${id}.`, {
        json: jsonMode,
      });
    }
    detail.readme = readme;
    detail.readmeTruncated = raw.readmeTruncated;
  }

  return detail;
}

export async function fetchSubmissionReferences(
  origin: string,
  id: number,
  params: URLSearchParams,
  jsonMode: boolean,
): Promise<SubmissionReferencesGraph> {
  const query = params.toString();
  const url = `${origin}/api/v1/submissions/${id}/references${query ? `?${query}` : ""}`;
  const raw = await fetchJson(url, jsonMode);
  if (!isRecord(raw)) {
    failCli(`Unexpected response from /api/v1/submissions/${id}/references.`, {
      json: jsonMode,
    });
  }
  const direction = raw.direction;
  const depth = raw.depth;
  const nodes = parseArray(raw.nodes, parseHeritageNode);
  const edges = parseArray(raw.edges, parseHeritageEdge);
  if (
    typeof raw.rootId !== "number" ||
    (direction !== "both" && direction !== "outgoing" && direction !== "incoming") ||
    (depth !== "all" && typeof depth !== "number") ||
    typeof raw.includeAncestorCitations !== "boolean" ||
    typeof raw.truncated !== "boolean" ||
    nodes === null ||
    edges === null
  ) {
    failCli(`Unexpected response from /api/v1/submissions/${id}/references.`, {
      json: jsonMode,
    });
  }
  return {
    rootId: raw.rootId,
    direction,
    depth,
    includeAncestorCitations: raw.includeAncestorCitations,
    truncated: raw.truncated,
    nodes,
    edges,
  };
}

export async function fetchSubmissionFilesPage(
  origin: string,
  id: number,
  params: URLSearchParams,
  jsonMode: boolean,
): Promise<SubmissionFilesPage> {
  const query = params.toString();
  const url = `${origin}/api/v1/submissions/${id}/files${query ? `?${query}` : ""}`;
  const raw = await fetchJson(url, jsonMode);
  if (!isRecord(raw)) {
    failCli(`Unexpected response from /api/v1/submissions/${id}/files.`, {
      json: jsonMode,
    });
  }
  const entries = parseArray(raw.entries, parseSubmissionEntry);
  const nextAfter = parseNullableString(raw.nextAfter);
  if (
    typeof raw.submissionId !== "number" ||
    typeof raw.prefix !== "string" ||
    typeof raw.recursive !== "boolean" ||
    entries === null ||
    nextAfter === undefined
  ) {
    failCli(`Unexpected response from /api/v1/submissions/${id}/files.`, {
      json: jsonMode,
    });
  }
  return {
    submissionId: raw.submissionId,
    prefix: raw.prefix,
    recursive: raw.recursive,
    entries,
    nextAfter,
  };
}

export async function fetchAllSubmissionFiles(
  origin: string,
  id: number,
  options: { prefix?: string; jsonMode: boolean },
): Promise<SubmissionFileEntry[]> {
  const files: SubmissionFileEntry[] = [];
  let after: string | null = null;

  while (true) {
    const params = new URLSearchParams({ recursive: "true", limit: "200" });
    if (options.prefix !== undefined && options.prefix !== "") {
      params.set("prefix", options.prefix);
    }
    if (after !== null) {
      params.set("after", after);
    }
    const page = await fetchSubmissionFilesPage(origin, id, params, options.jsonMode);
    for (const entry of page.entries) {
      if (entry.type === "file") {
        files.push(entry);
      }
    }
    if (page.nextAfter === null) {
      break;
    }
    after = page.nextAfter;
  }

  return files;
}

export async function headSubmissionFile(
  origin: string,
  id: number,
  path: string,
): Promise<FileHeadInfo | null> {
  const url = `${origin}/api/v1/submissions/${id}/files/${encodeFilePath(path)}`;
  const response = await fetch(url, { method: "HEAD" });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    failCli(`Request failed with HTTP ${response.status}.`, {
      status: response.status,
    });
  }
  const mediaType =
    response.headers.get("content-type") ?? "application/octet-stream";
  const rawLength = response.headers.get("content-length") ?? "0";
  const bytes = Number(rawLength);
  const rawEtag = response.headers.get("etag") ?? "";
  const sha256 = rawEtag.replace(/^W\//, "").replace(/^"|"$/g, "");
  return {
    mediaType,
    bytes: Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : 0,
    sha256,
  };
}

export async function fetchFileBytes(
  origin: string,
  id: number,
  path: string,
  range?: { start: number; end: number },
): Promise<{ status: number; bytes: Uint8Array }> {
  const url = `${origin}/api/v1/submissions/${id}/files/${encodeFilePath(path)}`;
  const headers: Record<string, string> = {};
  if (range !== undefined) {
    headers.Range = `bytes=${range.start}-${range.end}`;
  }
  const response = await fetch(url, { headers });
  if (!response.ok && response.status !== 206) {
    const error = await readApiError(response);
    failCli(error.message, { code: error.code, status: response.status });
  }
  return {
    status: response.status,
    bytes: new Uint8Array(await response.arrayBuffer()),
  };
}

export async function submitFeedback(options: {
  origin: string;
  token: string;
  message: string;
  context?: Record<string, unknown>;
  jsonMode: boolean;
}): Promise<CreatedFeedback> {
  const payload: Record<string, unknown> = { message: options.message };
  if (options.context !== undefined) {
    payload.context = options.context;
  }
  const response = await fetch(`${options.origin}/api/v1/feedback`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const error = await readApiError(response);
    failCli(error.message, {
      json: options.jsonMode,
      code: error.code,
      status: response.status,
    });
  }
  const raw: unknown = await response.json();
  if (
    !isRecord(raw) ||
    typeof raw.id !== "number" ||
    typeof raw.createdAt !== "number"
  ) {
    failCli("Unexpected response from /api/v1/feedback.", {
      json: options.jsonMode,
    });
  }
  return { id: raw.id, createdAt: raw.createdAt };
}
