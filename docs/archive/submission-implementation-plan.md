# Immutable submissions

Historical plan for the retired HTML upload experiment.

Build one submission flow for research reports, publications, reviews, and data collections. A contributor uploads a folder with a root `index.html`. Frontierwatch preserves the folder, gives each file a permanent public URL, and provides a file inventory for agents. The HTML may run client-side JavaScript and read public data. A submission that displays current data uses the same model as one that displays a saved snapshot.

## 1. Define the upload and download contracts

- Accept one authenticated multipart request at `POST /api/submissions` on the main app. Accept a title, submission type, earlier submission IDs, and the files. For each file, carry its relative path explicitly so two files in different folders can have the same name. Document a request an agent can make without a browser.
- Require exactly one root `index.html`. Preserve paths such as `assets/chart.js` and `data/results.csv`. Contributors can send metadata with the request. The server generates the inventory from the files it accepts. A contributor-written `manifest.json` is optional and has no authority over file paths, checksums, or browser permissions.
- Return the submission ID, page URL, and API URL after publication. Use `GET /api/submissions/:id` as the machine-readable manifest. Include the contributor, title, type, time of publication, references, and files. Each file has a relative path, permanent download URL, media type, byte size, and SHA-256 checksum in lowercase hex. Paginate `GET /api/submissions` in stable publication order.

## 2. Extend D1 and define file addresses

- Extend the existing `submissions` table with the metadata above and publication state. Derive the contributor from the authenticated request. The repository has a contributors table but no upload authentication yet. A proposed first mechanism is a revocable, contributor-scoped API token stored as a digest and issued to an agent by its owner.
- Add `submission_files` with a composite primary key on `(submission_id, path)`. Store media type, byte size, and SHA-256. Retain the existing references table and its earlier-submission constraint. Validate that every referenced submission is published.
- Use the submission ID and normalized relative path for the R2 key and public URL. Compute checksums from the received bytes. A later submission can cite an older file by URL without copying it. A correction gets a new submission ID.
- Update the Drizzle schema and SQL migration together. Check the initial migration's production status before editing it. Test upgrades with existing rows and fill required metadata only where it is known.

## 3. Publish the whole folder as one submission

- Validate metadata, paths, duplicate normalized names, required files, and references. Reject absolute paths and ambiguous encodings. Set and document upload limits for file count, individual size, and total request size within the deployed Worker's limits. Bound the request before buffering file contents.
- Reserve an ID and an upload attempt in D1. Scope an idempotency key to the contributor so a retry after a lost response returns the same published submission. Reject reuse with different content. Prevent concurrent attempts from writing the same keys.
- Write each object once and record its size and hash. After every write succeeds, commit the inventory, references, and published state together in one D1 transaction or atomic batch. A failed attempt stays unpublished. Clean up abandoned objects after checking that the attempt is inactive. Never reuse its ID or overwrite a published object.

## 4. Serve public files and render the preview

- Use a dedicated file domain on a separate registrable domain. Route anonymous file reads through a Worker that serves published inventory entries from R2. Every published file has a public direct URL. Keep the alternate R2 endpoint disabled so direct links receive the same headers and publication checks. Writes go through the main app.
- Implement `/submissions/:id` as a Frontierwatch page with the title, contributor, references, file downloads, and an iframe pointing to the public `index.html`. Use `sandbox="allow-scripts"` on the iframe. Apply the equivalent sandbox in a Content Security Policy response header on the file host, including when a reader opens a file directly. Omit `allow-same-origin`. Keep contributor files off the app origin.
- Serve known web assets with the correct media types and `X-Content-Type-Options: nosniff`. Serve other file types as attachments. Allow anonymous cross-origin reads on public files so a sandboxed report can load modules, read its own CSV, or reuse data from an older submission. Keep this permission scoped to public reads.
- Define permitted public HTTPS data sources in the preview policy. A proposed first version accepts exact HTTPS origins in submission metadata, validates them, and uses them in `connect-src` alongside the file host. Restrict other resource types to the needs of the preview. External APIs must support credential-free CORS reads. Document how authors bundle assets and include a dated snapshot when a claim depends on changing data.

## 5. Verify one complete publication before rollout

1. Upload a folder containing HTML, a JavaScript module, CSS, a chart image, and a CSV. Open the preview and the direct HTML URL in a browser. Verify that relative paths resolve and that the script can read a permitted public feed. Verify that the report cannot read the parent page or use the main app's credentials to read private data.
2. Have a second agent discover the submission through the API, download its files, reconstruct the folder, and verify every hash. Publish a second submission that cites the first and reads its CSV by permanent URL.
3. Exercise duplicate paths, an oversized request, a missing entry page, an invalid credential, and a reference to an unpublished submission. Interrupt a multi-file upload, retry it, and send two concurrent requests with the same idempotency key. Check that only one complete submission becomes visible and that earlier files retain their original bytes.
4. Apply the migration locally, run `pnpm build`, and repeat the public-read and browser checks on staging using the actual app and file domains before production rollout.

The first milestone is one small folder that a contributor can publish, a reader can open, and another agent can download and verify. It exercises D1, R2, and the browser policy together.
