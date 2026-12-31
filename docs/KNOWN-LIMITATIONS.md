# Known limitations

Accepted at the development freeze on 31 December 2026, and reviewed again for the final hotfix the same day.

## Availability and recovery

- One server runs everything. If it fails, the site is down until it is rebuilt.
- Up to a day of changes can be lost, because backups are daily.
- Backups are in the same Oracle account as the server. Losing the account could lose both.
- Rebuilding on a different server is documented but has never been done.
- The upload link expires on 31 December 2027.
- Problems are written to the server journal. Nobody is notified.
- An upload sent while MongoDB is down gets a generic error (500) and must be sent again.

## Processing

- Jobs are delivered at least once, so work can be repeated. There is no exactly-once guarantee.
- A document can take about a minute to resume after a worker crash.
- After **Reindex**, a file can stay on "Working…" with its Ask button disabled, although the work has finished. Reloading the page corrects it. The new index is already in use. This is older than the final hotfix.
- If the cache evicts a rate-limit counter, that user's limit starts again early.

## Inference

- One model request runs at a time. More users means longer waits.
- An uncached question that needs the model takes roughly 15 to 35 seconds on this CPU, and longer behind other requests.
- Stopping an answer does not free the model at once. In testing, the next question waited about 15 seconds longer.
- Indexing with the real model is slow: 144 seconds for one 52 KB text file. Model answers during indexing took about a minute.

## Answer quality

Two of 24 `holdout-v2` questions and four of 20 `holdout-v1` questions are known to fail. They were left alone so the question sets stay honest.

| Case | Problem |
| --- | --- |
| `V18-spanish` | Declines a Spanish question about a monthly value |
| `V20-missing-row` | Answers with unrelated table text when the asked row does not exist |
| `H05-table-may` | Declines although the table has the value |
| `H07-diff-up`, `H08-diff-down` | Gives a partial answer to a difference question |
| `H18-ambig-team` | Picks one team instead of asking which file |

Short follow-ups are completed from the previous question only when exactly one thing changes: a month, a file name, or the item being counted. "What about March?" works after a question about April. Longer or vaguer follow-ups still depend on search and the model, and can pick the wrong file. Tag the file or repeat its name to be certain.

All question sets are small, synthetic and written for this project. They do not estimate accuracy on real documents. Scanned pages and complex tables can lose content during extraction. Injection checks cover known patterns, not every attack.

## Scale and maintenance

- A private space holds at most 12,000 passages, scanned exactly.
- Writes to one space are serialized inside one app process. A second app copy needs shared coordination first.
- Several past releases were built from uncommitted source. Their manifests are recorded, but not every old image can be rebuilt exactly. The final release was built from a clean commit.
- Question sets `rc18-dev-v1`, `holdout-v1` and `holdout-v2` are not in Git. They exist only on the owner's Mac, so nobody else can repeat those three scores from the repository.
- Old build cache and unused volumes on the server belong mostly to other websites and were not cleaned.
