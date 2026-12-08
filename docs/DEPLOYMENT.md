# Private Oracle VPS deployment runbook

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
