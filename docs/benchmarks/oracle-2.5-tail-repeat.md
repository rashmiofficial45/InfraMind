# Oracle replay latency

Durations are milliseconds unless marked otherwise. Distributions show P50 / P90 / P95 / P99.
P50 is the median. Nearest-rank tail estimates require 10, 20 and 100 observations respectively.
A dash indicates missing telemetry or insufficient samples. All completions include failed or
rejected requests and client waits. First text requires a recorded answer token. No generation
means a classified request without a chat call. Embeddings and network access can still occur.
Model metrics are per Ollama call. The first internal token is invisible to the user.

Matched combines five historical suites. Exposed covers the additional 2.4 challenges.
Fresh labels the G cohort in the two pre-review candidates. Later G reruns are exposed.
Transfer is the separate H cohort. Timing cannot establish correctness or comparable cache state.
Both text and evidence visible means the later of the first token and the first nonempty
citation or tool-link event. This is a client delivery proxy. It does not establish claim support.

### Reading the slowest tenth

- Majority selects the first timer above half the elapsed duration, preferring measured retry
  delays and model phases over inclusive stages. **Before event** means the first stream event
  arrived late. This can include work before streaming, network delays or rate-limit retries.
  Historical records do not isolate retry delay. **Other** has no identified majority timer.
- Queues give admission / public model / document dependency. Plans give routing / context / public query.
  Tools gives provider call count. Provider includes filtering and can contain page retrieval.
  Document retrieval can include embedding. Select is private evidence selection before generation.
- Checks give citation rendering / calculation with citation checks / public validation.
  Within a request repeated observations of the same stage or model phase are summed.
  Some stages overlap or are nested. Do not add columns to obtain completion time.

## Matched workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Matched | 330 | 268.14 / 1304.35 / 38338.32 / 59156.72 | 329 | 203.48 / 1217.41 / 38330.88 / 59149.5 | 9 | 3076 / 95 | 1280.76 |
| generation | 9 | 29417.53 / — / — / — | 9 | 29385.22 / — / — / — | 9 | 3076 / 95 | 288.72 |
| no generation | 320 | 257.14 / 983.01 / 10522.74 / 59156.72 | 320 | 190.59 / 962.09 / 10110.64 / 59149.5 | 0 | 0 / 0 | 992.03 |
| unclassified | 1 | 8.92 / — / — / — | 0 | — / — / — / — | 0 | 0 / 0 | 0.01 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 263 | 222.57 / 1223.25 / 35436.93 / 59149.5 | 1020.38 |
| Model load | 9 | 2.68 / — / — / — | 0.03 |
| Prompt evaluation | 9 | 27643.83 / — / — / — | 257.31 |
| First internal token | 9 | 27709.53 / — / — / — | 257.76 |
| Generation | 9 | 2635.57 / — / — / — | 23.69 |

**Generation requests** · original/D10, original/D11, original/D24, original/D25, original/D26, original/D35, research/W17, research/W29, research/W58

The slowest 33 requests accounted for 92.8% of summed elapsed time. The majority timers were 15 retry delay, 9 prefill, 4 other, 4 provider, 1 retrieval.

P95 fell on **research/W58** at 38338.32 ms. 24 requests took at least 20 s, including 9 with generation. P95 below 20 s allows at most 16 such requests.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| research/S16-1 | conversation | fast | retry delay | 60085.83 | 60077.79/60077.8/60077.81 | 1/60000.39 | 0/—/— | 0/0/— | 0/—/— | 56/51.64 | —/—/—/4 | 0/0/0 | — | 1/—/— |
| research/A6 | adversarial | fast | retry delay | 60022.54 | 60018.64/—/60018.65 | 1/60003.54 | 0/—/— | 0/0/— | 0/—/— | —/— | —/—/—/0 | 0/0/0 | — | —/—/— |
| research/D16 | file | fast | retry delay | 59225.05 | 59216.3/59216.32/59216.32 | 1/58999.15 | 0/—/— | 0/0/— | 0/—/— | 170/162.66 | —/—/—/— | 0/0/0 | — | —/26/— |
| research/S8-2 | conversation | fast | retry delay | 59156.72 | 59149.47/59149.49/59149.5 | 1/59001.94 | 0/—/— | 0/0/— | 0/—/— | 121/109.35 | —/—/—/7 | 0/0/0 | — | 1/—/— |
| unseen/U30 | context | fast | retry delay | 58871.61 | 58863.46/58863.48/58863.49 | 1/58055.26 | 0/—/— | 0/0/— | 0/—/— | 778/772.09 | —/—/—/11 | 0/0/0 | — | 1/—/— |
| original/T13 | web | balanced | retry delay | 58645.53 | 57082.06/58588.09/58588.1 | 1/57045.75 | —/—/— | 0/—/3 | 4/1500/960 | —/— | 1/31/0/— | 0/0/0 | — | —/—/1 |
| research/S1-1 | conversation | fast | retry delay | 58632.28 | 58624.16/58624.18/58624.18 | 1/58000.59 | 0/—/— | 0/0/— | 0/—/— | 588/577.99 | —/—/—/2 | 0/0/0 | — | 1/—/— |
| guest/4-3 | guest | fast | other | 58422.11 | —/—/58421.89 | —/— | 0/—/— | 0/0/— | 0/—/— | 320/316.31 | —/—/—/35 | 0/0/0 | — | 1/—/— |
| original/D35 | file | balanced | prefill | 57902.4 | 840.76/57699.1/57699.11 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 809/804.44 | —/—/—/12 | 1/641/11 | 6.27/54171.25/2635.57 | 8/—/— |
| research/M16 | mixed | fast | retry delay | 57539.53 | 57018.79/57101.43/57101.44 | 1/57001.44 | 0/—/— | 0/0/0 | 1/510/— | 67/59.75 | —/—/—/3 | 0/0/0 | — | 0/—/— |
| research/W16 | web | fast | retry delay | 56507.72 | 56058.97/56502.59/56502.61 | 1/56038.32 | —/—/— | 0/—/0 | 1/436/— | —/— | —/—/—/— | 0/0/0 | — | —/—/— |
| unseen/U45 | injection | fast | retry delay | 56194.12 | 56190.52/—/56190.54 | 1/56051.89 | 0/—/— | 0/0/— | 0/—/— | 114/110.72 | —/—/—/2 | 0/0/0 | — | —/—/— |
| unseen/U15 | numeric | fast | retry delay | 54375.14 | 54360.49/54360.52/54360.53 | 1/54014.95 | 0/—/— | 0/0/— | 0/—/— | 197/188.61 | —/—/—/— | 0/0/0 | — | —/39/— |
| research/W46 | web | fast | retry delay | 54373.11 | 53047.32/54368.95/54368.96 | 1/53029.8 | —/—/— | 0/—/0 | 3/1317/— | —/— | 0/—/0/— | 0/0/0 | — | —/—/0 |
| research/D1 | file | fast | retry delay | 53164.24 | 53156.44/53156.45/53156.46 | 1/53006.2 | 0/—/— | 0/0/— | 0/—/— | 106/94.91 | —/—/—/18 | 0/0/0 | — | 2/—/— |
| guest/2-6 | guest | fast | other | 52680.56 | —/—/52680.34 | —/— | —/—/— | 0/—/0 | 1/621/— | —/— | 0/—/0/— | 0/0/0 | — | —/—/— |
| research/W58 | web | balanced | prefill | 38338.32 | 10.84/38330.87/38330.88 | 0/0 | —/0/— | 0/—/0 | 5/1952/1415 | —/— | 1/11/0/— | 1/387/16 | 2.32/32365.15/3942.79 | —/—/0 |
| original/D25 | file | balanced | prefill | 35464.21 | 168.36/35436.92/35436.93 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 131/124.89 | —/—/—/8 | 1/400/10 | 3.74/32858.89/2360.39 | 3/—/— |
| original/D26 | file | balanced | prefill | 30377.38 | 768.4/30349.94/30349.95 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 738/730.8 | —/—/—/5 | 1/335/8 | 8.48/27643.83/1866.05 | 1/—/— |
| original/D10 | file | balanced | prefill | 29417.53 | 179.78/29385.21/29385.22 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 111/104.03 | —/—/—/7 | 1/335/6 | 2.36/27866.97/1293.02 | 6/—/— |
| original/D11 | file | balanced | prefill | 28845 | 230.84/28825.45/28825.46 | 0/0 | 26/—/— | 1/0/— | 0/—/— | 160/147.11 | —/—/—/15 | 1/297/12 | 1.64/25595/2945.16 | 7/—/— |
| original/D24 | file | balanced | prefill | 25553.75 | 104.43/25528.03/25528.04 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 83/76.64 | —/—/—/4 | 1/290/6 | 2.68/24071.99/1297.76 | 1/—/— |
| research/W29 | web | balanced | prefill | 22152.42 | 36.81/22146.4/22146.41 | 0/0 | —/0/— | 0/—/0 | 2/917/— | —/— | 0/—/1/— | 1/209/13 | 1.51/17033.5/4101.71 | —/—/0 |
| research/W17 | web | balanced | prefill | 20668.37 | 11.14/20662.98/20662.99 | 0/0 | —/0/— | 0/—/0 | 2/1640/— | —/— | 0/—/2/— | 1/182/13 | 2.91/15698.7/3250.36 | —/—/0 |
| research/W31 | web | fast | retry delay | 13675.43 | 13026.94/13669.85/13669.86 | 1/13006.85 | —/—/— | 0/—/0 | 2/638/— | —/— | 0/—/0/— | 0/0/0 | — | —/—/1 |
| research/M1 | mixed | fast | retry delay | 10522.74 | 10024.73/10110.63/10110.64 | 1/10007.4 | 0/—/— | 0/0/0 | 1/487/— | 68/60.35 | —/—/—/11 | 0/0/0 | — | 2/—/— |
| guest/1-0 | guest | fast | retrieval | 6272.25 | —/—/6271.04 | —/— | 0/—/— | 0/0/— | 0/—/— | 6165/127.85 | —/—/—/16 | 0/0/0 | — | 6/—/— |
| research/W57 | web | balanced | provider | 2059.04 | 16.41/2052.59/2052.6 | 0/0 | —/—/— | 0/—/0 | 4/2024/842 | —/— | 1/14/0/— | 0/0/0 | — | —/—/1 |
| original/T22 | web | balanced | provider | 2057.69 | 15/2039.03/2039.04 | 0/0 | —/—/— | 0/—/0 | 4/2012/587 | —/— | 1/2/0/— | 0/0/0 | — | —/—/0 |
| research/M28 | mixed | deep | other | 2034.65 | 9.09/74.5/74.51 | 0/0 | 0/—/— | 0/0/0 | 4/—/705 | 52/47.39 | —/—/—/3 | 0/0/0 | — | 0/—/— |
| original/T21 | web | deep | other | 1795.27 | 16.67/1771.63/1771.64 | 0/0 | —/—/— | 0/—/0 | 4/—/845 | —/— | —/4/—/— | 0/0/0 | — | —/—/— |
| original/T14 | web | fast | provider | 1559.27 | 21.28/1544.72/1544.73 | 0/0 | —/—/— | 0/—/0 | 3/1518/828 | —/— | 0/4/0/— | 0/0/0 | — | —/—/1 |
| guest/4-7 | guest | fast | provider | 1502.05 | —/—/120.66 | —/— | 0/—/— | 0/0/0 | 1/1498/— | 100/97.72 | 0/—/0/15 | 0/0/0 | — | 0/—/— |

## Exposed workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Exposed | 44 | 823.59 / 31688.69 / 36270.63 / — | 44 | 496.2 / 31680.05 / 36264.73 / — | 10 | 3248 / 83 | 355.45 |
| generation | 10 | 27574.94 / 38062.63 / — / — | 10 | 27569.07 / 38056.53 / — / — | 10 | 3248 / 83 | 297.49 |
| no generation | 34 | 364.87 / 1972.26 / 2074.32 / — | 34 | 326.58 / 1966.65 / 2069.35 / — | 0 | 0 / 0 | 57.96 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 33 | 484.08 / 31680.05 / 36264.73 / — | 194.37 |
| Model load | 10 | 1.66 / 2.02 / — / — | 0.02 |
| Prompt evaluation | 10 | 23940.78 / 36185.5 / — / — | 261.32 |
| First internal token | 10 | 23989.63 / 36235.45 / — / — | 261.82 |
| Generation | 10 | 1415.93 / 3781.47 / — / — | 22.23 |

**Generation requests** · adaptive/R02, adaptive/R05, adaptive/R06, adaptive/R07, adaptive/R09, adaptive/R12, adaptive/R16, adaptive/R26, adaptive/R27, adaptive/R28

The slowest 5 requests accounted for 53.6% of summed elapsed time. The majority timers were 4 prefill, 1 retry delay.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| adaptive/R16 | comparison | balanced | prefill | 49005.31 | 12.15/48993.43/48993.44 | 0/0 | —/0/— | 0/—/0 | 2/558/— | —/— | 1/—/0/— | 1/542/13 | 1.58/44575.46/3781.47 | —/—/0 |
| adaptive/R02 | multi-hop | balanced | prefill | 38062.63 | 15.26/—/38056.53 | 0/0 | —/0/— | 0/—/0 | 1/728/— | —/— | 0/—/2/— | 1/436/5 | 2.74/36185.5/1064.82 | —/—/0 |
| adaptive/R27 | ambiguity | balanced | prefill | 36270.63 | 23.2/36264.72/36264.73 | 0/0 | —/0/— | 0/—/0 | 2/1686/885 | —/— | 0/7/2/— | 1/408/10 | 1.82/31405.97/3063.3 | —/—/1 |
| adaptive/R43 | mixed | fast | retry delay | 35466 | 35023.27/35104.51/35104.52 | 1/35007.36 | 0/—/— | 0/0/0 | 1/434/— | 68/64.18 | —/—/—/7 | 0/0/0 | — | 1/—/— |
| adaptive/R06 | causal | deep | prefill | 31688.69 | 15.3/31680.04/31680.05 | 0/0 | —/0/— | 0/—/0 | 3/2030/881 | —/— | 0/—/1/— | 1/290/19 | 1.71/24219.03/5356.29 | —/—/0 |

## Fresh workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Fresh | 27 | 27197.31 / 72583.09 / 73724.85 / — | 27 | 27188.3 / 72570.49 / 73707.37 / — | 21 | 9214 / 161 | 817.44 |
| generation | 21 | 30614.72 / 72583.09 / 73724.85 / — | 21 | 30608.12 / 72570.49 / 73707.37 / — | 21 | 9214 / 161 | 813.78 |
| no generation | 6 | 614.92 / — / — / — | 6 | 604.72 / — / — / — | 0 | 0 / 0 | 3.66 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 14 | 39764.35 / 73707.37 / — / — | 620.41 |
| Model load | 21 | 1.59 / 2.38 / 7.74 / — | 0.05 |
| Prompt evaluation | 21 | 27328.19 / 68740.4 / 72032.7 / — | 753.87 |
| First internal token | 21 | 27372.27 / 68805.56 / 72082.29 / — | 754.97 |
| Generation | 21 | 1575.05 / 3156.61 / 3542.74 / — | 41.33 |

**Generation requests** · generalization/G01, generalization/G02, generalization/G03, generalization/G07, generalization/G09, generalization/G10, generalization/G11, generalization/G13, generalization/G14, generalization/G15, generalization/G16, generalization/G17, generalization/G18, generalization/G19, generalization/G20, generalization/G21, generalization/G22, generalization/G23, generalization/G24, generalization/G25, generalization/G27

The slowest 3 requests accounted for 30.2% of summed elapsed time. The majority timers were 3 prefill.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| generalization/G18 | mixed | balanced | prefill | 100859.44 | 10.39/100841.45/100841.46 | 0/0 | 0/—/— | 0/0/0 | 1/1065/— | 131/124.82 | 0/—/0/37 | 1/1176/9 | 2/97815.64/2791.48 | 1/—/— |
| generalization/G09 | mixed | balanced | prefill | 73724.85 | 90.45/73707.36/73707.37 | 0/0 | 0/—/— | 0/0/0 | 1/1449/597 | 108/89.34 | 1/6/0/87 | 1/873/6 | 1.74/72032.7/1328.25 | 2/—/— |
| generalization/G22 | conflict | balanced | prefill | 72583.09 | 217.74/72570.48/72570.49 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 193/188.26 | —/—/—/14 | 1/831/12 | 8.95/68740.4/3542.74 | 3/—/— |
