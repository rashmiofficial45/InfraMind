# Development freeze

Feature development on InfraMind is complete as of **31 December 2026**.

| Item | Value |
| --- | --- |
| Final image | `inframind-app:3.1.3-final-b2b60242e4f1` |
| Digest | `sha256:cfa140d6f38a315b39c24d1799c79de13e877a10f379b51f8761bbbf3629569c` |
| Source commit | `ed6f68cd39148f9b4335a7701ecfd8a0c78754e7` (clean tree) |
| Source manifest | `b2b60242e4f18227d0e6f879f99ac96fbc1d748ae2cf753dda3a48447062b1e4` |
| Release tag | `v3.1.3-final` |
| Deployed | 31 December 2026, 16:42 IST |
| Rollback image | `inframind-app:3.1.3-final-fa97664a8a99` |
| Rollback digest | `sha256:a72a335d97c098d62284445932281057127c2266c2de7bfc2b9ebc24d37da866` |
| Older images, kept | `inframind-app:3.1.3-final-8addce010345` and `inframind-app:3.1.3-rc18-routing-5c94877331cf` |

The image was built from commit `ed6f68c`. The tag is on a later commit that adds only documentation. Packaging the source at either commit gives the manifest above.

Earlier notes said that the final source existed only on the owner's Mac as more than 200 uncommitted files. That is no longer true. The work was committed and merged to `main` on GitHub on 31 December 2026 at 15:31 IST. It matched the build that was live then in 221 of 222 files, and the last one differed by a single trailing space.

## Allowed from now on

- Security fixes and dependency updates that fix a known vulnerability
- Fixes for data loss, or for the service being down
- Routine operations: backups, restore drills, image cleanup, and the upload link renewal due before 31 December 2027

Everything else is out of scope: new features, new services, model changes and further tuning. The [known limitations](KNOWN-LIMITATIONS.md) are accepted.

## Keep

- The live, previous and RC18 images on the server, plus the retained releases in [disk management](docker-retention-and-disk-management.md)
- The final source archive and manifest
- The backup recovery key, in two places away from the server
