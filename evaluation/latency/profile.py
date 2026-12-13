"""Profile complete sanitized staging replays. No services or model required.

    python3 evaluation/latency/profile.py docs/benchmarks/oracle-2.4-final.jsonl

Supply a second JSONL for separately exported fresh results if needed. After
the candidate freeze, --categories can join the fresh holdout ID and kind.
"""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import re
import statistics

EVAL = Path(__file__).resolve().parents[1]
MATCHED = ('original', 'refinement', 'research', 'unseen', 'guest')
EXPOSED = 'adaptive'
FRESH = 'generalization'
DASH = '—'


def case_map(suite, path):
    """Use fixture labels, never the prompt or expected answer, in the output."""
    by_id = {}
    for case in json.loads(path.read_text(encoding='utf-8')):
        name = case['id']
        if suite == 'research':
            kind = dict(W='web', D='file', M='mixed', S='conversation', A='adversarial')[name[0]]
        elif suite == 'original':
            kind = 'file' if name.startswith('D') else 'location' if int(name[1:]) < 13 else 'web'
        elif suite == 'refinement':
            kind = 'conflict' if int(name[1:]) < 9 else 'difficult web'
        else:
            kind = case['kind']
        if not re.fullmatch(r'[a-zA-Z0-9 _-]{1,40}', kind) or name in by_id:
            raise ValueError('Invalid category or duplicate fixture ID')
        by_id[name] = kind
    return by_id


def labels(fresh_cases=None):
    sources = {s: case_map(s, EVAL / ('complex' if s == 'original' else s) / 'cases.json')
               for s in (*MATCHED[:-1], EXPOSED)}
    sources['guest'] = {f'{r}-{p}': 'guest' for r in range(1, 6) for p in range(9)}
    if fresh_cases:
        sources[FRESH] = case_map(FRESH, fresh_cases)
    return sources


def check_number(value):
    if value is not None and (type(value) not in (float, int) or not math.isfinite(value) or value < 0):
        raise ValueError('Invalid timing or count')
    return value


def workloads(rows, categories):
    """Match by suite and ID because different suites reuse D1, D2, …"""
    seen = {s: set() for s in (*MATCHED, EXPOSED, FRESH, 'transfer')}
    for row in rows:
        suite, name = row['suite'], row['id']
        if suite not in seen or name in seen[suite] or not re.fullmatch(r'[A-Z]{0,3}\d{1,3}(-\d{1,2})?', name):
            raise ValueError('Invalid or duplicate case')
        seen[suite].add(name)
        if row.get('controlled') or row['path'] not in ('fast', 'balanced', 'deep', 'unclassified'):
            raise ValueError('Expected uncontrolled staging replay')
        if check_number(row['total']) is None:
            raise ValueError('Missing elapsed time')
        for key in ('first', 'event', 'verified', 'embedding', 'tools', 'retries', 'retryMs'):
            check_number(row.get(key))
        for call in row['calls']:
            for value in call.values():
                check_number(value)
        for name, value in row['stages']:
            check_number(value)
    for suite, cases in categories.items():
        if set(cases) != seen[suite]:
            raise ValueError(f'{suite} does not match the complete fixture ID set')
    if seen[FRESH] and FRESH not in categories and len(seen[FRESH]) != 27:
        raise ValueError('Incomplete fresh replay. Supply matching frozen --categories if its size changed.')
    if seen['transfer'] and seen['transfer'] != {f'H{i:02}' for i in range(1,13)}:
        raise ValueError('Incomplete transfer suite')
    yield 'Matched', [r for r in rows if r['suite'] in MATCHED]
    yield 'Exposed', [r for r in rows if r['suite'] == EXPOSED]
    if seen[FRESH]:
        yield 'G (exposed)' if seen['transfer'] else 'Fresh', [r for r in rows if r['suite'] == FRESH]
    if seen['transfer']:
        yield 'Transfer', [r for r in rows if r['suite'] == 'transfer']


def fmt(x):
    return DASH if x is None else f'{x:.2f}'.rstrip('0').rstrip('.')


def percentiles(values):
    data = sorted(x for x in values if x is not None)
    n = len(data)
    estimates = [statistics.median(data) if n else None]
    for p, minimum in ((90, 10), (95, 20), (99, 100)):
        estimates.append(data[(p*n-1)//100] if n >= minimum else None)
    return ' / '.join(map(fmt, estimates))


def total(items, key):
    """Do not impute a missing call measurement as zero."""
    values = [x.get(key) for x in items]
    return None if None in values else sum(values)


def stage(row, *labels):
    times = [ms for name, ms in row['stages'] if name in labels]
    return sum(times) if times and None not in times else None


def driver(row):
    """A descriptive majority timer, not an exclusive causal attribution."""
    timings = [
        ('retry delay', row.get('retryMs')),
        ('prefill', total(row['calls'], 'promptEvalMs')),
        ('load', total(row['calls'], 'modelLoadMs')),
        ('decode', total(row['calls'], 'generationMs')),
        ('embedding', row.get('embedding')),
        ('queue', stage(row, 'Web model queue', 'Admission and queue')),
        ('retrieval', stage(row, 'Document retrieval')),
        ('provider', stage(row, 'Provider request and filtering')),
        ('before event', row.get('event')),
    ]
    return next((name for name, ms in timings if ms is not None and ms > row['total']/2), 'other')


def cohort(row):
    if row['calls']:
        return 'generation'
    return 'unclassified' if row['path'] == 'unclassified' else 'no generation'


def table(headers, rows):
    def line(cells):
        return '| ' + ' | '.join(str(x) for x in cells) + ' |'
    return '\n'.join([line(headers), line(['---'] * len(headers)), *(line(row) for row in rows)])


def distribution(name, rows):
    calls = [c for r in rows for c in r['calls']]
    texts = [r['first'] for r in rows if r.get('first') is not None]
    return [name, len(rows), percentiles(r['total'] for r in rows),
            len(texts), percentiles(texts), len(calls),
            f"{fmt(total(calls, 'promptTokens'))} / {fmt(total(calls, 'tokens'))}",
            fmt(sum(r['total'] for r in rows) / 1000)]


def case_id(row):
    return row['suite'] + '/' + row['id']


def detail(r, categories):
    def pair(*values):
        return '/'.join(map(fmt, values))

    def elapsed(*labels):
        return stage(r, *labels)

    calls = r['calls']
    kind = categories.get(r['suite'], {}).get(r['id'], 'holdout')
    return [
        case_id(r), kind, r['path'], driver(r), fmt(r['total']),
        pair(r.get('event'), r.get('verified'), r.get('first')),
        pair(r.get('retries'), r.get('retryMs')),
        pair(elapsed('Admission and queue'), elapsed('Web model queue'), elapsed('Document dependency wait')),
        pair(elapsed('Intent, decomposition and routing'), elapsed('Context and query planning'),
             elapsed('Public query planning')),
        pair(r.get('tools'), elapsed('Provider request and filtering'), elapsed('Article retrieval')),
        pair(elapsed('Document retrieval'), r.get('embedding')),
        pair(elapsed('Public evidence extraction'), elapsed('Passage ranking and deduplication'),
             elapsed('Evidence compression'), elapsed('Evidence selection')),
        pair(len(calls), total(calls, 'promptTokens'), total(calls, 'tokens')),
        pair(*(total(calls, k) for k in ('modelLoadMs', 'promptEvalMs', 'generationMs'))) if calls else DASH,
        pair(elapsed('Citation verification and rendering'), elapsed('Calculation and citation verification'),
             elapsed('Public selection validation')),
    ]


def section(name, rows, categories):
    ordered = sorted(rows, key=lambda r: (-r['total'], case_id(r)))
    tail = ordered[:math.ceil(len(rows)/10)]
    groups = [[name, rows]]
    for label in ('generation', 'no generation', 'unclassified'):
        group = [r for r in rows if cohort(r) == label]
        if group:
            groups.append([label, group])
    summary = table(['Group', 'N', 'Completion ms', 'Texts', 'First text ms', 'Calls',
                     'Input / output tokens', 'Sum s'], [distribution(*g) for g in groups])
    calls = [c for r in rows for c in r['calls']]
    model_cases = ', '.join(case_id(r) for r in rows if r['calls']) or DASH
    verified = [max(r['first'], r['verified']) for r in rows
                if r.get('first') is not None and r.get('verified') is not None]
    timers = [('Both text and evidence visible', verified)]
    if calls:
        timers.extend((label, [c.get(key) for c in calls]) for label, key in [
            ('Model load', 'modelLoadMs'), ('Prompt evaluation', 'promptEvalMs'),
            ('First internal token', 'firstTokenMs'), ('Generation', 'generationMs')])
    costs = table(['Timer', 'Observed', 'ms', 'Sum s'], [
        [label, len(known), percentiles(known), fmt(sum(known)/1000) if known else DASH]
        for label, times in timers for known in [[ms for ms in times if ms is not None]]])
    drivers = ', '.join(f'{n} {key}' for key, n in Counter(driver(r) for r in tail).most_common())
    share = sum(r['total'] for r in tail) / (sum(r['total'] for r in rows) or 1)
    lines = [f'## {name} workload', summary, costs, f'**Generation requests** · {model_cases}',
             f'The slowest {len(tail)} requests accounted for {share:.1%} of summed elapsed time. '
             f'The majority timers were {drivers}.']
    if name == 'Matched':
        p95 = ordered[len(rows)//20]
        slow = [r for r in rows if r['total'] >= 20_000]
        with_calls = sum(bool(r['calls']) for r in slow)
        lines.append(f'P95 fell on **{case_id(p95)}** at {fmt(p95["total"])} ms. '
                     f'{len(slow)} requests took at least 20 s, including {with_calls} with generation. '
                     f'P95 below 20 s allows at most {len(rows)//20} such requests.')
    lines.append(table(['Request', 'Category', 'Path', 'Majority', 'Total', 'Event/evidence/text',
                        'Retries/ms', 'Queues', 'Plans', 'Tools/provider/page', 'Document/embed',
                        'Extract/rank/compress/select', 'Calls/in/out', 'Load/prefill/decode',
                        'Checks'], [detail(r, categories) for r in tail]))
    return '\n\n'.join(lines)


INTRO = """# Oracle replay latency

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
  Some stages overlap or are nested. Do not add columns to obtain completion time."""


def report(rows, categories):
    blocks = [section(name, group, categories) for name, group in workloads(rows, categories)]
    return '\n\n'.join([INTRO, *blocks])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('files', type=Path, nargs='+', help='Sanitized JSONL from evaluation/adaptive/summarize.py')
    parser.add_argument('--categories', type=Path, help='Frozen fresh case file, only after candidate freeze')
    args = parser.parse_args()
    data = [json.loads(line) for path in args.files for line in path.read_text().splitlines() if line.strip()]
    categories = labels(args.categories)
    if any(r['suite'] == 'transfer' for r in data):
        categories['transfer'] = case_map('transfer', EVAL / 'transfer' / 'cases.json')
    print(report(data, categories))
