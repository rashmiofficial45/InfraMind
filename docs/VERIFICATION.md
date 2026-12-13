# Local verification

Verified on the development Mac on 7 December 2026 with Node.js 22.13.1, MongoDB 8.2.3, Chrome and Ollama 0.40.21. Verification used temporary loopback services and synthetic workspace data. Ollama ran with cloud features disabled and the configured `qwen3.5:4b-q4_K_M` and `qwen3-embedding:0.6b` models.

| Area | Observed result |
| --- | --- |
| Toolchain | Dependency installation, type checking and production build succeeded. The npm vulnerability audit reported zero findings at the time of the check. |
| Automated tests | All 14 tests passed with a disposable MongoDB database, including access rules, persistence, retrieval and incomplete upstream and browser streams. |
| Development server | The Vite proxy forwarded sign-in successfully. The API rejected a mutation from a different loopback origin. |
| Knowledge | Four synthetic runbooks indexed. Chrome verified pasted text, PDF, Markdown and TXT indexing, as well as PDF deletion. |
| Incidents | Chrome created and resolved a synthetic reverse-proxy incident, handed it off to Copilot and retrieved its resolution in the playground. |
| Copilot | The real Qwen model streamed an answer. An inline citation opened an exact retrieved passage. The saved answer was restored after reloading Chrome. Stop aborted an active browser request after tokens arrived, restored the question and released the inference slot without saving a partial turn. An unrelated question returned the insufficient-evidence state. |
| Authorization | Admin-created viewers could read shared knowledge. A viewer could not see administrator-only knowledge or write controls. The MongoDB test verified API authorization and conversation ownership. |
| Accessibility | Sign-in, all eight signed-in module views, the dark overview and desktop/mobile Copilot states had zero axe findings for the selected WCAG A/AA rules. All eight modules fit a 390-pixel viewport without page overflow. Copilot also fit at 320, 768 and 1024 pixels. |
| Deployment configuration | Compose configuration validation and actionlint passed. Docker image build, the VPS deployment, public HTTPS and target-hardware benchmarks remain unverified. |

## Retrieval results after calibration

These results come from the four bundled runbooks, 24 labeled questions and six unrelated questions. These runbooks were used to calibrate the similarity floor, so the results measure behavior on the calibration corpus. They do not establish general retrieval or answer quality.

| Strategy | Expected source first | Expected source in first four | No match for unrelated queries |
| --- | ---: | ---: | ---: |
| Hybrid | 24/24 | 24/24 | 6/6 |
| Semantic | 24/24 | 24/24 | 6/6 |
| Keyword | 20/24 | 20/24 | 6/6 |

Before calibration, semantic and hybrid retrieval returned evidence for all six unrelated cases. The revised ranker uses a 0.50 semantic similarity floor and requires two matching terms when the keyword query contains at least two terms. Start a fresh calibration when the embedding model or document corpus changes.

## Answer styles

See the [expanded formatting and tools report](answer-style-qa.md) for the 14-style Oracle release, 64 questions replayed before and after deployment, browser and server timings, and known limitations.

### Original six-style release

On 13 December 2026, `npm run typecheck`, `npm run build` and all 154 tests passed for this release. Local tests used disposable MongoDB databases and synthetic model output. The layout tests at that point exercised 384 combinations of six styles, eight starting blocks and one to eight excerpts. They checked Markdown rendering, source offsets, copy labels and code literals across 1,728 citation markers. These are deterministic rendering cases, separate from model evaluation.

The [desktop example](screenshots/answer-styles.png) shows a fixture in Ardia. The browser checks intercepted clipboard writes in the isolated preview, verified code against the rendered snippet, checked Markdown and source labels, and simulated denied clipboard access. The page and composer fit 320 and 350 CSS pixels. Long code lines scroll within their block.

### Reproduce the live checks

Use a disposable private space and **Files only**. Prepare two synthetic files with the same wait time to test source attribution.

- `Cobalt-resolver.pdf` has a cover with “Cobalt resolver handbook.” and the maintenance owner. Page 2 says “Open the Cobalt resolver console. Select the cache tab. Wait for 28 seconds. Confirm the cache status is healthy.”
- `Atlas-export.md` describes approved sample records, opening the Atlas export panel, selecting staging, waiting 28 seconds and confirming a ready status. Include a JavaScript fence containing `const records = ["queued", "ready"];` and `console.log(records[1]);` on separate lines. End with a note that the sample expires in 15 minutes.

Open the space chat and ask in order. Validate the rendered elements and source excerpts, then reopen the saved conversation. Remove only the synthetic chat, files and empty test space.

| Style | Question | Expected behavior |
| --- | --- | --- |
| Auto | How do I check the Cobalt resolver cache? | Ordered steps and a verification checkbox. The wait-time citation opens page 2. |
| Auto | Show the JavaScript code for the Atlas export. | A JavaScript block with a copy button. The array index stays literal. |
| Direct | How long should I wait in the Cobalt resolver console? | One 28-second answer citing only the PDF. |
| Checklist | List the Cobalt resolver cache checks. | Four read-only checks. |
| Detailed | Explain the Atlas export process in detail, including the sample code and expiration. | Overview, key points, code and an italicized note. |
| Bullet points | Summarize the Cobalt resolver procedure. | Four bullets with PDF citations. |
| Step by step | How do I run the Atlas export and verify its status? | Steps and verification from the Markdown file. |
| Auto | Which planet hosts the Cobalt resolver? | Insufficient evidence, with no fabricated source. |

### Observed results on Oracle

The first run exposed a repeated answer across unrelated files and an unsupported answer that only quoted the PDF cover. Regression tests now cover both. The replay on `answers-20261213-af04fe49c6` met all eight expectations with `qwen3.5:4b-q4_K_M` and `qwen3-embedding:0.6b`. The seven supported answers and one abstention survived reopening the chat. The PDF citation opened the original sentence on page 2. Server operation times in question order were 26.208, 27.457, 37.983, 26.743, 31.322, 27.392, 28.906 and 24.816 seconds. The median was 27.42 seconds, including the abstention.

These are targeted regression checks on two synthetic files. The same prompts were reused after fixing the failures. Results do not estimate general accuracy, unseen document performance or concurrent throughput.
