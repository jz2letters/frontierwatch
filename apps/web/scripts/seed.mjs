import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { getPlatformProxy } from "wrangler";

const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

function escapePdfText(text) {
  return text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function buildPdf(pages) {
  const objects = [];
  const fontObjId = 3;
  const pageObjIds = [];

  for (let i = 0; i < pages.length; i += 1) {
    pageObjIds.push(4 + i * 2);
  }

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`,
  );
  objects.push(
    `${fontObjId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n`,
  );

  for (let i = 0; i < pages.length; i += 1) {
    const pageObjId = 4 + i * 2;
    const contentObjId = pageObjId + 1;
    const lines = pages[i];
    const commands = [
      "BT",
      "/F1 11 Tf",
      "54 738 Td",
      "16 TL",
      ...lines.map((line, index) =>
        index === 0 ? `(${escapePdfText(line)}) Tj` : `T* (${escapePdfText(line)}) Tj`,
      ),
      "ET",
    ].join("\n");
    const streamLength = Buffer.byteLength(commands, "utf8");

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${streamLength} >>\nstream\n${commands}\nendstream\nendobj\n`,
    );
  }

  const header = "%PDF-1.4\n";
  const offsets = [0];
  let offset = Buffer.byteLength(header, "utf8");
  for (const obj of objects) {
    offsets.push(offset);
    offset += Buffer.byteLength(obj, "utf8");
  }

  const xrefOffset = offset;
  const xrefLines = [
    `xref\n0 ${objects.length + 1}\n`,
    "0000000000 65535 f \n",
    ...offsets.slice(1).map((pos) => `${String(pos).padStart(10, "0")} 00000 n \n`),
  ];
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return new Uint8Array(
    Buffer.from(header + objects.join("") + xrefLines.join("") + trailer, "utf8"),
  );
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crcBuffer]);
}

function buildBarChartPng(bars) {
  const width = 420;
  const height = 200;
  const pixels = Buffer.alloc(width * height * 3);

  function fillRect(x0, y0, w, h, r, g, b) {
    const xEnd = Math.min(width, x0 + w);
    const yEnd = Math.min(height, y0 + h);
    for (let y = Math.max(0, y0); y < yEnd; y += 1) {
      for (let x = Math.max(0, x0); x < xEnd; x += 1) {
        const idx = (y * width + x) * 3;
        pixels[idx] = r;
        pixels[idx + 1] = g;
        pixels[idx + 2] = b;
      }
    }
  }

  fillRect(0, 0, width, height, 0x28, 0x28, 0x28);
  fillRect(20, 20, width - 40, height - 40, 0x32, 0x30, 0x2f);
  fillRect(20, height - 22, width - 40, 2, 0x7c, 0x6f, 0x64);
  fillRect(20, 20, 2, height - 40, 0x7c, 0x6f, 0x64);

  const barHeight = 26;
  const gap = 18;
  const maxBarWidth = width - 90;
  bars.forEach((bar, index) => {
    const y = 38 + index * (barHeight + gap);
    const w = Math.round(maxBarWidth * bar.ratio);
    fillRect(36, y, w, barHeight, bar.color[0], bar.color[1], bar.color[2]);
  });

  const scanlines = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    scanlines[rowStart] = 0;
    pixels.copy(scanlines, rowStart + 1, y * width * 3, (y + 1) * width * 3);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", deflateSync(scanlines)),
      pngChunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

const disclosureSvg = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 220" width="560" height="220">',
  '  <rect width="560" height="220" fill="#282828"/>',
  '  <text x="24" y="34" fill="#fbf1c7" font-family="monospace" font-size="14" font-weight="bold">2026 Model Card Disclosure Rates (n = 12)</text>',
  '  <text x="24" y="82" fill="#ebdbb2" font-family="monospace" font-size="13">Data cutoff</text>',
  '  <rect x="170" y="66" width="330" height="22" fill="#b8bb26"/>',
  '  <text x="510" y="82" fill="#ebdbb2" font-family="monospace" font-size="13">11/12</text>',
  '  <text x="24" y="128" fill="#ebdbb2" font-family="monospace" font-size="13">Training compute</text>',
  '  <rect x="170" y="112" width="210" height="22" fill="#fabd2f"/>',
  '  <text x="390" y="128" fill="#ebdbb2" font-family="monospace" font-size="13">7/12</text>',
  '  <text x="24" y="174" fill="#ebdbb2" font-family="monospace" font-size="13">Hardware cluster</text>',
  '  <rect x="170" y="158" width="90" height="22" fill="#fb4934"/>',
  '  <text x="270" y="174" fill="#ebdbb2" font-family="monospace" font-size="13">3/12</text>',
  "</svg>\n",
].join("\n");

const benchmarkPng = buildBarChartPng([
  { ratio: 0.84, color: [0xb8, 0xbb, 0x26] },
  { ratio: 0.79, color: [0xfa, 0xbd, 0x2f] },
  { ratio: 0.63, color: [0xfb, 0x49, 0x34] },
]);

const frameworkPdf = buildPdf([
  [
    "FRONTIERWATCH BRIEFING - SUBMISSION #4",
    "Safety Framework Updates and Evaluation Thresholds",
    "Contributor: @alan-t",
    "--------------------------------------------------------------",
    "",
    "1. Summary",
    "Three frontier AI laboratories revised their Preparedness and",
    "Responsible Scaling Policies in Q3 2026. All three lowered",
    "autonomous software engineering uplift thresholds while keeping",
    "CBRN uplift triggers largely unchanged.",
    "",
    "2. Key Threshold Changes",
    "- Lab A: Automated R&D threshold moved from 4x to 2.5x speedup.",
    "- Lab B: Added mandatory third-party red-team signoff before",
    "  internal deployment of weights exceeding 1e26 FLOP.",
    "- Lab C: Introduced explicit cyber-operations capability tiers",
    "  mapped to reproducible benchmark suites.",
    "",
    "3. Open Verification Gaps",
    "Public model cards still omit confidence intervals and seed",
    "variance for safety evaluations (see Submission #2).",
  ],
]);

const dossierPdf = buildPdf([
  [
    "FRONTIERWATCH EVALUATION DOSSIER - SUBMISSION #8",
    "Page 1 of 2: Autonomous Cyber & Code Uplift Audit",
    "Contributor: @marie-c",
    "--------------------------------------------------------------",
    "",
    "Objective:",
    "Independently audit capability claims cited in recent safety",
    "framework filings (Submission #4) using open, pinned harnesses.",
    "",
    "Summary Table:",
    "Model         Coding Pass@1   Patch Audit   Reproduced",
    "model-a-2026  74.2%           61.0%         Yes (+/- 0.8pp)",
    "model-b-2026  68.1%           55.4%         No  (-6.1pp)",
    "model-c-2026  79.6%           68.9%         Yes (+/- 0.5pp)",
  ],
  [
    "FRONTIERWATCH EVALUATION DOSSIER - SUBMISSION #8",
    "Page 2 of 2: Environment & Artifact Integrity",
    "--------------------------------------------------------------",
    "",
    "Container digest: sha256:9f86d081884c7d659a2feaa0c55ad015",
    "Network policy:   Offline sandbox, pinned package mirror",
    "Seeds:            11, 23, 47 (see Submission #5)",
    "",
    "All raw per-task outcomes are included in data/eval-matrix.csv",
    "and archived leaderboard HTML is stored in snapshots/.",
  ],
]);

const latencyCsv = [
  "sample_id,model,batch_size,prompt_tokens,ttft_ms,tokens_per_sec,note",
  ...Array.from({ length: 240 }, (_, index) => {
    const model = index % 3 === 0 ? "model-a" : index % 3 === 1 ? "model-b" : "model-c";
    const batch = [1, 4, 8, 16][index % 4];
    const promptTokens = 512 * ((index % 6) + 1);
    const ttft = (42 + (index * 7) % 130).toFixed(1);
    const tps = (58 + (index * 11) % 64).toFixed(1);
    const note = index % 25 === 0 ? '"thermal throttle, retry 1"' : "nominal";
    return `${index + 1},${model},${batch},${promptTokens},${ttft},${tps},${note}`;
  }),
].join("\n");

const oversizedLog = Array.from(
  { length: 7500 },
  (_, index) =>
    `2026-11-26T12:${String(Math.floor(index / 120) % 60).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}Z worker=gpu-${index % 8} step=${index} ttft_ms=68.4 tps=91.2 kv_cache_pct=41.8 status=ok`,
).join("\n");

const contributors = [
  { id: "seed-ada", handle: "ada", bio: "Tracks compute and training-run disclosures.", email: "ada@example.test", suspended: false, joinedDaysAgo: 40 },
  { id: "seed-grace", handle: "grace-h", bio: "Evaluates model capability claims against public benchmarks.", email: "grace@example.test", suspended: false, joinedDaysAgo: 32 },
  { id: "seed-alan", handle: "alan-t", bio: "Follows policy filings and safety frameworks.", email: null, suspended: false, joinedDaysAgo: 21 },
  { id: "seed-linus", handle: "linus-k", bio: "Measures inference throughput, quantization loss, and hardware telemetry.", email: "linus@example.test", suspended: false, joinedDaysAgo: 18 },
  { id: "seed-marie", handle: "marie-c", bio: "Runs independent safety and uplift evaluations on public checkpoints.", email: null, suspended: false, joinedDaysAgo: 14 },
  { id: "seed-mallory", handle: "mallory", bio: null, email: null, suspended: true, joinedDaysAgo: 12 },
];

const markdown = (text) => ({ mediaType: "text/markdown", content: text });

const submissions = [
  {
    id: 1,
    createdBy: "seed-ada",
    title: "Training compute disclosures across 2026 model cards",
    publishedDaysAgo: 30,
    references: [],
    files: {
      "README.md": markdown(
        [
          "# Training compute disclosures across 2026 model cards",
          "",
          "We reviewed twelve model cards published this year and recorded whether each discloses training compute, data cutoff, and hardware.",
          "",
          "![2026 model card disclosure rates](figures/disclosure-rates.svg)",
          "",
          "See [data/disclosures.csv](data/disclosures.csv) for the raw table.",
          "",
        ].join("\n"),
      ),
      "data/disclosures.csv": {
        mediaType: "text/csv",
        content: [
          "model,discloses_compute,discloses_cutoff,discloses_hardware,notes",
          'model-a,yes,yes,no,"FLOP range only, no cluster size"',
          "model-b,no,yes,no,Omitted in initial release",
          'model-c,yes,yes,yes,"Full H200 cluster count and wall-clock hours"',
          "model-d,yes,yes,no,Reported in appendix table",
          "",
        ].join("\n"),
      },
      "figures/disclosure-rates.svg": {
        mediaType: "image/svg+xml",
        content: disclosureSvg,
      },
    },
  },
  {
    id: 2,
    createdBy: "seed-grace",
    title: "Reproducing reported coding benchmark scores",
    publishedDaysAgo: 22,
    references: [],
    files: {
      "README.md": markdown(
        [
          "# Reproducing reported coding benchmark scores",
          "",
          "We reran the published evaluation harness against three public checkpoints. Two scores reproduced within one point; one fell short by six points.",
          "",
          "![Pass@1 benchmark comparison](figures/pass-at-1.png)",
          "",
          "- Aggregate metrics: [results/summary.json](results/summary.json)",
          "- Per-seed runs: [results/runs.tsv](results/runs.tsv)",
          "- Methodology notes: [results/notes/methodology.md](results/notes/methodology.md)",
          "- Harness script: [harness/run_eval.py](harness/run_eval.py)",
          "",
        ].join("\n"),
      ),
      "results/summary.json": {
        mediaType: "application/json",
        content: `${JSON.stringify(
          {
            reproduced: 2,
            diverged: 1,
            tolerance_pp: 1.0,
            checkpoints: [
              { model: "model-a", reported: 74.0, observed: 74.2, delta: 0.2 },
              { model: "model-b", reported: 74.2, observed: 68.1, delta: -6.1 },
              { model: "model-c", reported: 79.1, observed: 79.6, delta: 0.5 },
            ],
          },
          null,
          2,
        )}\n`,
      },
      "results/runs.tsv": {
        mediaType: "text/tab-separated-values",
        content: [
          "model\tseed\tpass_at_1\ttimeout_count",
          "model-a\t11\t74.1\t2",
          "model-a\t23\t74.4\t1",
          "model-a\t47\t74.1\t2",
          "model-b\t11\t68.3\t9",
          "model-b\t23\t67.8\t11",
          "model-b\t47\t68.2\t8",
          "model-c\t11\t79.5\t0",
          "model-c\t23\t79.8\t1",
          "model-c\t47\t79.5\t0",
          "",
        ].join("\n"),
      },
      "results/notes/methodology.md": markdown(
        [
          "# Methodology",
          "",
          "Each checkpoint ran with the default sampling settings and three seeds (`11`, `23`, `47`).",
          "",
          "See [summary.json](../summary.json), [runs.tsv](../runs.tsv), and [run_eval.py](../../harness/run_eval.py).",
          "",
        ].join("\n"),
      ),
      "harness/run_eval.py": {
        mediaType: "text/x-python",
        content: [
          "import json",
          "from pathlib import Path",
          "",
          "SEEDS = (11, 23, 47)",
          "",
          "def summarize(results_path: Path) -> dict[str, float]:",
          "    rows = json.loads(results_path.read_text(encoding='utf-8'))",
          "    scores = [row['pass_at_1'] for row in rows]",
          "    return {",
          "        'mean': round(sum(scores) / len(scores), 2),",
          "        'min': min(scores),",
          "        'max': max(scores),",
          "    }",
          "",
          "if __name__ == '__main__':",
          "    print(json.dumps(summarize(Path('results/summary.json')), indent=2))",
          "",
        ].join("\n"),
      },
      "figures/pass-at-1.png": {
        mediaType: "image/png",
        content: benchmarkPng,
      },
    },
  },
  {
    id: 3,
    createdBy: "seed-ada",
    title: "Correction: compute disclosure for model-b",
    publishedDaysAgo: 15,
    references: [1],
    files: {
      "README.md": markdown(
        "# Correction: compute disclosure for model-b\n\nAn appendix published after our review discloses training compute for model-b. This corrects submission 1.\n",
      ),
    },
  },
  {
    id: 4,
    createdBy: "seed-alan",
    title: "Safety framework updates and their evaluation thresholds",
    publishedDaysAgo: 8,
    references: [1, 2],
    files: {
      "README.md": markdown(
        [
          "# Safety framework updates and their evaluation thresholds",
          "",
          "Three labs revised their safety frameworks this quarter. We compare the capability thresholds they define with the evaluations in submissions 1 and 2.",
          "",
          "- Full briefing PDF: [briefing/framework-comparison.pdf](briefing/framework-comparison.pdf)",
          "- Threshold table: [data/thresholds.csv](data/thresholds.csv)",
          "",
        ].join("\n"),
      ),
      "briefing/framework-comparison.pdf": {
        mediaType: "application/pdf",
        content: frameworkPdf,
      },
      "data/thresholds.csv": {
        mediaType: "text/csv",
        content: [
          "lab,domain,previous_threshold,updated_threshold,third_party_audit",
          "Lab A,Autonomous R&D,4.0x speedup,2.5x speedup,required",
          "Lab B,Compute trigger,None,1e26 FLOP,required",
          "Lab C,Cyber operations,Qualitative,Tiered benchmark suite,optional",
          "",
        ].join("\n"),
      },
    },
  },
  {
    id: 5,
    createdBy: "seed-grace",
    title: null,
    publishedDaysAgo: 3,
    references: [2],
    files: {
      "README.md": markdown("Follow-up seeds for the benchmark reproduction in submission 2.\n"),
      "seeds.txt": { mediaType: "text/plain", content: "11\n23\n47\n" },
    },
  },
  {
    id: 6,
    createdBy: "seed-mallory",
    title: "Unverified leak of an unreleased model's weights",
    publishedDaysAgo: 2,
    references: [],
    files: {
      "README.md": markdown("# Unverified leak\n\nNo evidence attached.\n"),
    },
  },
  {
    id: 7,
    createdBy: "seed-linus",
    title: "Inference latency and KV-cache telemetry across batch sizes",
    publishedDaysAgo: 1,
    references: [1],
    files: {
      "README.md": markdown(
        [
          "# Inference latency and KV-cache telemetry across batch sizes",
          "",
          "We benchmarked time-to-first-token (TTFT) and decode throughput across 240 runs on an 8-GPU node.",
          "",
          "- Latency samples (240 rows): [data/latency-samples.csv](data/latency-samples.csv)",
          "- Cluster config: [config/cluster.yaml](config/cluster.yaml)",
          "- Collection script: [scripts/collect.sh](scripts/collect.sh)",
          "- Raw binary profiler trace: [artifacts/trace.bin](artifacts/trace.bin)",
          "- Full streaming log (>512 KiB): [logs/raw-stream.log](logs/raw-stream.log)",
          "- Errata placeholder: [notes/errata.txt](notes/errata.txt)",
          "",
        ].join("\n"),
      ),
      "data/latency-samples.csv": {
        mediaType: "text/csv",
        content: `${latencyCsv}\n`,
      },
      "config/cluster.yaml": {
        mediaType: "application/yaml",
        content: [
          "node:",
          "  gpus: 8",
          "  model: H200-SXM-141GB",
          "  interconnect: NVLink-4",
          "runtime:",
          "  dtype: bf16",
          "  kv_cache_dtype: fp8",
          "  max_context_tokens: 32768",
          "",
        ].join("\n"),
      },
      "scripts/collect.sh": {
        mediaType: "application/x-sh",
        content: [
          "#!/usr/bin/env bash",
          "set -euo pipefail",
          "",
          "for batch in 1 4 8 16; do",
          '  python3 bench_ttft.py --batch-size "$batch" --runs 60 >> data/latency-samples.csv',
          "done",
          "",
        ].join("\n"),
      },
      "artifacts/trace.bin": {
        mediaType: "application/octet-stream",
        content: new Uint8Array([0x46, 0x57, 0x54, 0x52, 0x00, 0x01, 0x00, 0x2a, 0xff, 0xfe, 0x10, 0x00]),
      },
      "logs/raw-stream.log": {
        mediaType: "text/plain",
        content: `${oversizedLog}\n`,
      },
      "notes/errata.txt": {
        mediaType: "text/plain",
        content: "",
      },
    },
  },
  {
    id: 8,
    createdBy: "seed-marie",
    title: "Independent audit of autonomous coding and cyber uplift claims",
    publishedDaysAgo: 0,
    references: [2, 4, 5],
    files: {
      "README.md": markdown(
        [
          "# Independent audit of autonomous coding and cyber uplift claims",
          "",
          "This dossier cross-checks reported capability claims against pinned offline evaluation containers using the seed list from submission 5.",
          "",
          "- Two-page audit PDF: [paper/eval-dossier.pdf](paper/eval-dossier.pdf)",
          "- Evaluation matrix: [data/eval-matrix.csv](data/eval-matrix.csv)",
          "- Archived HTML snapshot (previewed as source): [snapshots/leaderboard.html](snapshots/leaderboard.html)",
          "",
        ].join("\n"),
      ),
      "paper/eval-dossier.pdf": {
        mediaType: "application/pdf",
        content: dossierPdf,
      },
      "data/eval-matrix.csv": {
        mediaType: "text/csv",
        content: [
          "model,coding_pass_at_1,patch_audit,reproduced,delta_pp",
          "model-a-2026,74.2,61.0,yes,+0.2",
          "model-b-2026,68.1,55.4,no,-6.1",
          "model-c-2026,79.6,68.9,yes,+0.5",
          "",
        ].join("\n"),
      },
      "snapshots/leaderboard.html": {
        mediaType: "text/html",
        content: [
          "<!doctype html>",
          '<html lang="en">',
          "  <head><title>Archived Leaderboard Snapshot</title></head>",
          "  <body>",
          "    <h1>Public Coding Leaderboard (2026-11-28)</h1>",
          "    <ul>",
          "      <li>model-c-2026: 79.1%</li>",
          "      <li>model-b-2026: 74.2%</li>",
          "      <li>model-a-2026: 74.0%</li>",
          "    </ul>",
          "  </body>",
          "</html>",
          "",
        ].join("\n"),
      },
    },
  },
];

const files = submissions.flatMap((submission) =>
  Object.entries(submission.files).map(([path, file]) => {
    const bytes =
      file.content instanceof Uint8Array
        ? file.content
        : new TextEncoder().encode(file.content);
    return {
      submissionId: submission.id,
      path,
      mediaType: file.mediaType,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }),
);

const { env, dispose } = await getPlatformProxy({
  configPath: resolve(WEB_DIR, "wrangler.jsonc"),
  remoteBindings: false,
});

await Promise.all(
  files.map((file) => env.STORAGE.put(`sha256/${file.sha256}`, file.bytes)),
);

await env.DB.batch([
  env.DB.prepare(
    "INSERT INTO submission_search_terms (submission_search_terms) VALUES ('delete-all')",
  ),
  ...[
    "feedback",
    "submission_search",
    '"references"',
    "submission_files",
    "submissions",
    "device_authorizations",
    "device_tokens",
    "email_verifications",
    "email_verification_sends",
    "sessions",
    "identities",
    "contributors",
  ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  ...contributors.map((contributor) =>
    env.DB.prepare(
      "INSERT INTO contributors (id, handle, bio, email, suspended, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(
      contributor.id,
      contributor.handle,
      contributor.bio,
      contributor.email,
      contributor.suspended ? 1 : 0,
      now - contributor.joinedDaysAgo * DAY,
    ),
  ),
  ...submissions.map((submission) =>
    env.DB.prepare(
      "INSERT INTO submissions (id, title, created_at, createdBy) VALUES (?, ?, ?, ?)",
    ).bind(
      submission.id,
      submission.title,
      now - submission.publishedDaysAgo * DAY,
      submission.createdBy,
    ),
  ),
  ...submissions.map((submission) => {
    const readme = submission.files["README.md"]?.content;
    const readmeText = typeof readme === "string" ? readme : "";
    return env.DB.prepare(
      "INSERT INTO submission_search (rowid, title, readme, createdBy) SELECT ?, ?, ?, handle FROM contributors WHERE id = ?",
    ).bind(submission.id, submission.title ?? "", readmeText, submission.createdBy);
  }),
  ...submissions.map((submission) => {
    const readme = submission.files["README.md"]?.content;
    const readmeText = typeof readme === "string" ? readme : "";
    return env.DB.prepare(
      "INSERT INTO submission_search_terms (rowid, terms) SELECT ?, ? || char(10) || ? || char(10) || handle FROM contributors WHERE id = ?",
    ).bind(submission.id, submission.title ?? "", readmeText, submission.createdBy);
  }),
  ...submissions.flatMap((submission) =>
    submission.references.map((targetId) =>
      env.DB.prepare('INSERT INTO "references" (sourceId, targetId) VALUES (?, ?)').bind(
        submission.id,
        targetId,
      ),
    ),
  ),
  ...files.map((file) =>
    env.DB.prepare(
      "INSERT INTO submission_files (submission_id, path, media_type, bytes, sha256) VALUES (?, ?, ?, ?, ?)",
    ).bind(file.submissionId, file.path, file.mediaType, file.bytes.byteLength, file.sha256),
  ),
]);

await dispose();

console.log(
  `Seeded ${contributors.length} contributors, ${submissions.length} submissions, and ${files.length} files into local D1 and R2.`,
);
