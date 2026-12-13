# Oracle evidence selector control

This diagnostic isolates the selector from retrieval. The six prompts come from [H9–H14](../refinement/cases.json). Synthetic excerpts authored for this experiment go directly to the selector. No provider, private document, final answer renderer or application endpoint participates. The app never loads these fixtures.

The compact condition contains two sufficient claims per question. The wide condition preserves both claims in order and adds two adjacent facts, one per source. First exposure alternates between conditions. A wider prompt with distractors tests sensitivity to context quality, not an absolute optimum. The six other probes test simple and cross-document selection, mixed sources, follow-up scope, contradictory evidence and ignoring an embedded directive. Every response must use the same structured line IDs as the 2.3 web selector.

Use a disposable Oracle runner, a separate Node container sharing only its loopback network namespace, compiled server modules and dependencies. Keep synthetic files outside production. Check that the selected model is already installed. Start each comparison with an unloaded runner, run serially and capture external container resource samples. The script never downloads models, unloads them, changes server configuration or connects to an arbitrary URL.

```sh
INFRAMIND_ISOLATED_SELECTOR=yes node evaluation/diagnostic/control.mjs qwen3.5:4b-q4_K_M >control.jsonl
```

Append `paired` to omit the six probes. Append `describe` instead for a dry inspection of the fixture and actual messages without networking. Use the full sequence on each candidate. Keep clock order, hardware limits and sampling comparable. The sampler needs to distinguish model residency before each turn from disk cache state. The first request alone cannot estimate a cold-load distribution.

- Correct requires complete, in-bounds, nonduplicated selections with no distractors, in any order, and normal generation termination. The conflict probe requires an empty list under the pinned selector's instruction to skip contradictory evidence.
- Coverage counts required claims selected. Precision divides total supported unique IDs by total selected unique IDs across valid responses. A refusal contributes no selected IDs. Report invalid outputs separately and count them as incorrect.
- Each duration is in milliseconds. TTFT measures the first streamed selector JSON content, not a user-visible answer. Throughputs use Ollama's prompt and evaluation counts and durations.
- This control measures evidence selection against a synthetic key. It does not measure free-form reasoning, semantic entailment on live articles, end-to-end accuracy, or whether the original live candidate set was sufficient.

For a warm control only, an isolated ARM64 Linux staging client may set INFRAMIND_STAGING_CONTROL=resident-4b and use the existing private Docker endpoint. The script checks the exact model tag, endpoint and residency before each normal chat call. It does not issue model lifecycle requests. The 2.4 control used this mode. Never expose the endpoint externally.
