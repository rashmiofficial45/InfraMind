# Production backup strategy

InfraMind takes one encrypted backup a day and stores it off the server. Script: [backup-inframind.sh](../deploy/backup-inframind.sh). Restoring is covered in the [disaster recovery runbook](disaster-recovery-runbook.md).

## Scope

| State | Class | In the backup |
| --- | --- | --- |
| Accounts, spaces, conversations, operations | Authoritative (MongoDB) | Yes |
| Original file bytes | Authoritative (MongoDB) | Yes |
| Passages and embeddings | Derived, slow to rebuild | Yes, in the same dump |
| Ingestion outbox (`enqueueState`, status, generation) | Authoritative (MongoDB) | Yes |
| BullMQ jobs in queue Redis | Derived from the outbox | No. Rebuilt after a restore |
| Cache Redis: embeddings, rate limits | Disposable | No |
| Compose files, MongoDB init script, deployment scripts and history | Configuration | Yes |
| `deploy/.env` | Secret | Yes, only inside the encrypted archive |
| Image tags, digests and source revision | Reference | Yes, as text |
| Ollama models | Public downloads, about 4 GB | Names only |
| Docker images, build cache, logs, temp files | Rebuildable | No |

Two things live outside the backup and are needed for a full rebuild: the **recovery key** and the **source code or image** for the release. Sign-ins also depend on the same Clerk application, because personal data is keyed to Clerk identities.

## How a backup runs

```mermaid
flowchart LR
  P[Pause app + worker] --> D[mongodump, counts, fingerprints] --> R[Resume]
  R --> M[Manifest with checksums] --> V{Sunday?}
  V -->|yes| T[Restore in an isolated container] --> E
  V -->|no| E[Encrypt] --> U[Upload, checksum last] --> K[Record success, apply retention]
```

- **Schedule:** daily at 03:45 IST by a [systemd timer](../deploy/inframind-backup.timer). A run missed while the server was off starts after boot.
- **Safety:** a lock prevents overlap. Three attempts, a 30-minute limit, 512 MB of memory for the script, idle disk priority and low CPU weight. It never calls Ollama.
- **Pause:** at most 40 seconds, enforced by a separate watchdog. The service also unpauses on exit, even after a kill.
- **Temporary files:** plaintext exists only in a root-only folder during the run and is removed on every exit. Leftovers from a killed run are cleared at the next start.

## Consistency

This MongoDB is a single node without an operation log, so a dump taken during writes could mix two moments. The app and worker are its only writers, and both are paused for the dump. Requests that arrive meanwhile wait.

MongoDB and Redis are **not** snapshotted as a pair, because two independent snapshots are not a consistent distributed backup. Every accepted upload is recorded in MongoDB before the queue sees it. After a restore the reconciler recreates missing jobs with the same deterministic ids. A job may run again, but only one result is published.

## Encryption and keys

- Each archive has its own AES-256-GCM key, wrapped with a 4096-bit RSA public key (OpenSSL CMS). A changed byte makes decryption fail.
- The server has only the public certificate. **The private recovery key is not on the server**, in this repository or in the bucket.
- The recovery key is on the owner's Mac in `~/Library/Application Support/InfraMind Recovery/`. A second copy belongs in a password manager. **If every copy is lost, no backup can be read.**

## Destination

| Item | Value |
| --- | --- |
| Bucket | `inframind-backups`, Oracle Object Storage, Mumbai |
| Access | Private. The server has an upload-only link that cannot read or list |
| Overwrites | Refused by the upload request (`If-None-Match`). Versioning also keeps older versions |
| Link expiry | **31 December 2027.** Uploads fail after this until the link is replaced |

The bucket is in the **same Oracle account** as the server. It protects against losing or breaking into the server. It does not protect against losing the account. For that, download a copy to another place from time to time.

## Retention

- **On the server:** the newest backup from each of the last 7 days that have one, and from each of the last 4 weeks. The newest and the last successful backup are always kept, even if backups stop.
- **In the bucket:** nothing is deleted automatically. The server is not allowed to delete, and an age rule could remove the last good backup if new ones stopped. Remove old files by hand once a year, after confirming that a newer one decrypts.

## Verification

Oracle checks the upload against its checksum and returns the stored checksum, which the script compares. The `.sha256` file is uploaded last, so an archive without one was interrupted. Sunday's backup is also restored into an isolated container before encryption. The [health check](../deploy/check-health.sh) reports a failed backup, one older than 26 hours, or one that exists only on the server.

That proves the data restores and the upload arrived intact. Only a drill with the recovery key proves that an uploaded copy decrypts. Do that every three months.

## Measured on 31 December 2026

| Measure | Result |
| --- | --- |
| Archive size | 5.1 MB, for 6.6 MiB of data |
| Backup with upload, two runs | 11.4 s and 5.0 s, users paused 1.58 s and 2.57 s |
| Backup with restore check, no upload | 17.3 s, users paused 3.24 s |
| Downloaded copy | Checksum, decryption and isolated restore passed |

## Cost

Recurring cost added: **nothing at the current size**, checked on 31 December 2026.

- Oracle lists [10 GB of free Standard storage](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) for paid accounts, 20 GB combined for free-only accounts, and 50,000 requests a month for both.
- This is the only bucket in the account. A daily backup uses 2 requests and about 5 MB, which is about 1.9 GB a year.
- This is not a permanent guarantee. Storage above the allowance is billed on a paid account, and Oracle can change its terms. Check the bucket size when you replace the link, and set a budget alert in Oracle if you want a warning.

## Limits

- Up to a day of changes can be lost, plus the time a failed run goes unnoticed.
- Alerts go to the system journal. No email or phone message is sent.
- Pause time and size grow with the data. If the dump nears 40 seconds the backup fails safely and needs a different method.
