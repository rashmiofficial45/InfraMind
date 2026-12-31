# InfraMind v0.1.0 Oracle baseline

> **Historical release record.** These settings and results describe v0.1.0. See the [project overview](../../../README.md) for current functionality and the [evaluation guide](../../../evaluation/independent/README.md) for the separate test corpus.

Verified on 9 December 2026. This is the approved baseline for the private Oracle deployment. The `v0.1.0` Git tag uses the version already recorded in the project manifest. The runtime source and portable Compose profile match the archived build inputs for the deployed image.

## Architecture and production configuration

Chrome connects through the existing SSH tunnel to the app on VPS loopback port 3001. One React and Express application uses MongoDB over the internal storage network and Ollama over the app network. MongoDB and Ollama publish no host ports. Docker and the SSH socket are enabled at boot. All three containers use `unless-stopped`. The standalone Ollama daemon and preload units remain disabled.

The app checks roles and document visibility before hybrid exact search. Comparisons and supported coordinated questions retrieve evidence for each part and reserve candidates within the existing Top K. The app reports missing parts, validates the chosen passages and streams only validated excerpts with citation ranges. One FIFO gate serializes embedding, indexing, and chat. An upstream 502 or 503 can trigger one retry before a generation stream has begun, within the same deadline. See the [architecture and data model](../../ARCHITECTURE.md).

| Component | Verified production setting |
| --- | --- |
| Oracle host | ARM64, 2 vCPUs, 11,927 MiB total RAM, zero swap |
| Compose project | `inframind`, one application replica |
| App | `inframind-app:inference-optimized-r3`, Node 22.23.5, 640 MiB memory limit |
| MongoDB | `mongo:8.0`, running version 8.0.38, 768 MiB memory limit, 0.25 GB WiredTiger cache, `inframind_mongo-data` |
| Ollama | `ollama/ollama:0.40.21`, 1.5 vCPU quota, 6.5 GiB memory limit, `inframind_ollama-models` |
| Chat model | `qwen3.5:4b-q4_K_M`, model ID prefix `0bfd9b30a103` |
| Embedding model | `qwen3-embedding:0.6b`, model ID prefix `ac6da0dfba84` |

### Effective environment

| Service | Non-secret names and values |
| --- | --- |
| App runtime | `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=3001`, `PUBLIC_ORIGIN` empty, `PDF_OCR_ENABLED` unset |
| Model endpoints | `OLLAMA_URL=http://ollama:11434`, `CHAT_MODEL=qwen3.5:4b-q4_K_M`, `EMBED_MODEL=qwen3-embedding:0.6b` |
| Generation | `CHAT_CONTEXT=4096`, `CHAT_MAX_TOKENS=256`, `KEEP_ALIVE=2m`, `AI_TIMEOUT_MS=180000` |
| Admission and retrieval | `AI_QUEUE_LIMIT=1`, `AI_QUEUE_TIMEOUT_MS=120000`, `RAG_TOP_K=4` |
| Ollama | `OLLAMA_HOST=0.0.0.0:11434` inside its container, `OLLAMA_NO_CLOUD=1`, `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_MAX_LOADED_MODELS=2`, `OLLAMA_MAX_QUEUE=4`, `OLLAMA_CONTEXT_LENGTH=4096`, `LLAMA_ARG_CACHE_RAM=512` |
| MongoDB | `MONGO_INITDB_DATABASE=inframind`, `MONGO_INITDB_ROOT_USERNAME=inframind_root` |

Keep `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, and the resulting app `MONGODB_URI` outside Git. Oracle takes Compose inputs from protected `deploy/.env`. Administrator sign-in uses the account already stored in MongoDB. Keep both administrator bootstrap values empty on the running deployment.

## Recovery and rollback

Use the existing Oracle project directory and environment file. Recover this baseline with the retained local image and the live override `deploy/compose.oracle-4b-optimized.yaml`. That override matches the [tracked 4B profile](../../../deploy/compose.oracle-4b.yaml) with `app.image` set to `inframind-app:inference-optimized-r3`.

Before recreating services, check the local app image ID against **`sha256:350b2efa6680ead1f065beac59292b22eb9dbb239f87b2101d27276004768e4b`**. Use the existing database and model volumes. Run the following when recovery is needed.

```sh
cd ~/infra-mind-app
compose() {
  sudo docker compose -p inframind -f compose.yaml \
    -f deploy/compose.oracle-4b-optimized.yaml --env-file deploy/.env "$@"
}
sudo docker image inspect --format '{{.Id}}' inframind-app:inference-optimized-r3
compose config --quiet
compose ps
# If MongoDB needs to be started, wait for its health check first.
compose up -d --no-build --pull never --wait mongo
# Run this for services that need to be started or recreated.
compose up -d --no-deps --no-build --pull never ollama app
curl --fail http://127.0.0.1:3001/api/readyz
```

To return to the **preceding 4B deployment**, run the host's existing `~/infra-mind-app/deploy/optimization/rollback.sh`. It resolves its protected snapshot through `deploy/optimization/backup-path`, restores the previous Compose override and image tag, and recreates only the InfraMind app and Ollama. The original 4B image is still present. The rollback reuses the existing database and model volumes. Check readiness afterward and keep the stable image for a later return to this baseline.

The backup directory and environment snapshot are restricted to the owner. The rollback script passed syntax validation, both Compose configurations rendered successfully, and both app images resolved locally. The existing database archive referenced by `deploy/pre-4b-backup.path` passed gzip integrity and a namespace-remapped `mongorestore --dryRun`. The tool recognized seven InfraMind collections and imported zero documents. A full isolated restore and an off-host backup copy were outside this verification. Use the [deployment runbook](../../DEPLOYMENT.md) to back up and restore data separately from an application rollback. [MongoDB restore options](https://www.mongodb.com/docs/database-tools/mongorestore/)

## Evaluation and release notes

The prompt-cache cap stopped the runner from accumulating cache beyond the practical memory budget. The release also shortened the evidence selector prompt, checked coverage of coordinated questions and introduced exact-field abstention for passphrase questions.

| Measure | Pre-optimization 4B | Stable 4B |
| --- | ---: | ---: |
| Correct response state | 47/50 | 50/50 |
| Complete answers with required sources | 38/42 | 42/42 |
| Correct abstentions | 8/8 | 8/8 |
| Requested formatting | 14/14 | 14/14 |
| Container OOM kills | 3 | 0 |
| Completed-answer latency, median / P95 | 40.05 s / 105.47 s | 22.53 s / 48.86 s |
| Lowest sampled available VPS RAM | 3,448 MiB | 4,356 MiB |
| Median Ollama CPU, one core equals 100% | 145.5% | 146.6% |

The replay used 12 synthetic PDFs on Oracle. All six unseen cases passed, including cited retrieval from page 47 of a 48-page PDF and a partial response for missing comparison evidence. The concurrent workload verified admission, queue wait, and HTTP 429 overflow. A mixed workload queued indexing behind a chat and then indexed successfully. After a controlled app and Ollama restart, Chrome verified authentication, upload, retrieval, generated tables, and clickable citations. Study Atlas returned HTTP 200 on all 384 sampled frontend checks. This release did not change Study Atlas.

- [Original 50-question run](https://github.com/rashmiofficial45/InfraMind/blob/490ac218a9b043113e7123f75cc0cf1614e65214/docs/releases/v0.1.0/before-50.jsonl)
- [Stable 50-question run](https://github.com/rashmiofficial45/InfraMind/blob/490ac218a9b043113e7123f75cc0cf1614e65214/docs/releases/v0.1.0/results-50.jsonl)
- [Six unseen questions](https://github.com/rashmiofficial45/InfraMind/blob/490ac218a9b043113e7123f75cc0cf1614e65214/docs/releases/v0.1.0/unseen-6.jsonl)
- [Unseen uploads and stress checks](https://github.com/rashmiofficial45/InfraMind/blob/490ac218a9b043113e7123f75cc0cf1614e65214/docs/releases/v0.1.0/stress.jsonl)
- [Timing, quality, and resource summary](https://github.com/rashmiofficial45/InfraMind/blob/490ac218a9b043113e7123f75cc0cf1614e65214/docs/releases/v0.1.0/metrics.json)

These artifacts contain synthetic questions, answers, and grading evidence. Production documents, databases, backup files, credentials, and private keys stay outside Git.

The release checkpoint passed type checking, the production build, and all 96 tests with disposable MongoDB. Five local Playwright tests passed. The local real-Ollama case was skipped because the live browser verification used the Oracle deployment.

## Known limitations

- Q16 returned its correct capacity table alongside an irrelevant replica-lag table. All 61 citation ranges mapped to real source passages. Sixty pointed to an expected document. Exact passage provenance leaves semantic relevance to the reviewer.
- A controlled app and Ollama restart recovered successfully. Full VPS reboot recovery remains untested.
- Archive integrity and restore planning were verified. Data recovery still needs a full restore drill on an isolated instance before treating the archive as a proven replacement for production storage.
