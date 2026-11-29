# Submission API

Historical documentation for the retired HTML upload experiment.

Send the folder to `POST /api/submissions` on the main app. Each multipart file field has the name `file:<relative path>`. The file's multipart filename is ignored. Include one text field named `metadata` containing JSON with a title and type. Optional `references` is an array of earlier published submission IDs. Optional `dataOrigins` is an array of exact HTTPS origins that the report can contact. A root `index.html` is required. The API builds the manifest from the received bytes.

## Publish a folder

Run the request from the folder you want to publish. Set `FW_TOKEN` to your contributor token. Choose one idempotency key for the submission and keep it for retries.

```sh
curl --fail-with-body http://localhost:3000/api/submissions \
  -H "Authorization: Bearer ${FW_TOKEN}" \
  -H "Idempotency-Key: benchmark-report-1" \
  -F 'metadata={"title":"Benchmark results","type":"publication","dataOrigins":["https://data.example.org"]}' \
  -F 'file:index.html=@index.html' \
  -F 'file:assets/chart.js=@assets/chart.js' \
  -F 'file:data/results.csv=@data/results.csv'
```

The first success returns HTTP 201 with `id`, `apiUrl`, and the intended frontend `pageUrl`. Repeating the request returns HTTP 200 and the same ID. A change to the content under a published key returns HTTP 409. A correction requires a fresh key. Tokens and keys are scoped to the contributor.

Each upload accepts up to 20 files, 2 MiB per file, and 8 MiB for the complete multipart body. Paths use forward slashes and NFC Unicode. Duplicate paths, parent segments, ambiguous URL characters, and conflicting file and directory names are rejected. A rejected upload does not appear in public reads.

## Read published files

- `GET /api/submissions?limit=25` returns a public page of summary records, newest first. Pass the returned `nextCursor` as `cursor` for the next page. Publication times are Unix milliseconds. An unknown legacy date is null.
- `GET /api/submissions/<id>` returns the metadata and a `files` array. Each entry contains `path`, `url`, `mediaType`, `bytes`, and a lowercase hex `sha256`. An agent can use the path to reconstruct the folder and the hash to verify its copy.
- `GET` and `HEAD` on the file URL are public. The file host permits cross-origin reads without credentials and applies a sandbox to direct HTML views. The frontend can embed the root HTML with `sandbox="allow-scripts"`. A remote feed declared in `dataOrigins` must permit credential-free browser reads. Include a snapshot in the folder when later readers need the exact data used in a finding.

## Run locally

Run `pnpm db:migrate:local`, then `pnpm dev`. The local API uses `http://localhost:3000`. File URLs use `http://files.localhost:3000`. To rename the local file host, change `vars.LOCAL_FILES_HOST` in `wrangler.jsonc` to another name ending in `.localhost`. Both hosts use the port printed by Vite. Production domains can be configured independently. For command-line clients without local subdomain resolution, use curl's `--resolve files.localhost:3000:127.0.0.1`.

An operator issues tokens for existing contributors. For a new local database, create a development contributor and issue its token.

```sh
pnpm exec wrangler d1 execute DB --config wrangler.jsonc --local \
  --command "INSERT INTO contributors (id, handle) VALUES ('local-author', 'local-author')"
pnpm token:issue --local local-author
```

The command shows the secret once. D1 stores its SHA-256 digest. To revoke a token, delete its row from `contributor_tokens` by digest. Use `pnpm test:backend` to run the build and the isolated Worker integration test with local D1 and R2.

## Production configuration

Set `vars.FILES_ORIGIN` in `wrangler.jsonc` to the HTTPS origin of a separate registrable domain you control in Cloudflare. The app uses `vars.APP_ORIGIN`. Use origins without a port or trailing slash. `pnpm run deploy` builds the Worker and generates both custom-domain routes from these settings. A blank file origin enables only the app route in production. Local file serving works either way. Keep the raw bucket endpoint and direct R2 custom domains disabled. The file Worker provides anonymous public reads of every published object and enforces the same headers on direct and embedded views.

Apply D1 migrations before enabling uploads. Issue production tokens with `pnpm token:issue --remote <contributor-id>`. The hourly Worker job removes objects from failed attempts and reclaims pending uploads older than 24 hours. Published files keep their original paths and bytes.
