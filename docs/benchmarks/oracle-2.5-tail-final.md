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
| Matched | 330 | 252.43 / 1371.2 / 38537.01 / 60024.29 | 329 | 193.32 / 1357.98 / 38531.32 / 60020.43 | 9 | 3076 / 95 | 1278.02 |
| generation | 9 | 29529.54 / — / — / — | 9 | 29500.05 / — / — / — | 9 | 3076 / 95 | 285.7 |
| no generation | 320 | 246.55 / 977.96 / 10538.76 / 60024.29 | 320 | 183.69 / 957.25 / 10250.09 / 60020.43 | 0 | 0 / 0 | 992.31 |
| unclassified | 1 | 7.91 / — / — / — | 0 | — / — / — / — | 0 | 0 / 0 | 0.01 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 263 | 210.51 / 1407.8 / 35338.6 / 60139.7 | 1019.17 |
| Model load | 9 | 1.95 / — / — / — | 0.02 |
| Prompt evaluation | 9 | 27533.13 / — / — / — | 255.63 |
| First internal token | 9 | 27589.31 / — / — / — | 256.05 |
| Generation | 9 | 2723.28 / — / — / — | 24.62 |

**Generation requests** · original/D10, original/D11, original/D24, original/D25, original/D26, original/D35, research/W17, research/W29, research/W58

The slowest 33 requests accounted for 92.9% of summed elapsed time. The majority timers were 15 retry delay, 9 prefill, 4 other, 4 provider, 1 retrieval.

P95 fell on **research/W58** at 38537.01 ms. 23 requests took at least 20 s, including 8 with generation. P95 below 20 s allows at most 16 such requests.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| research/S8-2 | conversation | fast | retry delay | 60729.49 | 60723.22/60723.24/60723.25 | 1/60004.1 | 0/—/— | 0/0/— | 0/—/— | 692/687.6 | —/—/—/3 | 0/0/0 | — | 0/—/— |
| research/D16 | file | fast | retry delay | 60215.95 | 60208.72/60208.74/60208.74 | 1/60000.14 | 0/—/— | 0/0/— | 0/—/— | 169/160.45 | —/—/—/— | 0/0/0 | — | —/14/— |
| original/T13 | web | balanced | retry delay | 60152.65 | 58074.62/60139.69/60139.7 | 1/58048.47 | —/—/— | 0/—/0 | 4/2053/1448 | —/— | 1/31/0/— | 0/0/0 | — | —/—/1 |
| research/A6 | adversarial | fast | retry delay | 60024.29 | 60020.38/—/60020.43 | 1/60001.45 | 0/—/— | 0/0/— | 0/—/— | —/— | —/—/—/0 | 0/0/0 | — | —/—/— |
| research/S1-1 | conversation | fast | retry delay | 59092.06 | 59086.36/59086.37/59086.38 | 1/59000.7 | 0/—/— | 0/0/— | 0/—/— | 65/60.55 | —/—/—/4 | 0/0/0 | — | 0/—/— |
| research/S16-1 | conversation | fast | retry delay | 59086.3 | 59079.14/59079.15/59079.16 | 1/59000.92 | 0/—/— | 0/0/— | 0/—/— | 54/49.24 | —/—/—/6 | 0/0/0 | — | 1/—/— |
| unseen/U30 | context | fast | retry delay | 58225.51 | 58218.32/58218.34/58218.34 | 1/58050.26 | 0/—/— | 0/0/— | 0/—/— | 142/137.83 | —/—/—/9 | 0/0/0 | — | 1/—/— |
| research/M16 | mixed | fast | retry delay | 57725.3 | 57017.41/57101.49/57101.5 | 1/57000.31 | 0/—/— | 0/0/0 | 1/696/— | 62/57.32 | —/—/—/10 | 0/0/0 | — | 3/—/— |
| guest/4-3 | guest | fast | other | 57317.79 | —/—/57317.57 | —/— | 0/—/— | 0/0/— | 0/—/— | 247/244.01 | —/—/—/16 | 0/0/0 | — | 1/—/— |
| unseen/U45 | injection | fast | retry delay | 57218.7 | 57211.87/—/57211.88 | 1/57050.31 | 0/—/— | 0/0/— | 0/—/— | 128/118.96 | —/—/—/7 | 0/0/0 | — | —/—/— |
| original/D35 | file | balanced | prefill | 56369.52 | 181.8/56215.29/56215.3 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 148/143.58 | —/—/—/12 | 1/641/11 | 1.95/53246.98/2723.28 | 10/—/— |
| research/W16 | web | fast | retry delay | 54560.11 | 54047.03/54554.95/54554.96 | 1/54028.78 | —/—/— | 0/—/0 | 1/495/— | —/— | —/—/—/— | 0/0/0 | — | —/—/— |
| unseen/U15 | numeric | fast | retry delay | 54258.55 | 54252.32/54252.36/54252.37 | 1/54038.02 | 0/—/— | 0/0/— | 0/—/— | 177/172.89 | —/—/—/— | 0/0/0 | — | —/19/— |
| research/W46 | web | fast | retry delay | 53430.81 | 52065.24/53424.37/53424.38 | 1/52046.17 | —/—/— | 0/—/0 | 3/1353/— | —/— | 0/—/0/— | 0/0/0 | — | —/—/0 |
| research/D1 | file | fast | retry delay | 53123.63 | 53118.53/53118.55/53118.55 | 1/53002.88 | 0/—/— | 0/0/— | 0/—/— | 76/71.84 | —/—/—/18 | 0/0/0 | — | 1/—/— |
| guest/2-6 | guest | fast | other | 52695.42 | —/—/52695.21 | —/— | —/—/— | 0/—/0 | 1/636/— | —/— | 0/—/0/— | 0/0/0 | — | —/—/— |
| research/W58 | web | balanced | prefill | 38537.01 | 12.27/38531.31/38531.32 | 0/0 | —/0/— | 0/—/0 | 5/1888/1426 | —/— | 1/11/0/— | 1/387/16 | 1.57/32329.6/4236.06 | —/—/0 |
| original/D25 | file | balanced | prefill | 35365.64 | 182.94/35338.59/35338.6 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 156/150.05 | —/—/—/6 | 1/400/10 | 2.06/32729.31/2351.85 | 3/—/— |
| original/D26 | file | balanced | prefill | 30216.44 | 191.46/30188.44/30188.46 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 164/158.48 | —/—/—/4 | 1/335/8 | 3.62/27533.13/2403.1 | 1/—/— |
| original/D10 | file | balanced | prefill | 29529.54 | 129.03/29500.04/29500.05 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 102/95.69 | —/—/—/6 | 1/335/6 | 3.65/28015.76/1293.86 | 7/—/— |
| original/D11 | file | balanced | prefill | 29112.33 | 191.67/29090.39/29090.4 | 0/0 | 4/—/— | 1/0/— | 0/—/— | 141/122.75 | —/—/—/11 | 1/297/12 | 2.13/25409.7/3432.66 | 9/—/— |
| original/D24 | file | balanced | prefill | 26311.28 | 106.94/26286.88/26286.89 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 86/79.3 | —/—/—/5 | 1/290/6 | 1.81/24158.07/1968.69 | 1/—/— |
| research/W29 | web | balanced | prefill | 21011.62 | 11.58/21002.53/21002.54 | 0/0 | —/0/— | 0/—/0 | 2/808/— | —/— | 0/—/1/— | 1/209/13 | 1.42/17064.53/3059.59 | —/—/1 |
| research/W17 | web | balanced | prefill | 19247.57 | 12.83/19241.37/19241.38 | 0/0 | —/0/— | 0/—/0 | 2/874/— | —/— | 0/—/2/— | 1/182/13 | 1.46/15139.42/3153.34 | —/—/0 |
| research/W31 | web | fast | retry delay | 16137.99 | 15035.75/16130.14/16130.15 | 1/15012.69 | —/—/— | 0/—/0 | 2/1083/— | —/— | 0/—/0/— | 0/0/0 | — | —/—/1 |
| research/M1 | mixed | fast | retry delay | 10538.76 | 10036.9/10250.08/10250.09 | 1/10004.79 | 0/—/— | 0/0/0 | 1/492/— | 198/188.53 | —/—/—/8 | 0/0/0 | — | 1/—/— |
| guest/1-0 | guest | fast | retrieval | 6074.94 | —/—/6073.69 | —/— | 0/—/— | 0/0/— | 0/—/— | 5960/110.07 | —/—/—/15 | 0/0/0 | — | 4/—/— |
| research/W10 | web | fast | provider | 2291.2 | 9.13/2286.6/2286.61 | 0/0 | —/—/— | 0/—/0 | 1/2270/— | —/— | —/—/—/— | 0/0/0 | — | —/—/— |
| research/W57 | web | balanced | provider | 2093.92 | 15.9/2088.36/2088.37 | 0/0 | —/—/— | 0/—/0 | 4/2060/846 | —/— | 1/13/0/— | 0/0/0 | — | —/—/0 |
| original/T22 | web | balanced | provider | 2057.25 | 44.92/2037.13/2037.14 | 0/0 | —/—/— | 0/—/0 | 4/1980/593 | —/— | 1/2/0/— | 0/0/0 | — | —/—/0 |
| research/M28 | mixed | deep | other | 1830.34 | 9.27/73.81/73.82 | 0/0 | 0/—/— | 0/0/0 | 4/—/605 | 56/49.62 | —/—/—/3 | 0/0/0 | — | 0/—/— |
| original/T21 | web | deep | other | 1750.12 | 15.3/1727.48/1727.49 | 0/0 | —/—/— | 0/—/0 | 4/—/834 | —/— | —/4/—/— | 0/0/0 | — | —/—/— |
| original/T14 | web | fast | provider | 1422.66 | 21.58/1407.79/1407.8 | 0/0 | —/—/— | 0/—/0 | 3/1380/849 | —/— | 0/4/0/— | 0/0/0 | — | —/—/1 |

## Exposed workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Exposed | 44 | 721.2 / 31562.47 / 35520.18 / — | 44 | 584.81 / 31559.7 / 35173.71 / — | 10 | 3295 / 83 | 357.32 |
| generation | 10 | 29054.39 / 38069.85 / — / — | 10 | 29048.01 / 38064.93 / — / — | 10 | 3295 / 83 | 299.43 |
| no generation | 34 | 508.29 / 1952.51 / 2287.99 / — | 34 | 365.01 / 1947.24 / 2283.17 / — | 0 | 0 / 0 | 57.89 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 33 | 569.91 / 31559.7 / 35173.71 / — | 190.94 |
| Model load | 10 | 1.63 / 3.05 / — / — | 0.02 |
| Prompt evaluation | 10 | 25018.11 / 36282.53 / — / — | 266.09 |
| First internal token | 10 | 25062.9 / 36329.96 / — / — | 266.59 |
| Generation | 10 | 1475.5 / 3255.1 / — / — | 21.13 |

**Generation requests** · adaptive/R02, adaptive/R05, adaptive/R06, adaptive/R07, adaptive/R09, adaptive/R12, adaptive/R16, adaptive/R26, adaptive/R27, adaptive/R28

The slowest 5 requests accounted for 52.4% of summed elapsed time. The majority timers were 4 prefill, 1 retry delay.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| adaptive/R16 | comparison | balanced | prefill | 48408.79 | 28.48/48403.53/48403.54 | 0/0 | —/0/— | 1/—/0 | 2/560/— | —/— | 1/—/0/— | 1/542/13 | 1.66/44497.92/3255.1 | —/—/0 |
| adaptive/R02 | multi-hop | balanced | prefill | 38069.85 | 10.77/—/38064.93 | 0/0 | —/0/— | 0/—/0 | 1/674/— | —/— | 1/—/3/— | 1/436/5 | 1.47/36282.53/1035.15 | —/—/1 |
| adaptive/R43 | mixed | fast | retry delay | 35520.18 | 35032.87/35173.7/35173.71 | 1/35011.88 | 0/—/— | 0/0/0 | 1/479/— | 130/124.14 | —/—/—/7 | 0/0/0 | — | 1/—/— |
| adaptive/R27 | ambiguity | deep | prefill | 33551.85 | 13.67/33546.43/33546.44 | 0/0 | —/0/— | 0/—/0 | 2/1271/— | —/— | 0/—/1/— | 1/386/10 | 1.57/29287.96/2914.76 | —/—/0 |
| adaptive/R06 | causal | deep | prefill | 31562.47 | 19.16/31559.69/31559.7 | 0/0 | —/0/— | 0/—/1 | 3/1905/835 | —/— | 1/—/1/— | 1/290/19 | 3.05/24276.07/5298.29 | —/—/0 |

## G (exposed) workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| G (exposed) | 27 | 22606.53 / 45933.07 / 106135.01 / — | 27 | 22599.36 / 45920.01 / 74530.09 / — | 18 | 7260 / 126 | 651.36 |
| generation | 16 | 29061.98 / 106135.01 / — / — | 16 | 29054.19 / 74530.09 / — / — | 18 | 7260 / 126 | 645.48 |
| no generation | 11 | 412.12 / 1275.96 / — / — | 11 | 407.94 / 1270.94 / — / — | 0 | 0 / 0 | 5.88 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 17 | 22923.78 / 74530.09 / — / — | 416.4 |
| Model load | 18 | 1.73 / 3.23 / — / — | 0.04 |
| Prompt evaluation | 18 | 25866.75 / 72905.03 / — / — | 598.11 |
| First internal token | 18 | 25918.66 / 72956.88 / — / — | 599.09 |
| Generation | 18 | 1484.68 / 2416.96 / — / — | 29.77 |

**Generation requests** · generalization/G01, generalization/G02, generalization/G07, generalization/G09, generalization/G10, generalization/G11, generalization/G14, generalization/G16, generalization/G17, generalization/G18, generalization/G19, generalization/G20, generalization/G21, generalization/G23, generalization/G25, generalization/G27

The slowest 3 requests accounted for 42.4% of summed elapsed time. The majority timers were 3 prefill.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| generalization/G18 | mixed | balanced | prefill | 124390.66 | 13.24/100616.16/100616.17 | 0/0 | 0/0/99697 | 0/0/0 | 1/894/— | 143/136.3 | 0/—/4/45 | 2/1442/14 | 3.61/120786.49/3193.08 | 1/—/0 |
| generalization/G09 | mixed | balanced | prefill | 106135.01 | 11.56/74530.07/74530.09 | 0/0 | 0/0/69531 | 0/0/0 | 2/4978/595 | 154/148.62 | 0/4/1/12 | 2/1239/11 | 5.02/103393.65/2436.4 | 1/—/0 |
| generalization/G27 | mixed | balanced | prefill | 45933.07 | 11.18/45919.99/45920.01 | 0/0 | 0/—/— | 0/0/0 | 2/—/580 | 89/83.56 | —/—/—/9 | 1/510/15 | 1.59/41950.31/3803.74 | 3/—/— |

## Transfer workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Transfer | 12 | 32823.67 / 60785.74 / — / — | 12 | 30461.53 / 47057.38 / — / — | 10 | 4883 / 86 | 430.93 |
| generation | 9 | 35543.61 / — / — / — | 9 | 34644.26 / — / — / — | 10 | 4883 / 86 | 429.42 |
| no generation | 3 | 381.92 / — / — / — | 3 | 380.41 / — / — / — | 0 | 0 / 0 | 1.51 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 6 | 36350.1 / — / — / — | 233.55 |
| Model load | 10 | 1.93 / 2.61 / — / — | 0.02 |
| Prompt evaluation | 10 | 32779.56 / 44866.25 / — / — | 400.47 |
| First internal token | 10 | 32828.79 / 44915.16 / — / — | 401 |
| Generation | 10 | 1892.59 / 3632.66 / — / — | 21.88 |

**Generation requests** · transfer/H01, transfer/H02, transfer/H03, transfer/H04, transfer/H05, transfer/H06, transfer/H07, transfer/H09, transfer/H10

The slowest 2 requests accounted for 40.4% of summed elapsed time. The majority timers were 2 prefill.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| transfer/H09 | ambiguity | balanced | prefill | 113355.59 | 190.29/113347.6/113347.61 | 0/0 | 0/—/— | 0/0/— | 0/—/— | 153/147.43 | —/—/—/23 | 1/1353/8 | 1.72/110978.46/2116.49 | 1/—/— |
| transfer/H05 | mixed | balanced | prefill | 60785.74 | 18.23/42847.5/42847.51 | 0/0 | 1/0/42047 | 0/0/0 | 1/775/— | 123/114.2 | 0/—/0/18 | 2/661/20 | 4.13/55034.6/5468.25 | 1/—/0 |
