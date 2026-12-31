# Development freeze

Feature development on InfraMind is complete as of **31 December 2026**.

| Item | Value |
| --- | --- |
| Final image | `inframind-app:3.1.3-final-fa97664a8a99` |
| Digest | `sha256:a72a335d97c098d62284445932281057127c2266c2de7bfc2b9ebc24d37da866` |
| Source | Git `950b23269ff52294b1123de6dc89aa5268d76255` plus uncommitted changes |
| Source manifest | `fa97664a8a9936ad880c68afe61b35f3f44144d8441c6804c1739f5a9c698c12` |
| Previous build, kept | `inframind-app:3.1.3-final-8addce010345` |
| Rollback image | `inframind-app:3.1.3-rc18-routing-5c94877331cf` |
| Rollback digest | `sha256:a3b2e4856546dc584dbbb18e43445d1ffb6c7d21a98626e031a5ea48cb5e0766` |
| Deployed | 31 December 2026, 14:39 IST |

The release was built from Git revision `950b232` plus 234 uncommitted files. The revision alone does not reproduce it. The exact source is the archive `.local/final-r2/source-final-fa97664a8a99.tar` on the owner's Mac (not in Git), with a checksum for each file in `manifest.sha256` beside it. Documentation written after the build is not part of the image.

**Release tag:** none was created. The working tree has uncommitted changes, so a tag on `950b232` would point to different code. After the changes are committed, tag that commit `v3.1.3-final`.

## Allowed from now on

- Security fixes and dependency updates that fix a known vulnerability
- Fixes for data loss, or for the service being down
- Routine operations: backups, restore drills, image cleanup, and the upload link renewal due before 31 December 2027

Everything else is out of scope: new features, new services, model changes and further tuning. The [known limitations](KNOWN-LIMITATIONS.md) are accepted.

## Keep

- The final and RC18 images on the server, plus the retained releases in [disk management](docker-retention-and-disk-management.md)
- The final source archive and manifest
- The backup recovery key, in two places away from the server
