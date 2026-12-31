# Disaster recovery runbook

Start with the situation that matches. Commands on the server need `sudo`. Take care with any step marked **overwrites**.

```sh
cd /home/ubuntu/infra-mind-app/deploy
LIVE='-f /home/ubuntu/infra-mind-app/compose.yaml -f /home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml --env-file /home/ubuntu/infra-mind-app/deploy/.env -p inframind'
```

## What you need

| Item | Where |
| --- | --- |
| Recovery key | Owner's Mac, `~/Library/Application Support/InfraMind Recovery/recovery-key.pem`, and the password manager copy |
| Backups | Oracle bucket `inframind-backups`, folders `daily/` and `weekly/`. Copies on the server in `/var/backups/inframind/archives` |
| OpenSSL 3 or later | On the Mac: `brew install openssl` |
| Release source | This repository's release archive, or the image still on the server |
| Clerk application | The same one. A different one gives users new ids, and their files would not appear |

## Which procedure

| Situation | Go to |
| --- | --- |
| App, worker, gateway or a Redis container stopped | [Restart a container](#restart-a-container) |
| New release is unhealthy | [Roll back](#roll-back-a-release) |
| Someone deleted a file and needs it back | [Recover one file](#recover-one-file) |
| MongoDB data is lost or damaged | [Restore the database](#restore-the-database) |
| The server is gone | [Rebuild on a new server](#rebuild-on-a-new-server) |
| Queue Redis data is lost | Nothing to restore. The worker rebuilds jobs from MongoDB |

## Restart a container

```sh
sudo docker ps -a --filter name=^inframind- --format '{{.Names}}\t{{.Status}}'
sudo docker restart inframind-worker-1   # or app, gateway, redis, redis-queue
sudo ./check-health.sh
```

Jobs that were running are retried when their lock expires, after about a minute. If containers show `Paused`, run `sudo ./backup-inframind.sh resume`.

## Roll back a release

`deploy-vps.sh` prints the exact rollback command after each deployment, and refuses to start if the live version is not the expected one. See the [operations runbook](OPERATIONS-RUNBOOK.md#roll-back).

## Fetch and decrypt a backup

Do this **on the Mac**, never on the server.

1. In the Oracle console open Storage, Buckets, `inframind-backups`. Download the newest `.tar.cms` **and** its `.sha256` into one folder. An archive with no `.sha256` was interrupted, so use an older one.
2. Decrypt into a new folder:

```sh
deploy/decrypt-backup.sh ~/Downloads/inframind-<id>.tar.cms \
  "$HOME/Library/Application Support/InfraMind Recovery/recovery-key.pem" ~/inframind-restore
```

Expected: `DECRYPT_OK id=… files=… documents=…`. A damaged archive prints `FAIL:` and leaves no output. Use an older backup.

3. Copy `payload/` to the server over SSH, into a folder only root can read. **It contains passwords.** Delete both copies when you finish.

## Prove it restores first

```sh
sudo ./restore-drill.sh --payload /root/restore/payload --app-image <release tag>
```

This uses throwaway containers on a private network, with no published ports or volumes and with memory limits. It does not start Ollama. It checks file checksums, record counts, a fingerprint of every collection that does not expire, original file hashes, owners, active revisions, embedding sizes and that the app becomes healthy. It is also the safe manual drill, so you can run it at any time.

## Restore the database

**Overwrites the live database.** Prove the backup first, and take a fresh one if MongoDB still answers.

```sh
sudo ./backup-inframind.sh run                        # keep the current state, if possible
sudo docker stop inframind-app-1 inframind-worker-1
sudo docker exec -i inframind-mongo-1 sh -c \
  'umask 077; printf "password: \047%s\047\n" "$MONGO_INITDB_ROOT_PASSWORD" > /tmp/c && mongorestore --config /tmp/c \
   -u "$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase admin --drop --archive --gzip; r=$?; rm -f /tmp/c; exit $r' \
  < /root/restore/payload/mongo.archive.gz
sudo docker start inframind-app-1 inframind-worker-1
sudo ./check-health.sh
```

Compare record counts with `mongo.counts` in `payload/manifest.json`. Unfinished uploads are queued again within about 15 seconds. Then sign in, open a file and ask a question that should cite it.

## Recover one file

Do not restore the whole database for one file, because that would undo everyone's later work. Start the backup in a temporary MongoDB, copy out that file's `spacefiles` record and its `spacechunks`, and insert them into the live database only if that id does not exist. If the owner still has the file, uploading it again is simpler and safer.

The drill `accidental_document_deletion` in [failure-drill.py](../deploy/drills/failure-drill.py) contains the tested version of this procedure.

## Rebuild on a new server

This procedure has **not** been run on a second machine. Its parts were tested separately in isolated containers on the current server.

1. Create an ARM64 Ubuntu server with at least 2 cores, 12 GB of memory and 60 GB of disk. Install Docker with Compose, OpenSSL 3 and Python 3. Open only ports 22, 80 and 443.
2. Recreate `/home/ubuntu/infra-mind-app`. Put `payload/config/compose.yaml` in it, and the other files from `payload/config` in its `deploy/` folder. Set `.env` to mode 600.
3. Load or build the release image named in `payload/config/images.txt`. The [deployment guide](DEPLOYMENT.md) has the build steps.
4. Create the one external network: `docker network create --internal inframind_inference_net`. Compose creates the rest.
5. Start the data services: `docker compose $LIVE up -d mongo redis redis-queue ollama gateway`
6. Pull the models listed in `payload/config/models.txt`.
7. Restore the database as above. The app and worker are not running yet.
8. Start the rest: `docker compose $LIVE up -d app worker`
9. Set up HTTPS from [Caddyfile.example](../deploy/Caddyfile.example), then point DNS at the new server.
10. Create a new upload link, install the timers ([operations runbook](OPERATIONS-RUNBOOK.md#backups)), run `check-health.sh`, and test sign-in and a cited answer.
11. If the old server was broken into, change every secret in `.env`, and delete the old upload link in the Oracle console.

## Recovery objectives

| Event | Data loss (target) | Time to recover (target) | Measured |
| --- | --- | --- | --- |
| App restart | None | 1 min | 2.3 s |
| Worker lost during a job | None | 2 min | 66.6 s |
| Queue Redis data lost | None | 1 min | 21.1 s until jobs finished |
| Database lost | Up to 24 h | 1 h | 14.0 s for the automated part, using the real backup in isolation |
| Whole server lost | Up to 24 h | 4 h | Not measured |

Measured times exclude noticing the problem, downloading, decrypting and human decisions. The worker and queue times used the live timing settings with a stand-in for the model.
