# Tool orchestration

| Operation | Input | Bounded behavior |
|---|---|---|
| Document search | Current question, up to four subquestions, authorized corpus | One model queue admission and one batched query embedding call. |
| Location | One name or an explicit pair | Fixed Open-Meteo endpoint. Paired lookups run independently and disclose missing results. |
| Time-zone difference | Two verified IANA zones and a reference instant | Computes offsets through Intl and requests clarification for multiple zones unless the leading exact match is the only national capital. That assumption is shown in the answer. |
| Web search | Eligible current user question | Wikipedia or configured Brave endpoint. Recognized comparisons search each subject separately and display supported sides. |
| Calculator | Validated operation and finite operands | Arithmetic in TypeScript. No execution of model-supplied expressions. |

Public lookups have an eight-second HTTP timeout per request, a response size limit and no redirect following. A provider failure and a legitimate empty result have different outcomes. Query decomposition uses user input. Model outputs select bounded excerpt IDs only. Documents and provider excerpts have no authority to launch tools. The existing opt-in and query privacy filter apply before any external call.

A public web comparison checks that the chosen source titles relate to the requested subjects. It can still miss comparison dimensions or supporting material outside the provider's introduction. Broader source-quality scoring and full-page extraction require separate validation.
