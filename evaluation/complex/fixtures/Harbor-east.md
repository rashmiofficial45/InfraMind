# Harbor east release

The Harbor east owner is Cedar team. Harbor east deploys at 03:20 UTC on Tuesdays. East maintenance lasts 35 minutes. Harbor east uses a retry limit of three attempts and a timeout of 45 seconds.

## Release procedure

- [ ] Freeze the east queue.
- [ ] Save a snapshot with tag blue.
- [ ] Run the validation command.
- [ ] Resume only when the backlog falls below 20 jobs.

```sh
harbor validate --region east --tag blue
```

If validation fails, keep the east queue frozen and contact Cedar team. Never resume during a failed validation.
