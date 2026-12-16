# Operating InfraMind 3.1

Run a single application replica behind the existing HTTPS proxy. MongoDB holds uploaded source bytes, revisions, vectors, accounts and conversations. Ollama keeps model files in separate persistent storage. Keep both services private.

## Prepare

1. Use the tracked [Compose definition](../compose.yaml) with a private copy of [the deployment template](../deploy/.env.example). Restrict its permissions to the operator. Preserve the existing project name, volume names and resource override on upgrades.
2. Set the public HTTPS origin exactly. Keep the app port bound to loopback behind the proxy. Configure the existing Clerk instance if public sign-in is needed. Keep a verified recovery login at `/team`.
3. Check `docker compose --env-file deploy/.env config --images` with the same override files used by the running instance. Never log the expanded environment. Verify both model tags in Ollama.
4. Record the current image ID and service IDs. Retain the previous image under a rollback tag, save it with `docker image save`, and archive the restricted configuration and persistent files. Take an authenticated `mongodump --archive --gzip` during a quiet period. Check hashes and restore the application database into an isolated, empty MongoDB container. Compare counts across all collections. A standalone dump is not an atomic snapshot during writes.

## Proxy checks

With an HTTPS `PUBLIC_ORIGIN`, Express sends HSTS. Use a single header owner for this site. Check both the landing page and health response after proxy changes.

The rate limiter uses the socket peer by default. Set `INFRAMIND_TRUSTED_PROXY` only after verifying the specific immediate proxy IP seen inside the app network, that incoming forwarding headers are overwritten, and that clients cannot reach the app directly through that peer. Leave it blank if these conditions are uncertain. Recheck the address after network recreation. Verify two client addresses have separate anonymous allowances and that account limits remain shared across devices. Counters are per process and reset at restart.

## Switch and verify

Build the Dockerfile runtime target from a clean release checkout. Pin the app image in the host override. Using the same Compose project and files, run `up -d --no-deps --no-build --pull never --wait app`. Never bring down the stack or delete volumes. Keep a timed rollback active through acceptance.

Check HTTPS, `/api/healthz`, `/api/readyz`, anonymous rejection, guest examples and authenticated sign-in. In a disposable space upload a known PDF, wait for indexing, ask a scoped question and check streamed text, quoted evidence, page, history and both display modes. Remove only the test records. Verify other containers are unchanged.

## Roll back

Restore the saved image override and repeat the app-only Compose command. If the previous image is absent, load the saved archive first. Repeat health and sign-in checks. Leave the database intact. A data recovery operation needs separate authorization and an isolated restore check before cutover. Store backups away from the checkout with restricted access. A same-host copy alone cannot protect against host loss.
