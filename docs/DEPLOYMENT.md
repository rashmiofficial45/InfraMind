# Private Oracle VPS deployment runbook

## 2.1 candidate · hold for approval

Staging tested `c715f9b` with an isolated app and disposable MongoDB. No production database migration or configuration change is required by that diff. The existing pre-2.0 compressed backup passed gzip integrity checking. That does not verify a current restore. Named volumes and the three unless-stopped policies were checked. The earlier isolated restore is historical evidence only.

**Before an approved release**, verify the running app image against the 2.0 digest below, retain that image, capture the protected Compose override and take a fresh backup. Restore into an isolated database and compare counts and synthetic chat access. Stop on a mismatch. Keep MongoDB, Ollama, network and volumes unchanged.

**Rollback drill requires separate authorization.** Record readiness, app image and restart counts. Switch only the app back to the pinned 2.0 image using the app-only command below. Verify HTTPS, authenticated access, a pre-existing synthetic conversation, a new cited answer and guest reset. Compare database counts and error logs. Stop on unexpected writes or failed health checks and preserve evidence. Never restore the old database over live data for a code rollback.

**Reboot drill requires a separate maintenance window and approval.** Confirm console recovery and backup first. Record mounts, volume identities, health and restart policies. After an authorized reboot check mounts before writes, SSH, Docker, all three services, model inventory, HTTPS readiness, synthetic history and first cold then warm inference. Record recovery time and OOM counters. Stop if storage is missing. No reboot or live rollback was performed in this evaluation.

The target is one VPS with two CPU cores, 12 GB RAM and 100 GB storage. The Compose stack supplies Node, MongoDB and Ollama and has no paid-service dependency. Deploy one replica of the application. The inference gate and document recovery process assume a single writer. Signed-in throttles key by account in each process. Sign-in is throttled by the connecting peer. Behind a reverse proxy, sign-in requests share its bucket.

Public deployment requires approval. This runbook describes an isolated preview and the separately approved HTTPS configuration.

## Preview through SSH

On the VPS, install Docker Engine and the Compose v2 plugin. Copy the source securely. From the project directory, copy `deploy/.env.example` to `deploy/.env` and set file mode 600. Generate distinct database passwords with `openssl rand -hex 24`. Use an independent administrator email and password and leave `PUBLIC_ORIGIN` empty for an SSH preview.

```sh
chmod 644 deploy/init-mongo.js
docker compose --env-file deploy/.env up -d --build
docker compose --env-file deploy/.env exec ollama ollama pull qwen3.5:4b-q4_K_M
docker compose --env-file deploy/.env exec ollama ollama pull qwen3-embedding:0.6b
docker compose --env-file deploy/.env ps
curl --fail http://127.0.0.1:3001/api/healthz
curl --fail http://127.0.0.1:3001/api/readyz
```

From your Mac, open `ssh -N -L 3001:127.0.0.1:3001 user@your-vps` and browse to [the local end of the tunnel](http://127.0.0.1:3001). If the port is in use on your Mac, set the first port in `-L` to another loopback port and browse there. Sign in and check model readiness in Settings. Load and query the synthetic data. Clear the bootstrap administrator password from `deploy/.env` once the account is verified, then recreate the app service to remove it from the container environment.

MongoDB and Ollama have no published ports. The app is published on VPS loopback. MongoDB initializes distinct root and application accounts on a fresh volume. Changing database passwords in the environment file after initialization does not rotate the credentials stored in MongoDB. Preserve the volume and rotate those accounts explicitly when required.

MongoDB runs its initialization script as a container user. The script must be readable inside the container and only reads credentials from the container environment. Keep the deployment environment file at mode 600.

The default image indexes text PDFs. Choose `INFRAMIND_RUNTIME_TARGET=runtime-ocr` in `deploy/.env` to build the optional English OCR runtime with Poppler and Tesseract. For a local Node process, install `pdftoppm` and `tesseract` and set `PDF_OCR_ENABLED=1` before startup. OCR runs on up to four textless pages within the first 100 pages, with an 18-second per-page and 45-second per-document budget. The knowledge base reports unreadable pages. Review the retention rules for uploaded source bytes and restrict access to both MongoDB and its backups.

## Approved HTTPS access

Use `deploy/Caddyfile.example` as the host reverse proxy configuration. Set `INFRAMIND_DOMAIN` in the Caddy service environment and `PUBLIC_ORIGIN` to the full `https://` origin in `deploy/.env`. Point DNS to the VPS and expose only the approved SSH and web ports at the Oracle and host firewall layers. Caddy terminates TLS and proxies to `127.0.0.1:3001`. Its default streaming behavior forwards `text/event-stream` immediately while retaining disconnect propagation. Recreate the app after changing the origin.

Check a valid TLS certificate, a secure HTTP-only session cookie, administrator and viewer boundaries, streaming, disconnect cancellation and the absence of externally reachable MongoDB/Ollama listeners before sharing the site. CI runs static checks and integration tests without external deployment.

## Data and recovery

- Back up the `inframind` database with `mongodump --archive --gzip` using an authorized backup account. Store encrypted copies off-host and verify a restore into an isolated database before relying on them. Retain the source version and model tags used with the dump. Sessions are included in a full archive, so clear restored sessions before opening a restored instance to users.
- Model blobs reside in the `ollama-models` volume and can be re-downloaded. Keep regular free-space checks. Allow room for old and new images, both model blobs and backup files before updates.
- Back up the database before updating the application. Verify the restore and the release together in isolation. If reverting to a version that predates active revisions, restore the paired pre-change backup in an isolated database before switching traffic. Older retrieval code can read an unfinished replacement revision. Preserve the current database for recovery and carry over any post-upgrade writes separately.
- Measure cold and warm time to first token, p50/p95 completion latency, RAM and CPU on the target VPS with the fixed synthetic workload. The observed Mac timings do not establish VPS capacity.

[Ollama Docker guide](https://docs.ollama.com/docker) · [Caddy reverse proxy streaming](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming)

## Verified release artifacts

The GitHub Actions workflow builds the image after type checking and the MongoDB-backed tests. A successful push to `main` retains that image as a commit-addressed artifact for seven days. Installing the artifact on the VPS remains a separate approved action. Pull requests build the image without publishing a release artifact.

For the two-core VPS, start with one Ollama worker and one resident model. The Compose environment exposes the chat context, output limit, queue depth, queue wait, inference timeout and retrieval Top K. Test allowing a second resident model only after tracking the real process RSS and host memory under repeated embedding-to-chat load. The setting is `OLLAMA_MAX_LOADED_MODELS`. Keep the default deployment loopback-bound and use the approved TLS proxy at the public edge.

## 4B profile for the shared Oracle host

Use the [v0.1.0 Oracle baseline](releases/v0.1.0/README.md) to recover the approved deployment. It records the exact image, effective settings, and verified rollback prerequisites.

Use `deploy/compose.oracle-4b.yaml` as a second Compose file to select `qwen3.5:4b-q4_K_M` with a 4,096-token context, 256-token output budget, 1.5 vCPU quota and 6.5 GiB Ollama memory cap. The profile keeps the chat and embedding runners resident for up to two idle minutes to avoid repeated cold loads. The bundled llama-server limits its retained prompt cache to 512 MiB per runner. This is separate from the active context and its KV buffers. Check the Ollama startup logs to confirm the cache limit after an image upgrade.

InfraMind admits one active AI operation and one waiting operation. The waiter has two minutes to acquire the slot and additional waiting requests receive HTTP 429. Embedding, indexing, and generation use the same admission slot. The provider still uses one parallel request per model.

```sh
docker compose -p inframind -f compose.yaml -f deploy/compose.oracle-4b.yaml \
  --env-file deploy/.env up -d --no-deps ollama app
curl --fail http://127.0.0.1:3001/api/readyz
```

Back up the active override, the protected environment file, and the previous app image ID before applying an update. Preserve the Compose project name, volume identifiers, and both installed model tags. For the Oracle inference update, run `~/infra-mind-app/deploy/optimization/rollback.sh` on Oracle. It restores the previous 4B app image and profile, recreates only InfraMind's Ollama and app services, and checks readiness. The rollback uses the current MongoDB data and installed models.

## Optional public sign-in

Set `PUBLIC_ORIGIN` to the public HTTPS origin and `CLERK_PUBLISHABLE_KEY` to the production publishable key in the deployment environment. Use a dedicated Clerk instance scoped to the application hostname. Keep the OAuth client secrets in Clerk. Neither a Clerk secret key nor provider secrets belong in this repository. The app reads the publishable key at runtime. Recreate only the web service after changing it.

- Configure each provider with the exact authorization callback shown by that Clerk instance. Verify Clerk DNS, TLS and the provider audience. Set the homepage to the origin and the privacy URL to `/privacy`.
- The public homepage previews bundled runbooks. The modal redirects to `/dashboard`. The client requests short-lived Clerk tokens for API calls. The server verifies signature against that instance's public JWKS, issuer, expiration, session and authorized origin. Allow outbound HTTPS to the Clerk frontend hostname.
- Social sign-ins receive a separate sample workspace. A hash of the issuer and subject identifies the conversation owner. There is no email-based linking to local users. Only bundled runbooks are embedded for this workspace. Chat uses the same queue and model as the private application. Guest chat history persists until deleted. JWT revocation takes effect at expiry.
- Existing private accounts still use `/team` and the original HttpOnly cookie. Without a Clerk key the homepage opens that team's password dialog.

### Local sign-in

In Clerk, select **InfraMind → Development** and copy only the publishable key into `CLERK_PUBLISHABLE_KEY` in the ignored root `.env`. It must start with `pk_test_`. Leave `PUBLIC_ORIGIN` empty. Restart the development API after editing the file and reload the [local homepage](http://127.0.0.1:5173/).

Both **Sign in** and **Open Copilot** should show the providers enabled for Development. Clerk labels this modal **Development mode**. If you see “Use your team workspace account” on the homepage, check whether `GET /api/sign-in` returns a `publishableKey` field. An empty object means the running API has no Clerk configuration. The dedicated [team login](http://127.0.0.1:5173/team) always uses the private password flow. Development and production accounts have separate histories.
- Verify the redirect, saved chat and logout on a disposable account. Confirm a guest cannot access private documents, incidents, administration or another user's saved chats. Run `npm test` for the isolated token checks. A provider outage should leave the team recovery page available.
- To roll back, restore the previous Compose files, environment and application image together and recreate the web service only. Leave database and model volumes in place.

## InfraMind 2.0 release preparation

Build the application image from the reviewed workspace and validate it in an isolated instance with a disposable database. Run the [60-case replay](EVALUATION_REPORT.md) with the approved Qwen fixture setup, then verify sign-in, chat history, space isolation, source visibility and all 14 styles in the browser. Confirm the active Compose project, mounts, model tags and previous application image on Oracle before approving release.

The new turn metadata is optional. Existing records remain readable. No index rebuild or MongoDB migration is required for the changes in this checkpoint. Back up the existing database and capture the current app image ID and Compose override before rollout. Once approved, replace only the InfraMind application service. Check both health endpoints and run a synthetic signed-in question. For rollback, restore the captured app image and previous Compose configuration, recreate only InfraMind's app service, and confirm readiness. Preserve the MongoDB volume and model volume.

### Release gate for guest access and calculation changes

- [ ] Confirm SSH access with the existing pinned host key. If port 22 times out, the account owner should check the instance state and the authorized source IP in the existing network policy. Use an already allowed connection or explicitly approve a temporary rule limited to the operator's current public IPv4 /32. Never disable host verification or open SSH globally.
- [ ] Collect CPU load, available memory, swap, disk and /data mounts, per-container usage, model tags, loaded runners, OOM counters and proxy settings read-only. Keep existing inference limits. Check whether the proxy shares the guest rate budget and whether SSE reaches the browser without buffering.
- [ ] Record the current application image digest, revision, Compose overrides and protected environment. Verify an encrypted pre-release dump using the isolated restore procedure above. Rehearse rollback against the isolated copy. No migration is required for optional traces or the stateless demo.
- [ ] With approval for the workload, run both suites against the candidate on an isolated Oracle instance or isolated app and disposable MongoDB with approved model access. Use the same model, context, Top K and serial request schedule. Record cold and warm starts separately without evicting shared models.
- [ ] Obtain release approval before changing the live app. Replace only the app service. Check /api/healthz and /api/readyz, sign-in, saved traces, private-space denial, demo limits, both external tools and citations. Run both evaluations with disposable records and grade against the frozen rubric.
- [ ] Stop rollout on failed health, access leakage, memory exhaustion or functional regression. Restore the previous app image and override, recreate only that service, verify readiness and sample saved chats. Preserve existing volumes and backups. Remove any explicitly approved temporary network exception.

### Oracle staging release rehearsal · 13 December 2026

A restricted on-host gzip archive passed integrity checks. A network-disabled, disposable MongoDB restored all 407 records across 10 collections without errors. The temporary copy was removed. This verifies an isolated logical restore, without proving full host recovery or an encrypted off-host copy.

The new execution field is optional. The previous app image rejected appending to a chat with a partial public-tool result. A separate fallback image built from the previous application accepts the additional tool status and passed the offline append validation. Use that compatible image for rollback if the new release has handled traffic. Do not overwrite the database with an old snapshot to reverse an app deployment.

Before switching, verify the protected Compose override, environment and image digest against the release record. Change only the app image in the override. Run Compose with the original project, environment and file order using `up -d --no-deps --no-build app`. Check readiness, authentication and an existing chat. On regression, select the compatibility image, repeat the app-only command and checks, and retain all volumes. On 13 December the app-only cutover to `7ae08e3` passed readiness and HTTPS. The active image is `inframind-app:verified-cujjcx` (SHA-256 `e92987cea5ce96220915dc97e969bfd66f854bfef2d280c231105d65a78bb585`). Retain `inframind-app:formats-rollback-cujjcx` for compatibility. The fallback has not been switched into production.
