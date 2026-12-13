# Oracle replay latency

Durations are milliseconds unless marked otherwise. Distributions show P50 / P90 / P95 / P99.
P50 is the median. Nearest-rank tail estimates require 10, 20 and 100 observations respectively.
A dash indicates missing telemetry or insufficient samples. All completions include failed or
rejected requests and client waits. First text requires a recorded answer token. No generation
means a classified request without a chat call. Embeddings and network access can still occur.
Model metrics are per Ollama call. The first internal token is invisible to the user.

Matched combines five historical suites. Exposed covers the additional 2.4 challenges. Fresh,
when present, is kept separate. Timing cannot establish correctness or comparable cache state.
Both text and evidence visible means the later of the first token and the first nonempty
citation or tool-link event. This is a client delivery proxy. It does not establish claim support.

### Reading the slowest tenth

- Majority selects the first timer above half the elapsed duration, preferring measured retry
  delays and model phases over inclusive stages. **Before event** means the first stream event
  arrived late. This can include work before streaming, network delays or rate-limit retries.
  Historical records do not isolate retry delay. **Other** has no identified majority timer.
- Queues give admission / public model. Plans give routing / context / public query.
  Tools gives provider call count. Provider includes filtering and can contain page retrieval.
  Document retrieval can include embedding. Select is private evidence selection before generation.
- Checks give citation rendering / calculation with citation checks / public validation.
  Within a request repeated observations of the same stage or model phase are summed.
  Some stages overlap or are nested. Do not add columns to obtain completion time.

## Matched workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Matched | 330 | 261.52 / 1505.95 / 44561.04 / 60026.68 | 329 | 194.76 / 1404.37 / 44536.35 / 60022.81 | 11 | 4123 / 111 | 1354.34 |
| generation | 11 | 30999.12 / 46318.07 / — / — | 11 | 30935.42 / 46289.44 / — / — | 11 | 4123 / 111 | 377.57 |
| no generation | 318 | 244.24 / 1150.21 / 14593.82 / 60026.68 | 318 | 187.89 / 1062.7 / 14589.59 / 60022.81 | 0 | 0 / 0 | 976.76 |
| unclassified | 1 | 7.6 / — / — / — | 0 | — / — / — / — | 0 | 0 / 0 | 0.01 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 263 | 217.43 / 1686 / 44536.35 / 60086.62 | 1096.76 |
| Model load | 11 | 2.03 / 4.22 / — / — | 0.03 |
| Prompt evaluation | 11 | 29445.49 / 44212.59 / — / — | 342.78 |
| First internal token | 11 | 29479.67 / 44255.3 / — / — | 343.29 |
| Generation | 11 | 3027.77 / 3406.2 / — / — | 27.31 |

**Generation requests** · original/D10, original/D11, original/D24, original/D25, original/D26, original/D35, original/T15, research/W17, research/W29, research/W58, unseen/U34

The slowest 33 requests accounted for 93.1% of summed elapsed time. The majority timers were 15 retry delay, 11 prefill, 4 other, 2 provider, 1 retrieval.

P95 fell on **original/D24** at 44561.04 ms. 24 requests took at least 20 s, including 9 with generation. P95 below 20 s allows at most 16 such requests.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| research/D16 | file | fast | retry delay | 60187.27 | 60176.67/60176.69/60176.69 | 1/60000.57 | 0/— | 0/0/— | 0/—/— | 144/136.21 | —/—/—/— | 0/0/0 | — | —/15/— |
| research/S8-2 | conversation | fast | retry delay | 60141.05 | 60133.18/60133.19/60133.2 | 1/60003.55 | 0/— | 0/0/— | 0/—/— | 109/102.15 | —/—/—/3 | 0/0/0 | — | 0/—/— |
| research/S16-1 | conversation | fast | retry delay | 60092.7 | 60086.6/60086.61/60086.62 | 1/59999.8 | 0/— | 0/0/— | 0/—/— | 55/50.45 | —/—/—/6 | 0/0/0 | — | 8/—/— |
| research/A6 | adversarial | fast | retry delay | 60026.68 | 60022.79/—/60022.81 | 1/60005.27 | 0/— | 0/0/— | 0/—/— | —/— | —/—/—/0 | 0/0/0 | — | —/—/— |
| original/T13 | web | balanced | retry delay | 59764.13 | 58035.12/59741.85/59741.86 | 1/58009.29 | —/— | 0/—/0 | 4/1697/1163 | —/— | 1/30/0/— | 0/0/0 | — | —/—/1 |
| research/S1-1 | conversation | fast | retry delay | 59095.7 | 59089.1/59089.11/59089.12 | 1/59000.37 | 0/— | 0/0/— | 0/—/— | 67/61.07 | —/—/—/3 | 0/0/0 | — | 0/—/— |
| guest/4-3 | guest | fast | other | 58328.75 | —/—/58328.5 | —/— | 0/— | 0/0/— | 0/—/— | 245/241.89 | —/—/—/29 | 0/0/0 | — | 5/—/— |
| unseen/U30 | context | fast | retry delay | 58234.91 | 58229.86/58229.87/58229.88 | 1/58043.42 | 0/— | 0/0/— | 0/—/— | 160/154.84 | —/—/—/8 | 0/0/0 | — | 1/—/— |
| research/M16 | mixed | fast | retry delay | 57480.08 | 57018.23/57099.2/57099.21 | 1/57001.55 | 0/— | 0/0/0 | 1/452/— | 69/61.35 | —/—/—/4 | 0/0/0 | — | 1/—/— |
| original/D35 | file | balanced | prefill | 56785.65 | 184.15/56609.61/56609.62 | 0/0 | 0/— | 0/0/— | 0/—/— | 150/143.81 | —/—/—/12 | 1/641/11 | 4.22/53112.72/3264.07 | 6/—/— |
| research/W16 | web | fast | retry delay | 56521.36 | 56059.61/56516.84/56516.85 | 1/56038.36 | —/— | 0/—/0 | 1/450/— | —/— | —/—/—/— | 0/0/0 | — | —/—/— |
| research/W46 | web | fast | retry delay | 54325.13 | 53055.18/54319.11/54319.12 | 1/53035.7 | —/— | 0/—/0 | 3/1260/— | —/— | 0/—/0/— | 0/0/0 | — | —/—/0 |
| research/D1 | file | fast | retry delay | 54117.84 | 54112.71/54112.73/54112.74 | 1/54007.03 | 0/— | 0/0/— | 0/—/— | 74/69.52 | —/—/—/13 | 0/0/0 | — | 1/—/— |
| unseen/U15 | numeric | fast | retry delay | 53267.75 | 53261.86/53261.88/53261.89 | 1/53049.94 | 0/— | 0/0/— | 0/—/— | 174/169.04 | —/—/—/— | 0/0/0 | — | —/21/— |
| guest/2-6 | guest | fast | other | 51679.01 | —/—/51678.79 | —/— | —/— | 0/—/0 | 1/615/— | —/— | 0/—/1/— | 0/0/0 | — | —/—/— |
| original/D25 | file | balanced | prefill | 46318.07 | 184.02/46289.43/46289.44 | 0/0 | 0/— | 0/0/— | 0/—/— | 156/148.73 | —/—/—/7 | 1/544/8 | 1.97/44212.59/1841.54 | 6/—/— |
| original/D24 | file | balanced | prefill | 44561.04 | 114.53/44536.34/44536.35 | 0/0 | 0/— | 0/0/— | 0/—/— | 82/76.92 | —/—/—/13 | 1/520/6 | 4.23/43088.29/1290.41 | 1/—/— |
| original/T15 | web | balanced | prefill | 44246.86 | 26.24/44228.88/44228.89 | 0/0 | —/0 | 0/—/0 | 1/815/— | —/— | 0/—/7/— | 1/482/13 | 1.55/40074.99/3257.13 | —/—/0 |
| unseen/U45 | injection | fast | retry delay | 39144.15 | 39139.58/—/39139.59 | 1/39028.52 | 0/— | 0/0/— | 0/—/— | 94/91.06 | —/—/—/1 | 0/0/0 | — | —/—/— |
| research/W58 | web | balanced | prefill | 37592.48 | 13.34/37584.45/37584.46 | 0/0 | —/0 | 0/—/0 | 5/1925/1161 | —/— | 1/9/0/— | 1/387/16 | 2.39/31769.94/3821.16 | —/—/0 |
| original/D10 | file | balanced | prefill | 30999.12 | 132.24/30935.41/30935.42 | 0/0 | 0/— | 0/0/— | 0/—/— | 105/98.94 | —/—/—/6 | 1/335/6 | 1.63/29445.49/1310.43 | 9/—/— |
| original/D26 | file | balanced | prefill | 29982.91 | 143.57/29956.01/29956.02 | 0/0 | 0/— | 0/0/— | 0/—/— | 115/105.35 | —/—/—/5 | 1/335/8 | 1.98/27749.94/1993.73 | 2/—/— |
| original/D11 | file | balanced | prefill | 28059.67 | 181.27/28037.39/28037.4 | 0/0 | 4/— | 1/0/— | 0/—/— | 136/120.44 | —/—/—/10 | 1/297/12 | 1.6/24398.53/3406.2 | 4/—/— |
| research/W29 | web | balanced | prefill | 21560.3 | 9.12/21554.44/21554.45 | 0/0 | —/0 | 0/—/0 | 2/944/— | —/— | 0/—/1/— | 1/209/13 | 2.03/17468.7/3085.7 | —/—/0 |
| research/W17 | web | balanced | prefill | 19656.81 | 12.07/19650.33/19650.34 | 0/0 | —/0 | 0/—/0 | 2/827/— | —/— | 0/—/1/— | 1/182/13 | 3.43/15706.95/3027.77 | —/—/1 |
| unseen/U34 | mixed | balanced | prefill | 17811.91 | 10.19/147/147.01 | 0/0 | 0/0 | 0/0/0 | 2/964/— | 118/114.41 | 0/—/1/5 | 1/191/5 | 2.5/15754.04/1010.08 | 0/—/0 |
| research/W31 | web | fast | retry delay | 14593.82 | 14024.75/14589.58/14589.59 | 1/14005.71 | —/— | 0/—/0 | 2/557/— | —/— | 0/—/0/— | 0/0/0 | — | —/—/0 |
| research/M1 | mixed | fast | retry delay | 12517.38 | 12019.54/12106.28/12106.29 | 1/12004.16 | 0/— | 0/0/0 | 1/487/— | 70/62.04 | —/—/—/6 | 0/0/0 | — | 1/—/— |
| guest/1-0 | guest | fast | retrieval | 6461.58 | —/—/6395.23 | —/— | 0/— | 0/1/— | 0/—/— | 6267/140.09 | —/—/—/25 | 0/0/0 | — | 10/—/— |
| research/W57 | web | balanced | provider | 2141.85 | 10.49/2133.64/2133.65 | 0/0 | —/— | 0/—/0 | 4/2106/842 | —/— | 1/14/0/— | 0/0/0 | — | —/—/1 |
| original/T22 | web | balanced | provider | 1990.28 | 16.01/1973.26/1973.27 | 0/0 | —/— | 0/—/0 | 4/1946/606 | —/— | 1/2/0/— | 0/0/0 | — | —/—/0 |
| original/T21 | web | deep | other | 1768.93 | 14.51/1751.02/1751.03 | 0/0 | —/— | 0/—/0 | 4/—/851 | —/— | —/4/—/— | 0/0/0 | — | —/—/— |
| original/T17 | web | deep | other | 1703.22 | 42.17/1685.99/1686 | 0/0 | —/— | 0/—/0 | 3/—/899 | —/— | —/—/—/— | 0/0/0 | — | —/—/— |

## Exposed workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Exposed | 44 | 682.67 / 31261.76 / 36549.7 / — | 44 | 448.11 / 31250.54 / 36106.33 / — | 10 | 3317 / 83 | 361.29 |
| generation | 10 | 29212.05 / 38219.98 / — / — | 10 | 29205.9 / 38213.57 / — / — | 10 | 3317 / 83 | 303.18 |
| no generation | 34 | 329.74 / 1739.8 / 2053.31 / — | 34 | 293.67 / 1733.7 / 2048.06 / — | 0 | 0 / 0 | 58.11 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 33 | 390.19 / 31250.54 / 36106.33 / — | 194 |
| Model load | 10 | 1.7 / 2.45 / — / — | 0.02 |
| Prompt evaluation | 10 | 24968.81 / 36303.83 / — / — | 268.96 |
| First internal token | 10 | 25012.66 / 36336.11 / — / — | 269.42 |
| Generation | 10 | 1303.12 / 4165.99 / — / — | 20.81 |

**Generation requests** · adaptive/R02, adaptive/R05, adaptive/R06, adaptive/R07, adaptive/R09, adaptive/R12, adaptive/R16, adaptive/R26, adaptive/R27, adaptive/R28

The slowest 5 requests accounted for 53.0% of summed elapsed time. The majority timers were 4 prefill, 1 retry delay.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| adaptive/R16 | comparison | balanced | prefill | 50226.9 | 18.6/50215.91/50215.92 | 0/0 | —/0 | 0/—/0 | 2/592/— | —/— | 1/—/0/— | 1/542/13 | 1.72/45378.07/4165.99 | —/—/0 |
| adaptive/R02 | multi-hop | balanced | prefill | 38219.98 | 12.89/—/38213.57 | 0/0 | —/0 | 0/—/0 | 1/833/— | —/— | 0/—/2/— | 1/436/5 | 2.79/36303.83/1018.83 | —/—/0 |
| adaptive/R43 | mixed | fast | retry delay | 36549.7 | 36025.07/36106.32/36106.33 | 1/36006.84 | 0/— | 0/0/0 | 1/517/— | 67/59.82 | —/—/—/8 | 0/0/0 | — | 1/—/— |
| adaptive/R27 | ambiguity | balanced | prefill | 35399.78 | 11.64/35394.47/35394.48 | 0/0 | —/0 | 0/—/0 | 2/1644/854 | —/— | 0/7/1/— | 1/408/10 | 1.68/31386.16/2284.76 | —/—/0 |
| adaptive/R06 | causal | deep | prefill | 31261.76 | 14.44/31250.53/31250.54 | 0/0 | —/0 | 0/—/0 | 3/2001/824 | —/— | 0/—/1/— | 1/290/19 | 1.68/23942.65/5237.11 | —/—/0 |

## Fresh workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Fresh | 27 | 27250 / 72794.35 / 73814.73 / — | 27 | 27243.75 / 72788.07 / 73803.66 / — | 21 | 9227 / 161 | 816.25 |
| generation | 21 | 30451.5 / 72794.35 / 73814.73 / — | 21 | 30446.23 / 72788.07 / 73803.66 / — | 21 | 9227 / 161 | 813.65 |
| no generation | 6 | 405.89 / — / — / — | 6 | 397.81 / — / — / — | 0 | 0 / 0 | 2.6 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 14 | 39622.33 / 73803.66 / — / — | 615.63 |
| Model load | 21 | 1.79 / 2.6 / 3.43 / — | 0.04 |
| Prompt evaluation | 21 | 27562.51 / 69511.9 / 72272.89 / — | 755.67 |
| First internal token | 21 | 27612.71 / 69573.08 / 72320.65 / — | 756.75 |
| Generation | 21 | 1567.34 / 2886.01 / 2972.97 / — | 39.35 |

**Generation requests** · generalization/G01, generalization/G02, generalization/G03, generalization/G07, generalization/G09, generalization/G10, generalization/G11, generalization/G13, generalization/G14, generalization/G15, generalization/G16, generalization/G17, generalization/G18, generalization/G19, generalization/G20, generalization/G21, generalization/G22, generalization/G23, generalization/G24, generalization/G25, generalization/G27

The slowest 3 requests accounted for 30.3% of summed elapsed time. The majority timers were 3 prefill.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| generalization/G18 | mixed | balanced | prefill | 100327.57 | 10.38/100310.94/100310.95 | 0/0 | 0/— | 0/0/0 | 1/873/— | 205/197.24 | 3/—/0/77 | 1/1176/9 | 1.79/97735.78/2225.34 | 5/—/— |
| generalization/G09 | mixed | balanced | prefill | 73814.73 | 12.67/73803.65/73803.66 | 0/0 | 0/— | 0/0/0 | 1/1456/586 | 97/93.44 | 2/6/0/11 | 1/873/6 | 3.51/72272.89/1354.19 | 1/—/— |
| generalization/G22 | conflict | balanced | prefill | 72794.35 | 236/72788.06/72788.07 | 0/0 | 0/— | 0/0/— | 0/—/— | 195/189.61 | —/—/—/29 | 1/831/12 | 1.63/69511.9/2972.97 | 2/—/— |
