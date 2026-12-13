# Answer styles and public tools

13 December 2026 · InfraMind · Ardia

**Release `formats-20261213-fb00cacb7e`** follows the six-style baseline `answers-20261213-af04fe49c6`. The same 64 questions ran in Ardia on Oracle before and after deployment. Both runs used the existing Qwen chat and embedding services, with synthetic files and public topics. Each run included 62 primary questions and two bare-name controls. The baseline used Auto in 34 cases where the new style was unavailable. A keyword hit cannot establish complete accuracy or relevance.

**Live result.** All 64 checks passed on the new build, up from 62 on the baseline. The service recorded 59 answers and five expected abstentions, including three missing document facts, a nonexistent place and a nonexistent search topic. The selected style was available every time. All 64 turns displayed a copy action, reset the source selector to private and fit within the measured browser width.

Both conversations reopened with the expected 26 and 38 turns. Each of the 76 citation buttons on the new build opened a matching excerpt in the expected document and PDF page where applicable. Three outline entries promoted a field label to a heading. The source retained the original punctuation. The 38 public turns preserved provider labels, questions and answer text up to the checked 1,200-character prefix. The 48 OpenStreetMap link parameters matched the coordinates displayed. Fourteen Wikipedia links had valid article IDs and matching topic titles. These are link checks within InfraMind. The external pages were not individually navigated.

**Remaining limitations.** In question 15 the service limits table included the source heading as a fifth row alongside the four correct settings. Location names can still be ambiguous. Include the country for more precise results. The suite covers controlled cases on one account, with two overlapping tabs. It cannot guarantee performance or accuracy on unseen files and arbitrary traffic.

## What changed

Choose **Answer style** next to the source menu. The eight additions are **Briefing**, **Paragraphs**, **Numbered list**, **Outline**, **Table**, **Quotes**, **By source** and **Code first**. They accompany Auto style, Step by step, Detailed, Direct, Checklist and Bullet points.

[View an actual table, source markers, code block and copy controls in Ardia](screenshots/answer-table.png)

The output depends on the evidence. A table can organize plain instructions, labeled facts and simple checklists. Code first puts a documented snippet before the explanation. It never creates a missing command. The original source remains accessible from a citation. A request for direct wording can shorten the answer. The source setting determines whether online tools may be used.

## Findings and follow-up

- **Baseline files.** All 23 supported questions returned the expected terms and cited the intended files. The three missing facts led to abstention. The two-file comparison cited both sources. All 76 individually opened citation buttons displayed matching excerpts from their labeled files and pages. This includes one unnecessary excerpt on question 11. The saved private chat reopened with 26 turns and the PDF citation still opened the 28-second instruction on page 2.
- **Relevance.** Question 11 included the 28-second processing delay alongside a 15-minute expiration. The new formatter removes a competing duration when the same passage explicitly answers one timing field. It preserves conditions and comparisons. A local replay of the original 23 supported selections produced 75 markers. On Oracle the new answer mentioned just the 15-minute expiration.
- **Locations.** Questions 28 and 39 returned no place. Both inputs worked after release. The new parser extracts the place name from coordinate and time-zone questions, respects region and country qualifiers, and prioritizes exact names over airports and other partial matches. Multiple towns with the same name can still appear.
- **Search.** Question 45 returned three paragraphs in Direct mode. Question 49 split names at initials. Related articles added tangents to questions 46 and 48. The new build shortens straightforward public definitions, preserves initials, removes formatting instructions from common lookup requests and prefers usable exact-title articles for definitions. On replay, 45 was a single paragraph, 46 used a real table, 48 no longer included the extra article on artificial photosynthesis and 49 kept the author’s name intact. These are heuristics. Search extracts can omit details or include unrelated material. Wikipedia was the live search provider. Brave Search was tested with fixtures only.
- **Latency.** On the baseline, live location results sometimes waited behind an unrelated model request before saving. The new version serializes the final save against deletion of the same space. A database integration test held the inference slot open while a direct map answer was saved and then read back. Web generation still uses the model queue. Median browser time on the original 18 place queries went from 26.4 to 2.1 seconds. The live provider step alone took a median of 482 ms on those 18 new requests.

## Independent local checks

- Type checking, a production build and 238 automated tests passed with disposable MongoDB databases and synthetic model responses. Vite reported a main JavaScript bundle above 500 kB minified.
- [64 distinct cases](../evaluation/answer-style-cases.ts) exercise [grounded assembly, provider query construction, routing and rendering](../server/answer-cases.test.ts). Provider fixtures verify behavior against known inputs. They do not validate geographical or encyclopedic facts.
- [Mixed Markdown tests](../server/answer-layout.test.ts) cover 896 combinations of 14 styles, eight starting blocks and one through eight excerpts. They verify citation offsets, source ranges, copy labels and rendered output across 4,032 citation markers.
- Ardia exercised all eight new styles with a synthetic file. Clipboard writes were intercepted in the test tab. Code copy preserved the JavaScript exactly, and whole-answer copy included the Markdown table, snippet and source list. A 320 CSS pixel viewport fit without page overflow.
- A separate Ardia run on the development build used synthetic provider results for questions 27–62. All 36 returned the expected route, basic layout, source behavior, copy control and private-mode reset. Reopening the saved chat preserved all 36 turns, eight tables and six quote blocks. Additional provider parsing and filtering changes were tested in the final automated suite.
- [Tool tests](../server/lookup.test.ts) include no results, provider errors, cancellation, excessive payloads, invalid line selections, unsafe links, ambiguous names and private-looking inputs. [Space tests](../server/spaces.test.ts) cover account boundaries and persistence. Exercise failures in isolation, away from live accounts.

## Deployment checks

After both replays, the temporary conversations, fixtures, indexes and QA spaces were removed. The eight application collection counts matched the pre-release snapshot. The service, database and models were ready. The deployment connection was closed and the original access rules were verified.

Only the app container was replaced. The 72-file runtime manifest changed in ten paths. The previous image and rollback script are retained on Oracle. An InfraMind-only pre-deploy backup passed a checksum check and restored 213 records with zero failures into an isolated database on the VPS. Counts matched for the eight checked application collections. The live web bundle matched the deployed image by SHA-256. Database and Ollama container identities were unchanged. No model, memory, cache or API key settings changed.

The Oracle chat log contained 64 completed turns with a median server time of 19.25 seconds. The Ollama container reported zero OOM kills. For the 23 private answers with model timings, the median prompt evaluation took 16.59 seconds and median generation took 2.76 seconds. The 14 requests that queued over one second spent a median of 23.88 seconds waiting and 43.63 seconds in total. The other nine took a median of 18.94 seconds in total. The two test tabs competed for one model slot. File response times were slower at the median during this replay, and the data cannot separate the impact of the release from differences in queueing.

## Reproduction

Use Node 22 or later with the project dependencies installed. Run `npm run typecheck`, `npm run build` and `INFRAMIND_TEST_MONGODB_URI=mongodb://127.0.0.1:27028 npm test` with a separate disposable MongoDB listener at that address. The integration tests create and drop their own test databases. Without the variable, database tests may be skipped.

For a live replay use an empty private test space and an approved Oracle environment. Prepare the [Cobalt PDF and Atlas Markdown fixtures](VERIFICATION.md#reproduce-the-live-checks). The PDF cover says “Maintenance is owned by the Cobalt operations team.” Add the following synthetic files.

<details>
<summary>Meridian-service.txt and Juniper-archive.md</summary>

```text
Meridian service limits

Timeout: The Meridian request timeout is 90 seconds.
Retry budget: Meridian allows three attempts.
Backup schedule: The Meridian backup starts at 02:15 UTC every day.
Log retention: Meridian logs are kept for 14 days.
```

```md
# Juniper archive restore

Open the Juniper archive browser. Select the latest approved snapshot. Restore the archive into a temporary folder. Compare the recovered file checksum to the manifest. Confirm that the restored archive opens.
```

</details>

Use **Files only** for 1–26. Open a separate conversation for public inputs. Choose Location for 27–44, Web for 45–56, Auto for 57–62 and Location for 63–64. Check selection before every send. No document contents or private questions belong in a public lookup. Reopen both chats and inspect the saved citations and sources. Remove the test chats, four synthetic files and empty space afterward.

## Live measurements

| Mode | Baseline terms or abstention | Release terms or abstention | Baseline median / P95 (s) | Release median / P95 (s) |
| --- | ---: | ---: | ---: | ---: |
| Files only | 26/26 | 26/26 | 29.05 / 68.1 | 39.35 / 49.2 |
| Location | 16/18 | 18/18 | 26.40 / 33.3 | 2.10 / 2.2 |
| Web search | 12/12 | 12/12 | 54.30 / 93.5 | 46.30 / 49.2 |
| Auto | 6/6 | 6/6 | 26.55 / 67.7 | 29.75 / 46.0 |
| Place controls | 2/2 | 2/2 | 2.70 / 2.7 | 2.35 / 2.4 |

Browser elapsed time includes form actions, network, queueing, model work where needed, saving, and polling at about 1.6 seconds for the baseline and 1.3 seconds for the release. Two Ardia tabs overlapped for part of each run. Warm caches, shared CPU load, changing search results and polling can affect the numbers. P95 uses nearest rank. The six Auto cases mix map and web requests. This is a functional comparison, not a load test.

## Results by question

The check looks for the listed terms in the first 1,200 displayed characters, or an expected empty answer. It also requires the expected provider label and result host, or a private citation, when an answer exists. A Google shortcut alone never counts. An expected term can appear in an incomplete or poorly formatted response. See the findings above.

**Style** records the release selection. The baseline used Auto where a style was unavailable. The two layout columns summarize the rendered HTML. **Seconds** gives baseline and release times respectively.

| # | Question | Style | Expected | Check before → after | Baseline layout | Release layout | Seconds |
| ---: | --- | --- | --- | --- | --- | --- | ---: |
| 1 | How do I check the Cobalt resolver cache? | auto | cache tab | hit → hit | title, sections, ordered, checks | title, sections, ordered, checks | 28.8 / 19.8 |
| 2 | Show the Cobalt resolver cache procedure as a table. | table | 28 seconds | hit → hit | title, sections, bullets | title, table | 25.0 / 18.0 |
| 3 | How long should I wait in the Cobalt resolver console? | direct | 28 seconds | hit → hit | text | text | 39.0 / 31.0 |
| 4 | What does the handbook say about Cobalt maintenance ownership? | quotes | operations team | hit → hit | title, text | title, quote | 19.9 / 12.5 |
| 5 | Give me a checklist for checking the Cobalt resolver. | checklist | healthy | hit → hit | title, sections, checks | title, sections, checks | 29.3 / 21.0 |
| 6 | Summarize the Atlas sample export process. | brief | export panel | hit → hit | title, sections, bullets, code | title, quote, bullets, code | 32.6 / 25.2 |
| 7 | Show the JavaScript code for the Atlas export. | code | records[1] | hit → hit | title, sections, code | title, sections, code | 28.4 / 22.3 |
| 8 | List the stages for exporting Atlas samples as bullet points. | bullets | staging | hit → hit | title, sections, bullets | title, sections, bullets | 30.5 / 47.7 |
| 9 | Explain the Atlas export process including sample code and expiration. | detailed | 15 minutes | hit → hit | title, sections, bullets, code | title, sections, bullets, code | 31.9 / 44.9 |
| 10 | How do I prepare the Atlas export and verify readiness? | steps | status is ready | hit → hit | title, sections, ordered, checks | title, sections, ordered, checks | 30.5 / 46.3 |
| 11 | How soon does the Atlas sample export expire? | paragraphs | 15 minutes | hit → hit | title, text | text | 30.5 / 44.9 |
| 12 | Give me a numbered list of the Cobalt cache checks. | numbered | console | hit → hit | title, sections, ordered | title, sections, ordered | 28.7 / 37.8 |
| 13 | Give me an outline of the Atlas export procedure. | outline | staging | hit → hit | title, sections, bullets, code | title, sections, code | 32.8 / 49.2 |
| 14 | Who owns maintenance of the Cobalt resolver? | sources | operations team | hit → hit | text | title, sections, bullets | 25.2 / 46.0 |
| 15 | What are the Meridian service limits? | table | 90 seconds | hit → hit | title, sections, bullets | title, table | 27.0 / 41.1 |
| 16 | What is the retry budget for Meridian? | auto | three attempts | hit → hit | title, text | title, text | 27.1 / 44.0 |
| 17 | When does the Meridian backup start? | direct | 02:15 | hit → hit | text | text | 33.5 / 50.6 |
| 18 | Quote the exact Meridian log retention policy. | quotes | 14 days | hit → hit | title, text | title, quote | 27.0 / 40.9 |
| 19 | Summarize how to restore a Juniper archive. | brief | archive | hit → hit | title, sections, bullets | title, quote, bullets | 27.0 / 20.7 |
| 20 | Walk me through a Juniper archive restore. | steps | checksum | hit → hit | title, sections, ordered, checks | title, sections, ordered, checks | 68.2 / 19.7 |
| 21 | Make a checklist for verifying a Juniper archive restore. | checklist | checksum | hit → hit | title, sections, checks | title, sections, checks | 25.1 / 45.1 |
| 22 | Describe the Meridian retry and timeout settings in an outline. | outline | 90 seconds | hit → hit | title, text | title, sections | 68.1 / 43.9 |
| 23 | Compare Atlas export expiration with Meridian log retention. | sources | 15 minutes and 14 days | hit → hit | title, text | title, sections, bullets | 20.0 / 45.4 |
| 24 | What is the Cobalt resolver firmware version? | auto | no match | hit → hit | no match | no match | 42.3 / 3.0 |
| 25 | What is the serial number of the Juniper archive server? | auto | no match | hit → hit | no match | no match | 3.0 / 2.6 |
| 26 | What is the Meridian database connection pool size? | auto | no match | hit → hit | no match | no match | 37.1 / 2.7 |
| 27 | Where is Bhubaneswar, India? | table | India | hit → hit | text | title, table | 7.4 / 2.1 |
| 28 | What are the coordinates of Nairobi? | direct | Kenya | miss → hit | no match | text | 31.3 / 2.1 |
| 29 | Locate Tokyo, Japan. | bullets | Japan | hit → hit | text | title, sections, bullets | 2.3 / 2.1 |
| 30 | Show a map of Paris, France. | table | France | hit → hit | text | title, table | 22.9 / 2.1 |
| 31 | Where is Sydney, Australia located? | direct | Australia | hit → hit | text | text | 31.3 / 2.1 |
| 32 | Where is Toronto, Canada? | table | Canada | hit → hit | text | title, table | 33.1 / 2.1 |
| 33 | Where is Reykjavík? | quotes | Iceland | hit → hit | text | title, quote | 29.8 / 2.1 |
| 34 | Show me a map of São Paulo. | auto | Brazil | hit → hit | text | title, table | 29.6 / 2.1 |
| 35 | Find the location of Singapore. | table | Singapore | hit → hit | text | title, table | 28.0 / 2.1 |
| 36 | Where is Springfield? | auto | Springfield | hit → hit | text | text | 2.4 / 2.1 |
| 37 | Coordinates of Cape Town | direct | South Africa | hit → hit | text | text | 26.4 / 2.2 |
| 38 | Locate Berlin. | numbered | Germany | hit → hit | text | title, sections, ordered | 2.4 / 2.1 |
| 39 | What is the time zone for Lisbon? | table | Europe/Lisbon | miss → hit | no match | title, table | 19.3 / 2.2 |
| 40 | Seoul | paragraphs | South Korea | hit → hit | text | text | 28.0 / 2.2 |
| 41 | Where is Kyoto? | brief | Japan | hit → hit | text | title, quote, bullets | 26.4 / 2.1 |
| 42 | Find the location of Dublin. | sources | Ireland | hit → hit | text | title, sections, bullets | 33.3 / 2.2 |
| 43 | Where is Mumbai? | outline | India | hit → hit | text | title, sections | 26.3 / 2.2 |
| 44 | Locate Qzxvnotacity. | auto | no match | hit → hit | no match | no match | 2.4 / 2.2 |
| 45 | What is Kubernetes? | direct | container | hit → hit | text | text | 79.6 / 32.1 |
| 46 | Explain the Domain Name System as a table. | table | domain | hit → hit | title, sections, bullets | title, table | 93.5 / 46.3 |
| 47 | What is a compiler? | brief | program | hit → hit | title, sections, bullets | title, quote, bullets | 62.6 / 47.7 |
| 48 | Explain photosynthesis. | bullets | light | hit → hit | title, sections, bullets | title, sections, bullets | 42.1 / 46.4 |
| 49 | What is a relational database? | outline | database | hit → hit | title, sections, bullets | title, sections | 47.2 / 37.9 |
| 50 | Who was Ada Lovelace? | paragraphs | mathematician | hit → hit | text | text | 47.5 / 46.3 |
| 51 | What is the Linux kernel? | sources | kernel | hit → hit | title, sections, bullets | title, sections, bullets | 59.6 / 49.2 |
| 52 | What is an operating system? | quotes | software | hit → hit | title, sections, bullets | title, quote | 54.3 / 39.7 |
| 53 | Tell me about the Hubble Space Telescope. | detailed | telescope | hit → hit | title, sections, bullets | title, sections, bullets | 54.3 / 48.0 |
| 54 | What is the water cycle? | numbered | water | hit → hit | title, sections, bullets | title, sections, ordered | 54.4 / 43.4 |
| 55 | What is the International Space Station? | auto | space station | hit → hit | title, sections, bullets | title, sections, bullets | 51.1 / 47.8 |
| 56 | Search for Qzxvahnikloprex. | auto | no match | hit → hit | no match | no match | 3.4 / 2.8 |
| 57 | Where is Munich? | table | Germany | hit → hit | text | title, table | 4.2 / 12.1 |
| 58 | Where is Cairo located? | direct | Egypt | hit → hit | text | text | 2.6 / 19.2 |
| 59 | Where is Amsterdam? | bullets | Netherlands | hit → hit | text | title, sections, bullets | 2.8 / 2.7 |
| 60 | What is a solar eclipse? | brief | moon | hit → hit | title, sections, bullets | title, quote, bullets | 67.7 / 40.3 |
| 61 | Who was Marie Curie? | auto | physicist | hit → hit | text | text | 52.4 / 43.1 |
| 62 | What is a web browser? | table | browser | hit → hit | title, sections, bullets | title, table | 48.9 / 46.0 |
| 63 | Nairobi | direct | Kenya | hit → hit | text | text | 2.7 / 2.3 |
| 64 | Lisbon | direct | Europe/Lisbon | hit → hit | text | text | 2.7 / 2.4 |
