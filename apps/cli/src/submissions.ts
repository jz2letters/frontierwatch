import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  encodeFilePath,
  failCli,
  fetchAllSubmissionFiles,
  fetchFileBytes,
  fetchSubmissionDetail,
  fetchSubmissionFilesPage,
  fetchSubmissionReferences,
  fetchSubmissionsPage,
  headSubmissionFile,
  type HeritageDirection,
  type HeritageNode,
  type SubmissionEntry,
  type SubmissionFileEntry,
  type SubmissionReferencesGraph,
} from "./api.js";
import {
  formatBytes,
  formatDate,
  formatFileCount,
  formatHandle,
  formatIsoTimestamp,
  formatNumber,
  formatSnippet,
  formatUnifiedDiff,
  isTextFile,
  printLine,
  stripControlBytes,
  stripControlCharacters,
  parseTimeBound,
} from "./format.js";

const POSITIVE_INT_PATTERN = /^[1-9][0-9]*$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const LINE_CHUNK_BYTES = 16 * 1024;
const MAX_DIFF_TEXT_BYTES = 512 * 1024;
const PULL_CONCURRENCY = 6;

function parsePositiveInt(raw: string): number | null {
  if (!POSITIVE_INT_PATTERN.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function parseDirectionFlag(raw: string): HeritageDirection | null {
  if (raw === "both") {
    return "both";
  }
  if (raw === "out" || raw === "outgoing") {
    return "outgoing";
  }
  if (raw === "in" || raw === "incoming") {
    return "incoming";
  }
  return null;
}

function parseDepthFlag(raw: string): string | null {
  if (raw === "all") {
    return "all";
  }
  const value = parsePositiveInt(raw);
  if (value === null || value > 50) {
    return null;
  }
  return String(value);
}

function validateRelativePath(raw: string): string | null {
  const normalized = raw.normalize("NFC");
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    normalized.includes("\\")
  ) {
    return null;
  }
  const trimmed = normalized.endsWith("/")
    ? normalized.slice(0, -1)
    : normalized;
  if (trimmed.length === 0) {
    return null;
  }
  const segments = trimmed.split("/");
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    return null;
  }
  return normalized;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function writeStdoutBytes(bytes: Uint8Array, raw: boolean): Promise<void> {
  const output = raw || !process.stdout.isTTY ? bytes : stripControlBytes(bytes);
  return new Promise((resolveWrite, rejectWrite) => {
    process.stdout.write(output, (error) => {
      if (error) {
        rejectWrite(error);
      } else {
        resolveWrite();
      }
    });
  });
}

function formatEntryLine(entry: SubmissionEntry, pathWidth: number): string {
  const paddedPath = entry.path.padEnd(pathWidth);
  if (entry.type === "dir") {
    return `${paddedPath}  ${formatFileCount(entry.fileCount).padEnd(11)}  ${formatBytes(entry.bytes)}`;
  }
  return `${paddedPath}  ${formatBytes(entry.bytes).padEnd(11)}  sha256:${entry.sha256.slice(0, 8)}`;
}

function nodeLabel(node: { title: string | null; excerpt: string | null }): string {
  return node.title ?? node.excerpt ?? "(untitled)";
}

function renderTimeline(graph: SubmissionReferencesGraph): string[] {
  const outgoingBySource = new Map<number, number[]>();
  for (const edge of graph.edges) {
    const list = outgoingBySource.get(edge.source) ?? [];
    list.push(edge.target);
    outgoingBySource.set(edge.source, list);
  }
  const ancestorIds = new Set(
    graph.nodes
      .filter((node) => node.relation === "ancestor")
      .map((node) => node.id),
  );

  const lines: string[] = [];
  for (const node of graph.nodes) {
    const refs = outgoingBySource.get(node.id) ?? [];
    let tag: string;
    if (node.relation === "root") {
      tag = "[root]";
    } else if (node.relation === "ancestor") {
      tag = "[ancestor]";
    } else if (node.relation === "descendant") {
      tag = "[descendant]";
    } else {
      const citedAncestors = refs.filter((targetId) => ancestorIds.has(targetId));
      tag =
        citedAncestors.length > 0
          ? `[cites ${citedAncestors.map((id) => `#${id}`).join(", ")}]`
          : "[ancestor_citation]";
    }

    const refsSuffix =
      refs.length > 0
        ? `  (refs: ${refs.map((id) => `#${id}`).join(", ")})`
        : "";
    lines.push(
      `#${node.id}  ${formatDate(node.createdAt)}  ${formatHandle(node.createdBy, node.createdBySuspended)}  ${tag}  ${nodeLabel(node)}${refsSuffix}`,
    );
  }

  if (graph.truncated) {
    lines.push("");
    lines.push(
      `Graph truncated at ${graph.nodes.length} nodes (increase --limit).`,
    );
  }
  return lines;
}

function renderTree(graph: SubmissionReferencesGraph): string[] {
  const nodeById = new Map<number, HeritageNode>(
    graph.nodes.map((node) => [node.id, node]),
  );
  const outgoing = new Map<number, number[]>();
  const incoming = new Map<number, number[]>();
  for (const edge of graph.edges) {
    const outList = outgoing.get(edge.source) ?? [];
    outList.push(edge.target);
    outgoing.set(edge.source, outList);

    const inList = incoming.get(edge.target) ?? [];
    inList.push(edge.source);
    incoming.set(edge.target, inList);
  }

  const root = nodeById.get(graph.rootId);
  if (!root) {
    return [];
  }

  const lines: string[] = [
    `#${root.id}  ${formatDate(root.createdAt)}  ${formatHandle(root.createdBy, root.createdBySuspended)}  ${nodeLabel(root)}`,
  ];

  const maxDepth = graph.depth === "all" ? Number.POSITIVE_INFINITY : graph.depth;

  function renderIncomingBranch(
    parentId: number,
    indent: string,
    seen: Set<number>,
  ): void {
    const children = (incoming.get(parentId) ?? [])
      .filter((id) => nodeById.get(id)?.relation === "descendant")
      .sort((a, b) => b - a);
    children.forEach((childId, index) => {
      const child = nodeById.get(childId);
      if (!child) {
        return;
      }
      const isLast = index === children.length - 1;
      const connector = isLast ? "└─ " : "├─ ";
      const childIndent = `${indent}${isLast ? "   " : "│  "}`;
      const base = `#${child.id}  ${formatDate(child.createdAt)}  ${formatHandle(child.createdBy, child.createdBySuspended)}  ${nodeLabel(child)}`;

      if (seen.has(child.id)) {
        lines.push(`${indent}${connector}${base} (seen)`);
        return;
      }
      seen.add(child.id);

      const shownChildren = (incoming.get(child.id) ?? []).filter(
        (id) => nodeById.get(id)?.relation === "descendant",
      );
      const hiddenCount = Math.max(0, child.referencedByCount - shownChildren.length);
      const suffix =
        child.distance >= maxDepth && hiddenCount > 0
          ? ` (+${hiddenCount} more)`
          : "";
      lines.push(`${indent}${connector}${base}${suffix}`);

      if (shownChildren.length > 0) {
        renderIncomingBranch(child.id, childIndent, seen);
      }
    });
  }

  function renderOutgoingBranch(
    parentId: number,
    indent: string,
    seen: Set<number>,
  ): void {
    const children = (outgoing.get(parentId) ?? [])
      .filter((id) => nodeById.get(id)?.relation === "ancestor")
      .sort((a, b) => a - b);
    children.forEach((childId, index) => {
      const child = nodeById.get(childId);
      if (!child) {
        return;
      }
      const isLast = index === children.length - 1;
      const connector = isLast ? "└─ " : "├─ ";
      const childIndent = `${indent}${isLast ? "   " : "│  "}`;
      const base = `#${child.id}  ${formatDate(child.createdAt)}  ${formatHandle(child.createdBy, child.createdBySuspended)}  ${nodeLabel(child)}`;

      if (seen.has(child.id)) {
        lines.push(`${indent}${connector}${base} (seen)`);
        return;
      }
      seen.add(child.id);

      const shownOutgoing = (outgoing.get(child.id) ?? []).filter(
        (id) => nodeById.get(id)?.relation === "ancestor",
      );
      const shownIncoming = incoming.get(child.id) ?? [];
      const ancestorCitations = shownIncoming
        .filter((id) => nodeById.get(id)?.relation === "ancestor_citation")
        .sort((a, b) => b - a);
      const suffixes: string[] = [];
      const hiddenOutgoing = Math.max(
        0,
        child.referenceCount - shownOutgoing.length,
      );
      if (child.distance >= maxDepth && hiddenOutgoing > 0) {
        suffixes.push(`(+${hiddenOutgoing} more)`);
      }
      if (!graph.includeAncestorCitations) {
        const otherCitations = Math.max(
          0,
          child.referencedByCount - shownIncoming.length,
        );
        if (otherCitations > 0) {
          suffixes.push(
            `(${otherCitations} other ${otherCitations === 1 ? "citation" : "citations"})`,
          );
        }
      }
      const suffixText = suffixes.length > 0 ? ` ${suffixes.join(" ")}` : "";
      lines.push(`${indent}${connector}${base}${suffixText}`);

      if (ancestorCitations.length > 0) {
        for (const citationId of ancestorCitations) {
          const citation = nodeById.get(citationId);
          if (!citation) {
            continue;
          }
          lines.push(
            `${childIndent}[cites #${child.id}] #${citation.id}  ${formatDate(citation.createdAt)}  ${formatHandle(citation.createdBy, citation.createdBySuspended)}  ${nodeLabel(citation)}`,
          );
        }
      }

      if (shownOutgoing.length > 0) {
        renderOutgoingBranch(child.id, childIndent, seen);
      }
    });
  }

  if (graph.direction === "both" || graph.direction === "incoming") {
    const directIncoming = (incoming.get(root.id) ?? []).filter(
      (id) => nodeById.get(id)?.relation === "descendant",
    );
    lines.push("");
    if (directIncoming.length === 0) {
      lines.push(`Referenced by (${root.referencedByCount}): none`);
    } else {
      lines.push(`Referenced by (${root.referencedByCount}):`);
      renderIncomingBranch(root.id, "  ", new Set([root.id]));
    }
  }

  if (graph.direction === "both" || graph.direction === "outgoing") {
    const directOutgoing = (outgoing.get(root.id) ?? []).filter(
      (id) => nodeById.get(id)?.relation === "ancestor",
    );
    lines.push("");
    if (directOutgoing.length === 0) {
      lines.push(`References (${root.referenceCount}): none`);
    } else {
      lines.push(`References (${root.referenceCount}):`);
      renderOutgoingBranch(root.id, "  ", new Set([root.id]));
    }
  }

  if (graph.truncated) {
    lines.push("");
    lines.push(
      `Graph truncated at ${graph.nodes.length} nodes (increase --limit).`,
    );
  }

  return lines;
}

async function resolveScopedFiles(
  origin: string,
  submissionId: number,
  scopePath: string | undefined,
  jsonMode: boolean,
): Promise<SubmissionFileEntry[]> {
  if (scopePath === undefined) {
    return fetchAllSubmissionFiles(origin, submissionId, { jsonMode });
  }
  const valid = validateRelativePath(scopePath);
  if (valid === null) {
    failCli(`Invalid path: ${scopePath}`, { json: jsonMode });
  }
  if (valid.endsWith("/")) {
    return fetchAllSubmissionFiles(origin, submissionId, {
      prefix: valid,
      jsonMode,
    });
  }

  const head = await headSubmissionFile(origin, submissionId, valid);
  if (head !== null) {
    return [
      {
        type: "file",
        path: valid,
        url: `${origin}/api/v1/submissions/${submissionId}/files/${encodeFilePath(valid)}`,
        mediaType: head.mediaType,
        bytes: head.bytes,
        sha256: head.sha256,
      },
    ];
  }

  return fetchAllSubmissionFiles(origin, submissionId, {
    prefix: `${valid}/`,
    jsonMode,
  });
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  async function next(): Promise<void> {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      if (current !== undefined) {
        await worker(current);
      }
    }
  }
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => next()));
}

export async function runSearch(
  args: string[],
  resolveOrigin: (flagOrigin: string | undefined) => string,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      by: { type: "string" },
      refs: { type: "string" },
      "cited-by": { type: "string" },
      sha256: { type: "string" },
      since: { type: "string" },
      until: { type: "string" },
      sort: { type: "string" },
      limit: { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      cursor: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    printLine(`Usage: fw search [query] [options]

Search or list Frontierwatch submissions. Queries match titles, README.md
text, and contributor handles, including other word forms, close
misspellings, and common synonyms. Quote a phrase to match it exactly.

Examples:
  fw search "compute disclosure"
  fw search --by ada --since 30d
  fw search ada --sort oldest
  fw search --refs 1
  fw search --sha256 <hex> --json

Options:
  --by <handle>            Filter by contributor handle
  --refs <id>              Only submissions citing <id>
  --cited-by <id>          Only submissions cited by <id>
  --sha256 <hex>           Only submissions containing a file with this SHA-256
  --since <time>           Include submissions published at or after this time
  --until <time>           Include submissions published at or before this time
                           (<time>: 12h, 7d, 2w, YYYY, YYYY-MM-DD, ISO 8601, or Unix ms)
  --sort <relevance|recent|oldest>
                           Sort order (default: relevance with query, recent otherwise)
  --limit <1-100>          Maximum results to return (default: 50)
  --before <id>            Paginate recent results before submission <id>
  --after <id>             Paginate oldest results after submission <id>
  --cursor <token>         Paginate relevance results with cursor token
  --json                   Print raw API JSON
  --origin <url>           Override server origin
  -h, --help               Show this help message`);
    return;
  }

  const jsonMode = values.json === true;
  const origin = resolveOrigin(values.origin);
  const params = new URLSearchParams();
  const query = positionals.join(" ").trim();
  if (query.length > 0) {
    params.set("q", query);
  }
  if (values.by !== undefined) {
    params.set("createdBy", values.by.replace(/^@/, ""));
  }
  if (values.refs !== undefined) {
    const id = parsePositiveInt(values.refs);
    if (id === null) {
      failCli(`Invalid submission ID for --refs: ${values.refs}`, {
        json: jsonMode,
      });
    }
    params.set("references", String(id));
  }
  if (values["cited-by"] !== undefined) {
    const id = parsePositiveInt(values["cited-by"]);
    if (id === null) {
      failCli(`Invalid submission ID for --cited-by: ${values["cited-by"]}`, {
        json: jsonMode,
      });
    }
    params.set("referencedBy", String(id));
  }
  if (values.sha256 !== undefined) {
    const hex = values.sha256.trim().toLowerCase();
    if (!SHA256_PATTERN.test(hex)) {
      failCli(`Invalid SHA-256 digest: ${values.sha256}`, { json: jsonMode });
    }
    params.set("sha256", hex);
  }
  if (values.since !== undefined) {
    const ms = parseTimeBound(values.since, "start");
    if (ms === null) {
      failCli(`Invalid --since time: ${values.since}`, { json: jsonMode });
    }
    params.set("since", String(ms));
  }
  if (values.until !== undefined) {
    const ms = parseTimeBound(values.until, "end");
    if (ms === null) {
      failCli(`Invalid --until time: ${values.until}`, { json: jsonMode });
    }
    params.set("until", String(ms));
  }
  if (values.sort !== undefined) {
    if (
      values.sort !== "recent" &&
      values.sort !== "relevance" &&
      values.sort !== "oldest"
    ) {
      failCli(`Invalid --sort value: ${values.sort}`, { json: jsonMode });
    }
    params.set("sort", values.sort);
  }
  if (values.limit !== undefined) {
    const limit = parsePositiveInt(values.limit);
    if (limit === null || limit > 100) {
      failCli(`Invalid --limit value (expected 1-100): ${values.limit}`, {
        json: jsonMode,
      });
    }
    params.set("limit", String(limit));
  }
  if (values.before !== undefined) {
    const before = parsePositiveInt(values.before);
    if (before === null) {
      failCli(`Invalid --before submission ID: ${values.before}`, {
        json: jsonMode,
      });
    }
    params.set("before", String(before));
  }
  if (values.after !== undefined) {
    const after = parsePositiveInt(values.after);
    if (after === null) {
      failCli(`Invalid --after submission ID: ${values.after}`, {
        json: jsonMode,
      });
    }
    params.set("after", String(after));
  }
  if (values.cursor !== undefined) {
    params.set("cursor", values.cursor);
  }

  const page = await fetchSubmissionsPage(origin, params, jsonMode);
  if (jsonMode) {
    console.log(JSON.stringify(page, null, 2));
    return;
  }

  if (page.submissions.length === 0) {
    printLine("No matching submissions.");
    return;
  }

  const isTty = process.stdout.isTTY === true;
  for (const item of page.submissions) {
    const title = item.title ?? "(untitled)";
    const meta = `[${formatFileCount(item.fileCount)}, ${formatBytes(item.totalBytes)} | refs: ${item.referenceCount} | cited-by: ${item.referencedByCount}]`;
    printLine(
      `#${item.id}  ${formatDate(item.createdAt)}  ${formatHandle(item.createdBy, item.createdBySuspended)}  ${title}  ${meta}`,
    );
    const preview =
      item.snippet !== null
        ? formatSnippet(item.snippet, isTty)
        : item.excerpt;
    if (preview !== null) {
      printLine(`    ${preview}`);
    }
  }

  if (page.nextBefore !== null) {
    printLine(`More results: --before ${page.nextBefore}`);
  } else if (page.nextAfter !== null) {
    printLine(`More results: --sort oldest --after ${page.nextAfter}`);
  } else if (page.nextCursor !== null) {
    printLine(`More results: --cursor ${page.nextCursor}`);
  }
}

export async function runShow(
  args: string[],
  resolveOrigin: (flagOrigin: string | undefined) => string,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      "no-readme": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    printLine(`Usage: fw show <id> [options]

Show submission metadata, citations, top-level files, and README.md.

Examples:
  fw show 2
  fw show 2 --no-readme
  fw show 2 --json

Options:
  --no-readme      Omit inline README.md content
  --json           Print raw API JSON
  --origin <url>   Override server origin
  -h, --help       Show this help message`);
    return;
  }

  const jsonMode = values.json === true;
  const rawId = positionals[0];
  if (rawId === undefined || positionals.length > 1) {
    failCli("Usage: fw show <id> [--no-readme] [--json]", { json: jsonMode });
  }
  const id = parsePositiveInt(rawId);
  if (id === null) {
    failCli(`Invalid submission ID: ${rawId}`, { json: jsonMode });
  }

  const origin = resolveOrigin(values.origin);
  const includeReadme = values["no-readme"] !== true;
  const detail = await fetchSubmissionDetail(origin, id, includeReadme, jsonMode);

  if (jsonMode) {
    console.log(JSON.stringify(detail, null, 2));
    return;
  }

  printLine(`#${detail.id}  ${detail.title ?? "(untitled)"}`);
  printLine(
    `Contributor: ${formatHandle(detail.createdBy, detail.createdBySuspended)}`,
  );
  printLine(`Published:   ${formatIsoTimestamp(detail.createdAt)}`);
  printLine(
    `Files:       ${formatFileCount(detail.fileCount)} (${formatBytes(detail.totalBytes)})`,
  );

  printLine("");
  if (detail.referencedBy.length === 0) {
    printLine(`Referenced by (${detail.referencedByCount}): none`);
  } else {
    printLine(`Referenced by (${detail.referencedByCount}):`);
    for (const ref of detail.referencedBy) {
      printLine(
        `  #${ref.id}  ${formatDate(ref.createdAt)}  ${formatHandle(ref.createdBy, ref.createdBySuspended)}  ${nodeLabel(ref)}`,
      );
    }
    if (detail.referencedByCount > detail.referencedBy.length) {
      printLine(
        `  (showing ${detail.referencedBy.length} of ${detail.referencedByCount}; run \`fw refs ${detail.id} --direction in\`)`,
      );
    }
  }

  printLine("");
  if (detail.references.length === 0) {
    printLine(`References (${detail.referenceCount}): none`);
  } else {
    printLine(`References (${detail.referenceCount}):`);
    for (const ref of detail.references) {
      printLine(
        `  #${ref.id}  ${formatDate(ref.createdAt)}  ${formatHandle(ref.createdBy, ref.createdBySuspended)}  ${nodeLabel(ref)}`,
      );
    }
    if (detail.referenceCount > detail.references.length) {
      printLine(
        `  (showing ${detail.references.length} of ${detail.referenceCount}; run \`fw refs ${detail.id} --direction out\`)`,
      );
    }
  }

  printLine("");
  printLine("Top-level entries:");
  const pathWidth = Math.max(
    10,
    ...detail.entries.map((entry) => entry.path.length),
  );
  for (const entry of detail.entries) {
    printLine(`  ${formatEntryLine(entry, pathWidth)}`);
  }
  if (detail.entriesTruncated) {
    printLine(`  (... truncated; run \`fw ls ${detail.id}\` to browse all files)`);
  }

  if (includeReadme && detail.readme !== undefined) {
    printLine("");
    printLine("--- README.md ---");
    if (detail.readme === null) {
      printLine("(README.md is not valid UTF-8 text)");
    } else {
      process.stdout.write(stripControlCharacters(detail.readme));
      if (!detail.readme.endsWith("\n")) {
        process.stdout.write("\n");
      }
      if (detail.readmeTruncated) {
        printLine(
          `(README.md truncated at 64 KiB; run \`fw cat ${detail.id} README.md\` for full file)`,
        );
      }
    }
  }
}

export async function runRefs(
  args: string[],
  resolveOrigin: (flagOrigin: string | undefined) => string,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      direction: { type: "string" },
      depth: { type: "string" },
      "check-deps": { type: "boolean" },
      timeline: { type: "boolean" },
      limit: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    printLine(`Usage: fw refs <id> [options]

Explore the reference graph and heritage around a submission.

Examples:
  fw refs 4
  fw refs 4 --depth all --check-deps --timeline
  fw refs 1 --direction in --depth 3 --json

Options:
  --direction <both|out|in>  Traversal direction (default: both)
  --depth <1-50|all>         Maximum hop distance (default: 2)
  --check-deps               Include incoming citations on ancestor submissions
  --timeline                 Print heritage in chronological order
  --limit <1-200>            Maximum nodes to return (default: 100)
  --json                     Print raw API JSON
  --origin <url>             Override server origin
  -h, --help                 Show this help message`);
    return;
  }

  const jsonMode = values.json === true;
  const rawId = positionals[0];
  if (rawId === undefined || positionals.length > 1) {
    failCli("Usage: fw refs <id> [options]", { json: jsonMode });
  }
  const id = parsePositiveInt(rawId);
  if (id === null) {
    failCli(`Invalid submission ID: ${rawId}`, { json: jsonMode });
  }

  const params = new URLSearchParams();
  if (values.direction !== undefined) {
    const direction = parseDirectionFlag(values.direction);
    if (direction === null) {
      failCli(`Invalid --direction value: ${values.direction}`, {
        json: jsonMode,
      });
    }
    params.set("direction", direction);
  }
  if (values.depth !== undefined) {
    const depth = parseDepthFlag(values.depth);
    if (depth === null) {
      failCli(`Invalid --depth value (expected 1-50 or all): ${values.depth}`, {
        json: jsonMode,
      });
    }
    params.set("depth", depth);
  }
  if (values["check-deps"]) {
    params.set("includeAncestorCitations", "true");
  }
  if (values.limit !== undefined) {
    const limit = parsePositiveInt(values.limit);
    if (limit === null || limit > 200) {
      failCli(`Invalid --limit value (expected 1-200): ${values.limit}`, {
        json: jsonMode,
      });
    }
    params.set("limit", String(limit));
  }

  const origin = resolveOrigin(values.origin);
  const graph = await fetchSubmissionReferences(origin, id, params, jsonMode);

  if (jsonMode) {
    console.log(JSON.stringify(graph, null, 2));
    return;
  }

  const lines = values.timeline ? renderTimeline(graph) : renderTree(graph);
  printLine(lines.join("\n"));
}

export async function runLs(
  args: string[],
  resolveOrigin: (flagOrigin: string | undefined) => string,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      recursive: { type: "boolean", short: "r" },
      find: { type: "string" },
      "media-type": { type: "string" },
      limit: { type: "string" },
      after: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    printLine(`Usage: fw ls <id> [prefix] [options]

Browse or search files inside a submission progressively.

Examples:
  fw ls 2
  fw ls 2 results/
  fw ls 2 --find summary
  fw ls 2 traces/ -r --limit 50 --json

Options:
  -r, --recursive        List files recursively under prefix
  --find <query>         Case-insensitive substring search on file paths
  --media-type <type>    Filter by exact media type or prefix (e.g. text/)
  --limit <1-200>        Maximum entries to return (default: 50)
  --after <path>         Paginate entries after this path
  --json                 Print raw API JSON
  --origin <url>         Override server origin
  -h, --help             Show this help message`);
    return;
  }

  const jsonMode = values.json === true;
  const rawId = positionals[0];
  if (rawId === undefined || positionals.length > 2) {
    failCli("Usage: fw ls <id> [prefix] [options]", { json: jsonMode });
  }
  const id = parsePositiveInt(rawId);
  if (id === null) {
    failCli(`Invalid submission ID: ${rawId}`, { json: jsonMode });
  }

  const params = new URLSearchParams();
  const prefix = positionals[1];
  if (prefix !== undefined && prefix.length > 0) {
    params.set("prefix", prefix);
  }
  if (values.recursive) {
    params.set("recursive", "true");
  }
  if (values.find !== undefined) {
    params.set("q", values.find);
  }
  if (values["media-type"] !== undefined) {
    params.set("mediaType", values["media-type"]);
  }
  if (values.limit !== undefined) {
    const limit = parsePositiveInt(values.limit);
    if (limit === null || limit > 200) {
      failCli(`Invalid --limit value (expected 1-200): ${values.limit}`, {
        json: jsonMode,
      });
    }
    params.set("limit", String(limit));
  }
  if (values.after !== undefined) {
    params.set("after", values.after);
  }

  const origin = resolveOrigin(values.origin);
  const page = await fetchSubmissionFilesPage(origin, id, params, jsonMode);

  if (jsonMode) {
    console.log(JSON.stringify(page, null, 2));
    return;
  }

  if (page.entries.length === 0) {
    printLine("No matching files.");
    return;
  }

  const pathWidth = Math.max(
    10,
    ...page.entries.map((entry) => entry.path.length),
  );
  for (const entry of page.entries) {
    if (entry.type === "dir") {
      printLine(
        `${entry.path.padEnd(pathWidth)}  ${formatFileCount(entry.fileCount).padEnd(11)}  ${formatBytes(entry.bytes)}`,
      );
    } else {
      printLine(
        `${entry.path.padEnd(pathWidth)}  ${formatBytes(entry.bytes).padEnd(11)}  ${entry.mediaType.padEnd(24)}  sha256:${entry.sha256.slice(0, 8)}`,
      );
    }
  }
  if (page.nextAfter !== null) {
    printLine(`More entries: --after ${page.nextAfter}`);
  }
}

export async function runCat(
  args: string[],
  resolveOrigin: (flagOrigin: string | undefined) => string,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      bytes: { type: "string" },
      lines: { type: "string" },
      raw: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    printLine(`Usage: fw cat <id> [path] [options]

Write a submission file (default: README.md) or bounded preview to stdout.

Examples:
  fw cat 1
  fw cat 1 data/disclosures.csv --lines 20
  fw cat 7 logs/raw-stream.log --bytes 4096
  fw cat 7 artifacts/trace.bin --raw

Options:
  --bytes <n>      Fetch only the first <n> bytes using HTTP Range
  --lines <n>      Read progressively and stop after <n> lines
  --raw            Allow writing non-text binary files to stdout
  --origin <url>   Override server origin
  -h, --help       Show this help message`);
    return;
  }

  const rawId = positionals[0];
  if (rawId === undefined || positionals.length > 2) {
    failCli("Usage: fw cat <id> [path] [--bytes <n>] [--lines <n>] [--raw]");
  }
  const id = parsePositiveInt(rawId);
  if (id === null) {
    failCli(`Invalid submission ID: ${rawId}`);
  }

  if (values.bytes !== undefined && values.lines !== undefined) {
    failCli("Specify either --bytes or --lines, not both.");
  }

  const maxBytes =
    values.bytes === undefined ? null : parsePositiveInt(values.bytes);
  if (values.bytes !== undefined && maxBytes === null) {
    failCli(`Invalid --bytes value: ${values.bytes}`);
  }

  const maxLines =
    values.lines === undefined ? null : parsePositiveInt(values.lines);
  if (values.lines !== undefined && maxLines === null) {
    failCli(`Invalid --lines value: ${values.lines}`);
  }

  const rawPath = positionals[1] ?? "README.md";
  const path = validateRelativePath(rawPath);
  if (path === null || path.endsWith("/")) {
    failCli(`Invalid file path: ${rawPath}`);
  }

  const origin = resolveOrigin(values.origin);
  const head = await headSubmissionFile(origin, id, path);
  if (head === null) {
    failCli(`File not found: #${id} ${path}`);
  }

  if (!values.raw && !isTextFile(path, head.mediaType)) {
    console.error(
      `Refusing to write binary file (${head.mediaType}, ${formatBytes(head.bytes)}, sha256:${head.sha256}) to stdout.`,
    );
    console.error(
      `Pass --raw to write binary bytes, or run \`fw pull ${id} ${path}\` to download it.`,
    );
    process.exit(1);
  }

  if (head.bytes === 0) {
    return;
  }

  if (maxBytes !== null) {
    const end = Math.min(maxBytes, head.bytes) - 1;
    const { bytes } = await fetchFileBytes(origin, id, path, { start: 0, end });
    await writeStdoutBytes(bytes, values.raw === true);
    return;
  }

  if (maxLines !== null) {
    let offset = 0;
    let linesSeen = 0;
    while (offset < head.bytes && linesSeen < maxLines) {
      const end = Math.min(offset + LINE_CHUNK_BYTES, head.bytes) - 1;
      const { bytes } = await fetchFileBytes(origin, id, path, {
        start: offset,
        end,
      });
      if (bytes.length === 0) {
        break;
      }
      let cut = bytes.length;
      for (let i = 0; i < bytes.length; i += 1) {
        if (bytes[i] === 0x0a) {
          linesSeen += 1;
          if (linesSeen === maxLines) {
            cut = i + 1;
            break;
          }
        }
      }
      await writeStdoutBytes(
        cut === bytes.length ? bytes : bytes.subarray(0, cut),
        values.raw === true,
      );
      offset += bytes.length;
    }
    return;
  }

  const url = `${origin}/api/v1/submissions/${id}/files/${encodeFilePath(path)}`;
  const response = await fetch(url);
  if (!response.ok || response.body === null) {
    failCli(`Failed to download file (HTTP ${response.status}).`);
  }
  const reader = response.body.getReader();
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    await writeStdoutBytes(chunk.value, values.raw === true);
  }
}

export async function runDiff(
  args: string[],
  resolveOrigin: (flagOrigin: string | undefined) => string,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      stat: { type: "boolean" },
      path: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    printLine(`Usage: fw diff <id1> <id2> [options]

Compare file manifests and text changes between two submissions.

Examples:
  fw diff 1 3
  fw diff 2 5 --stat
  fw diff 1 3 --path README.md --json

Options:
  --stat             Show file manifest summary only
  --path <path>      Scope diff to a single file or directory prefix
  --json             Print structured JSON diff
  --origin <url>     Override server origin
  -h, --help         Show this help message`);
    return;
  }

  const jsonMode = values.json === true;
  const rawId1 = positionals[0];
  const rawId2 = positionals[1];
  if (rawId1 === undefined || rawId2 === undefined || positionals.length > 2) {
    failCli("Usage: fw diff <id1> <id2> [--stat] [--path <path>] [--json]", {
      json: jsonMode,
    });
  }
  const id1 = parsePositiveInt(rawId1);
  const id2 = parsePositiveInt(rawId2);
  if (id1 === null || id2 === null) {
    failCli(`Invalid submission IDs: ${rawId1}, ${rawId2}`, { json: jsonMode });
  }

  const origin = resolveOrigin(values.origin);
  const [files1, files2] = await Promise.all([
    resolveScopedFiles(origin, id1, values.path, jsonMode),
    resolveScopedFiles(origin, id2, values.path, jsonMode),
  ]);

  const map1 = new Map(files1.map((file) => [file.path, file]));
  const map2 = new Map(files2.map((file) => [file.path, file]));
  const allPaths = Array.from(new Set([...map1.keys(), ...map2.keys()])).sort();

  interface DiffChange {
    path: string;
    status: "added" | "removed" | "modified";
    from: SubmissionFileEntry | null;
    to: SubmissionFileEntry | null;
    binary?: boolean;
    skippedReason?: string;
    diff?: string;
  }

  const changes: DiffChange[] = [];
  let added = 0;
  let removed = 0;
  let modified = 0;
  let unchanged = 0;

  for (const path of allPaths) {
    const left = map1.get(path) ?? null;
    const right = map2.get(path) ?? null;
    if (left === null && right !== null) {
      added += 1;
      changes.push({ path, status: "added", from: null, to: right });
    } else if (left !== null && right === null) {
      removed += 1;
      changes.push({ path, status: "removed", from: left, to: null });
    } else if (left !== null && right !== null) {
      if (left.sha256 === right.sha256) {
        unchanged += 1;
      } else {
        modified += 1;
        changes.push({ path, status: "modified", from: left, to: right });
      }
    }
  }

  const statOnly = values.stat === true;
  if (!statOnly) {
    for (const change of changes) {
      if (change.status !== "modified" || !change.from || !change.to) {
        continue;
      }
      if (
        !isTextFile(change.path, change.from.mediaType) ||
        !isTextFile(change.path, change.to.mediaType)
      ) {
        change.binary = true;
        continue;
      }
      if (
        change.from.bytes > MAX_DIFF_TEXT_BYTES ||
        change.to.bytes > MAX_DIFF_TEXT_BYTES
      ) {
        change.skippedReason = "file_too_large";
        continue;
      }
      const [beforeRes, afterRes] = await Promise.all([
        fetchFileBytes(origin, id1, change.path),
        fetchFileBytes(origin, id2, change.path),
      ]);
      if (beforeRes.bytes.includes(0x00) || afterRes.bytes.includes(0x00)) {
        change.binary = true;
        continue;
      }
      const decoder = new TextDecoder("utf-8");
      change.diff = formatUnifiedDiff(
        change.path,
        decoder.decode(beforeRes.bytes),
        decoder.decode(afterRes.bytes),
      );
    }
  }

  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          from: id1,
          to: id2,
          path: values.path ?? null,
          statOnly,
          summary: { added, removed, modified, unchanged },
          changes: changes.map((change) => ({
            path: change.path,
            status: change.status,
            fromBytes: change.from?.bytes ?? null,
            toBytes: change.to?.bytes ?? null,
            fromSha256: change.from?.sha256 ?? null,
            toSha256: change.to?.sha256 ?? null,
            ...(change.binary ? { binary: true } : {}),
            ...(change.skippedReason
              ? { skippedReason: change.skippedReason }
              : {}),
            ...(change.diff !== undefined ? { diff: change.diff } : {}),
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  printLine(
    `Diff #${id1} -> #${id2} (${added} added, ${modified} modified, ${removed} removed, ${unchanged} unchanged)`,
  );
  if (changes.length === 0) {
    printLine("No differences.");
    return;
  }

  for (const change of changes) {
    if (change.status === "added" && change.to) {
      printLine(`A  ${change.path}  (${formatBytes(change.to.bytes)})`);
    } else if (change.status === "removed" && change.from) {
      printLine(`D  ${change.path}  (${formatBytes(change.from.bytes)})`);
    } else if (change.status === "modified" && change.from && change.to) {
      printLine(
        `M  ${change.path}  (${formatBytes(change.from.bytes)} -> ${formatBytes(change.to.bytes)})`,
      );
    }
  }

  if (!statOnly) {
    for (const change of changes) {
      if (change.status !== "modified") {
        continue;
      }
      printLine("");
      if (change.binary) {
        printLine(`Binary file ${change.path} differs.`);
      } else if (change.skippedReason === "file_too_large") {
        printLine(
          `Skipped diff for ${change.path} (exceeds ${formatBytes(MAX_DIFF_TEXT_BYTES)}).`,
        );
      } else if (change.diff) {
        process.stdout.write(
          process.stdout.isTTY ? stripControlCharacters(change.diff) : change.diff,
        );
      }
    }
  }
}

const PULL_REFERENCES_LIMIT = 200;

export async function runPull(
  args: string[],
  resolveOrigin: (flagOrigin: string | undefined) => string,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      origin: { type: "string" },
      out: { type: "string", short: "o" },
      "with-refs": { type: "boolean" },
      "readme-only": { type: "boolean" },
      "all-files": { type: "boolean" },
      direction: { type: "string" },
      depth: { type: "string" },
      "check-deps": { type: "boolean" },
      force: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    printLine(`Usage: fw pull <id> [paths...] [options]

Download a submission (or selected files/references) locally and verify SHA-256 digests.

Examples:
  fw pull 2
  fw pull 2 results/ -o ./bench-results
  fw pull 4 --with-refs --depth all --check-deps -o ./audit
  fw pull 4 --with-refs --all-files

Options:
  -o, --out <dir>            Output directory (default: ./submission-<id> or ./submissions)
  --with-refs                Also pull referenced submissions alongside manifest.json
  --readme-only              Pull only README.md (default for referenced submissions)
  --all-files                Pull all files for referenced submissions when --with-refs is set
  --direction <out|in|both>  Reference graph direction for --with-refs (default: out)
  --depth <1-50|all>         Reference graph depth for --with-refs (default: 1)
  --check-deps               Include ancestor citations for --with-refs
  --force                    Overwrite local files whose contents differ
  --json                     Print JSON summary
  --origin <url>             Override server origin
  -h, --help                 Show this help message`);
    return;
  }

  const jsonMode = values.json === true;
  const rawId = positionals[0];
  if (rawId === undefined) {
    failCli("Usage: fw pull <id> [paths...] [options]", { json: jsonMode });
  }
  const id = parsePositiveInt(rawId);
  if (id === null) {
    failCli(`Invalid submission ID: ${rawId}`, { json: jsonMode });
  }

  if (values["readme-only"] && values["all-files"]) {
    failCli("Specify either --readme-only or --all-files, not both.", {
      json: jsonMode,
    });
  }

  const selectedPaths = positionals.slice(1);
  for (const pathArg of selectedPaths) {
    if (validateRelativePath(pathArg) === null) {
      failCli(`Invalid path: ${pathArg}`, { json: jsonMode });
    }
  }

  const origin = resolveOrigin(values.origin);
  const withRefs = values["with-refs"] === true;
  const outRoot = resolve(
    values.out ?? (withRefs ? "./submissions" : `./submission-${id}`),
  );

  let graph: SubmissionReferencesGraph | null = null;
  const targets: Array<{ submissionId: number; targetDir: string; isRoot: boolean }> = [];

  if (withRefs) {
    const direction = parseDirectionFlag(values.direction ?? "out");
    if (direction === null) {
      failCli(`Invalid --direction value: ${values.direction}`, {
        json: jsonMode,
      });
    }
    const depth = parseDepthFlag(values.depth ?? "1");
    if (depth === null) {
      failCli(`Invalid --depth value: ${values.depth}`, { json: jsonMode });
    }
    const params = new URLSearchParams({
      direction,
      depth,
      limit: String(PULL_REFERENCES_LIMIT),
    });
    if (values["check-deps"]) {
      params.set("includeAncestorCitations", "true");
    }
    graph = await fetchSubmissionReferences(origin, id, params, jsonMode);
    if (graph.truncated) {
      console.error(
        `Warning: reference graph truncated at ${graph.nodes.length} submissions; not every referenced submission was pulled.`,
      );
    }
    for (const node of graph.nodes) {
      targets.push({
        submissionId: node.id,
        targetDir: resolve(outRoot, String(node.id)),
        isRoot: node.id === id,
      });
    }
  } else {
    targets.push({ submissionId: id, targetDir: outRoot, isRoot: true });
  }

  let downloadedFiles = 0;
  let skippedFiles = 0;
  let totalBytes = 0;
  const pulledSubmissions: Array<{
    id: number;
    dir: string;
    files: number;
    downloaded: number;
    skipped: number;
    bytes: number;
  }> = [];

  for (const target of targets) {
    let files: SubmissionFileEntry[];

    if (target.isRoot) {
      if (values["readme-only"]) {
        const readme = await resolveScopedFiles(
          origin,
          target.submissionId,
          "README.md",
          jsonMode,
        );
        files = readme;
      } else if (selectedPaths.length > 0) {
        const byPath = new Map<string, SubmissionFileEntry>();
        for (const pathArg of selectedPaths) {
          const matched = await resolveScopedFiles(
            origin,
            target.submissionId,
            pathArg,
            jsonMode,
          );
          if (matched.length === 0) {
            failCli(
              `Path not found in submission #${target.submissionId}: ${pathArg}`,
              { json: jsonMode },
            );
          }
          for (const file of matched) {
            byPath.set(file.path, file);
          }
        }
        files = Array.from(byPath.values()).sort((a, b) =>
          a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
        );
      } else {
        files = await fetchAllSubmissionFiles(origin, target.submissionId, {
          jsonMode,
        });
      }
    } else if (values["all-files"]) {
      files = await fetchAllSubmissionFiles(origin, target.submissionId, {
        jsonMode,
      });
    } else {
      files = await resolveScopedFiles(
        origin,
        target.submissionId,
        "README.md",
        jsonMode,
      );
    }

    mkdirSync(target.targetDir, { recursive: true });
    let subDownloaded = 0;
    let subSkipped = 0;
    let subBytes = 0;

    await runWithConcurrency(files, PULL_CONCURRENCY, async (file) => {
      const segments = file.path.split("/");
      const dest = join(target.targetDir, ...segments);
      const rel = relative(target.targetDir, dest);
      if (
        file.path.includes("\\") ||
        segments.some(
          (segment) =>
            segment === "" ||
            segment === "." ||
            segment === ".." ||
            (process.platform === "win32" && segment.includes(":")),
        ) ||
        rel === "" ||
        rel === ".." ||
        rel.startsWith(`..${sep}`) ||
        isAbsolute(rel)
      ) {
        failCli(`Unsafe file path in submission: ${file.path}`, {
          json: jsonMode,
        });
      }

      for (
        let ancestor = dest;
        ancestor !== target.targetDir;
        ancestor = dirname(ancestor)
      ) {
        if (lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink()) {
          failCli(`Refusing to write through symlink: ${ancestor}`, {
            json: jsonMode,
          });
        }
      }

      const existingEntry = lstatSync(dest, { throwIfNoEntry: false });
      if (existingEntry) {
        if (
          existingEntry.isFile() &&
          sha256Hex(readFileSync(dest)) === file.sha256
        ) {
          subSkipped += 1;
          subBytes += file.bytes;
          return;
        }
        if (!existingEntry.isFile() || !values.force) {
          failCli(
            `${dest} already exists with different contents. Pass --force to overwrite.`,
            { json: jsonMode },
          );
        }
      }

      const { bytes } = await fetchFileBytes(
        origin,
        target.submissionId,
        file.path,
      );
      const actualSha = sha256Hex(bytes);
      if (actualSha !== file.sha256) {
        failCli(
          `SHA-256 mismatch for #${target.submissionId} ${file.path}: expected ${file.sha256}, got ${actualSha}`,
          { json: jsonMode },
        );
      }

      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, bytes);
      subDownloaded += 1;
      subBytes += bytes.byteLength;
    });

    downloadedFiles += subDownloaded;
    skippedFiles += subSkipped;
    totalBytes += subBytes;
    pulledSubmissions.push({
      id: target.submissionId,
      dir: target.targetDir,
      files: files.length,
      downloaded: subDownloaded,
      skipped: subSkipped,
      bytes: subBytes,
    });
  }

  if (graph !== null) {
    mkdirSync(outRoot, { recursive: true });
    writeFileSync(
      resolve(outRoot, "manifest.json"),
      `${JSON.stringify(
        {
          origin,
          rootId: graph.rootId,
          direction: graph.direction,
          depth: graph.depth,
          includeAncestorCitations: graph.includeAncestorCitations,
          truncated: graph.truncated,
          nodes: graph.nodes,
          edges: graph.edges,
          pulled: pulledSubmissions.map((entry) => ({
            id: entry.id,
            dir: relative(outRoot, entry.dir),
            files: entry.files,
            bytes: entry.bytes,
          })),
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }

  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          outDir: outRoot,
          withRefs,
          downloadedFiles,
          skippedFiles,
          totalBytes,
          submissions: pulledSubmissions,
        },
        null,
        2,
      ),
    );
    return;
  }

  printLine(
    `Pulled ${pulledSubmissions.length} ${pulledSubmissions.length === 1 ? "submission" : "submissions"} to ${outRoot} (${formatNumber(downloadedFiles)} downloaded, ${formatNumber(skippedFiles)} skipped, ${formatBytes(totalBytes)}).`,
  );
}
