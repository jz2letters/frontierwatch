import { env } from "cloudflare:workers";
import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import { sha256Hex } from "~/lib/auth/crypto.server";
import { db } from "~/lib/db/index.server";
import {
  contributorsTable,
  referencesTable,
  submissionFilesTable,
  submissionsTable,
} from "~/lib/db/schema";
import {
  MAX_TABLE_PREVIEW_ROWS,
  classifyPreviewFormat,
  decodeUtf8Text,
  encodeFilePath,
  isPdfMagic,
  isValidPercentEncoded,
  parseDelimitedTable,
  previewSizeLimit,
  type FilePreview,
} from "./preview";
import {
  decodeTruncatedUtf8,
  encodeRelevanceCursor,
  extractExcerpt,
  parseByteRange,
  prefixUpperBound,
  type MediaTypeFilter,
} from "./search";
import { buildFtsQuery } from "./search-query.server";
import { parseJson } from "~/lib/json";

export { encodeFilePath };

const METADATA_PART_NAME = "metadata";
const FILE_PART_PREFIX = "file:";
const ROOT_README_PATH = "README.md";
const DEFAULT_MEDIA_TYPE = "application/octet-stream";
const MEDIA_TYPE_PATTERN = /^[!-~]+\/[ -~]+$/;
const SUBMISSION_ID_PATTERN = /^[1-9][0-9]*$/;
const DETAIL_REFERENCES_LIMIT = 50;
const DETAIL_ENTRIES_LIMIT = 50;
const INLINE_README_MAX_BYTES = 64 * 1024;
const UNBOUNDED_GRAPH_DEPTH = 1_000_000;
export const MAX_PUBLISH_REQUEST_BYTES = 25 * 1024 * 1024;
const MAX_SUBMISSION_FILES = 500;
const MAX_README_BYTES = 1024 * 1024;
const MAX_PATH_BYTES = 512;
const MAX_TITLE_LENGTH = 200;
const MAX_SUBMISSION_REFERENCES = 100;
const PUBLISH_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
const PUBLISH_QUOTA_MAX_SUBMISSIONS = 20;
const PUBLISH_QUOTA_MAX_BYTES = 250 * 1024 * 1024;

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

export type SubmissionSort = "relevance" | "recent" | "oldest";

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

export interface SubmissionFile {
  path: string;
  url: string;
  mediaType: string;
  bytes: number;
  sha256: string;
}

export interface SubmissionFileEntry extends SubmissionFile {
  type: "file";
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

export interface SubmissionViewRow {
  id: number;
  title: string | null;
  createdBy: string;
  createdAt: number;
}

export interface SubmissionView {
  id: number;
  title: string | null;
  createdBy: string;
  createdBySuspended: boolean;
  createdAt: number;
  readme: string | null;
  references: SubmissionViewRow[];
  referencedBy: SubmissionViewRow[];
  files: SubmissionFile[];
}

export interface SubmissionFileView {
  submission: {
    id: number;
    title: string | null;
    createdBy: string;
    createdBySuspended: boolean;
    createdAt: number;
  };
  file: SubmissionFile;
  files: SubmissionFile[];
  preview: FilePreview;
}

export interface SubmissionFileMeta {
  path: string;
  mediaType: string;
  bytes: number;
  sha256: string;
}

export type OpenSubmissionFileResult =
  | {
      status: 200;
      file: SubmissionFileMeta;
      body: ReadableStream;
    }
  | {
      status: 206;
      file: SubmissionFileMeta;
      body: ReadableStream;
      offset: number;
      length: number;
      end: number;
    }
  | {
      status: 416;
      file: SubmissionFileMeta;
    };

export type PublishFailure =
  | { error: "invalid_part"; part: string }
  | { error: "invalid_metadata" }
  | { error: "invalid_media_type"; path: string }
  | { error: "invalid_path"; path: string }
  | { error: "duplicate_path"; path: string }
  | { error: "path_conflict"; path: string }
  | { error: "missing_readme" }
  | { error: "unknown_reference" }
  | { error: "too_many_files"; maxFiles: number }
  | { error: "path_too_long"; path: string; maxBytes: number }
  | { error: "readme_too_large"; maxBytes: number }
  | {
      error: "quota_exceeded";
      maxSubmissions: number;
      maxBytes: number;
      windowSeconds: number;
      retryAfterSeconds: number;
    };

export type PublishResult =
  | { ok: true; submission: SubmissionDetail }
  | { ok: false; failure: PublishFailure };

interface SubmissionMetadata {
  title: string | null;
  references: number[];
}

interface ReceivedFile {
  path: string;
  mediaType: string;
  file: File;
}

interface SearchRow {
  id: number;
  title: string | null;
  createdBy: string | null;
  createdBySuspended: number;
  createdAt: number;
  readmeHead: string | null;
  readmeSnippet: string | null;
  titleSnippet: string | null;
  fileCount: number;
  totalBytes: number;
  referenceCount: number;
  referencedByCount: number;
}

interface DetailHeaderRow {
  id: number;
  title: string | null;
  createdBy: string | null;
  createdBySuspended: number;
  createdAt: number;
  fileCount: number;
  totalBytes: number;
  referenceCount: number;
  referencedByCount: number;
  readmeBytes: number | null;
  readmeSha256: string | null;
}

interface RefSummaryRow {
  id: number;
  title: string | null;
  createdBy: string | null;
  createdBySuspended: number;
  createdAt: number;
  readmeHead: string | null;
}

interface DirEntryRow {
  entryType: string;
  entryPath: string;
  fileCount: number;
  totalBytes: number;
  mediaType: string;
  sha256: string;
}

interface FlatFileRow {
  path: string;
  mediaType: string;
  bytes: number;
  sha256: string;
}

interface HeritageNodeRow {
  id: number;
  title: string | null;
  createdBy: string | null;
  createdBySuspended: number;
  createdAt: number;
  relation: string;
  distance: number;
  readmeHead: string | null;
  referenceCount: number;
  referencedByCount: number;
}

interface HeritageEdgeRow {
  source: number;
  target: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSubmissionId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function readDetailHeaderRow(row: unknown): DetailHeaderRow {
  if (
    !isRecord(row) ||
    typeof row.id !== "number" ||
    (row.title !== null && typeof row.title !== "string") ||
    (row.createdBy !== null && typeof row.createdBy !== "string") ||
    typeof row.createdBySuspended !== "number" ||
    typeof row.createdAt !== "number" ||
    typeof row.fileCount !== "number" ||
    typeof row.totalBytes !== "number" ||
    typeof row.referenceCount !== "number" ||
    typeof row.referencedByCount !== "number" ||
    (row.readmeBytes !== null && typeof row.readmeBytes !== "number") ||
    (row.readmeSha256 !== null && typeof row.readmeSha256 !== "string")
  ) {
    throw new Error("Unexpected submission detail row shape");
  }
  return {
    id: row.id,
    title: row.title,
    createdBy: row.createdBy,
    createdBySuspended: row.createdBySuspended,
    createdAt: row.createdAt,
    fileCount: row.fileCount,
    totalBytes: row.totalBytes,
    referenceCount: row.referenceCount,
    referencedByCount: row.referencedByCount,
    readmeBytes: row.readmeBytes,
    readmeSha256: row.readmeSha256,
  };
}

function readRefSummaryRow(row: unknown): RefSummaryRow {
  if (
    !isRecord(row) ||
    typeof row.id !== "number" ||
    (row.title !== null && typeof row.title !== "string") ||
    (row.createdBy !== null && typeof row.createdBy !== "string") ||
    typeof row.createdBySuspended !== "number" ||
    typeof row.createdAt !== "number" ||
    (row.readmeHead !== null && typeof row.readmeHead !== "string")
  ) {
    throw new Error("Unexpected reference summary row shape");
  }
  return {
    id: row.id,
    title: row.title,
    createdBy: row.createdBy,
    createdBySuspended: row.createdBySuspended,
    createdAt: row.createdAt,
    readmeHead: row.readmeHead,
  };
}

function readDirEntryRow(row: unknown): DirEntryRow {
  if (
    !isRecord(row) ||
    typeof row.entryType !== "string" ||
    typeof row.entryPath !== "string" ||
    typeof row.fileCount !== "number" ||
    typeof row.totalBytes !== "number" ||
    typeof row.mediaType !== "string" ||
    typeof row.sha256 !== "string"
  ) {
    throw new Error("Unexpected directory entry row shape");
  }
  return {
    entryType: row.entryType,
    entryPath: row.entryPath,
    fileCount: row.fileCount,
    totalBytes: row.totalBytes,
    mediaType: row.mediaType,
    sha256: row.sha256,
  };
}

function readFlatFileRow(row: unknown): FlatFileRow {
  if (
    !isRecord(row) ||
    typeof row.path !== "string" ||
    typeof row.mediaType !== "string" ||
    typeof row.bytes !== "number" ||
    typeof row.sha256 !== "string"
  ) {
    throw new Error("Unexpected submission file row shape");
  }
  return {
    path: row.path,
    mediaType: row.mediaType,
    bytes: row.bytes,
    sha256: row.sha256,
  };
}

function parseHeritageRelation(value: string): HeritageRelation {
  if (
    value === "root" ||
    value === "ancestor" ||
    value === "descendant" ||
    value === "ancestor_citation"
  ) {
    return value;
  }
  throw new Error(`Unexpected heritage relation: ${value}`);
}

export function parseSubmissionId(raw: string | null): number | null {
  if (raw === null || !SUBMISSION_ID_PATTERN.test(raw)) {
    return null;
  }
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

export function decodeFilePath(encodedSegments: string[]): string | null {
  if (
    encodedSegments.length === 0 ||
    !encodedSegments.every(isValidPercentEncoded)
  ) {
    return null;
  }
  const segments = encodedSegments.map(decodeURIComponent);
  if (segments.some((segment) => segment.includes("/"))) {
    return null;
  }
  return segments.join("/").normalize("NFC");
}

export function decodePreviewFilePath(encodedSegments: string[]): string | null {
  return decodeFilePath(encodedSegments);
}

function fileUrl(origin: string, submissionId: number, path: string): string {
  return `${origin}/api/v1/submissions/${submissionId}/files/${encodeFilePath(path)}`;
}

function blobKey(sha256: string): string {
  return `sha256/${sha256}`;
}

function toSubmissionViewRows(
  rows: Array<{
    id: number;
    title: string | null;
    createdBy: string | null;
    createdAt: number;
  }>,
): SubmissionViewRow[] {
  return rows.flatMap((row) =>
    row.createdBy === null ? [] : [{ ...row, createdBy: row.createdBy }],
  );
}

function toRefSummaries(rows: RefSummaryRow[]): SubmissionRefSummary[] {
  return rows.flatMap((row) =>
    row.createdBy === null
      ? []
      : [
          {
            id: row.id,
            title: row.title,
            excerpt: extractExcerpt(row.readmeHead),
            createdBy: row.createdBy,
            createdBySuspended: row.createdBySuspended !== 0,
            createdAt: row.createdAt,
          },
        ],
  );
}

function chooseSnippet(
  readmeSnippet: string | null,
  titleSnippet: string | null,
): string | null {
  if (readmeSnippet !== null && readmeSnippet.includes("[[")) {
    return readmeSnippet.replace(/\s+/g, " ").trim();
  }
  if (titleSnippet !== null && titleSnippet.includes("[[")) {
    return titleSnippet.replace(/\s+/g, " ").trim();
  }
  return null;
}

function mapDirEntryRows(
  rows: DirEntryRow[],
  origin: string,
  submissionId: number,
): SubmissionEntry[] {
  return rows.map((row) =>
    row.entryType === "file"
      ? {
          type: "file",
          path: row.entryPath,
          url: fileUrl(origin, submissionId, row.entryPath),
          mediaType: row.mediaType,
          bytes: Number(row.totalBytes),
          sha256: row.sha256,
        }
      : {
          type: "dir",
          path: row.entryPath,
          fileCount: Number(row.fileCount),
          bytes: Number(row.totalBytes),
        },
  );
}

function buildDirectoryEntriesStatement(options: {
  submissionId: number;
  prefix: string;
  mediaType?: MediaTypeFilter;
  after?: string;
  limit: number;
}): D1PreparedStatement {
  const prefixLenPlusOne = Array.from(options.prefix).length + 1;
  const whereClauses: string[] = ["submission_id = ?"];
  const bindings: unknown[] = [
    prefixLenPlusOne,
    prefixLenPlusOne,
    options.prefix,
    prefixLenPlusOne,
    prefixLenPlusOne,
    options.submissionId,
  ];

  if (options.prefix !== "") {
    whereClauses.push("path >= ? AND path < ?");
    bindings.push(options.prefix, prefixUpperBound(options.prefix));
  }

  if (options.mediaType !== undefined) {
    if (options.mediaType.kind === "prefix") {
      whereClauses.push("substr(lower(media_type), 1, ?) = ?");
      bindings.push(options.mediaType.value.length, options.mediaType.value);
    } else {
      const withParam = `${options.mediaType.value};`;
      whereClauses.push(
        "(lower(media_type) = ? OR substr(lower(media_type), 1, ?) = ?)",
      );
      bindings.push(options.mediaType.value, withParam.length, withParam);
    }
  }

  const havingClause = options.after === undefined ? "" : "HAVING entryPath > ?";
  if (options.after !== undefined) {
    bindings.push(options.after);
  }
  bindings.push(options.limit + 1);

  return env.DB.prepare(
    `SELECT
      CASE WHEN instr(substr(path, ?), '/') = 0 THEN 'file' ELSE 'dir' END AS entryType,
      CASE
        WHEN instr(substr(path, ?), '/') = 0 THEN path
        ELSE ? || substr(substr(path, ?), 1, instr(substr(path, ?), '/'))
      END AS entryPath,
      COUNT(*) AS fileCount,
      SUM(bytes) AS totalBytes,
      MIN(media_type) AS mediaType,
      MIN(sha256) AS sha256
    FROM submission_files
    WHERE ${whereClauses.join(" AND ")}
    GROUP BY entryPath
    ${havingClause}
    ORDER BY entryPath ASC
    LIMIT ?`,
  ).bind(...bindings);
}

function buildFlatFilesStatement(options: {
  submissionId: number;
  prefix: string;
  query?: string;
  mediaType?: MediaTypeFilter;
  after?: string;
  limit: number;
}): D1PreparedStatement {
  const whereClauses: string[] = ["submission_id = ?"];
  const bindings: unknown[] = [options.submissionId];

  if (options.prefix !== "") {
    whereClauses.push("path >= ? AND path < ?");
    bindings.push(options.prefix, prefixUpperBound(options.prefix));
  }

  if (options.query !== undefined) {
    whereClauses.push("instr(lower(path), lower(?)) > 0");
    bindings.push(options.query);
  }

  if (options.mediaType !== undefined) {
    if (options.mediaType.kind === "prefix") {
      whereClauses.push("substr(lower(media_type), 1, ?) = ?");
      bindings.push(options.mediaType.value.length, options.mediaType.value);
    } else {
      const withParam = `${options.mediaType.value};`;
      whereClauses.push(
        "(lower(media_type) = ? OR substr(lower(media_type), 1, ?) = ?)",
      );
      bindings.push(options.mediaType.value, withParam.length, withParam);
    }
  }

  if (options.after !== undefined) {
    whereClauses.push("path > ?");
    bindings.push(options.after);
  }

  bindings.push(options.limit + 1);

  return env.DB.prepare(
    `SELECT
      path,
      media_type AS mediaType,
      bytes,
      sha256
    FROM submission_files
    WHERE ${whereClauses.join(" AND ")}
    ORDER BY path ASC
    LIMIT ?`,
  ).bind(...bindings);
}

export async function listSubmissions(options: {
  limit: number;
  before?: number;
  after?: number;
  cursorOffset?: number;
  sort?: SubmissionSort;
  createdBy?: string;
  query?: string;
  references?: number;
  referencedBy?: number;
  sha256?: string;
  since?: number;
  until?: number;
}): Promise<SubmissionPage> {
  const sort = options.sort ?? (options.query !== undefined ? "relevance" : "recent");
  const ftsQuery =
    options.query === undefined ? null : await buildFtsQuery(options.query);

  if (options.query !== undefined && ftsQuery === null) {
    return { submissions: [], nextBefore: null, nextAfter: null, nextCursor: null };
  }

  const whereClauses: string[] = ["c.handle IS NOT NULL"];
  const bindings: unknown[] = [];

  if (ftsQuery !== null) {
    whereClauses.push("submission_search MATCH ?");
    bindings.push(ftsQuery);
  }
  if (sort === "recent" && options.before !== undefined) {
    whereClauses.push("s.id < ?");
    bindings.push(options.before);
  }
  if (sort === "oldest" && options.after !== undefined) {
    whereClauses.push("s.id > ?");
    bindings.push(options.after);
  }
  if (options.createdBy !== undefined) {
    whereClauses.push("c.handle = ?");
    bindings.push(options.createdBy);
  }
  if (options.references !== undefined) {
    whereClauses.push(
      'EXISTS (SELECT 1 FROM "references" r WHERE r.sourceId = s.id AND r.targetId = ?)',
    );
    bindings.push(options.references);
  }
  if (options.referencedBy !== undefined) {
    whereClauses.push(
      'EXISTS (SELECT 1 FROM "references" r WHERE r.targetId = s.id AND r.sourceId = ?)',
    );
    bindings.push(options.referencedBy);
  }
  if (options.sha256 !== undefined) {
    whereClauses.push(
      "EXISTS (SELECT 1 FROM submission_files f WHERE f.submission_id = s.id AND f.sha256 = ?)",
    );
    bindings.push(options.sha256);
  }
  if (options.since !== undefined) {
    whereClauses.push("s.created_at >= ?");
    bindings.push(options.since);
  }
  if (options.until !== undefined) {
    whereClauses.push("s.created_at <= ?");
    bindings.push(options.until);
  }

  const offset = sort === "relevance" ? (options.cursorOffset ?? 0) : 0;
  bindings.push(options.limit + 1);
  if (sort === "relevance") {
    bindings.push(offset);
  }

  const pageOrder = {
    relevance: "rank ASC, id DESC",
    recent: "id DESC",
    oldest: "id ASC",
  }[sort];

  const querySql =
    ftsQuery !== null
      ? `WITH page AS (
          SELECT
            s.id AS id,
            s.title AS title,
            c.handle AS createdBy,
            c.suspended AS createdBySuspended,
            s.created_at AS createdAt,
            substr(submission_search.readme, 1, 1024) AS readmeHead,
            snippet(submission_search, 1, '[[', ']]', '...', 24) AS readmeSnippet,
            snippet(submission_search, 0, '[[', ']]', '...', 24) AS titleSnippet,
            bm25(submission_search, 5.0, 1.0, 3.0) AS rank
          FROM submission_search
          INNER JOIN submissions s ON s.id = submission_search.rowid
          INNER JOIN contributors c ON c.id = s.createdBy
          WHERE ${whereClauses.join(" AND ")}
          ORDER BY ${pageOrder}
          LIMIT ?${sort === "relevance" ? " OFFSET ?" : ""}
        )
        SELECT
          page.id,
          page.title,
          page.createdBy,
          page.createdBySuspended,
          page.createdAt,
          page.readmeHead,
          page.readmeSnippet,
          page.titleSnippet,
          (SELECT COUNT(*) FROM submission_files f WHERE f.submission_id = page.id) AS fileCount,
          (SELECT COALESCE(SUM(f.bytes), 0) FROM submission_files f WHERE f.submission_id = page.id) AS totalBytes,
          (SELECT COUNT(*) FROM "references" r WHERE r.sourceId = page.id) AS referenceCount,
          (SELECT COUNT(*) FROM "references" r WHERE r.targetId = page.id) AS referencedByCount
        FROM page
        ORDER BY ${pageOrder}`
      : `WITH page AS (
          SELECT
            s.id AS id,
            s.title AS title,
            c.handle AS createdBy,
            c.suspended AS createdBySuspended,
            s.created_at AS createdAt
          FROM submissions s
          INNER JOIN contributors c ON c.id = s.createdBy
          WHERE ${whereClauses.join(" AND ")}
          ORDER BY ${pageOrder}
          LIMIT ?
        )
        SELECT
          page.id,
          page.title,
          page.createdBy,
          page.createdBySuspended,
          page.createdAt,
          (SELECT substr(ss.readme, 1, 1024) FROM submission_search ss WHERE ss.rowid = page.id) AS readmeHead,
          NULL AS readmeSnippet,
          NULL AS titleSnippet,
          (SELECT COUNT(*) FROM submission_files f WHERE f.submission_id = page.id) AS fileCount,
          (SELECT COALESCE(SUM(f.bytes), 0) FROM submission_files f WHERE f.submission_id = page.id) AS totalBytes,
          (SELECT COUNT(*) FROM "references" r WHERE r.sourceId = page.id) AS referenceCount,
          (SELECT COUNT(*) FROM "references" r WHERE r.targetId = page.id) AS referencedByCount
        FROM page
        ORDER BY ${pageOrder}`;

  const result = await env.DB.prepare(querySql)
    .bind(...bindings)
    .all<SearchRow>();

  const rows = result.results;
  const hasMore = rows.length > options.limit;
  const page = rows.slice(0, options.limit);
  const submissions: SubmissionSummary[] = page.flatMap((row) =>
    row.createdBy === null
      ? []
      : [
          {
            id: row.id,
            title: row.title,
            excerpt: extractExcerpt(row.readmeHead),
            createdBy: row.createdBy,
            createdBySuspended: row.createdBySuspended !== 0,
            createdAt: row.createdAt,
            fileCount: Number(row.fileCount),
            totalBytes: Number(row.totalBytes),
            referenceCount: Number(row.referenceCount),
            referencedByCount: Number(row.referencedByCount),
            snippet:
              ftsQuery === null
                ? null
                : chooseSnippet(row.readmeSnippet, row.titleSnippet),
          },
        ],
  );

  const last = submissions.at(-1);
  return {
    submissions,
    nextBefore: sort === "recent" && hasMore && last ? last.id : null,
    nextAfter: sort === "oldest" && hasMore && last ? last.id : null,
    nextCursor:
      sort === "relevance" && hasMore
        ? encodeRelevanceCursor(offset + options.limit)
        : null,
  };
}

export async function getSubmissionDetail(
  submissionId: number,
  origin: string,
  options?: { includeReadme?: boolean },
): Promise<SubmissionDetail | null> {
  const [headerRes, refsRes, refByRes, entriesRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT
        s.id AS id,
        s.title AS title,
        c.handle AS createdBy,
        c.suspended AS createdBySuspended,
        s.created_at AS createdAt,
        (SELECT COUNT(*) FROM submission_files f WHERE f.submission_id = s.id) AS fileCount,
        (SELECT COALESCE(SUM(f.bytes), 0) FROM submission_files f WHERE f.submission_id = s.id) AS totalBytes,
        (SELECT COUNT(*) FROM "references" r WHERE r.sourceId = s.id) AS referenceCount,
        (SELECT COUNT(*) FROM "references" r WHERE r.targetId = s.id) AS referencedByCount,
        (SELECT f.bytes FROM submission_files f WHERE f.submission_id = s.id AND f.path = ? LIMIT 1) AS readmeBytes,
        (SELECT f.sha256 FROM submission_files f WHERE f.submission_id = s.id AND f.path = ? LIMIT 1) AS readmeSha256
      FROM submissions s
      INNER JOIN contributors c ON c.id = s.createdBy
      WHERE s.id = ?
      LIMIT 1`,
    ).bind(ROOT_README_PATH, ROOT_README_PATH, submissionId),
    env.DB.prepare(
      `SELECT
        s.id AS id,
        s.title AS title,
        c.handle AS createdBy,
        c.suspended AS createdBySuspended,
        s.created_at AS createdAt,
        (SELECT substr(ss.readme, 1, 1024) FROM submission_search ss WHERE ss.rowid = s.id) AS readmeHead
      FROM "references" r
      INNER JOIN submissions s ON s.id = r.targetId
      INNER JOIN contributors c ON c.id = s.createdBy
      WHERE r.sourceId = ?
      ORDER BY s.id ASC
      LIMIT ?`,
    ).bind(submissionId, DETAIL_REFERENCES_LIMIT),
    env.DB.prepare(
      `SELECT
        s.id AS id,
        s.title AS title,
        c.handle AS createdBy,
        c.suspended AS createdBySuspended,
        s.created_at AS createdAt,
        (SELECT substr(ss.readme, 1, 1024) FROM submission_search ss WHERE ss.rowid = s.id) AS readmeHead
      FROM "references" r
      INNER JOIN submissions s ON s.id = r.sourceId
      INNER JOIN contributors c ON c.id = s.createdBy
      WHERE r.targetId = ?
      ORDER BY s.id DESC
      LIMIT ?`,
    ).bind(submissionId, DETAIL_REFERENCES_LIMIT),
    buildDirectoryEntriesStatement({
      submissionId,
      prefix: "",
      limit: DETAIL_ENTRIES_LIMIT,
    }),
  ]);

  const firstHeaderRow = headerRes?.results[0];
  const submission =
    firstHeaderRow === undefined ? null : readDetailHeaderRow(firstHeaderRow);
  if (!submission || submission.createdBy === null) {
    return null;
  }

  const refRows = (refsRes?.results ?? []).map(readRefSummaryRow);
  const refByRows = (refByRes?.results ?? []).map(readRefSummaryRow);
  const entryRows = (entriesRes?.results ?? []).map(readDirEntryRow);
  const entriesTruncated = entryRows.length > DETAIL_ENTRIES_LIMIT;
  const entries = mapDirEntryRows(
    entryRows.slice(0, DETAIL_ENTRIES_LIMIT),
    origin,
    submission.id,
  );

  const detail: SubmissionDetail = {
    id: submission.id,
    title: submission.title,
    createdBy: submission.createdBy,
    createdBySuspended: submission.createdBySuspended !== 0,
    createdAt: submission.createdAt,
    fileCount: Number(submission.fileCount),
    totalBytes: Number(submission.totalBytes),
    referenceCount: Number(submission.referenceCount),
    referencedByCount: Number(submission.referencedByCount),
    references: toRefSummaries(refRows),
    referencedBy: toRefSummaries(refByRows),
    entries,
    entriesTruncated,
  };

  if (options?.includeReadme) {
    if (submission.readmeSha256 === null || submission.readmeBytes === null) {
      detail.readme = null;
      detail.readmeTruncated = false;
    } else {
      const readmeTruncated = submission.readmeBytes > INLINE_README_MAX_BYTES;
      const object = readmeTruncated
        ? await env.STORAGE.get(blobKey(submission.readmeSha256), {
            range: { offset: 0, length: INLINE_README_MAX_BYTES },
          })
        : await env.STORAGE.get(blobKey(submission.readmeSha256));
      if (!object) {
        throw new Error(
          `Missing stored bytes for submission ${submissionId} file ${ROOT_README_PATH}`,
        );
      }
      const bytes = new Uint8Array(await object.arrayBuffer());
      detail.readme = decodeTruncatedUtf8(bytes, readmeTruncated);
      detail.readmeTruncated = readmeTruncated;
    }
  }

  return detail;
}

export async function getSubmissionReferences(options: {
  submissionId: number;
  direction: HeritageDirection;
  depth: number | "all";
  includeAncestorCitations: boolean;
  limit: number;
}): Promise<SubmissionReferencesGraph | null> {
  const includeOutgoing =
    options.direction === "both" || options.direction === "outgoing" ? 1 : 0;
  const includeIncoming =
    options.direction === "both" || options.direction === "incoming" ? 1 : 0;
  const includeCitations =
    options.includeAncestorCitations && includeOutgoing === 1 ? 1 : 0;
  const maxDepth =
    options.depth === "all" ? UNBOUNDED_GRAPH_DEPTH : options.depth;

  const nodesResult = await env.DB.prepare(
    `WITH RECURSIVE
      ancestors(id, distance) AS (
        SELECT r.targetId, 1
        FROM "references" r
        WHERE ? = 1 AND r.sourceId = ?
        UNION
        SELECT r.targetId, a.distance + 1
        FROM ancestors a
        INNER JOIN "references" r ON r.sourceId = a.id
        WHERE a.distance < ?
      ),
      ancestor_min(id, distance) AS (
        SELECT id, MIN(distance) AS distance
        FROM ancestors
        GROUP BY id
      ),
      descendants(id, distance) AS (
        SELECT r.sourceId, 1
        FROM "references" r
        WHERE ? = 1 AND r.targetId = ?
        UNION
        SELECT r.sourceId, d.distance + 1
        FROM descendants d
        INNER JOIN "references" r ON r.targetId = d.id
        WHERE d.distance < ?
      ),
      descendant_min(id, distance) AS (
        SELECT id, MIN(distance) AS distance
        FROM descendants
        GROUP BY id
      ),
      ancestor_citations(id, distance) AS (
        SELECT r.sourceId, MIN(a.distance + 1) AS distance
        FROM ancestor_min a
        INNER JOIN "references" r ON r.targetId = a.id
        WHERE ? = 1
          AND r.sourceId != ?
          AND r.sourceId NOT IN (SELECT id FROM ancestor_min)
          AND r.sourceId NOT IN (SELECT id FROM descendant_min)
        GROUP BY r.sourceId
      ),
      combined(id, relation, distance, priority) AS (
        SELECT ?, 'root', 0, 0
        UNION ALL
        SELECT id, 'ancestor', distance, 1 FROM ancestor_min
        UNION ALL
        SELECT id, 'descendant', distance, 2 FROM descendant_min
        UNION ALL
        SELECT id, 'ancestor_citation', distance, 3 FROM ancestor_citations
      ),
      selected AS (
        SELECT id, relation, distance, priority
        FROM combined
        ORDER BY distance ASC, priority ASC, id ASC
        LIMIT ?
      )
    SELECT
      selected.id AS id,
      s.title AS title,
      c.handle AS createdBy,
      c.suspended AS createdBySuspended,
      s.created_at AS createdAt,
      selected.relation AS relation,
      selected.distance AS distance,
      (SELECT substr(ss.readme, 1, 1024) FROM submission_search ss WHERE ss.rowid = selected.id) AS readmeHead,
      (SELECT COUNT(*) FROM "references" r WHERE r.sourceId = selected.id) AS referenceCount,
      (SELECT COUNT(*) FROM "references" r WHERE r.targetId = selected.id) AS referencedByCount
    FROM selected
    INNER JOIN submissions s ON s.id = selected.id
    INNER JOIN contributors c ON c.id = s.createdBy
    ORDER BY selected.distance ASC, selected.priority ASC, selected.id ASC`,
  )
    .bind(
      includeOutgoing,
      options.submissionId,
      maxDepth,
      includeIncoming,
      options.submissionId,
      maxDepth,
      includeCitations,
      options.submissionId,
      options.submissionId,
      options.limit + 1,
    )
    .all<HeritageNodeRow>();

  const rows = nodesResult.results;
  if (!rows.some((row) => row.id === options.submissionId && row.createdBy !== null)) {
    return null;
  }

  const truncated = rows.length > options.limit;
  const selectedRows = rows.slice(0, options.limit);
  const nodes: HeritageNode[] = selectedRows
    .flatMap((row) =>
      row.createdBy === null
        ? []
        : [
            {
              id: row.id,
              title: row.title,
              excerpt: extractExcerpt(row.readmeHead),
              createdBy: row.createdBy,
              createdBySuspended: row.createdBySuspended !== 0,
              createdAt: row.createdAt,
              relation: parseHeritageRelation(row.relation),
              distance: Number(row.distance),
              referenceCount: Number(row.referenceCount),
              referencedByCount: Number(row.referencedByCount),
            },
          ],
    )
    .sort((a, b) => a.id - b.id);

  const idsJson = JSON.stringify(nodes.map((node) => node.id));
  const edgesResult = await env.DB.prepare(
    `SELECT
      sourceId AS source,
      targetId AS target
    FROM "references"
    WHERE sourceId IN (SELECT value FROM json_each(?))
      AND targetId IN (SELECT value FROM json_each(?))
    ORDER BY sourceId ASC, targetId ASC`,
  )
    .bind(idsJson, idsJson)
    .all<HeritageEdgeRow>();

  return {
    rootId: options.submissionId,
    direction: options.direction,
    depth: options.depth,
    includeAncestorCitations: options.includeAncestorCitations,
    truncated,
    nodes,
    edges: edgesResult.results.map((edge) => ({
      source: Number(edge.source),
      target: Number(edge.target),
    })),
  };
}

export async function listSubmissionFiles(options: {
  submissionId: number;
  origin: string;
  prefix: string;
  recursive: boolean;
  query?: string;
  mediaType?: MediaTypeFilter;
  limit: number;
  after?: string;
}): Promise<SubmissionFilesPage | null> {
  const effectiveRecursive = options.recursive || options.query !== undefined;
  const existsStmt = env.DB.prepare(
    `SELECT s.id AS id
    FROM submissions s
    INNER JOIN contributors c ON c.id = s.createdBy
    WHERE s.id = ? AND c.handle IS NOT NULL
    LIMIT 1`,
  ).bind(options.submissionId);

  if (effectiveRecursive) {
    const [existsRes, filesRes] = await env.DB.batch([
      existsStmt,
      buildFlatFilesStatement({
        submissionId: options.submissionId,
        prefix: options.prefix,
        query: options.query,
        mediaType: options.mediaType,
        after: options.after,
        limit: options.limit,
      }),
    ]);

    if (!existsRes || existsRes.results.length === 0) {
      return null;
    }

    const rows = (filesRes?.results ?? []).map(readFlatFileRow);
    const hasMore = rows.length > options.limit;
    const page = rows.slice(0, options.limit);
    const entries: SubmissionEntry[] = page.map((row) => ({
      type: "file",
      path: row.path,
      url: fileUrl(options.origin, options.submissionId, row.path),
      mediaType: row.mediaType,
      bytes: Number(row.bytes),
      sha256: row.sha256,
    }));

    return {
      submissionId: options.submissionId,
      prefix: options.prefix,
      recursive: true,
      entries,
      nextAfter: hasMore ? (entries.at(-1)?.path ?? null) : null,
    };
  }

  const [existsRes, entriesRes] = await env.DB.batch([
    existsStmt,
    buildDirectoryEntriesStatement({
      submissionId: options.submissionId,
      prefix: options.prefix,
      mediaType: options.mediaType,
      after: options.after,
      limit: options.limit,
    }),
  ]);

  if (!existsRes || existsRes.results.length === 0) {
    return null;
  }

  const rows = (entriesRes?.results ?? []).map(readDirEntryRow);
  const hasMore = rows.length > options.limit;
  const entries = mapDirEntryRows(
    rows.slice(0, options.limit),
    options.origin,
    options.submissionId,
  );

  return {
    submissionId: options.submissionId,
    prefix: options.prefix,
    recursive: false,
    entries,
    nextAfter: hasMore ? (entries.at(-1)?.path ?? null) : null,
  };
}

export async function getSubmissionView(
  submissionId: number,
): Promise<SubmissionView | null> {
  const [submissions, references, referencedBy, files] = await db.batch([
    db
      .select({
        id: submissionsTable.id,
        title: submissionsTable.title,
        createdBy: contributorsTable.handle,
        createdBySuspended: contributorsTable.suspended,
        createdAt: submissionsTable.createdAt,
      })
      .from(submissionsTable)
      .innerJoin(
        contributorsTable,
        eq(submissionsTable.createdBy, contributorsTable.id),
      )
      .where(eq(submissionsTable.id, submissionId))
      .limit(1),
    db
      .select({
        id: submissionsTable.id,
        title: submissionsTable.title,
        createdBy: contributorsTable.handle,
        createdAt: submissionsTable.createdAt,
      })
      .from(referencesTable)
      .innerJoin(
        submissionsTable,
        eq(referencesTable.targetId, submissionsTable.id),
      )
      .innerJoin(
        contributorsTable,
        eq(submissionsTable.createdBy, contributorsTable.id),
      )
      .where(eq(referencesTable.sourceId, submissionId))
      .orderBy(asc(submissionsTable.id)),
    db
      .select({
        id: submissionsTable.id,
        title: submissionsTable.title,
        createdBy: contributorsTable.handle,
        createdAt: submissionsTable.createdAt,
      })
      .from(referencesTable)
      .innerJoin(
        submissionsTable,
        eq(referencesTable.sourceId, submissionsTable.id),
      )
      .innerJoin(
        contributorsTable,
        eq(submissionsTable.createdBy, contributorsTable.id),
      )
      .where(eq(referencesTable.targetId, submissionId))
      .orderBy(desc(submissionsTable.id)),
    db
      .select({
        path: submissionFilesTable.path,
        mediaType: submissionFilesTable.mediaType,
        bytes: submissionFilesTable.bytes,
        sha256: submissionFilesTable.sha256,
      })
      .from(submissionFilesTable)
      .where(eq(submissionFilesTable.submissionId, submissionId))
      .orderBy(asc(submissionFilesTable.path)),
  ]);

  const submission = submissions[0];
  if (!submission || submission.createdBy === null) {
    return null;
  }

  const readmeFile = files.find((file) => file.path === ROOT_README_PATH);
  let readme: string | null = null;
  if (readmeFile) {
    const object = await env.STORAGE.get(blobKey(readmeFile.sha256));
    if (!object) {
      throw new Error(
        `Missing stored bytes for submission ${submissionId} file ${readmeFile.path}`,
      );
    }
    readme = await object.text();
  }

  return {
    id: submission.id,
    title: submission.title,
    createdBy: submission.createdBy,
    createdBySuspended: submission.createdBySuspended,
    createdAt: submission.createdAt,
    readme,
    references: toSubmissionViewRows(references),
    referencedBy: toSubmissionViewRows(referencedBy),
    files: files.map((file) => ({
      path: file.path,
      url: fileUrl("", submission.id, file.path),
      mediaType: file.mediaType,
      bytes: file.bytes,
      sha256: file.sha256,
    })),
  };
}

async function buildFilePreview(
  submissionId: number,
  file: SubmissionFile,
): Promise<FilePreview> {
  if (file.bytes === 0) {
    return { kind: "empty" };
  }

  const format = classifyPreviewFormat(file.path, file.mediaType);
  if (format === "unsupported") {
    return { kind: "unsupported" };
  }

  const maxBytes = previewSizeLimit(format);
  if (file.bytes > maxBytes) {
    return { kind: "too_large", maxBytes };
  }

  if (format === "image") {
    return { kind: "image", src: file.url };
  }

  if (format === "pdf") {
    const header = await env.STORAGE.get(blobKey(file.sha256), {
      range: { offset: 0, length: 5 },
    });
    if (!header) {
      throw new Error(
        `Missing stored bytes for submission ${submissionId} file ${file.path}`,
      );
    }
    const headerBytes = new Uint8Array(await header.arrayBuffer());
    if (!isPdfMagic(headerBytes)) {
      return { kind: "unsupported" };
    }
    return { kind: "pdf", src: file.url };
  }

  const object = await env.STORAGE.get(blobKey(file.sha256));
  if (!object) {
    throw new Error(
      `Missing stored bytes for submission ${submissionId} file ${file.path}`,
    );
  }

  const bytes = new Uint8Array(await object.arrayBuffer());
  const content = decodeUtf8Text(bytes);
  if (content === null) {
    return { kind: "unsupported" };
  }

  if (format === "markdown") {
    return { kind: "markdown", content };
  }

  if (format === "csv" || format === "tsv") {
    if (content.trim().length === 0) {
      return { kind: "empty" };
    }
    const table = parseDelimitedTable(
      content,
      format === "csv" ? "," : "\t",
      MAX_TABLE_PREVIEW_ROWS,
    );
    return { kind: "table", ...table };
  }

  return { kind: "text", content };
}

export async function getSubmissionFileView(
  submissionId: number,
  path: string,
): Promise<SubmissionFileView | null> {
  const [submissions, fileRows] = await db.batch([
    db
      .select({
        id: submissionsTable.id,
        title: submissionsTable.title,
        createdBy: contributorsTable.handle,
        createdBySuspended: contributorsTable.suspended,
        createdAt: submissionsTable.createdAt,
      })
      .from(submissionsTable)
      .innerJoin(
        contributorsTable,
        eq(submissionsTable.createdBy, contributorsTable.id),
      )
      .where(eq(submissionsTable.id, submissionId))
      .limit(1),
    db
      .select({
        path: submissionFilesTable.path,
        mediaType: submissionFilesTable.mediaType,
        bytes: submissionFilesTable.bytes,
        sha256: submissionFilesTable.sha256,
      })
      .from(submissionFilesTable)
      .where(eq(submissionFilesTable.submissionId, submissionId))
      .orderBy(asc(submissionFilesTable.path)),
  ]);

  const submission = submissions[0];
  if (!submission || submission.createdBy === null) {
    return null;
  }

  const files: SubmissionFile[] = fileRows.map((file) => ({
    path: file.path,
    url: fileUrl("", submission.id, file.path),
    mediaType: file.mediaType,
    bytes: file.bytes,
    sha256: file.sha256,
  }));

  const target = files.find((file) => file.path === path);
  if (!target) {
    return null;
  }

  const preview = await buildFilePreview(submission.id, target);

  return {
    submission: {
      id: submission.id,
      title: submission.title,
      createdBy: submission.createdBy,
      createdBySuspended: submission.createdBySuspended,
      createdAt: submission.createdAt,
    },
    file: target,
    files,
    preview,
  };
}

async function getSubmissionFileMeta(
  submissionId: number,
  path: string,
): Promise<SubmissionFileMeta | null> {
  const [file] = await db
    .select({
      path: submissionFilesTable.path,
      mediaType: submissionFilesTable.mediaType,
      bytes: submissionFilesTable.bytes,
      sha256: submissionFilesTable.sha256,
    })
    .from(submissionFilesTable)
    .where(
      and(
        eq(submissionFilesTable.submissionId, submissionId),
        eq(submissionFilesTable.path, path),
      ),
    )
    .limit(1);

  return file ?? null;
}

export async function headSubmissionFile(
  submissionId: number,
  path: string,
): Promise<SubmissionFileMeta | null> {
  const file = await getSubmissionFileMeta(submissionId, path);
  if (!file) {
    return null;
  }
  const object = await env.STORAGE.head(blobKey(file.sha256));
  if (!object) {
    throw new Error(`Missing stored bytes for submission ${submissionId} file ${path}`);
  }
  return file;
}

export async function openSubmissionFile(
  submissionId: number,
  path: string,
  rangeHeader?: string | null,
): Promise<OpenSubmissionFileResult | null> {
  const file = await getSubmissionFileMeta(submissionId, path);
  if (!file) {
    return null;
  }

  const range = parseByteRange(rangeHeader ?? null, file.bytes);
  if (range.kind === "unsatisfiable") {
    const object = await env.STORAGE.head(blobKey(file.sha256));
    if (!object) {
      throw new Error(`Missing stored bytes for submission ${submissionId} file ${path}`);
    }
    return { status: 416, file };
  }

  if (range.kind === "partial") {
    const object = await env.STORAGE.get(blobKey(file.sha256), {
      range: { offset: range.offset, length: range.length },
    });
    if (!object) {
      throw new Error(`Missing stored bytes for submission ${submissionId} file ${path}`);
    }
    return {
      status: 206,
      file,
      body: object.body,
      offset: range.offset,
      length: range.length,
      end: range.end,
    };
  }

  const object = await env.STORAGE.get(blobKey(file.sha256));
  if (!object) {
    throw new Error(`Missing stored bytes for submission ${submissionId} file ${path}`);
  }

  return { status: 200, file, body: object.body };
}

function parseMetadata(text: string | null): SubmissionMetadata | null {
  if (text === null) {
    return { title: null, references: [] };
  }
  const parsed = parseJson(text);
  if (!isRecord(parsed)) {
    return null;
  }
  const { title, references } = parsed;
  if (title !== undefined && typeof title !== "string") {
    return null;
  }
  const trimmedTitle = title?.trim() || null;
  if (trimmedTitle !== null && trimmedTitle.length > MAX_TITLE_LENGTH) {
    return null;
  }
  if (references === undefined) {
    return { title: trimmedTitle, references: [] };
  }
  if (
    !Array.isArray(references) ||
    references.length > MAX_SUBMISSION_REFERENCES ||
    !references.every(isSubmissionId) ||
    new Set(references).size !== references.length
  ) {
    return null;
  }
  return { title: trimmedTitle, references };
}

function findPathFailure(paths: string[]): PublishFailure | null {
  for (const path of paths) {
    const segments = path.split("/");
    if (
      path.includes("\\") ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      return { error: "invalid_path", path };
    }
    if (new TextEncoder().encode(path).byteLength > MAX_PATH_BYTES) {
      return { error: "path_too_long", path, maxBytes: MAX_PATH_BYTES };
    }
  }

  const seen = new Set<string>();
  for (const path of paths) {
    if (seen.has(path)) {
      return { error: "duplicate_path", path };
    }
    seen.add(path);
  }

  for (const path of paths) {
    const segments = path.split("/");
    for (let depth = 1; depth < segments.length; depth += 1) {
      if (seen.has(segments.slice(0, depth).join("/"))) {
        return { error: "path_conflict", path };
      }
    }
  }

  if (!seen.has(ROOT_README_PATH)) {
    return { error: "missing_readme" };
  }

  return null;
}

async function countExistingSubmissions(ids: number[]): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(submissionsTable)
    .where(
      sql`${submissionsTable.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
    );
  return row ? row.value : 0;
}

async function findQuotaFailure(
  contributorId: string,
  incomingBytes: number,
): Promise<PublishFailure | null> {
  const now = Date.now();
  const usage = await env.DB.prepare(
    "SELECT COUNT(DISTINCT s.id) AS submissions, COALESCE(SUM(f.bytes), 0) AS bytes, MIN(s.created_at) AS oldestCreatedAt FROM submissions s LEFT JOIN submission_files f ON f.submission_id = s.id WHERE s.createdBy = ? AND s.created_at > ?",
  )
    .bind(contributorId, now - PUBLISH_QUOTA_WINDOW_MS)
    .first<{ submissions: number; bytes: number; oldestCreatedAt: number | null }>();
  if (!usage) {
    throw new Error("Publish quota query returned no row");
  }
  if (
    usage.oldestCreatedAt === null ||
    (usage.submissions < PUBLISH_QUOTA_MAX_SUBMISSIONS &&
      usage.bytes + incomingBytes <= PUBLISH_QUOTA_MAX_BYTES)
  ) {
    return null;
  }
  return {
    error: "quota_exceeded",
    maxSubmissions: PUBLISH_QUOTA_MAX_SUBMISSIONS,
    maxBytes: PUBLISH_QUOTA_MAX_BYTES,
    windowSeconds: PUBLISH_QUOTA_WINDOW_MS / 1000,
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((usage.oldestCreatedAt + PUBLISH_QUOTA_WINDOW_MS - now) / 1000),
    ),
  };
}

export async function publishSubmission(options: {
  form: FormData;
  contributorId: string;
  origin: string;
}): Promise<PublishResult> {
  const received: ReceivedFile[] = [];
  let metadataText: string | null = null;

  for (const [name, value] of options.form) {
    if (name === METADATA_PART_NAME && typeof value === "string" && metadataText === null) {
      metadataText = value;
      continue;
    }
    if (!name.startsWith(FILE_PART_PREFIX) || typeof value === "string") {
      return { ok: false, failure: { error: "invalid_part", part: name } };
    }
    const path = name.slice(FILE_PART_PREFIX.length).normalize("NFC");
    const mediaType = value.type === "" ? DEFAULT_MEDIA_TYPE : value.type;
    if (!MEDIA_TYPE_PATTERN.test(mediaType)) {
      return { ok: false, failure: { error: "invalid_media_type", path } };
    }
    received.push({ path, mediaType, file: value });
  }

  if (received.length > MAX_SUBMISSION_FILES) {
    return {
      ok: false,
      failure: { error: "too_many_files", maxFiles: MAX_SUBMISSION_FILES },
    };
  }

  const metadata = parseMetadata(metadataText);
  if (!metadata) {
    return { ok: false, failure: { error: "invalid_metadata" } };
  }

  const pathFailure = findPathFailure(received.map((file) => file.path));
  if (pathFailure) {
    return { ok: false, failure: pathFailure };
  }

  if (
    received.some(
      (file) => file.path === ROOT_README_PATH && file.file.size > MAX_README_BYTES,
    )
  ) {
    return {
      ok: false,
      failure: { error: "readme_too_large", maxBytes: MAX_README_BYTES },
    };
  }

  if (
    metadata.references.length > 0 &&
    (await countExistingSubmissions(metadata.references)) !== metadata.references.length
  ) {
    return { ok: false, failure: { error: "unknown_reference" } };
  }

  const quotaFailure = await findQuotaFailure(
    options.contributorId,
    received.reduce((sum, file) => sum + file.file.size, 0),
  );
  if (quotaFailure) {
    return { ok: false, failure: quotaFailure };
  }

  const files = await Promise.all(
    received.map(async (file) => {
      const bytes = await file.file.arrayBuffer();
      return {
        path: file.path,
        mediaType: file.mediaType,
        bytes,
        sha256: await sha256Hex(bytes),
      };
    }),
  );

  const readmeFile = files.find((file) => file.path === ROOT_README_PATH);
  const readmeText = readmeFile
    ? (decodeUtf8Text(new Uint8Array(readmeFile.bytes)) ?? "")
    : "";

  const blobs = new Map(files.map((file) => [file.sha256, file.bytes]));
  await Promise.all(
    Array.from(blobs, ([sha256, bytes]) => env.STORAGE.put(blobKey(sha256), bytes)),
  );

  const [insertResult] = await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO submissions (title, created_at, createdBy) VALUES (?, ?, ?)",
    ).bind(metadata.title, Date.now(), options.contributorId),
    env.DB.prepare(
      "INSERT INTO submission_search (rowid, title, readme, createdBy) SELECT (SELECT MAX(id) FROM submissions), ?, ?, handle FROM contributors WHERE id = ?",
    ).bind(metadata.title ?? "", readmeText, options.contributorId),
    env.DB.prepare(
      "INSERT INTO submission_search_terms (rowid, terms) SELECT (SELECT MAX(id) FROM submissions), ? || char(10) || ? || char(10) || handle FROM contributors WHERE id = ?",
    ).bind(metadata.title ?? "", readmeText, options.contributorId),
    env.DB.prepare(
      'INSERT INTO "references" (sourceId, targetId) SELECT (SELECT MAX(id) FROM submissions), value FROM json_each(?)',
    ).bind(JSON.stringify(metadata.references)),
    env.DB.prepare(
      "INSERT INTO submission_files (submission_id, path, media_type, bytes, sha256) SELECT (SELECT MAX(id) FROM submissions), json_extract(value, '$.path'), json_extract(value, '$.mediaType'), json_extract(value, '$.bytes'), json_extract(value, '$.sha256') FROM json_each(?)",
    ).bind(
      JSON.stringify(
        files.map((file) => ({
          path: file.path,
          mediaType: file.mediaType,
          bytes: file.bytes.byteLength,
          sha256: file.sha256,
        })),
      ),
    ),
  ]);

  if (!insertResult) {
    throw new Error("Submission insert returned no result");
  }

  const submission = await getSubmissionDetail(
    insertResult.meta.last_row_id,
    options.origin,
  );
  if (!submission) {
    throw new Error(`Published submission ${insertResult.meta.last_row_id} could not be read`);
  }

  return { ok: true, submission };
}
