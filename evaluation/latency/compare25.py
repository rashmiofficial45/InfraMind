#!/usr/bin/env python3
"""Offline timing and fast-eligibility comparison for complete InfraMind 2.5 replays.

Run from the checkout root or pass --root PATH. No models, network, or writes.
One TSV row per run/group. A missing optional file yields no row. An incomplete
or inconsistent file raises an error. Confusion metrics require a frozen reference,
available only for G and H. Eligibility is query-level, not answer correctness.
P50 is the median, P95 is nearest rank, with all waits, failures and retries kept.
'calls' counts completed chat generations, not embeddings or public requests.
"""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import statistics

MATCHED = {"original":60,"refinement":14,"research":166,"unseen":45,"guest":45}
REFERENCE = {"g":("generalization",27),"h":("transfer",12)}
RUNS = ("initial","repeat","final")

def read(path):
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    ids = {(r["suite"],r["id"]) for r in rows}
    if len(ids) != len(rows):
        raise ValueError(f"{path}: repeated case ID within suite")
    for r in rows:
        if (type(r["total"]) not in (int,float) or not math.isfinite(r["total"])
            or r["total"] < 0 or not isinstance(r["calls"],list)
            or r["path"] not in {"fast","balanced","deep","unclassified"}):
            raise ValueError(f"{path}: invalid timing, call list or path")
    return rows

def summarize(run, name, rows, ref=None):
    times = sorted(r["total"] for r in rows)
    fast = sum(r["path"]=="fast" for r in rows)
    result = [run,name,len(times),f"{statistics.median(times):.2f}",
              f"{times[math.ceil(len(times)*.95)-1]:.2f}",
              sum(len(r["calls"]) for r in rows),fast]
    if ref is None:
        return result+["-"]*6
    matrix = Counter((r["path"]=="fast",ref[r["id"]]["eligible"]) for r in rows)
    tp,fp,fn,tn = (matrix[k] for k in ((True,True),(True,False),(False,True),(False,False)))
    def pct(x,n):
        return f"{100*x/n:.2f}" if n else "-"
    return result+[tp,fp,fn,tn,pct(tp,tp+fp),pct(tp,tp+fn)]

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root",type=Path,default=Path.cwd())
    parser.add_argument("--runs",nargs="+",choices=RUNS,default=RUNS)
    args=parser.parse_args()
    root=args.root
    records=[]
    seen={}
    def verify_rows(path,expected,key):
        rows=read(path)
        if Counter(r["suite"] for r in rows)!=expected:
            raise ValueError(f"{path}: unexpected suite count, refusing partial comparison")
        ids={(r["suite"],r["id"]) for r in rows}
        if ids!=seen.setdefault(key,ids):
            raise ValueError(f"{path}: ID set changed")
        return rows
    for run in args.runs:
        def bench(suffix=""):
            return root/"docs"/"benchmarks"/f"oracle-2.5-{run}{suffix}.jsonl"
        if bench().is_file():
            rows=verify_rows(bench(),{**MATCHED,"adaptive":44},"historical")
            records.append(summarize(run,"matched",[r for r in rows if r["suite"] in MATCHED]))
            records.append(summarize(run,"exposed-R",[r for r in rows if r["suite"]=="adaptive"]))
            records.append(summarize(run,"historical",rows))
        for letter,(suite,n) in REFERENCE.items():
            path=bench("-"+letter)
            if not path.is_file():
                continue
            rows=verify_rows(path,{suite:n},letter)
            ref=json.loads((root/"evaluation"/suite/"fast-reference.json").read_text())
            if set(ref)!={r["id"] for r in rows} or not all(type(v["eligible"]) is bool for v in ref.values()):
                raise ValueError(f"{path}: mismatch with frozen fast reference")
            records.append(summarize(run,letter.upper(),rows,ref))
    if not records:
        parser.error("No complete replay files found in docs/benchmarks")
    print("run","group","n","p50_ms","p95_ms","calls","fast","TP","FP","FN","TN","precision_pct","recall_pct",sep="\t")
    for rec in records:
        print(*rec,sep="\t")

if __name__=="__main__":
    main()
