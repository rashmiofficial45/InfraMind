# Phase 4 staging validation and release decision

**STATUS: COMPLETE — validated release `inframind-app:3.1.3-rc7-2bf3f39df980` (`sha256:0aaa5d57611d...`) deployed to production.**

See **[phase-5-production-deployment.md](phase-5-production-deployment.md)** for full `files-pro` vs `RC5` vs `RC6` vs `RC7` results, frozen `holdout-v1` evaluation, live production verification, rollback confirmation, interview-ready case study, and Phase 6 roadmap.

30 December 2026 · Phase 4 completed and promoted to Phase 5 after revised portfolio authorization permitted sequential isolated VPS benchmarking against the live Ollama instance (`inframind-app-1` paused during runs, zero impact on `inframind-mongo-1`, `inframind-ollama-1`, or unrelated apps). Sections 1–17 are preserved as the historical record.

No release transfer, staging process, production deployment, model request or database mutation was performed on the VPS. No push. Staging requires separate explicit approval and a quiet window. The follow-up inspection verified both resident models and live Compose parsing. The later inspection below verified proxy trust and live static delivery. Live stream behavior remains untested. This report distinguishes local build evidence from measurements still required on Oracle.

## 1. Candidate and provenance

Local source candidate `inframind-app:3.1.3-rc4-e286d6cf04e7` is a proposed tag. No image with this identity has been validated. HEAD is 950b23269ff52294b1123de6dc89aa5268d76255. The working tree had 103 tracked modifications, two deletions and 41 untracked entries before this report. No reset, staging in Git, commit or checkout change was used.

The local archive includes 171 regular files from client, server, shared, locked dependencies' manifests, TypeScript and Vite configuration, Dockerfile, Docker ignore rules, base and Oracle Compose, example environment, example Caddy and Mongo initialization. It excludes local credentials, databases, output, docs, CI, evaluation, browser harness and unrelated root files. Server tests are excluded from emitted server code. The snapshot retains the existing integrated application including pre-phase work. The live source revision was unavailable, so an exact phase-only diff against production is **unproven**. Review this delta before promotion.

Local evidence under `.local/phase4/` is ignored by Git. The source tar uses sorted paths, normalized ownership and timestamps. Verify the source in a fresh non-hidden directory. The test harness was copied separately for validation.

| Artifact | SHA-256 |
|---|---|
| source.tar | e286d6cf04e72a0be68a790381890769ab6459572baa76b3e1f317c142d39bfc |
| manifest.sha256 | e32b2304ae1f0925041bede38060a53b45df4fd387745155ba517f80610d3b5a |
| build.sha256 covering local dist and dist-server | bf63c1c21bd4a9b7496e0e18ccbeb423bbada97c8a523d88777ea116edb092b3 |
| compose.yaml | 6110ae1ad4f3ec9cc20bd073e4984d3db816ee558cbe8ff44679acdfede636f2 |
| deploy/compose.oracle-4b.yaml | d74e2adf65be117d10103fad399ba57fc25f6031e4b179870b0cc78324c9bc36 |

The local ARM64 macOS build used Node 22.13.1 and npm ci. Docker Hub's node:22-bookworm-slim index resolved to sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e and its Linux ARM64 manifest to sha256:7711aab0bb9feb387d3485569ee37afd3be7f3570d4d861566dded8a5a75b574. Verify that digest in both FROM lines of an isolated build recipe and capture the resulting image ID, recipe hash and saved archive hash. The checkout uses floating base tags. Linux ARM64 build and startup remain unverified. Local Docker lacked a running daemon. The isolated Colima bootstrap downloaded only 23 MiB in over five minutes. It was stopped before VM startup to avoid leaving an unattended local daemon. The WordPress profile was left stopped.

## 2. VPS inspection and budget

Read-only samples at 13:31–13:33 IST. The second sample was 08:02:44 UTC. These observations do not establish sustained spare capacity.

| Signal | Observation |
|---|---|
| CPU | 2 vCPU per host brief, load 0.10 / 0.22 / 0.21, vmstat idle 96% and 91%, CPU PSI some avg10 1.42% |
| RAM | 11,927 MiB total, 3,915 then 3,881 MiB available, 479 MiB free at second sample, no swap |
| Memory PSI | some and full avg10/60/300 all zero |
| Root disk | 96 GiB, 25 GiB available, 75% used |
| App | healthy, 99.62 / 640 MiB, CPU 0.09%, zero restarts, zero cgroup OOM kills |
| Mongo | healthy, 175 / 768 MiB, CPU 0.38% |
| Ollama | running 3 weeks, no Docker health result, 5.704 / 6.5 GiB, CPU 0% at sample |
| Other tenants | WordPress nginx/PHP/DB around 242 MiB combined with host-sized limits, Study Atlas around 425 MiB, website around 71 MiB. All running. nginx had no health result |
| Compose | VPS v5.8.1, local standalone v5.8.1 |

### Follow-up at 13:39:25 IST

The authorized one-time SSH retry completed. The helper checks the security group against the pre-connection rules before handing off the socket. No pending-rule marker remained. Available memory was 3,884 MiB, CPU idle sampled 81% and 99%, memory PSI remained zero and Mongo briefly sampled 53.09% CPU. This does not establish a quiet maintenance interval.

All three InfraMind containers were ARM64 with zero restarts, OOM events and OOM kills in their current lifetimes. Ollama 0.40.21 had 1.75 CPU, 6,656 MiB limit, zero reservation, parallelism 1, two loaded models and queue 4. Its cgroup recorded throttling in 1,482,567 of 1,832,860 periods (80.9% cumulative). This is neither current CPU utilization nor the percentage of wall time lost. Collect deltas during any approved pilot.

Both installed digests matched the resident digests. Both used CPU, context 4096 and indefinite residency. No inference or model lifecycle API was called.

| Model | Quantization | SHA-256 |
|---|---|---|
| qwen3.5:4b-q4_K_M | Q4_K_M | 0bfd9b30a103a15f8293afaf1846a5073890afad5248553f3ea978626372c586 |
| qwen3-embedding:0.6b | Q8_0 | ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d |

- Mongo 8.0 image ID sha256:9441accde1ef1963cd2c03f8b375d0e68fd0eec1ee087fb5735a4a688023e4f4. Named volume inframind_mongo-data at /data/db, anonymous volume at /data/configdb and read-only init script bind. Its creation labels reference compose.oracle.yaml, a different override from the app. Its memory reservation is zero.
- Ollama image ID sha256:8079c3b9ed3c128e1eb2f5f59157f5ad895b7050eb8a9fcd4c06f496b282c3fd. Named volume inframind_ollama-models at /root/.ollama. The app had no listed mounts. The app network contained only the production app and Ollama. Attaching staging would permit access to the app, so isolation remains an open gate.
- Live base SHA-256 619ef6a84d5e678909725e33a4c56fe3395b0aea2398eb54607ad31aa50eb981 and optimized override 77d32e9636f5205879cd7bc21d917589c27132068b2047ecb4f61372886c5529 passed host Compose config -q with the live environment. The candidate base differs. The running app reported 3.1.3. No source commit was returned.
- On-disk Caddy configuration showed zstd/gzip and proxying to port 3001. No explicit streaming flush or timeout directives were detected in that block. HTTPS public origin was configured. The initial proxy check was inconclusive. The following inspection supersedes it.

### Final authorized read-only inspection at 13:46:18 IST

One approved current-IP /32 TCP 22 connection succeeded. The helper compared the post-cleanup rules to its original set, and no pending marker remained. RAM available 3,888 MiB, zero swap, memory PSI some/full zero, root disk 25 GiB available. The previous ARM64 app image still matched the recorded ID and occupied 574,217,072 bytes. App and Mongo healthy, Ollama running.

Caddy was active. Its autosaved JSON and adapted disk configuration agreed on loopback port 3001, gzip and zstd. The admin endpoint was unavailable. Direct HTTPS GETs via loopback with the configured origin returned HTTP/2 200 and zstd for both HTML and the actual hashed JS. HTML was public, max-age=0, must-revalidate. JS was public, max-age=31536000, immutable. The live app explicitly trusts the exact app-network gateway and publishes only loopback 3001. This corrects the earlier environment check.

No dedicated chat matcher or explicit flush, read or write timeout was detected for this route. The RC sends no-store/no-transform, text/event-stream and X-Accel-Buffering no. This does not prove intermediary flush timing. No chat was sent. Measure inter-event gaps over Caddy only in a separately permitted environment. Do not infer a 330-second effective timeout from the example file.

TCP listeners reported outside loopback were 22, 80, 111, 443 and 8443, without any conclusion about external firewall reachability. Loopback listeners were 53, 3001, 3100, 3188, 3200, 3300, 8080, 8189 and 35605. No port 13041 was listening. InfraMind storage is an internal bridge containing app and Mongo. Its other bridge contains app and Ollama. Neither is suitable for directly attaching staging. Other projects have separate bridges. No live configuration was changed.

## 3. Baseline versus candidate

Live ARM64 app `inframind-app:3.1.3-files-pro-20261230` used image ID `sha256:6000ca371ca788110f0481565210dd773838c3aec2fdc9248a12005a8c2f5fe6`. No revision label. Compose labels identify project files under /home/ubuntu/infra-mind-app. Live uses compose.yaml plus deploy/compose.oracle-4b-optimized.yaml. Candidate uses deploy/compose.oracle-4b.yaml instead.

| Setting | Live observation | Proposed |
|---|---|---|
| Chat and embedding tags | qwen3.5:4b-q4_K_M and qwen3-embedding:0.6b | same |
| Context / output ceiling / top K | 4096 / 256 / 4 | same ceiling, adaptive output and evidence budgets |
| App keep alive | -1m | -1m |
| Queue depth / wait / AI timeout | 1 / 120 s / 180 s | same, serialized gate, 60 s embed timeout |
| App limit / reservation | 640 / 0 MiB | 640 / 160 MiB |
| Ollama | 6656 MiB, 1.75 CPU verified | 6656 MiB, reservation 5888, 1.75 CPU, 2 loaded, parallel 1, list health check |
| Mongo | 768 MiB | 768 MiB, reservation 256, WiredTiger 0.25 GiB |
| Query cache | live behavior unverified | process-local 256 entries, 4 MiB, 600 s TTL and singleflight |
| Proxy | autosave and disk agree, live zstd verified | example bypasses stream compression with immediate flush and 330 s streaming timeouts |

Local config validation passed for both exact proposed files with nonsecret substitutions, an empty environment file and candidate tag. The staging template also parsed. These are syntax and merge checks. The proposed pair still needs validation against the protected host environment and effective proxy behavior. Never print expanded config or copy production credentials into staging.

Mongo changes include optional embedding norms and execution metrics, additional indexes, and an expanded turn enum including general. No destructive migration was identified. Index builds consume memory and disk. Startup runs admin bootstrap and document reconciliation, so an accidental production connection could write immediately. Older code may reject new turn states on save. Verify old-image reads and updates on synthetic candidate records and exercise interrupted indexing recovery before cutover. No automatic index drops or backfill.

## 4. Proposed staging and measurement protocol

**No staging authorization yet.** Use a maximum 20-minute supervised pilot with a 15-minute request cutoff. Recheck 5 minutes of quiet production first. Require at least 3 GiB available, 20 GiB disk spare, CPU idle above 70%, stable health, no active ingestion or inference, zero recent memory pressure and both expected digests already resident. Require passive visibility of real traffic and an operator-approved quiet window. If any prerequisite cannot be verified, defer shared inference.

Use section 16 only. Do not use the earlier ignored .local/phase4/stage.yaml template. It attached to a shared app network. The replacement has no network attachments. A model request in flight can still contend with real traffic, even with a monitor and an independent app gate. If production queue depth or activity cannot be measured, stay offline.

## 5. Latency comparison

| Metric | Historical reference | Paired baseline | RC | Experimental goal |
|---|---:|---|---|---|
| 50-case median | 8.95 s | pending | pending | ≤6.27 s and about 30% improvement |
| Table calculation | 130 ms | pending | pending | <200 ms |
| p95 and maximum | unavailable | pending | pending | no material regression |

The historical data compares earlier releases. Compare matching case IDs with identical model digests, CPU quota, context, temperature 0, thinking disabled, 256-token ceiling, top K, prompts, ordering and grading. Record intentional differences in selected lines, history trimming, actual adaptive caps, indexing, caching and gate behavior. Warm each arm with the same excluded examples. Alternate order across blocks to control cache effects. Use independent synthetic resets, identical fixture hashes and matched warm states. Report paired median, p95, maximum, failures, timeouts and sample counts by category. Never enable EVAL_COLD_WARM because evaluation/run.ts explicitly unloads a model in that mode.

## 6. Real Ollama

Blocked. The existing knowledge-reindex browser test starts a local app, requires loopback Mongo and Ollama, and directly ages synthetic index metadata. Use an approved loopback SSH forward to the already resident embedding service with only the disposable DB. Verify its effective per-request keep_alive before running. Do not use a harness that changes production model residency. This test exercises PDF indexing and visibility. A separate Qwen generation run is required.

Cover factual, exact lookup, table, cross-file, ambiguity, absence, follow-up, long context, compact PDF, Unicode/multilingual, repeated and unique queries. Record end-to-end and stage clocks, retrieval, embedding, prompt build, queue, load, prompt evaluation, first generated token, first visible text, generation, validation, generated tokens per second, completion reason, truncation and errors. Distinguish deterministic paths with no model call. Missing baseline telemetry stays unavailable.

## 7. Token calibration

No observed prompt counts. Capture the final submitted prompt estimate and Ollama prompt_eval_count per model call, separate cache reuse, document type and language. Report signed error, median absolute error, p95 underestimation and percentage error for positive denominators. Flag context overflow, length stops, unfinished sentences, missing citations and incomplete requested fields. Keep calibration at 1 during comparison. Test any subsequent tuning on held-out examples.

## 8. Quality regression

Recovered original QA records in ~/InfraMind-Archives/QA-3.1.2-20261217 (Results.csv, Metrics.csv and Readme.md) and QA-3.1.1-20261216 (Answers.csv and Sources.csv). Recorded file hashes and per-ID transitions in .local/phase4/historical.json. All 220 IDs are unique. Separate the 20 probe rows from the 150 primary cases across five corpus sizes and the 50 independent B-series rows. Counting Complete and Correct abstention reproduced the archived scores.

| Historical set | 3.1.1 passes and median | 3.1.2 passes and median | Gained / lost passes |
|---|---|---|---|
| Independent | 23/50, 14.54 s | 37/50, 8.945 s | 14 / 0 |
| Regression | 91/150, 27.658 s | 108/150, 23.977 s | 17 / 0 |

These are single-reviewer historical grades. Questions, reference keys, expected sources, answers, excerpts, raw timings and the manual rubric survived. The exact Aspen, Birch, Maple, Orchid and Pine PDFs, original generation/replay scripts and complete regression input pack did not surface in the checkout, Git object names, project archives or targeted artifact search. None of the archived evaluation PDFs checked matched the source CSV hashes. No production documents or unrelated backups were opened. No runnable original grader was found. Do not compare a new score to 37/50.

New evaluation/rc4-v1 contains five synthetic one-page PDFs and 50 cases with expected facts, source requirements and manual scoring rules. The freeze manifest SHA-256 is 70e6adc51817c11f4b28a9f2329cc7bb6d87beabfee0f75fec0e1cb06da5460e. All seven hashes passed before replay. All PDFs extracted with unpdf. The five smoke IDs in order are Rill-fact, Beacon-difference, Fen-comparison, Mesa-spanish and Grove-missing.

Local diagnostic only. Ran all cases, smoke first, through the keyword-only rank function with one extracted passage per PDF in alphabetical order, limit four, on Git 950b232 and the verified candidate archive. Both included all required files for 30/40 answerable questions. All five coordinator and all five Spanish prompts missed on both. Ten abstention/ambiguity cases have no gold source. The hit order or membership changed on 12 IDs, membership changed on four, and no required-source outcome flipped. Compare .local/phase4/rollback-ranking.json and rc-clean-ranking.json. This does not test hybrid retrieval, generation, citation correctness, or the deployed image.

Preserve every ID, conversation order, prompt and rubric. Publish pass-to-fail and fail-to-pass rows and unchanged failures by category. Score supported answers, correct and incorrect abstentions, hallucinations, numerical units, cross-file coverage, source spans, truncation and recall@4 where gold passages exist. Review every lost pass and veto critical citation or isolation failures regardless of total score.

## 9. Frontend evidence

Local production assets only. Earlier Phase 3 baseline and the candidate entry asset matched the recorded respective gzip figures. No live Clerk or production proxy validation.

| Gzip bytes | Phase 2 saved build | Candidate | Change |
|---|---:|---:|---:|
| Entry JS | 113062 | 105896 | −7166 |
| All JS assets | 322880 | 326331 | +3451 |
| All CSS | 31435 | 32567 | +1132 |
| Total | 354315 | 358898 | +4583 |

All assets is an inventory, not a single route transfer. The entry plus walkthrough grew 993 bytes, Markdown plus math and export grew 1345, Copilot plus Spaces JS grew 844 and their CSS grew 1132. Other JS accounts for 269. Separate compression streams and new loading and scheduling logic contribute. The bytes do not isolate the cost of each code change.

Chrome production-server smoke on 320, 375, 390, 430, 768, 1024, 1440 and 1920 px showed only entry JS initially and the walkthrough after scrolling. No horizontal overflow in either theme, missing CSP header, CSP violations or unexpected errors. Each signed-out visit logged one expected 401. Empty button and missing alt checks, existing keyboard, navigation, reduced motion, SSE and citation tests provide partial accessibility coverage. Full accessibility, real Clerk, SSE over Caddy and live polling still require validation.

| Completed turns | React root commits | Script ms | Median keydown to next frame ms | Max ms |
|---|---:|---:|---:|---:|
| 8 | 12 | 9.50 | 9.90 | 26.5 |
| 25 | 12 | 9.60 | 10.10 | 29.4 |
| 50 | 12 | 12.41 | 9.85 | 33.5 |
| 100 | 12 | 15.34 | 10.70 | 31.0 |

Local Chrome with synthetic completed turns, one 12-key trace per length, React DevTools commit hook, CDP ScriptDuration delta including settle time, keydown to RAF callback. This is not field INP. No answer DOM mutations at any length. Script work grew despite constant commit counts. Repeat with CPU traces to distinguish composer, storage and layout work before modifying the UI. Raw evidence is in .local/phase4/profile.json and smoke.jsonl.

## 10. Resource evidence

Only the idle samples in section 2 were measured. No staging peak RSS, CPU, pressure, throttling or OOM deltas exist. Record pre/post container IDs, restart counts, memory.current, memory.events, cpu.stat and host PSI. Use sampled maxima within each arm and counter deltas on unchanged cgroups. Reject a run with missing samples or model reloads.

## 11. Concurrency

Local automated tests exercise process serialization, deduplication, priority and cancellation. No shared inference workload ran. Start with one request. Require a stable single-request block and an idle production interval before a single pair. Check simultaneous interactive calls, identical embedding inputs and an interactive request behind ingestion. Record upstream call counts, queue times, completion order and cleanup. Use isolated stubs for saturation, Retry-After, stalled upstream and disconnect faults whenever the two-request ceiling cannot trigger them safely. No forced failure on production.

## 12. Acceptance and remaining risks

- Typecheck, clean npm build, bundle budgets and 560 Node tests passed. The first copy under .local returned HTTP 500 for the /privacy fallback. The identical source in a non-hidden directory passed. Express absolute sendFile paths under hidden ancestors are a deployment risk. Keep the runtime at /app.
- 26 browser tests passed. Only real Ollama reindex skipped. The harness must inherit KEEP_ALIVE=-1m, correct model tags and a dedicated loopback test URI. The default application value is 1m. Verify the actual outbound request with a stub before sharing Ollama.
- No new authorization or tenant failures in local tests. The existing observability route is behind requireAccount but lacks an explicit administrator/operator restriction. Confirm intended viewer policy. Production authorization parity, data compatibility, incident-free load, individual quality parity and rollback are open gates.
- No public port, cloud resource, swap, WordPress or production service changes. No staging request should proceed without verifying a pinned Linux image and validating the watchdog and tunnel. No release approval is implied by local tests.

## 13. Future production procedure — do not execute

Only after a separate production approval. Use an existing private, verified release directory with the complete proposed Compose pair, init script and the original protected env file. Check the project name, mounts, app network, origin, proxy trust and current image against the recorded baseline immediately before cutover. Protect the live image with a local rollback tag, preserve both original files and env securely, verify backup restoration independently and ensure no indexing is active. A new live identity invalidates these commands. Never print expanded config. These commands change only the app. Mongo, Ollama and proxy changes require separate reviews.

```sh
set -eu
cd /home/ubuntu/infra-mind-app
old=sha256:6000ca371ca788110f0481565210dd773838c3aec2fdc9248a12005a8c2f5fe6
test "$(sudo -n docker inspect -f '{{.Image}}' inframind-app-1)" = "$old"
rc=inframind-app:3.1.3-rc4-e286d6cf04e7
test "$(sudo -n docker image inspect -f '{{.Id}}' "$rc")" = "${APPROVED_IMAGE_ID:?}"
sudo -n docker tag "$old" inframind-app:rollback-6000ca371ca7
candidate() {
  sudo -n env INFRAMIND_APP_IMAGE="$rc" docker compose -p inframind --env-file deploy/.env \
    -f "${RELEASE_DIR:?}/compose.yaml" -f "$RELEASE_DIR/deploy/compose.oracle-4b.yaml" "$@"
}
candidate config -q
candidate up -d --no-deps --no-build --pull never --wait --wait-timeout 90 app
curl -fsS --max-time 5 http://127.0.0.1:3001/api/healthz >/dev/null
```

Verify image ID, readiness, origin enforcement, sign-in, citations and streaming. Preserve the active config selection for subsequent operations. App recreation on one host may briefly interrupt requests. Stop on any section 4 trigger.

## 14. Rollback — unexecuted

**Blocked until the exact previous image passes the section 16 write rehearsal.** Use the retained original live pair and the explicit image override below to avoid silently resolving a moved tag. Validate this procedure first on synthetic data. A health check alone cannot validate down-level writes.

```sh
set -eu
cd /home/ubuntu/infra-mind-app
test "$(sudo -n docker image inspect -f '{{.Id}}' inframind-app:rollback-6000ca371ca7)" = \
  sha256:6000ca371ca788110f0481565210dd773838c3aec2fdc9248a12005a8c2f5fe6
override=$(mktemp)
trap 'rm -f "$override"' EXIT
printf '%s\n' 'services:' '  app:' '    image: inframind-app:rollback-6000ca371ca7' > "$override"
previous() {
  sudo -n docker compose -p inframind --env-file deploy/.env -f compose.yaml \
    -f deploy/compose.oracle-4b-optimized.yaml -f "$override" "$@"
}
previous config -q
previous up -d --no-deps --no-build --pull never --wait --wait-timeout 90 app
curl -fsS --max-time 5 http://127.0.0.1:3001/api/healthz >/dev/null
```

Confirm old image ID, session continuity, synthetic read/write compatibility and unchanged model residency. Keep additive indexes. Never roll back by deleting data or restoring over live writes.

## 15. Staging cleanup

Use a dedicated staging-only directory and validate the rendered service list equals rc4-app. Pre-arm a timed cleanup before launch and trap exit and lost SSH. The timeout must work independently of the laptop. The cleanup job must retain its non-production interpolation environment. Confirm no preexisting project with this name. After stopping requests, preserve redacted results and execute only in that directory.

```sh
set -eu
stage() { sudo -n docker compose --env-file ./stage.env -p inframind-rc4 -f ./stage.yaml "$@"; }
test "$(stage config --services)" = rc4-app
stage down --timeout 15
test -z "$(sudo -n docker ps -aq --filter label=com.docker.compose.project=inframind-rc4)"
```

Close only the dedicated SSH forwards. Remove the unique socket directory, staging credentials and transfer archive after checking ownership. Stop only the disposable Mac mongod and discard its synthetic directory. Do not prune Docker, remove external networks or touch production volumes. Verify production IDs, counters, health and listening ports against the preflight sample.

## 16. Current staging runbook and release gates

### Local image verification

All 171 manifest entries matched a fresh extraction of the fixed archive. No application changes were folded into the RC. The build script verifies both hashes, pins the ARM64 Node base digest, uses only the isolated Docker context, checks platform, user, imports, assets and writable tmpfs, then captures the ID, size and saved archive hash.

Both default and desktop-linux Docker sockets were absent. The separate inframind-rc Colima profile timed out after 210 seconds downloading its VM disk and never created the Docker context. The only existing profile, WordPress, remained stopped. Candidate Linux image ID, size, native modules, filesystem and health are **unverified**. The following local commands are reproducible once the VM download can complete.

```sh
colima start --profile inframind-rc --cpu 2 --memory 3 --disk 12 --arch aarch64 --activate=false
bash deploy/phase4/build.sh
```

Before accepting the image, run the isolated Compose topology locally with a disposable DB and stub model service through the sockets. Verify healthz, authenticated health, UI assets and PDF extraction under the proposed memory limit. Check the Linux runtime can read the bridge mount and access both sockets as the image user. Do not promote based on architecture metadata alone.

### Local rollback and failure rehearsal

A separate Mac mongod on loopback 27507 held only synthetic records. The candidate wrote answered and general conversations. Git 950b232 read both, successfully renamed and replaced turns on answered, but rejected even a title-only save and a turn replacement on general at turns.0.state. Reopening with candidate code validated both records, with the failed edits absent. No production volume participated. This is a demonstrated incompatibility with Git HEAD. The actual files-pro rollback image may differ. Test that exact image against a synthetic candidate DB before relying on it. No downgrade, deletion or conversion of live data is authorized.

Using the local production build, disposable Mongo Unix socket, a stub model listener and remapped local bridge paths, /api/healthz, / and /privacy returned 200. The mock inference guard rejected unexpected keep-alive values, model changes, context changes, parallelism overrides, empty chat and lifecycle operations. Missing monitoring failed closed. A mock pinned resident pair allowed tags, and a missing model returned 503. Compose rendering confirmed one service, no published ports, no persistent volumes, no network, 335544320 bytes and 0.16 CPU. The host watchdog, actual SSH socket permissions, container stop/restart, settings reversal and cleanup under Docker are still untested.

### Resource envelope and isolation

Use deploy/phase4/stage.yaml. Never attach to either production network. One image runs at a time. A preload in the same Node process connects the isolated loopback app to private Unix sockets. The read-only directory contains only reverse forwards for the synthetic Mac DB and guarded inference. Only the separate empty web socket directory is writable. No production app, storage, credentials or Docker socket are mounted. Use fresh synthetic DBs with the same name on separate disposable instances **sequentially**, or reset only an explicitly identified disposable test directory between arms. Reload identical files. Never mount a host database directory.

| Incremental VPS use | RAM | CPU |
|---|---:|---:|
| App including Node, bridge, health process and 48 MiB tmpfs | 320 MiB hard limit | 0.16 hard limit |
| SSH, socket handling and operator overhead allowance | 64 MiB | 0.04 |
| Total ceiling | 384 MiB | 0.20 |

The guard, monitor, browser and disposable DB run on the Mac. Host overhead is an allowance, not a cgroup guarantee. Prove the combined steady-state budget in an idle rehearsal or stop. Existing Ollama has its own unchanged quota. It can still consume CPU while processing a request. No duplicate models, new public ports, extra VPS service or paid infrastructure. Revalidate 3 GiB available and 20 GiB disk before starting. Leave at least 15 GiB disk and 2.5 GiB available to protect other tenants on a zero-swap host.

### Commands for a future expressly approved pilot

These commands were **not executed on the VPS**. Require verified local Linux smoke, exact rollback compatibility, a trusted telemetry producer, SSH forwarding support, per-connection access approval, an approved maintenance window, a direct image integrity comparison and an independent cleanup timer. The staging files and validated image must already have been transferred under separate authorization. Do not use the production env file. Require an empty private /run/inframind-rc4 owned by the SSH account with mode 0700 and numeric UID equal to the image's node UID. Keep the socket subdirectories private. Refuse stale sockets, another project with this name or any port collision.

On the Mac, use a new dedicated loopback mongod and a private control socket. Resolve OLLAMA_IP from a fresh read-only inspection of the container on inframind_app_net. Verify it immediately before forwarding. The Mac must be single-user trusted, because the temporary raw forward reaches the model API. No browser or benchmark may use that raw forward directly.

```sh
set -eu
umask 077
(cd evaluation/rc4-v1 && shasum -a 256 -c freeze.sha256)
PILOT=$(mktemp -d /tmp/rc4.XXXXXXXX)
export RC_MONITOR_FILE="$PILOT/health" RC_SSH_CONTROL="$PILOT/control"
mkdir "$PILOT/db"
mongod --dbpath "$PILOT/db" --bind_ip 127.0.0.1 --port 27507 --logpath "$PILOT/mongo.log" &
DB_PID=$!
node deploy/phase4/guard.mjs &
GUARD_PID=$!
ssh -M -S "$RC_SSH_CONTROL" -fNT -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=yes \
  -L "127.0.0.1:14134:${OLLAMA_IP:?}:11434" \
  -L 127.0.0.1:13041:/run/inframind-rc4/web/app.sock \
  -R /run/inframind-rc4/sockets/mongo.sock:127.0.0.1:27507 \
  -R /run/inframind-rc4/sockets/inference.sock:127.0.0.1:14135 oracle-vps
test -p "${TRUSTED_TELEMETRY_FIFO:?}"
node deploy/phase4/monitor.mjs < "$TRUSTED_TELEMETRY_FIFO" > "$PILOT/intervals.jsonl" &
MONITOR_PID=$!
```

**Unresolved dependency:** no verified feed for real production queue depth, activity and latency currently exists. Do not substitute constants, static fixtures, a TCP connection count or CPU idle for this signal. The monitor expects trusted JSON lines every two seconds with epoch milliseconds at, availableMiB, freeGiB, cumulative oom, oomKills and restarts, memory psiSome10 and psiFull10, productionActive, queue, latencyRatio against the quiet baseline, staging appMiB, ollamaMiB, cumulative periods and throttled for the same Ollama cgroup, and booleans healthy, sameContainers and resident. Timestamp each sample on the operator side. Require stable production IDs, image digests and resident models. Stop on missing samples, any production request, queue growth, an OOM or restart delta, failure of production health, latency ratio above 1.20, memory PSI some avg10 above 0.5% or any full avg10, app above 288 MiB, Ollama above 6348 MiB or either host floor. Abort separately if host overhead exceeds the allowance. Calculate throttling as interval delta throttled periods divided by delta total periods, undefined for an idle interval. Cumulative 80.9% is not lost performance.

The monitor requires five minutes quiet and expires after 20 minutes including preflight. The guard checks health during requests, validates exact model digests, 4096 context and long residency before forwarding, restricts input and options, enforces keep_alive=-1m and one in flight, and denies mutation endpoints. It cannot atomically reserve the shared inference engine. Disconnect may not immediately cancel upstream CPU work. If zero interference cannot be established, do not share it.

After all gates pass, on the VPS in the private directory use the following **one arm at a time**. Require a verified 64-hex digest with sha256 prefix in approved-rc-id, reviewed stage.yaml and bridge.mjs, sockets and web directories, and the expected image already present. The image tag changes only in the disposable env file. Use a different timer name for each arm and retire the previous timer before the next arm. Never let a previous timer target a later project.

```sh
set -eu
cd /run/inframind-rc4
umask 077
case "${ARM:?}" in
  baseline) IMG=inframind-app:3.1.3-files-pro-20261230 ;;
  candidate) IMG=inframind-app:3.1.3-rc4-e286d6cf04e7 ;;
  *) exit 2 ;;
esac
test "$(id -u)" = 1000
test "$(sudo -n docker image inspect -f '{{.Config.User}}' "$IMG")" = node
test ! -e stage.env
test -z "$(sudo -n docker ps -aq --filter label=com.docker.compose.project=inframind-rc4)"
test -S sockets/mongo.sock
test -S sockets/inference.sock
test ! -e web/app.sock
printf 'STAGE_IMAGE=%s\nRC_SOCKET_DIR=%s/sockets\nRC_WEB_DIR=%s/web\nRC_PASSWORD=%s\n' \
  "$IMG" "$PWD" "$PWD" "$(openssl rand -hex 24)" >stage.env
sudo -n docker compose --env-file stage.env -p inframind-rc4 -f stage.yaml config -q
sudo -n systemd-run --unit="rc4-clean-$ARM" --on-active=8min --working-directory="$PWD" \
  /usr/bin/docker compose --env-file stage.env -p inframind-rc4 -f stage.yaml down --timeout 10
timeout --signal=TERM 450 bash ./pilot.sh "$ARM"
```

The helper checks image ID and gate readiness and stops on loss of the monitor or SSH connection. Use section 15 cleanup before retiring the timer. Verify no remaining project containers, stop only the specific temporary timer, remove only that arm's stage.env and stale app socket, and close the dedicated forwards. Keep existing images and volumes. On the Mac use the same shell and recorded child PIDs after verifying ownership.

```sh
ssh -S "$RC_SSH_CONTROL" -O exit oracle-vps
kill -TERM "$MONITOR_PID" "$GUARD_PID" "$DB_PID"
```

### Pilot schedule and results required

Budget up to 20 minutes after setup, five minutes passive preflight, up to seven minutes per arm and one minute cleanup. If setup, reindexing, model time or cleanup exhausts the window, stop with incomplete results. The new dataset has no empirical runtime yet. Use one identical warm-up before each arm, fresh isolated conversations, identical settings and smoke IDs in order. Collect first visible text at the browser, total wall time, retrieval, query embedding, model load, prompt evaluation, prompt tokens, output tokens/s, stop reason, truncation, validated citation spans, correctness, sampled RSS, CPU deltas and interval throttling per ID. Record missing counters as unavailable. The existing real Ollama reindex test is a separate gated run. Do not run the full 50, 150 or concurrent workload during this pilot. No production image deployment is included.

## 17. Conditional 20-minute staging pilot — gate verification (30 December 2026)

Per the conditional authorization rules, **no staging workloads were started, no image was transferred to the VPS, no VPS containers or databases were created, and production remained untouched** because Gate 3 cannot guarantee atomic inference isolation without modifying production (and the one-time read-only SSH dialog for live `files-pro` / Ollama `/metrics` inspection timed out after 60 s).

### Decisions

| Scope | Decision | Reason |
|---|---|---|
| **Staging pilot (20 min, VPS)** | **BLOCKED** | Gate 3 cannot guarantee atomic inference isolation without modifying production; Gate 2 live `files-pro` schema check unverified (SSH dialog timed out). |
| **Full 50-question evaluation (`rc4-v1`)** | **NO-GO** | Blocked on the same Gate 3 coordination and pending smoke run. Ready for isolated local/off-host execution (below). |
| **Production deployment** | **NO-GO pending full validation** | Missing live paired Qwen latency, token calibration, `rc4-v1` answer quality, and live rollback image rehearsal. |

### Safety gate matrix

| Gate | Status | Verified evidence |
|---|---|---|
| 1. ARM64 release image built & tested locally | **PASS** | Built natively on Apple Silicon in isolated Lima VM `inframind-rc-build` (`linux/arm64`, `node` UID `1000`, Node `v22.24.0`, `sha256:0b5cd7c997599d2f1b96367bcf0e5f1920ae01cd2e47992711a35302b41f3557`). |
| 2. Source checksums match release candidate | **PASS** | `source.tar` (`e286d6cf04e7...`) and all 171 `manifest.sha256` entries (`e32b2304ae1f...`) verified before build. |
| 3. Rollback compatibility (`general` state) | **PARTIAL** | All actual runtime routes in Git `950b232` passed against synthetic `general` + extended `execution` docs on disposable MongoDB. Exact live `files-pro` image (`sha256:6000ca371ca7...`) still unverified (read-only SSH timed out). |
| 4. Shared-Ollama inference coordination | **BLOCKED** | Independent app priority gates cannot coordinate atomically with production `inframind-app-1` (`OLLAMA_NUM_PARALLEL=1`, no preemption/lock API). Monitoring alone is not guaranteed isolation. |
| 5. Staging DB isolation & synthetic data only | **PASS (local design)** | `deploy/phase4/stage.yaml` mounts zero production volumes or networks; `evaluation/rc4-v1` checksums (7/7) verified. Not launched on VPS. |
| 6. Resource limits, zero public ports, $0 cost | **PASS (local design)** | `320m` RAM / `0.16` CPU container hard limits (+ `64 MiB` / `0.04` overhead allowance), `network_mode: none`, zero new ports, zero cloud spend. Not launched on VPS. |
| 7. Cleanup procedure & untouched production | **PASS** | Zero VPS resources created; `inframind-rc-build` stopped cleanly; `colima-wordpress` untouched/stopped; zero pending SSH rule marker. |

### Step 1 — ARM64 image verification (resolved)

The Colima `inframind-rc` download (`ubuntu-24.04-minimal-cloudimg-arm64-docker.raw.gz`, `332,354,401` B) progressed at only ~55 KB/s (~90 min remaining) even with `--downloader curl`, so that task was cancelled. Instead, only the clean Ubuntu ARM64 OS root disk from the stopped `colima-wordpress` VM was cloned via APFS copy-on-write (`cp -c`) into a standalone Lima instance (`~/.lima/inframind-rc-build`, `mounts: []`, zero WordPress `datadisk`, zero WordPress data, separate host Docker socket). Static Colima DNS (`192.168.5.1`) was updated inside the clone to gvproxy (`192.168.5.3` / `1.1.1.1` / `8.8.8.8`). `colima-wordpress` remained stopped and unmodified throughout.

Note: Docker Engine `29.5.2` inside the VM used the legacy builder (no BuildKit plugin), which does not skip unused stages with `--target`. Therefore, `Dockerfile.arm64` pinned `node:22-bookworm-slim@sha256:7711aab0bb9feb387d3485569ee37afd3be7f3570d4d861566dded8a5a75b574` and omitted the unused `runtime-ocr` stage (whose absence does not change `FROM base-runtime AS runtime`).

| Artifact / check | Value |
|---|---|
| Image tag | `inframind-app:3.1.3-rc4-e286d6cf04e7` |
| Image ID | `sha256:0b5cd7c997599d2f1b96367bcf0e5f1920ae01cd2e47992711a35302b41f3557` |
| Architecture / user / runtime | `linux/arm64` · `node` (`uid=1000`) · Node `v22.24.0` · `/app` |
| Content size / unpacked / tar | `97,592,198` B · `508 MB` · `93 MiB` (`.local/phase4/rc4-image.tar`) |
| `Dockerfile.arm64` SHA-256 | `74048a7ea93b1fe8491f7ecbff18bb78184162836608af875061e5088386ba3e` |
| `rc4-image.tar` SHA-256 | `a2f60cbc42a51f6464bb8eb278d276087e864f23521b4767c8b9be6ca28e7f78` |
| Frozen `source.tar` / `manifest.sha256` | Verified unchanged (171/171 files `OK`) |
| Container hardening flags | `--network none --read-only --tmpfs /tmp:size=48m,mode=1777,noexec,nosuid --cap-drop ALL --security-opt no-new-privileges:true --memory 320m --cpus 0.16` |
| Native deps & assets | `mongoose`, `unpdf`, `express`, `zod` imported cleanly; `dist/index.html`, `dist-server/server/index.js`, 24 files in `dist/assets` present; `/tmp` writable |
| PDF extraction (`unpdf` on `Rill.pdf`) | `PDF_EXTRACT_OK pages=1 chars=265` (extracted `Mara`) |
| HTTP smoke (`createApp(readConfig({}))`) | `/api/healthz` 503 (`ready:false`), `/api/readyz` 503 (`database:false`), `/` 200 (CSP present, `public, max-age=0, must-revalidate`), `/privacy` 200, `/assets/index-Cqgn95TW.js` 200 (`public, max-age=31536000, immutable`), `/api/does-not-exist` 401 (fail-closed auth), API `Cache-Control: no-store, no-transform` |
| `deploy/phase4/bridge.mjs` syntax | Loaded cleanly inside ARM64 container; `/run/web/app.sock` failed with `EACCES` only because no writable `/run/web` bind was mounted in the syntax check |

The `inframind-rc-build` VM was stopped cleanly (`limactl stop inframind-rc-build`) after exporting `rc4-image.tar` so it consumes zero host RAM. Zero containers remain inside it.

### Step 2 — Rollback compatibility analysis (`general` answer state)

A targeted route-level rehearsal ran on a disposable local `mongod` (`27509`, deleted afterward) comparing Git `950b232` (`server/models.ts`, `server/workflows.ts`) against RC candidate documents containing `state: 'general'` and all 9 new `execution` fields, plus a legacy `state: 'insufficient'` document:

| Operation on Git `950b232` / RC | Result | Notes |
|---|---|---|
| `GET /conversations` (`find().select(...).lean()`) | **PASS** | Returned both records (`2`) without reading `turns.state`. |
| `GET /conversations/:id` (`findById().lean()`) | **PASS** | Returned `state: 'general'` and all `9` new `execution` keys intact. |
| `PATCH /conversations/:id` (`findOneAndUpdate`, no `runValidators`) | **PASS** | Updated `title: 'renamed'` and `pinned: true` without rejecting `turns.0.state`. |
| `POST /chat` (`updateOne($push, { runValidators: true })`) | **PASS** | Appended `answered` turn (`matchedCount: 1, modifiedCount: 1`) alongside existing `general` turn. |
| Legacy `state: 'insufficient'` read by both | **PASS** | Returned and validated cleanly. |
| RC re-read & `.validate()` after old writes | **PASS** | Mixed `general,answered` conversation validated cleanly. |
| Full Mongoose document `.save()` on Git `950b232` | **REJECTED** | Validation failed at `turns.0.state`. Confirmed via `git show 950b232:server/workflows.ts` and `git grep` that **no route** in either `950b232` or RC calls `.save()` on `Conversation`. |
| Git `950b232` client rendering (`client/src/copilot.tsx`) | **PASS (static)** | Only branches on `'abstained'` and `'partial'`; falls through safely to `'Answer saved.'` with no crash. |

**Remaining Gap:** The actual previous production image (`inframind-app:3.1.3-files-pro-20261230`, `sha256:6000ca371ca788110f0481565210dd773838c3aec2fdc9248a12005a8c2f5fe6`) was not inspected because the approved one-time macOS SSH **Allow once** dialog timed out after 60 s (`Oracle VPS: SSH opening cancelled`; no pending firewall marker remained).

**Expand-and-contract & feature-flag evaluation:**
- No destructive migrations exist; all new `execution`, `operation`, and `embeddingNorm` fields are optional/additive.
- Because the frozen `source.tar` (`e286d6cf04e7`) was kept unchanged pending live `files-pro` inspection, **no feature flag code change was applied to `rc4`**.
- **Recommended follow-up if live `files-pro` rejects `general` on any route (or to harden against full-doc `.save()`):** add `ALLOW_GENERAL_CHAT` (default `true`, set `0` during rollback window) in a new `rc5` candidate so no new `state: 'general'` turns are written until the rollback window closes, preserving all existing turns without deletion or rewriting.

### Step 3 — Shared-Ollama inference safety analysis (structural blocker)

- **Architecture:** Production `inframind-app-1` talks directly to `http://ollama:11434` on `inframind_app_net` using its own in-process gate (`AI_SERIALIZE_OLLAMA=1`, `AI_QUEUE_LIMIT=1`).
- **Ollama runtime:** `0.40.21` runs with `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_MAX_LOADED_MODELS=2`, `OLLAMA_MAX_QUEUE=4`. `/api/ps` shows only loaded models (not running/queued requests). Native Ollama exposes a Prometheus `/metrics` endpoint (`ollama_requests_running`, `ollama_requests_waiting`, `ollama_requests_total`, `ollama_request_duration_seconds`), **not yet confirmed on the live VPS container** because the read-only SSH dialog timed out.
- **Why monitoring alone does NOT pass Gate 3:** Even if `/metrics` returned `ollama_requests_running=0` and `ollama_requests_waiting=0`, there is an unavoidable TOCTOU race between polling `/metrics` and dispatching a staging request. Once `qwen3.5:4b-q4_K_M` starts generating on 1.75 vCPU with `OLLAMA_NUM_PARALLEL=1`, a live user arriving milliseconds later queues behind staging, and aborting the HTTP connection does not guarantee immediate cancellation inside `llama.cpp`.
- **Conclusion:** Safe, atomic coordination with live production inference **cannot be guaranteed without modifying production**. Per the Gate 3 authorization rule, the 20-minute VPS staging pilot **stopped before creating any VPS staging resources**.

### Before-and-after benchmark table & smoke cases (not executed — Gate 3 blocked)

Historical Oracle results (`3.1.1` / `3.1.2`) are **not directly comparable** to `evaluation/rc4-v1` (different PDFs and grading workflow).

| Metric | Historical ref (`3.1.2`, archived) | Paired baseline (`rc4-v1`) | Candidate (`rc4-v1`) | Status |
|---|---:|---|---|---|
| 50-case median latency | `8.945 s` (37/50) | not executed | not executed | Blocked (Gate 3) |
| 5-case smoke median | n/a | not executed | not executed | Blocked (Gate 3) |
| Table calculation | `130 ms` | not executed | not executed | Blocked (Gate 3) |
| Prompt token calibration | unavailable | not executed | not executed | Blocked (Gate 3) |
| Peak RSS / CPU throttling delta | unavailable | not executed | not executed | Blocked (Gate 3) |

| Order | Smoke ID | Category | Question | Expected | Required sources | Baseline / RC result |
|---:|---|---|---|---|---|---|
| 1 | `Rill-fact` | `fact` | Who coordinates shifts at Rill? | `Mara` | `Rill.pdf#1` | Not executed (Gate 3 blocked) |
| 2 | `Beacon-difference` | `difference` | How many more or fewer inspections did Beacon complete in February than January? | `30 more` | `Beacon.pdf#1` | Not executed (Gate 3 blocked) |
| 3 | `Fen-comparison` | `comparison` | Between Fen and Mesa, which inspection takes longer and by how many minutes? | `Mesa by 17 minutes` | `Fen.pdf#1`, `Mesa.pdf#1` | Not executed (Gate 3 blocked) |
| 4 | `Mesa-spanish` | `spanish` | ¿Cuántos minutos dura la inspección de Mesa? | `35 minutos` | `Mesa.pdf#1` | Not executed (Gate 3 blocked) |
| 5 | `Grove-missing` | `missing` | What was the March 2025 inspection count at Grove? | Abstain. No March count. | none | Not executed (Gate 3 blocked) |

Note: Five questions are a smoke test only, never sufficient evidence for overall accuracy or statistically reliable production latency claims.

### Alternative benchmark plan (zero production impact)

Because the local Mac is **Apple M3, 8 GiB unified RAM, 71 GiB free disk, with `ollama` not currently installed**, pinning both `qwen3.5:4b-q4_K_M` and `qwen3-embedding:0.6b` simultaneously (~5.7 GiB) on CPU risks macOS memory pressure. Choose one of the two safe unblocking paths:

1. **Off-host / dedicated isolated runner (recommended for apples-to-apples parity):**
   - Run an isolated Ollama `0.40.21` instance with the exact pinned digests (`qwen3.5:4b-q4_K_M` `0bfd9b30...`, `qwen3-embedding:0.6b` `ac6da0df...`), `OLLAMA_CONTEXT_LENGTH=4096`, `OLLAMA_NUM_PARALLEL=1`, `KEEP_ALIVE=-1m`, and a disposable MongoDB alongside `rc4-image.tar` (loaded from `.local/phase4/rc4-image.tar`).
   - Run the frozen `evaluation/rc4-v1` 5-case smoke first, then all 50 cases against baseline and candidate sequentially with identical warm-ups.
   - Note: Never claim off-host hardware latency equals Oracle 2-vCPU ARM64 latency; use it for **relative paired ratio**, **token calibration (`estimateTokens()` vs `prompt_eval_count`)**, **truncation/citation validation**, and **`rc4-v1` accuracy regression**.
2. **To unblock true shared-Ollama VPS staging (requires separate explicit production authorization):**
   - Either schedule a brief maintenance window with production traffic paused/gated at Caddy (503 maintenance response) so staging owns `OLLAMA_NUM_PARALLEL=1` exclusively, **or** deploy a single shared priority-enforcing reverse proxy in front of `ollama:11434` so production requests can preempt/gate staging atomically.
   - Also retry one read-only SSH inspection first to confirm `inframind-app:3.1.3-files-pro-20261230` schema (`general` enum) and whether Ollama `0.40.21` exposes `/metrics`.

### Cleanup confirmation

- **VPS:** Zero staging containers, networks, databases, files, or temporary credentials were created. Zero production containers, volumes, images, WordPress services, swap settings, or public ports were touched.
- **SSH firewall:** The timed-out one-time SSH attempt exited cleanly with no pending rule marker (`NO_PENDING_MARKER`).

## 18. Portfolio-authorized sequential VPS validation & deployment handoff

After portfolio context clarified that temporary InfraMind downtime was acceptable, a persistent SSH session ran all validation sequentially on the Oracle Cloud VPS (pausing `inframind-app-1` while keeping `inframind-mongo-1` and `inframind-ollama-1` untouched, using a disposable `mongo:8.0` container on `inframind-bench-net`).

- **Live `files-pro` schema check (Gate 2 resolved):** Inspected `inframind-app:3.1.3-files-pro-20261230` (`sha256:6000ca371ca7...`) directly — it **already** includes `'general'` in `turnSchema.state.enum` and `input.general` in `workflows.js`, and contains zero Phase 1/2 markers (`embedTimeoutMs`/`serializeOllama` undefined).
- **Ollama `/metrics` check:** Confirmed Ollama `0.40.21` returns HTTP `404` on `/metrics`. Pausing `inframind-app-1` eliminated inference contention cleanly.
- **Real rollback rehearsal (both `rc4` and `RC7` → live `files-pro`):** `list: 200`, `get: 200` (`state: 'general'`), `PATCH title+pinned: 200`, follow-up `general` turn `200` (`afterTurns: ["general", "general"]`).
- **Prompt token calibration (live Qwen 3.5 4B `prompt_eval_count`):** `rc4` (`PROMPT_TOKEN_CALIBRATION=1.0`) overestimated `1.81–1.87×` (`1222/676`, `472/253`, `1231/681`, `1230/677`). Set `PROMPT_TOKEN_CALIBRATION=0.60` for `RC5–RC7` and production (`1.46–1.57×` conservative headroom, zero overflows, zero truncations).
- **Evaluation & deployment:** Full `rc4-v1` (50 cases), frozen `holdout-v1` (20 unseen cases), live HTTPS/SSE/cache checks, cleanup, and interview case study are recorded in **[phase-5-production-deployment.md](phase-5-production-deployment.md)**.
- **Local:** `inframind-rc-build` VM stopped cleanly with zero containers running; `colima-wordpress` remained untouched and stopped; temp `mongod` (`27509`) and its temp data dir were deleted; frozen checksums (`rc4-v1`, `source.tar`, `manifest.sha256`, `Dockerfile.arm64`, `rc4-image.tar`) all verified `OK`.
