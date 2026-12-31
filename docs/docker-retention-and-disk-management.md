# Docker retention and disk management

The server's 96 GB disk is shared with unrelated websites. InfraMind manages only its own images and backups.

## What uses the space

Measured on 31 December 2026, before cleanup. See [Result](#result) for the current state.

| Item | Size | Handling |
| --- | --- | --- |
| Whole disk | 77 of 96 GB used (81%) | Shared |
| 86 InfraMind image tags | Many share layers. See Result | Retention script |
| `deploy/backups/v310-JXYXbd/ollama.tar` | 3.96 GB | Deleted on 31 December 2026 |
| Docker build cache | About 28 GB | **Left alone.** Mostly from other websites |
| Unused anonymous volumes | 53 | **Left alone.** 15 contain database files whose owner is not certain |
| Queue Redis append-only file | 616 KB | Checked by the health script |
| Container logs | At most 30 MB each | All 7 containers rotate at 3 files of 10 MB |
| Local encrypted backups | About 5 MB each, at most 11 | Backup script |

## Policy

These images are always kept:

- any image used by a container, running or stopped
- the live release and at least the three previous known-good releases
- images named in a rollback file or passed with `--protect`
- MongoDB, Redis and Ollama images, and everything that is not an InfraMind release image

A full disk never triggers automatic image deletion. The script does not touch volumes or build cache and never forces a removal. **Do not use `docker system prune -a --volumes` on this server.** It would delete other websites' data.

Old releases cannot always be rebuilt exactly, because several were built from uncommitted source. Treat deletion as permanent.

## Commands

```sh
cd /home/ubuntu/infra-mind-app/deploy
sudo ./cleanup-inframind-images.sh                      # shows the plan, deletes nothing
sudo ./cleanup-inframind-images.sh --execute <plan-id>  # deletes exactly that plan
```

The plan id changes if any image, container or rollback file changes, and an old id is refused. The script also takes the deployment lock. Use the same `--protect` options for both commands.

## Prevention and monitoring

- Deployment stops if less than 3 GB is free, and warns from 80% used.
- Backups stop if less than 2 GB is free, and remove their temporary files on every exit.
- The health check warns at 80% used, turns critical at 90%, and warns if the queue file passes 40 MB.

## Result

Cleanup ran on 31 December 2026 with the owner's approval. Freed space was measured on the disk before and after.

| Deleted | Freed |
| --- | ---: |
| 58 images (61 tags) | 1.53 GB |
| `ollama.tar` | 3.96 GB |
| **Total** | **5.49 GB** |

Disk use fell from 80% to 75%, with 24.8 GiB free after the last deployment. No container restarted, and the volumes, the live models and the containers and images of other websites are unchanged.

**Models.** Before `ollama.tar` was deleted, every file of `qwen3.5:4b-q4_K_M` and `qwen3-embedding:0.6b` was downloaded from the public Ollama registry, and each checksum matched the live model. This depends on the registry continuing to offer them.

### Images kept

22 images with 27 tags after the cleanup. The final hotfix added three later: the live image, an unused build of it (`3.1.3-final-2ded1d0e912d`) and the Node.js base image.

| Reason | Tags (`inframind-app:`) |
| --- | --- |
| Live | `3.1.3-final-b2b60242e4f1` (added by the final hotfix); gateway: `3.1.3-rc10-bullmq-807b56b96d56` |
| Main rollback | `3.1.3-final-fa97664a8a99`, `3.1.3-final-8addce010345`, `3.1.3-rc18-routing-5c94877331cf`, `3.1.3-rc17-consolidated-e3532d1869c3`, `3.1.3-rc17-consolidated-6e4118a0fd96`, `3.1.3-rc16-qa-fixes-c1e8e9856d38` |
| Named in rollback documents | `3.1.3-rc15-fixes-fc1ed4138ba9`, `3.1.3-rc15-fixes-db3da6fbf236`, `3.1.3-rc14-question-buttons-a1cd83093eb5`, `3.1.3-rc9-redis-5d46119c064d`, `3.1.3-rc8-gw-6e4a5dcb9b86`, `3.1.3-rc7-2bf3f39df980`, `rollback-6000ca371ca7` (also `3.1.3-files-pro-20261230`), `inference-optimized-r3` |
| Named in a deployment rollback file | `3.1.3-rc13-round2-748135f6d38f`, `3.1.3-rc12-redesign-c2c9575aabfa`, `3.1.3-rc11-toasts-419a8270bed9`, `3.1.3-advanced-20261229` (also `rollback-dnsfix-20261229`), `3.1.3-audit-20261229` (also `rollback-adv-20261229`), `3.1.3-speed-14970c0b` (also `rollback-20261229`) |
| Oldest image | `latest` (also `pre-inference-optimization`) |

### What can no longer be restored

No deleted image can be rebuilt bit for bit. An equivalent can be rebuilt for some of them:

| What remains | Images |
| --- | ---: |
| Git commit | 5 |
| Saved source | 16 |
| Saved build output only | 9 |
| No matching saved source | 28 |

The full list is in `DELETED-IMAGES.md` in the owner's release archive. The 28 were intermediate builds that no rollback file names.

Eleven other deleted images are named in old backup folders from 12 to 14 December 2026. **Those old rollback scripts no longer work as written.** `2.5-d18f4a1` can be loaded exactly from `deploy/backups/v310-JXYXbd/app.tar.gz`, nine have saved source, and `verified-cujjcx` has only its build output. Use the releases in the table above instead.

### Next cleanup

The script does not know about rollback documents. Pass `--protect` for every kept tag above that the dry run plans to remove, then compare the plan with the table before running it.
