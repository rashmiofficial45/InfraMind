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
| Matched | 330 | 304.53 / 24629.34 / 42941.04 / 59103.05 | 329 | 210.77 / 26313.52 / 42934.9 / 59093.41 | 37 | 14705 / 404 | 1829.88 |
| generation | 37 | 28788.64 / 56635 / 59205.71 / — | 37 | 28776.76 / 56622.64 / 59198.58 / — | 37 | 14705 / 404 | 1222.3 |
| no generation | 292 | 231.64 / 1101.04 / 1707.38 / 58213.04 | 292 | 182.74 / 996.1 / 1689.64 / 58207.33 | 0 | 0 / 0 | 607.57 |
| unclassified | 1 | 13.14 / — / — / — | 0 | — / — / — / — | 0 | 0 / 0 | 0.01 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 263 | 250.14 / 27796.21 / 46422.67 / 59198.58 | 1667.45 |
| Model load | 37 | 1.86 / 4.51 / 6.83 / — | 0.09 |
| Prompt evaluation | 37 | 25198.82 / 53729.41 / 56068.68 / — | 1089.86 |
| First internal token | 37 | 25255.81 / 53766.4 / 56137.45 / — | 1091.67 |
| Generation | 37 | 2871.5 / 4519.49 / 4743.47 / — | 101.67 |

**Generation requests** · original/D3, original/D4, original/D5, original/D7, original/D8, original/D9, original/D10, original/D11, original/D18, original/D23, original/D24, original/D25, original/D26, original/D29, original/D35, original/D38, research/W7, research/W17, research/W27, research/W29, research/W49, research/W55, research/W58, research/D22, research/D23, research/D25, research/D26, research/A1, unseen/U29, unseen/U31, unseen/U32, unseen/U34, guest/1-0, guest/2-0, guest/3-0, guest/4-0, guest/5-0

The slowest 33 requests accounted for 80.5% of summed elapsed time. The majority timers were 24 prefill, 8 before event, 1 other.

P95 fell on **research/W49** at 42941.04 ms. 41 requests took at least 20 s, including 31 with generation. P95 below 20 s allows at most 16 such requests.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| research/D25 | file | balanced | prefill | 94026.08 | 109.12/94020.94/94020.95 | —/— | 0/— | 0/0/— | 0/—/— | 76/70.91 | —/—/—/24 | 1/1094/10 | 1.99/91370.6/2487.4 | 1/—/— |
| research/S17-1 | conversation | fast | before event | 60171.64 | 60162.3/60162.31/60162.32 | —/— | 0/— | 0/0/— | 0/—/— | 135/130.42 | —/—/—/4 | 0/0/0 | — | 1/—/— |
| research/D26 | file | balanced | prefill | 59205.71 | 101.6/59198.57/59198.58 | —/— | 0/— | 0/0/— | 0/—/— | 78/72.62 | —/—/—/11 | 1/677/12 | 2.31/56068.68/2954.47 | 2/—/— |
| research/S9-2 | conversation | fast | before event | 59103.05 | 59093.39/59093.4/59093.41 | —/— | 0/— | 0/0/— | 0/—/— | 63/58.81 | —/—/—/6 | 0/0/0 | — | 0/—/— |
| unseen/U17 | numeric | fast | before event | 58213.04 | 58207.31/58207.32/58207.33 | —/— | 0/— | 0/0/— | 0/—/— | 119/113.53 | —/—/—/— | 0/0/0 | — | —/9/— |
| research/D11 | file | fast | before event | 57168.56 | 57163.64/57163.65/57163.66 | —/— | 0/— | 0/0/— | 0/—/— | 123/115.64 | —/—/—/— | 0/0/0 | — | —/6/— |
| original/D8 | file | balanced | prefill | 56944.6 | 161.2/56926.49/56926.51 | —/— | 0/— | 0/0/— | 0/—/— | 124/119.28 | —/—/—/18 | 1/688/10 | 2.18/54243.66/2449.75 | 3/—/— |
| original/D4 | file | balanced | prefill | 56635 | 386.55/56622.63/56622.64 | —/— | 5/— | 1/4/— | 0/—/— | 318/298.26 | —/—/—/26 | 1/638/10 | 1.72/53729.41/2456.83 | 12/—/— |
| research/M26 | mixed | fast | before event | 54495.4 | 54035.24/54168.02/54168.03 | —/— | 0/— | 0/0/0 | 1/452/— | 111/103.29 | —/—/—/— | 0/0/0 | — | —/11/— |
| research/W45 | web | fast | before event | 53635.07 | 53054.67/53626.98/53627 | —/— | —/— | 0/—/0 | 2/566/— | —/— | 0/—/0/— | 0/0/0 | — | —/—/0 |
| original/D35 | file | balanced | prefill | 53370.72 | 180.39/53298.62/53298.63 | —/— | 0/— | 0/0/— | 0/—/— | 152/146.14 | —/—/—/9 | 1/641/11 | 6.83/50384.1/2656.52 | 5/—/— |
| original/D7 | file | balanced | prefill | 51541.39 | 130.16/51523.07/51523.08 | —/— | 0/— | 0/0/— | 0/—/— | 94/88.67 | —/—/—/18 | 1/636/6 | 3.24/49785.21/1543.49 | 1/—/— |
| guest/4-3 | guest | fast | other | 50315.89 | —/—/50315.66 | —/— | 0/— | 0/0/— | 0/—/— | 237/234.38 | —/—/—/23 | 0/0/0 | — | 1/—/— |
| original/D5 | file | balanced | prefill | 49044.97 | 368.83/49031.66/49031.67 | —/— | 4/— | 1/2/— | 0/—/— | 320/314.12 | —/—/—/21 | 1/546/13 | 8.43/45366.53/3215.02 | 13/—/— |
| research/W58 | web | balanced | prefill | 46428.65 | 10.83/46422.67/46422.67 | —/— | —/0 | 0/—/0 | 3/1160/602 | —/— | 1/3/0/— | 1/496/17 | 1.86/40672.94/4519.49 | —/—/0 |
| original/D25 | file | balanced | prefill | 44643.89 | 377.31/44614.45/44614.46 | —/— | 0/— | 0/0/— | 0/—/— | 328/322.4 | —/—/—/22 | 1/544/8 | 2.32/42261.65/1916.91 | 4/—/— |
| research/W49 | web | balanced | prefill | 42941.04 | 10.02/42934.89/42934.9 | —/— | —/0 | 0/—/0 | 3/1045/— | —/— | 0/—/0/— | 1/433/25 | 1.88/35505.79/6305.35 | —/—/0 |
| original/D24 | file | balanced | prefill | 42035.31 | 150.8/41997.15/41997.16 | —/— | 0/— | 0/0/— | 0/—/— | 85/80.01 | —/—/—/21 | 1/520/6 | 3.81/40497.56/1306.92 | 1/—/— |
| original/D38 | file | balanced | prefill | 41649.93 | 105.33/41605.93/41605.94 | —/— | 0/— | 0/0/— | 0/—/— | 75/67.3 | —/—/—/10 | 1/517/6 | 3.54/40044.11/1374.48 | 1/—/— |
| unseen/U32 | context | balanced | prefill | 40414.23 | 9150.07/40397.14/40397.15 | —/— | 0/— | 0/1/— | 0/—/— | 96/90.22 | —/—/—/13 | 1/356/6 | 3.41/29687.86/1514.98 | 1/—/— |
| original/D9 | file | balanced | prefill | 39188.52 | 152.9/39162.78/39162.79 | —/— | 0/— | 0/0/— | 0/—/— | 122/117.26 | —/—/—/12 | 1/464/12 | 1.59/35709.59/3231.99 | 11/—/— |
| original/D3 | file | balanced | prefill | 36059.75 | 230.07/36022.07/36022.08 | —/— | 0/— | 0/35/— | 0/—/— | 166/156.78 | —/—/—/9 | 1/399/12 | 1.75/32778.03/2933.87 | 18/—/— |
| unseen/U2 | numeric | fast | before event | 34374 | 34363.7/34363.73/34363.75 | —/— | 0/— | 0/0/— | 0/—/— | 250/245.32 | —/—/—/— | 0/0/0 | — | —/60/— |
| guest/1-0 | guest | balanced | prefill | 33877.14 | —/—/33875.65 | —/— | 0/— | 0/0/— | 0/—/— | 6185/143.76 | —/—/—/14 | 1/293/12 | 1.95/24441.12/3088.96 | 4/—/— |
| research/W16 | web | fast | before event | 31541.37 | 31048.65/31536.45/31536.46 | —/— | —/— | 0/—/0 | 1/480/— | —/— | —/—/—/— | 0/0/0 | — | —/—/— |
| research/W27 | web | balanced | prefill | 30980.79 | 9.8/30973.45/30973.46 | —/— | —/0 | 0/—/0 | 2/953/— | —/— | 0/—/1/— | 1/300/19 | 1.49/25198.82/4743.47 | —/—/1 |
| original/D23 | file | balanced | prefill | 30826.26 | 252.11/30799.19/30799.2 | —/— | 0/— | 0/0/— | 0/—/— | 187/180.88 | —/—/—/14 | 1/363/12 | 1.66/27198.17/3290.82 | 2/—/— |
| unseen/U31 | context | balanced | prefill | 28788.64 | 85.51/28776.74/28776.76 | —/— | 0/— | 0/0/— | 0/—/— | 71/67.7 | —/—/—/3 | 1/295/16 | 1.84/24455.3/4166.09 | 7/—/— |
| original/D18 | file | balanced | prefill | 27819.61 | 457.42/27796.2/27796.21 | —/— | 0/— | 0/0/— | 0/—/— | 427/419.52 | —/—/—/12 | 1/343/8 | 1.62/25458.09/1831.63 | 1/—/— |
| original/D26 | file | balanced | prefill | 27632.74 | 177.44/27604.1/27604.11 | —/— | 0/— | 0/0/— | 0/—/— | 138/115.34 | —/—/—/9 | 1/335/8 | 1.74/25554.62/1817.71 | 2/—/— |
| original/D11 | file | balanced | prefill | 26525.4 | 160.09/26494.21/26494.22 | —/— | 0/— | 0/0/— | 0/—/— | 130/124.39 | —/—/—/9 | 1/297/14 | 2.03/21933.52/4337.56 | 4/—/— |
| research/W55 | web | balanced | prefill | 26442.16 | 15.14/26436.58/26436.59 | —/— | —/0 | 0/—/0 | 1/714/— | —/— | 0/—/1/— | 1/273/13 | 1.44/22574.01/3078.73 | —/—/1 |
| original/D10 | file | balanced | prefill | 26335.27 | 192.41/26313.5/26313.52 | —/— | 0/— | 0/0/— | 0/—/— | 159/153.78 | —/—/—/6 | 1/335/6 | 1.95/24624.68/1439.13 | 3/—/— |

## Exposed workload

| Group | N | Completion ms | Texts | First text ms | Calls | Input / output tokens | Sum s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Exposed | 44 | 1335.69 / 65335.35 / 73302.62 / — | 44 | 1146.83 / 65329.18 / 73290.9 / — | 18 | 8256 / 180 | 765.66 |
| generation | 18 | 34071.16 / 75929.89 / — / — | 18 | 34062.67 / 75917.59 / — / — | 18 | 8256 / 180 | 750.04 |
| no generation | 26 | 355.8 / 1639.37 / 1733.58 / — | 26 | 286.59 / 1634.44 / 1727.99 / — | 0 | 0 / 0 | 15.62 |

| Timer | Observed | ms | Sum s |
| --- | --- | --- | --- |
| Both text and evidence visible | 29 | 706.22 / 73290.9 / 75917.59 / — | 507.4 |
| Model load | 18 | 1.67 / 2.13 / — / — | 0.03 |
| Prompt evaluation | 18 | 31318.86 / 71065.89 / — / — | 684.58 |
| First internal token | 18 | 31358.12 / 71102.07 / — / — | 685.48 |
| Generation | 18 | 2111.08 / 5264.53 / — / — | 46.68 |

**Generation requests** · adaptive/R02, adaptive/R03, adaptive/R04, adaptive/R05, adaptive/R06, adaptive/R07, adaptive/R08, adaptive/R09, adaptive/R12, adaptive/R15, adaptive/R16, adaptive/R26, adaptive/R27, adaptive/R28, adaptive/R35, adaptive/R37, adaptive/R38, adaptive/R41

The slowest 5 requests accounted for 46.6% of summed elapsed time. The majority timers were 5 prefill.

| Request | Category | Path | Majority | Total | Event/evidence/text | Retries/ms | Queues | Plans | Tools/provider/page | Document/embed | Extract/rank/compress/select | Calls/in/out | Load/prefill/decode | Checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| adaptive/R37 | long-context | balanced | prefill | 76623.36 | 162.17/76610.22/76610.23 | —/— | 0/— | 0/0/— | 0/—/— | 134/129.98 | —/—/—/17 | 1/868/17 | 2.13/72045.05/4336.57 | 3/—/— |
| adaptive/R38 | long-context | balanced | prefill | 75929.89 | 136.79/75917.58/75917.59 | —/— | 0/— | 0/0/— | 0/—/— | 107/102.6 | —/—/—/15 | 1/834/23 | 1.6/69404.33/6291.74 | 5/—/— |
| adaptive/R35 | missing | balanced | prefill | 73302.62 | 179.19/73290.89/73290.9 | —/— | 0/— | 0/0/— | 0/—/— | 146/141.49 | —/—/—/17 | 1/861/8 | 1.88/71065.89/2005.46 | 2/—/— |
| adaptive/R15 | comparison | balanced | prefill | 65698.37 | 9.4/65691.54/65691.55 | —/— | —/0 | 0/—/0 | 2/616/— | —/— | 1/—/0/— | 1/724/18 | 1.68/59740.38/5264.53 | —/—/0 |
| adaptive/R16 | comparison | balanced | prefill | 65335.35 | 12.7/65329.16/65329.18 | —/— | —/0 | 0/—/0 | 2/1401/— | —/— | 1/—/0/— | 1/715/16 | 1.56/59145.34/4707.11 | —/—/0 |
