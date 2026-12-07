# Private Oracle VPS deployment runbook

The target is one VPS with two CPU cores, 12 GB RAM and 100 GB storage. The Compose stack supplies Node, MongoDB and Ollama and has no paid-service dependency. Deploy one replica of the application. The inference gate and document recovery process assume a single writer. API limits are per process and per peer IP. Behind a reverse proxy, requests currently share the proxy's rate-limit bucket.

Public deployment requires approval. This runbook describes an isolated preview and the separately approved HTTPS configuration.

## Preview through SSH

On the VPS, install Docker Engine and the Compose v2 plugin. Copy the source securely. From the project directory, copy `deploy/.env.example` to `deploy/.env` and set file mode 600. Generate distinct database passwords with `openssl rand -hex 24`. Use an independent administrator email and password and leave `PUBLIC_ORIGIN` empty for an SSH preview.

```sh
docker compose --env-file deploy/.env up -d --build
docker compose --env-file deploy/.env exec ollama ollama pull qwen3.5:4b-q4_K_M
docker compose --env-file deploy/.env exec ollama ollama pull qwen3-embedding:0.6b
docker compose --env-file deploy/.env ps
curl --fail http://127.0.0.1:3001/api/healthz
```

From your Mac, open `ssh -N -L 3001:127.0.0.1:3001 user@your-vps` and browse to [the local end of the tunnel](http://127.0.0.1:3001). If the port is in use on your Mac, set the first port in `-L` to another loopback port and browse there. Sign in and check model readiness in Settings. Load and query the synthetic data. Clear the bootstrap administrator password from `deploy/.env` once the account is verified, then recreate the app service to remove it from the container environment.

MongoDB and Ollama have no published ports. The app is published on VPS loopback. MongoDB initializes distinct root and application accounts on a fresh volume. Changing database passwords in the environment file after initialization does not rotate the credentials stored in MongoDB. Preserve the volume and rotate those accounts explicitly when required.

## Approved HTTPS access

Use `deploy/Caddyfile.example` as the host reverse proxy configuration. Set `INFRAMIND_DOMAIN` in the Caddy service environment and `PUBLIC_ORIGIN` to the full `https://` origin in `deploy/.env`. Point DNS to the VPS and expose only the approved SSH and web ports at the Oracle and host firewall layers. Caddy terminates TLS and proxies to `127.0.0.1:3001`. Its default streaming behavior forwards `text/event-stream` immediately while retaining disconnect propagation. Recreate the app after changing the origin.

Check a valid TLS certificate, a secure HTTP-only session cookie, administrator and viewer boundaries, streaming, disconnect cancellation and the absence of externally reachable MongoDB/Ollama listeners before sharing the site. CI runs static checks and integration tests without external deployment.

## Data and recovery

- Back up the `inframind` database with `mongodump --archive --gzip` using an authorized backup account. Store encrypted copies off-host and verify a restore into an isolated database before relying on them. Retain the source version and model tags used with the dump. Sessions are included in a full archive, so clear restored sessions before opening a restored instance to users.
- Model blobs reside in the `ollama-models` volume and can be re-downloaded. Keep regular free-space checks. Allow room for old and new images, both model blobs and backup files before updates.
- Reverting the application requires rebuilding from the last working source revision. Run the same local checks after restart. Back up MongoDB before changing its major version or introducing schema migrations.
- Measure cold and warm time to first token, p50/p95 completion latency, RAM and CPU on the target VPS with the fixed synthetic workload. The observed Mac timings do not establish VPS capacity.

[Ollama Docker guide](https://docs.ollama.com/docker) · [Caddy reverse proxy streaming](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming)
