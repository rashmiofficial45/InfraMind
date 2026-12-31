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
  --dirty 1 --dirty-files <n> --allow-dirty
```

`deploy-vps.sh --help` lists every option. The script stops without changing anything if the lock is held, the live version is unexpected, the digest or CPU type is wrong, disk space is low, an unknown container is on the inference network, or work is in progress.

## Roll back

Each deployment prints its own rollback command. To return to RC18:

```sh
cd /home/ubuntu/infra-mind-app/deploy
sudo ./deploy-vps.sh rollback \
  --backup /home/ubuntu/infra-mind-app/deploy/compose.oracle-4b-optimized.yaml.bak-pre-20261231T083708Z \
  --expected-current inframind-app:3.1.3-final-fa97664a8a99
```

This was rehearsed on 31 December 2026 from the previous final build and took 22 seconds. To return to that build instead (`final-8addce010345`), use the file ending `bak-pre-20261231T090913Z`. If a newer release has been deployed since, use the command that deployment printed.

Data is not affected, because this release does not change the database format.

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
