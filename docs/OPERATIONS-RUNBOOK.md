# Operations runbook

All commands run on the server, in `/home/ubuntu/infra-mind-app/deploy`.

## Check health

```sh
sudo ./check-health.sh                                  # 0 healthy, 1 warning, 2 critical
systemctl list-timers 'inframind-*'
journalctl -u inframind-health -u inframind-backup --since today
```

The check runs every 15 minutes. It covers disk, backup age, app, MongoDB, inference, the gateway breaker, queue backlog and oldest pending job, worker state, container restarts and queue file size. Warnings go to the journal. A critical problem also marks `inframind-health.service` as failed. **Nobody is emailed**, so look at it regularly.

| Message | Do this |
| --- | --- |
| Backup missing, stale or failing | `journalctl -u inframind-backup -n 50`, then run a backup by hand |
| Disk above 80% | See [disk management](docker-retention-and-disk-management.md) |
| App or MongoDB down | `sudo docker logs --tail 100 inframind-app-1`, then [recovery](disaster-recovery-runbook.md) |
| Inference unavailable or breaker open | Wait 30 seconds. If it stays, check the gateway and Ollama logs. Restart the gateway before Ollama |
| Queue backlog or old pending job | Check the worker logs. Restarting the worker is safe |
| Repeated restarts | Look for memory limits: `sudo docker inspect -f '{{.State.OOMKilled}}' <container>` |

## Deploy

1. On the Mac, run `scripts/package-release.sh` to create the source archive, manifest and `release-meta.json`.
2. Build the ARM64 image on the server from that archive. Never build on the Mac.
3. Take a backup: `sudo ./backup-inframind.sh run`
4. Deploy, with values from `release-meta.json` and `docker image inspect`:

```sh
sudo ./deploy-vps.sh deploy --image <new tag> --expected-image-id <sha256:…> \
  --expected-current <live tag> --source-rev <revision+manifest> \
  --dirty 0
```

Commit first, so that the revision reproduces the image. `release-meta.json` says whether the tree was clean. If it was not, the script also needs `--dirty 1 --dirty-files <n> --allow-dirty`.

`deploy-vps.sh --help` lists every option. The script stops without changing anything if the lock is held, the live version is unexpected, the digest or CPU type is wrong, disk space is low, an unknown container is on the inference network, or work is in progress.

## Roll back

Each deployment prints its own rollback command. To return from the live release to the previous one (`final-fa97664a8a99`):

```sh
cd /home/ubuntu/infra-mind-app/deploy
sudo ./deploy-vps.sh rollback \
  --backup /home/ubuntu/infra-mind-app/deploy//home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-20261231T111229Z \
  --expected-current inframind-app:3.1.3-final-b2b60242e4f1
```

This exact command has not been run. The same script and procedure were rehearsed on 31 December 2026, returning from the first final build to RC18 in 22 seconds. For older releases, change only the end of the `--backup` file name: `bak-pre-20261231T090913Z` returns to `final-8addce010345`, and `bak-pre-20261231T083708Z` returns to RC18. If a newer release has been deployed since, use the command that deployment printed.

Data is not affected. This release adds one optional field to saved chat turns (`refused`), which older releases ignore.

### Old rollback files that no longer work

Do not use these. They name images that were deleted in the cleanup of 31 December 2026, so they fail or would need a rebuild:

- `deploy/backups/`: the `answers-20261213-*`, `formats-20261213-*`, `glass-20261213-*`, `spaces-20261212-*`, `tools-20261213-*` and `workspace-20261212-*` folders, `pre-im2-cUjJCx`, and `production-25-OL8x2e` including its `rollback.sh`
- `deploy/backups/v310-JXYXbd`: works only after its image is loaded from `app.tar.gz` in the same folder
- `deploy/.pre-landing.XpyrPc` and `deploy/.pre-sidebar.IuDKod`
- `deploy/optimization/`: `deploy-checked.sh`, `deploy-final-and-test.sh`, `deploy-release.sh` and the `previous-*-profile.yaml` files

The files were left in place as history. The images that can still be used are listed in [disk management](docker-retention-and-disk-management.md#images-kept).

## Backups

```sh
sudo ./backup-inframind.sh status    # age and result of the last backup
sudo ./backup-inframind.sh run       # take one now
sudo ./backup-inframind.sh resume    # only if app or worker is stuck as "Paused"
```

Install the timers on a new server:

```sh
sudo cp inframind-*.service inframind-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now inframind-backup.timer inframind-health.timer
```

**Every three months:** download one backup, decrypt it on the Mac and run the [restore drill](disaster-recovery-runbook.md#prove-it-restores-first).

**Before 31 December 2027:** create a new upload-only link for the bucket in the Oracle console (object writes only, listing off), put it in `/etc/inframind-backup/upload-url` with mode 600, and run a backup.

## Safety rules

- Run benchmarks only through `deploy-vps.sh bench-lock`, so they cannot overlap a deployment.
- Never attach another container to `inframind_inference_net`.
- Never run failure drills against live containers. [failure-drill.py](../deploy/drills/failure-drill.py) creates its own.
- Other websites share this server. Do not restart Docker or prune system-wide.
