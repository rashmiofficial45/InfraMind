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
