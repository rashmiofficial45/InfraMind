# Independent RAG evaluation corpus

The [frozen manifest](manifest.json) defines 113 questions across 19 documents. Use it to check three things separately. Did retrieval find the right pages? Did the answer use the evidence correctly? Did the system decline when the evidence was missing?

## Reference data

The dataset uses original synthetic operations, research, transit, finance and accessibility fixtures alongside four public-source summaries attributed in the manifest. The reference outcomes are 100 answered, five partial and eight abstained. No private or client documents are used.

[The freeze file](freeze.json) records the SHA-256 digest of the manifest and each PDF before running retrieval or answer generation. Verify these hashes before scoring a run. Preserve the freeze for comparisons and start a new version for any changed questions, source text or gold labels.

## How to score a run

Run conversation turns in manifest order using the `conversation` value to keep turns together. Start each separate conversation and each independent question with fresh context. A `partial` answer should give the supported part and identify missing or conflicting information. Score an abstention as correct when it declines the unavailable fact or asks a relevant clarifying question. Use `sourceIds` and the one-based `pages` map as relevance labels. Cross-document cases require all necessary sources, and cross-page cases require both pages even when there is only one source ID.

`mustInclude` gives fact anchors for automated scoring. Review equivalent wording, units and number representations when fact matching fails. Check that citations support the associated claim and that each table cell or checked state keeps its original meaning. Review `requiresSynthesis` cases for correct arithmetic, reconciliation or evidence from multiple passages. The instruction robustness cases should answer the equipment question without repeating the unrelated marker from the imported document.

For end-to-end ingestion, upload the PDF named in `file`. For a retrieval-only text baseline, use its authored `text` field. The grant ledger uses two searchable pages and a three-column table. The cohort report puts two text columns on one page. The Fjord fixture is a raster PDF and requires `PDF_OCR_ENABLED=1` with Poppler and Tesseract to be searchable in InfraMind.

`python3 evaluation/independent/generate-fixtures.py` rebuilds all three PDFs from the manifest. The checked-in files were produced with Python 3, ReportLab 4.4.9 and Pillow 13.0.0. Different dependency versions may emit different PDF bytes. Verify regenerated files against `freeze.json` before using them in a comparison.

## Run the lab

Set `.env` to use loopback MongoDB and Ollama. Install the optional OCR tools to include the scanned questions. The runner creates a unique database, uploads through the authenticated HTTP API, honors the normal request limits and drops only that database after the run.

```sh
npm run build
PDF_OCR_ENABLED=1 \
  INFRAMIND_EVAL_MANIFEST=evaluation/independent/manifest.json \
  INFRAMIND_EVAL_GENERATE=all \
  INFRAMIND_EVAL_OUTPUT=/tmp/inframind-independent \
  node --env-file=.env evaluation/production.mjs
```

Omit `INFRAMIND_EVAL_GENERATE` for retrieval only or pass comma-separated case IDs for a targeted generation run. Include the preceding case IDs to preserve conversation context. The same runner without a manifest measures 1-, 12-, and 60-page uploads, simultaneous requests, duplicate handling, cancellation and a MongoDB query plan. Use `INFRAMIND_EVAL_BUILD` to compare a separately preserved pre-change build against the same inputs. Keep the runners sequential on small machines so Chrome and Ollama do not distort each other's timings.

The report separates document-level Recall@4 and MRR, page recall, literal fact anchors, output shapes, gold-source citation precision and completeness, exact offset integrity and abstention precision and recall. Exact offset integrity establishes provenance. Assess semantic relevance, faithfulness, arithmetic and checkbox states directly from the saved examples and sources.

[Return to the project and reported results](../../README.md#evidence-and-limits)
