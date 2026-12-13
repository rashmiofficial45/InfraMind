# InfraMind demonstration

> **2.1 candidate** scored 45/45 on isolated Oracle staging. The public 2.0 demo scored 40/45. Its mixed deployment lookup can lead with the wrong meaning. Show the public source and explain that limitation. See the [case results](EVALUATION_REPORT.md).

Open the [live guest demo](https://inframind.rashmiranjanparija.in/#explore). Pick one of nine questions and click **Run question**. Begin with the resolver, open its numbered reference, then expand **Execution details**. Try the difference in maintenance windows and finish with the ambiguous question. **Reset** clears the displayed turn. The **Runbooks** link opens a separate static preview.

The guest endpoint accepts one integer preset index. It uses synthetic excerpts including two page-labelled Cobalt passages, without parsing a PDF at request time. The follow-up uses two fixed earlier questions. It does not read or save a visitor’s history. The location, web and mixed examples use external providers. Model and provider availability affect results.

For the persistent experience, sign in and choose **Copilot** for live questions over the bundled synthetic corpus. Start a new chat before the walkthrough. Existing Google or GitHub sign-in uses the deployed Clerk configuration.

| Try | Show |
|---|---|
| Who owns Harbor east and when does it deploy? | Requirements and cited facts in one turn |
| Which Harbor region has the longer maintenance window, and by how many minutes? | Two operands and computed difference |
| How do I check the Cobalt resolver cache? | Click a citation and show its PDF page |
| What is the database connection pool size? | Clarification when sources disagree |
| What are the firmware version and serial number of the Cobalt resolver? | Appropriate refusal |
| Choose Location, then ask the time difference between Tokyo and New Delhi | Provider links and observed lookup count |

The original synthetic [Cobalt resolver PDF](../client/public/cobalt-resolver-demo.pdf) is available for review. The signed-in demo corpus contains public fixtures only. The same account can open private spaces, which use their own indexes. A visitor cannot access team administration or another account's space. **Start a new chat** resets the context, and the chat menu can delete the demonstration conversation.

## Five-minute walkthrough

Start with the maintenance comparison for a quick result. Allow about 36 seconds for the resolver procedure on the tested server. The mixed deployment lookup returned a military definition before the software excerpt in five of five runs. Use it only to explain the [relevance limitation](EVALUATION_REPORT.md).

1. **0:00–0:45** Open the guest demo. Explain that preset questions use a synthetic corpus, while signed-in spaces maintain their own files.
2. **0:45–1:45** Run the Cobalt procedure and open the page-two excerpt. Show that the citation is a source passage.
3. **1:45–2:30** Compare maintenance windows. Trace both inputs and the calculated difference.
4. **2:30–3:15** Run the comparison follow-up. Explain the two preset previous questions and how the selected attribute is preserved.
5. **3:15–4:15** Compare time zones. Verify the city assumptions and linked sources.
6. **4:15–5:00** Ask the ambiguous question. Show the refusal and the execution trace. Explain why public search may miss or misinterpret a term. If inference is slow, skip a step and show the recorded evaluation instead of presenting cached output as live.
