"""Sanitize Oracle replay results. Numeric metrics only, never answer grades.

python3 evaluation/adaptive/summarize.py RUN_DIR >safe.jsonl 2>metrics.tsv
RUN_DIR contains per-suite JSONL and optional Docker stats in samples.
Percentiles use the median and nearest-rank P90/P95, including retry delays.
"""
import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import re
import statistics
import sys


SUITES = dict(original=60, refinement=14, research=166, unseen=45, guest=45, adaptive=44,
              generalization=27, transfer=12)
GENERATIONS = {'promptTokens', 'tokens', 'tokensPerSecond', 'modelLoadMs', 'promptEvalMs',
               'generationMs', 'firstTokenMs'}
STAGES = {
    'Admission and queue', 'Article retrieval', 'Calculation and citation verification',
    'Citation verification and rendering', 'Context and query planning', 'Document processing failed',
    'Document retrieval', 'Document dependency wait', 'Evidence compression', 'Evidence selection', 'Intent, decomposition and routing',
    'Model evidence selection', 'Passage ranking and deduplication', 'Provider request and filtering',
    'Public evidence extraction', 'Public lookup', 'Public lookup failed', 'Public query planning',
    'Public selection validation', 'Web evidence selection', 'Web model queue',
    'Deep research', 'Balanced research', 'Fast research', 'Requirement verification',
}


def number(value):
    if value is None or (type(value) in (int, float) and math.isfinite(value) and value >= 0):
        return value
    raise ValueError('Unexpected timing or count')


def flag(value):
    if value is None or isinstance(value, bool):
        return value
    raise ValueError('Unexpected boolean metric')


def sanitize(suite, row):
    if row.get('controlled'):
        raise ValueError('Controlled simulations must be recorded separately')
    case = row.get('id') or f"{row['round']}-{row['index']}"
    if not re.fullmatch(r'[A-Z]{0,3}\d{1,3}(?:-\d{1,2})?', case):
        raise ValueError('Unrecognized synthetic case ID')
    if row['state'] not in ('answered', 'partial', 'abstained', 'failed', 'cancelled'):
        raise ValueError('Invalid response state')
    execution = row.get('execution') or row.get('trace') or {}
    calls = [{k: number(v) for k, v in call.items() if k in GENERATIONS}
             for call in execution.get('generations', [])]
    stages = [[s['name'] if s['name'] in STAGES else 'other', number(s['elapsedMs'])]
              for s in execution.get('stages', [])]
    names = {stage[0] for stage in stages}
    # A missing or failed execution cannot be counted as a fast answer.
    if row['state'] in ('failed', 'cancelled') or not execution:
        path = 'unclassified'
    elif 'Deep research' in names:
        path = 'deep'
    elif 'Balanced research' in names or calls:
        path = 'balanced'
    else:
        path = 'fast'
    total = number(row.get('elapsedMs', row.get('ms')))
    if total is None:
        raise ValueError('Missing wall time')
    return dict(suite=suite, id=case, state=row['state'], path=path,
                first=number(row.get('firstTextMs', row.get('first'))), total=total,
                event=number(row.get('firstEventMs')), verified=number(row.get('verifiedMs')),
                valid=flag(row.get('validCitationRanges', row.get('valid'))),
                markers=number(row.get('citationCount')), stream=flag(row.get('streamMatches')),
                calls=calls, tools=number(execution.get('toolCalls')),
                embedding=number(execution.get('embeddingMs')), stages=stages,
                **{k: number(row[k]) for k in ('retries', 'retryMs') if k in row})


def load(root, suites):
    records = []
    for suite in suites:
        with (root / (suite+'.jsonl')).open() as infile:
            rows = [sanitize(suite, json.loads(line)) for line in infile if line.strip()]
        if len(rows) != SUITES[suite] or len({r['id'] for r in rows}) != SUITES[suite]:
            raise ValueError(f'{suite}: expected {SUITES[suite]} distinct cases, got {len(rows)} rows')
        records.extend(rows)
    return records


def triple(values):
    data = sorted(v for v in values if v is not None)
    if not data:
        return '-'
    return '/'.join(str(round(x, 2)) for x in (
        statistics.median(data), *(data[math.ceil(q*len(data))-1] for q in (.9, .95))))


def log(*fields):
    print(*fields, sep='\t', file=sys.stderr)


def summarize(records):
    groups = defaultdict(list)
    for row in records:
        suite = row['suite']
        group = suite
        if suite == 'original':
            group += '-doc' if row['id'].startswith('D') else '-web' if int(row['id'][1:]) >= 13 else '-location'
        if suite == 'research':
            group += '-'+row['id'][0]
        if suite == 'refinement':
            group += '-conflict' if int(row['id'][1:]) <= 8 else '-difficult'
        if suite == 'adaptive':
            # Frozen R01–R44 blocks are two development then two holdout.
            split = 'development' if (int(row['id'][1:])-1)%4 < 2 else 'holdout'
            groups['adaptive-'+split].append(row)
        groups['all'].append(row)
        if suite != group:
            groups[suite].append(row)
        groups[group].append(row)
        groups[group+('-chat' if row['calls'] else '-nochat')].append(row)
        groups['path-'+row['path']].append(row)
    log('group', 'n', 'total_ms', 'answer_ms', 'event_ms', 'verified_ms', 'calls', 'prompt', 'output',
        'provider_calls', 'markers', 'bad_ranges', 'stream_mismatches', 'failed', 'model_first_ms',
        'load_ms', 'prefill_ms', 'decode_ms', 'embedding_ms')
    for name, rows in groups.items():
        calls = [c for r in rows for c in r['calls']]
        log(name, len(rows), *(triple(r[k] for r in rows) for k in ('total','first','event','verified')),
            len(calls), *(sum(c.get(k) or 0 for c in calls) for k in ('promptTokens','tokens')),
            *(sum(r[k] or 0 for r in rows) for k in ('tools','markers')),
            sum(r['valid'] is False for r in rows),
            sum(r['stream'] is False and r['state'] not in ('failed','cancelled') for r in rows),
            sum(r['state'] in ('failed','cancelled') for r in rows),
            *(triple(c.get(k) for c in calls) for k in ('firstTokenMs','modelLoadMs','promptEvalMs','generationMs')),
            triple(r['embedding'] for r in rows))
    log('group', 'stage', 'observations', 'elapsed_ms')
    for name in ('original-web','research-W','refinement-difficult','adaptive','path-fast','path-balanced','path-deep'):
        observed = defaultdict(list)
        for row in groups[name]:
            for stage, elapsed in row['stages']:
                observed[stage].append(elapsed)
        for stage, elapsed in observed.items():
            log(name, stage, len(elapsed), triple(elapsed))


def resources(file, diagnostic=False):
    if not file.exists():
        log('samples', 'unavailable')
        return
    roles = {'ollama':r'(?:inframind-ollama|im\d+-ollama)-', 'app':r'im\d+-app-', 'db':r'im\d+-db-'}
    scale = {'B': 1/2**20, 'KiB': 1/1024, 'MiB': 1, 'GiB': 1024}
    free = []
    cpu = defaultdict(list)
    ram = defaultdict(list)
    for line in file.read_text().splitlines():
        if line.startswith('MemAvailable:'):
            free.append(float(line.split()[1])/1024)
            continue
        if diagnostic:
            line = 'inframind-ollama-diag ' + line
        match = re.match(r'(\S+)\s+([\d.]+)%\s+([\d.]+)([A-Za-z]+)', line)
        if not match:
            continue
        name, usage, memory, unit = match.groups()
        for role, pattern in roles.items():
            if re.match(pattern, name):
                cpu[role].append(float(usage))
                ram[role].append(float(memory)*scale[unit])
    if diagnostic:
        log('diagnostic resource samples')
    log('available_MiB',len(free), 'minimum',round(min(free),2) if free else '-')
    log('service','samples','cpu_pct_one_core','memory_MiB','peak_MiB')
    for role in (['ollama'] if diagnostic else roles):
        log(role,len(cpu[role]),triple(cpu[role]),triple(ram[role]),round(max(ram[role]),2) if ram[role] else '-')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--baseline', action='store_true', help='Read the five 2.3 suites only')
    parser.add_argument('--fresh', action='store_true', help='Export only the separate frozen 2.5 holdout')
    parser.add_argument('--transfer', action='store_true', help='Export only the independent follow-on cases')
    args = parser.parse_args()
    if sum([args.baseline,args.fresh,args.transfer])>1:
        parser.error('Choose one suite group')
    suites = ['transfer'] if args.transfer else ['generalization'] if args.fresh else [
        s for s in SUITES if s not in ('generalization','transfer') and (s!='adaptive' or not args.baseline)]
    rows = load(args.directory, suites)
    summarize(rows)
    resources(args.directory/'samples')
    if (args.directory/'diag.samples').exists():
        resources(args.directory/'diag.samples', diagnostic=True)
    for item in rows:
        print(json.dumps(item, separators=(',',':'), allow_nan=False))
