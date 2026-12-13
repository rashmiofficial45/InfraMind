"""Convert isolated replay output to content-free timings. No automatic quality grades."""
import json, math, statistics, sys
from pathlib import Path
from collections import defaultdict

root = Path(sys.argv[1])
groups = defaultdict(list)
def percentiles(values):
    values = sorted(x for x in values if x is not None)
    if not values:
        return '-'
    return '/'.join(str(round(v, 2)) for v in (
        statistics.median(values), *(values[math.ceil(p*len(values))-1] for p in (.9,.95))))

for suite, count in [('original',60),('refinement',14),('research',166),('unseen',45),('guest',45)]:
    rows = [json.loads(line) for line in (root/(suite+'.jsonl')).read_text().splitlines()]
    assert len(rows)==count, suite
    for row in rows:
        execution = row.get('execution',row.get('trace',{}))
        item = dict(suite=suite, id=row.get('id',str(row.get('round'))+'-'+str(row.get('index'))),
                    state=row['state'], first=row.get('firstTextMs',row.get('first')), total=row.get('elapsedMs',row.get('ms')),
                    event=row.get('firstEventMs'), verified=row.get('verifiedMs'), valid=row.get('validCitationRanges',row.get('valid')),
                    markers=row.get('citationCount'), stream=row.get('streamMatches'), calls=execution.get('generations',[]),
                    tools=execution.get('toolCalls'), embedding=execution.get('embeddingMs'),
                    stages=[[s['name'],s['elapsedMs']] for s in execution.get('stages',[])])
        print(json.dumps(item,separators=(',',':')))
        group = suite
        if suite=='original':
            group += '-doc' if item['id'].startswith('D') else '-web' if int(item['id'][1:])>=13 else '-location'
        if suite=='research':
            group += '-'+item['id'][0]
        groups[group].append(item)
        groups[group+('-chat' if item['calls'] else '-nochat')].append(item)
for name, items in groups.items():
    calls = [c for row in items for c in row['calls']]
    print(name,len(items),*(percentiles(r[k] for r in items) for k in ['total','first','event','verified']),
          len(calls),sum(c.get('promptTokens',0) for c in calls),sum(c.get('tokens',0) for c in calls),file=sys.stderr)
