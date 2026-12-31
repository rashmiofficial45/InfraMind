# Link an answer to the right PDF passage

[Project overview](../../README.md)

## Decision

A PDF can contain bracketed numbers that look like generated citations. I kept the [character ranges and source IDs](../../client/src/rich-text.tsx) from the server so React can attach each control to a specific excerpt. [Workspace checks](../../server/spaces.ts) scope the documents before [retrieval](../../server/retrieval.ts).

## What this costs

The answer text and its citation positions must stay in sync. A valid reference shows what the model saw. Whether it supports the conclusion needs a separate check. The [historical evaluation](../../README.md#evidence-and-limits) reports that distinction.

## Verification

Run `npm test` against a disposable MongoDB instance. [Citation tests](../../server/citation-integrity.test.ts) exercise marker handling. [Isolation tests](../../server/spaces.test.ts) use synthetic accounts. In the guest demo, run Maintenance and open both sources. Check that 50 minutes in the west minus 35 in the east gives 15. This is a single known example.

## Deployment

Keep MongoDB and Ollama private. After an upgrade, check both a single-file passage and a comparison using the [deployment guide](../DEPLOYMENT.md). If either points at the wrong source, keep the last verified image available and check data compatibility before rolling back.

## Build size

After a clean production build, run `node scripts/check-bundle.mjs`. The local baseline was 339,496 gzip bytes across emitted browser JavaScript and CSS. The [check](../../scripts/check-bundle.mjs) allows 400 KiB, roughly 20% headroom rounded up to 10 KiB. This includes lazy chunks, except the PDF reader (`pdfjs-*.js`). That chunk loads only when someone picks a PDF to upload, so it has its own 480 KiB limit and `index.html` must not reference it. A larger build warrants a review of the biggest files and a separate measurement of what users actually load.
