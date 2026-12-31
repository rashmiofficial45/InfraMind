#!/usr/bin/env python3
"""Failure and recovery drill for InfraMind, run on the VPS with synthetic data only.

Starts a separate copy of the stack (app, worker, gateway, MongoDB, both Redis servers and a
stand-in inference server) on an internal network with no published ports, breaks it on purpose and
checks what survives. It never names a production container, network or volume. The stand-in returns
fixed-size vectors, so timings here describe the pipeline and never model speed.

Usage: failure-drill.py --image <release tag> [--only name,name] [--timings fast|production] [--out file]
"""
import argparse, hashlib, json, os, secrets, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request

ap = argparse.ArgumentParser()
ap.add_argument("--image", required=True)
ap.add_argument("--only", default="")
ap.add_argument("--timings", choices=["fast", "production"], default="fast")
ap.add_argument("--out", default="")
args = ap.parse_args()

P = f"im-fd-{os.getpid()}"
REDIS = "redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe"
FAST = {"INGESTION_STALE_MS": "15000", "INGESTION_LOCK_MS": "5000", "INGESTION_RECONCILE_INTERVAL_MS": "2000", "INGESTION_BACKOFF_MS": "500"}
PROD = {"INGESTION_STALE_MS": "120000", "INGESTION_LOCK_MS": "60000", "INGESTION_RECONCILE_INTERVAL_MS": "15000", "INGESTION_BACKOFF_MS": "2000"}
TIMING = FAST if args.timings == "fast" else PROD
PASSWORD = secrets.token_hex(16)
STUB = r"""
const http=require('http'),{createHash}=require('crypto');let delay=0,fail=0,chatDelay=0;const seen={embed:0,chat:0};
const vec=t=>{const h=createHash('sha256').update(t).digest();return Array.from({length:1024},(_,i)=>((h[i%32]+i*7)%255)/255+0.001)};
http.createServer((q,r)=>{const u=new URL(q.url,'http://x');let b='';q.on('data',c=>b+=c);q.on('end',async()=>{
const j=(s,o)=>{r.writeHead(s,{'content-type':'application/json'});r.end(JSON.stringify(o))};
if(u.pathname==='/ctl'){delay=+(u.searchParams.get('delay')??delay);chatDelay=+(u.searchParams.get('chatDelay')??chatDelay);fail=+(u.searchParams.get('fail')??fail);return j(200,seen)}
if(u.pathname==='/api/tags')return j(200,{models:[{name:'qwen3.5:4b-q4_K_M'},{name:'qwen3-embedding:0.6b'}]});
if(u.pathname==='/api/embed'){seen.embed++;await new Promise(x=>setTimeout(x,delay));if(fail>0){fail--;return j(500,{error:'x'})}return j(200,{embeddings:JSON.parse(b).input.map(vec)})}
if(u.pathname==='/api/chat'){seen.chat++;await new Promise(x=>setTimeout(x,chatDelay));r.writeHead(200,{'content-type':'application/x-ndjson'});r.write(JSON.stringify({message:{content:'ok '}})+'\n');return r.end(JSON.stringify({done:true,done_reason:'stop',eval_count:1})+'\n')}
j(404,{})})}).listen(11434,'0.0.0.0');
"""

def docker(*a, check=True, inp=None):
    r = subprocess.run(["docker", *a], capture_output=True, text=True, input=inp)
    if check and r.returncode: raise RuntimeError(f"docker {a[0]} {a[-1][:60]}: {r.stderr.strip()[:300]}")
    return r.stdout.strip()

def name(s): return f"{P}-{s}"
def start(s, image, *opts, cmd=()):
    docker("run", "-d", "--pull", "never", "--name", name(s), "--network", P, "--network-alias", s, *opts, image, *cmd)

COMMON = ["-e", "NODE_ENV=production", "-e", "MONGODB_URI=mongodb://mongo:27017/inframind", "-e", "OLLAMA_URL=http://gateway:11435", "-e", "GATEWAY_AUTH_TOKEN=drill",
          "-e", "QUEUE_ENABLED=1", "-e", "REDIS_QUEUE_URL=redis://redis-queue:6379/0", "-e", "AI_SERIALIZE_OLLAMA=0"] + [x for k, v in TIMING.items() for x in ("-e", f"{k}={v}")]
HARD = ["--read-only", "--tmpfs", "/tmp:size=32m,noexec,nosuid", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true"]
def start_app(image=None):
    start("app", image or args.image, "--memory", "640m", "--cpus", "0.7", *HARD, *COMMON, "-e", "HOST=0.0.0.0", "-e", "PORT=3001", "-e", "REDIS_ENABLED=1", "-e", "REDIS_URL=redis://redis:6379/0",
          "-e", "WORKER_METRICS_URL=http://worker:3002/metrics", "-e", "INFRAMIND_ADMIN_EMAIL=drill@example.test", "-e", f"INFRAMIND_ADMIN_PASSWORD={PASSWORD}")
def start_worker(cpus="0.4"):
    start("worker", args.image, "--memory", "384m", "--cpus", cpus, "--restart", "unless-stopped", *HARD, *COMMON, "-e", "WORKER_METRICS_PORT=3002", cmd=("node", "dist-server/worker/index.js"))
def start_mongo():
    start("mongo", MONGO, "--memory", "512m", "--cpus", "0.6", cmd=("--bind_ip_all", "--wiredTigerCacheSizeGB", "0.25", "--setParameter", "enableTestCommands=1"))
def start_queue():
    start("redis-queue", REDIS, "--memory", "128m", cmd=("redis-server", "--maxmemory", "48mb", "--maxmemory-policy", "noeviction", "--appendonly", "yes", "--appendfsync", "everysec", "--save", "", "--protected-mode", "no"))
def start_cache():
    start("redis", REDIS, "--memory", "96m", cmd=("redis-server", "--maxmemory", "64mb", "--maxmemory-policy", "allkeys-lru", "--save", "", "--protected-mode", "no"))
def ip(s): return docker("inspect", "-f", "{{(index .NetworkSettings.Networks \"" + P + "\").IPAddress}}", name(s))

cookie = ""
def http(path, method="GET", body=None, base=None, timeout=20):
    req = urllib.request.Request((base or f"http://{ip('app')}:3001/api") + path, method=method, data=None if body is None else json.dumps(body).encode())
    if body is not None: req.add_header("Content-Type", "application/json")
    if cookie: req.add_header("Cookie", cookie)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r: return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e: return e.code, e.read(), dict(e.headers)
    except (urllib.error.URLError, OSError) as e: return 0, str(e).encode(), {}
def wait(label, fn, limit=60, every=0.25):
    t = time.time()
    while time.time() - t < limit:
        try:
            v = fn()
            if v: return v
        except (RuntimeError, ValueError, KeyError): pass
        time.sleep(every)
    raise AssertionError(f"timed out after {limit}s waiting for {label}")
def healthy(): return http("/healthz")[0] == 200
def login():
    global cookie
    s, _, h = http("/auth/login", "POST", {"email": "drill@example.test", "password": PASSWORD})
    assert s == 200, f"login {s}"
    cookie = h["Set-Cookie"].split(";")[0]
def stub(**k): return json.loads(http("/ctl?" + "&".join(f"{a}={b}" for a, b in k.items()), base=f"http://{ip('ollama')}:11434")[1])
def reset_limits(): docker("exec", name("redis"), "redis-cli", "flushall", check=False)
def mongo(js):
    return json.loads(docker("exec", name("mongo"), "mongosh", "--quiet", "--norc", "inframind", "--eval", f"print(JSON.stringify((()=>{{{js}}})()))").splitlines()[-1])
def text(tag, sections=6):
    return "\n\n".join(f"# {tag} section {i}\nThe {tag} service step {i} uses value {hashlib.md5(f'{tag}{i}'.encode()).hexdigest()}. " + "Operators confirm the reading before continuing. " * 22 for i in range(sections))
def upload(tag, sections=6):
    s, b, h = http("/documents", "POST", {"title": tag, "text": text(tag, sections)})
    if s == 429:
        reset_limits(); s, b, h = http("/documents", "POST", {"title": tag, "text": text(tag, sections)})
    assert s == 202, f"upload {s} {b[:200]}"
    return json.loads(b)["documentId"]
def status(i): return json.loads(http(f"/documents/{i}/status")[1])
def ready(i, limit=90): return wait("document to become ready", lambda: status(i)["status"] == "ready", limit)
def seen_state(i, states, limit=30): return wait(f"state {states}", lambda: (lambda s: s if s in states else None)(status(i)["status"]), limit, 0.02)
def audit():
    """Every ready document exposes each passage exactly once and nothing is left behind."""
    p = mongo("""const p=[];for(const d of db.documents.find().toArray()){const id=d._id;const all=db.chunks.find({documentId:id},{part:1,revision:1}).toArray();
      if(d.status==='ready'){const a=all.filter(c=>c.revision===d.activeRevision);if(a.length!==d.parts||new Set(a.map(c=>c.part)).size!==d.parts)p.push(d.title+': '+a.length+'/'+d.parts+' passages');if(all.length!==a.length)p.push(d.title+': '+(all.length-a.length)+' leftover passages')}
      else p.push(d.title+': '+d.status)}
      const ids=new Set(db.documents.find({},{_id:1}).toArray().map(d=>String(d._id)));for(const x of db.chunks.distinct('documentId'))if(!ids.has(String(x)))p.push('orphan passages');return p""")
    assert not p, "; ".join(p)

def kill_at(stage, states, sections=60, cpus="0.4"):
    def run():
        stub(delay=600 if stage != "extraction" else 0)
        i = upload(f"kill {stage}", sections)
        at = seen_state(i, states)
        docker("kill", "--signal", "KILL", name("worker")); t = time.time()
        docker("start", name("worker"))
        stub(delay=0)
        ready(i, 300); took = time.time() - t; audit()
        return {"killedDuring": at, "recoverySeconds": round(took, 1), "attempt": mongo(f"return db.documents.findOne({{_id:ObjectId('{i}')}}).attempt")}
    return run

def slow_writes(on):
    mode = "{mode:'alwaysOn',data:{failCommands:['findAndModify'],blockConnection:true,blockTimeMS:2500}}" if on else "{mode:'off'}"
    docker("exec", name("mongo"), "mongosh", "--quiet", "--norc", "admin", "--eval", f"db.adminCommand(Object.assign({{configureFailPoint:'failCommand'}},{mode}))")
def kill_indexing():
    """Indexing is the instant between two writes, so slow those writes down to hit it."""
    stub(delay=1500); i = upload("kill indexing", 3); seen_state(i, {"embedding"}); slow_writes(True)
    try:
        at = seen_state(i, {"indexing"}); docker("kill", "--signal", "KILL", name("worker"))
    finally: slow_writes(False)
    t = time.time(); stub(delay=0); held = status(i)["status"]; docker("start", name("worker")); ready(i, 300); audit()
    # The final write had already reached MongoDB above. Repeat with a worker that died before sending it.
    stub(delay=1500); j = upload("kill before publish", 3); seen_state(j, {"embedding"}); docker("kill", "--signal", "KILL", name("worker"))
    mongo(f"return db.documents.updateOne({{_id:ObjectId('{j}'),status:'embedding'}},{{$set:{{status:'indexing'}},$inc:{{processingVersion:1}}}}).modifiedCount")
    assert status(j)["status"] == "indexing"; stub(delay=0); docker("start", name("worker")); u = time.time(); ready(j, 300); audit()
    return {"unsentPublishRecoverySeconds": round(time.time() - u, 1), "killedDuring": at, "stateAfterKill": held, "recoverySeconds": round(time.time() - t, 1), "attempt": mongo(f"return db.documents.findOne({{_id:ObjectId('{i}')}}).attempt")}

def queue_outage():
    docker("stop", "-t", "1", name("redis-queue"))
    i = upload("queue outage"); s = status(i)["status"]
    docker("start", name("redis-queue")); t = time.time(); ready(i); audit()
    return {"uploadAccepted": True, "stateDuringOutage": s, "recoverySeconds": round(time.time() - t, 1)}
def queue_restart():
    docker("stop", name("worker")); ids = [upload(f"queue restart {n}") for n in range(3)]
    time.sleep(1.5); before = docker("exec", name("redis-queue"), "redis-cli", "dbsize")
    docker("kill", name("redis-queue")); docker("start", name("redis-queue"))
    after = wait("queue data", lambda: docker("exec", name("redis-queue"), "redis-cli", "dbsize"))
    docker("start", name("worker")); t = time.time(); [ready(i) for i in ids]; audit()
    return {"keysBefore": before, "keysAfter": after, "recoverySeconds": round(time.time() - t, 1)}
def queue_loss():
    docker("stop", name("worker")); ids = [upload(f"queue loss {n}") for n in range(3)]
    docker("rm", "-fv", name("redis-queue")); start_queue()
    docker("start", name("worker")); t = time.time(); [ready(i) for i in ids]; audit()
    return {"pendingJobs": 3, "rebuiltFromOutbox": True, "recoverySeconds": round(time.time() - t, 1)}
def cache_outage():
    docker("stop", "-t", "1", name("redis"))
    try:
        i = upload("cache outage"); ready(i); codes = [http("/documents")[0] for _ in range(10)]
        limited = []
        for _ in range(25): limited.append(http("/documents", "POST", {})[0])
        assert set(codes) == {200} and 429 in limited, (codes, limited)
    finally: docker("start", name("redis"))
    time.sleep(1); audit()
    return {"requestsServed": 10, "localLimitAppliedAfter": limited.index(429)}
def cache_eviction():
    wait("cache", lambda: docker("exec", name("redis"), "redis-cli", "ping") == "PONG"); reset_limits()
    cli = lambda *a: docker("exec", name("redis"), "redis-cli", *a)
    fill = "for i=1,6000 do redis.call('set','fill:'..ARGV[1]..':'..i,string.rep('x',1000)) end return 1"
    cli("config", "set", "maxmemory", "4mb")
    for _ in range(25): http("/documents", "POST", {})
    limited = http("/documents", "POST", {})[0]; cli("eval", fill, "0", "a"); cli("eval", fill, "0", "b")
    evicted = int([l for l in cli("info", "stats").splitlines() if l.startswith("evicted_keys")][0].split(":")[1])
    after = [http("/documents", "POST", {})[0] for _ in range(25)]
    assert evicted > 0 and limited == 429 and after.count(429) >= 5, (evicted, limited, after)
    cli("config", "set", "maxmemory", "64mb"); reset_limits()
    i = upload("cache eviction"); ready(i); audit(); reset_limits()
    return {"keysEvicted": evicted, "limitedBefore": True, "requestsAllowedBeforeLimitReturned": after.index(429)}
def mongo_outage():
    i = upload("mongo outage", 60); docker("stop", "-t", "5", name("mongo"))
    down = wait("unhealthy app", lambda: http("/healthz")[0] in (0, 503)); s = http("/documents", "POST", {"title": "x", "text": "y"}, timeout=30)[0]
    docker("start", name("mongo")); t = time.time(); wait("healthy", healthy); back = time.time() - t
    ready(i, 120); audit()
    return {"uploadDuringOutage": s, "healthySeconds": round(back, 1), "documentReadySeconds": round(time.time() - t, 1), "reportedDown": bool(down)}
def app_restart():
    docker("stop", name("worker")); i = upload("app restart"); docker("kill", name("app"))
    docker("start", name("app")); t = time.time(); wait("healthy", healthy); back = time.time() - t
    docker("start", name("worker")); ready(i); audit()
    return {"healthySeconds": round(back, 1), "documentReadySeconds": round(time.time() - t, 1), "sessionKept": http("/documents")[0] == 200}
def app_loss():
    before = len(json.loads(http("/documents")[1])); docker("rm", "-f", name("app")); t = time.time(); start_app(); wait("healthy", healthy)
    assert len(json.loads(http("/documents")[1])) == before
    return {"recreatedHealthySeconds": round(time.time() - t, 1), "documentsKept": before}
def worker_loss():
    stub(delay=600); i = upload("worker loss", 60); seen_state(i, {"embedding", "indexing"}); docker("rm", "-f", name("worker")); t = time.time(); stub(delay=0); start_worker(); ready(i, 300); audit()
    return {"recoverySeconds": round(time.time() - t, 1)}
def cancel_stages():
    out = {}
    for states in ({"queued"}, {"extracting", "chunking"}, {"embedding", "indexing"}):
        if states == {"queued"}: docker("stop", name("worker"))
        stub(delay=500); i = upload("cancel " + "-".join(sorted(states)), 60)
        try: at = seen_state(i, states, 10)
        except AssertionError: at = "not reached"
        s = http(f"/documents/{i}/cancel", "POST", {})[0]
        if states == {"queued"}: docker("start", name("worker"))
        stub(delay=0); time.sleep(3)
        final, left = status(i)["status"], mongo(f"return db.chunks.countDocuments({{documentId:ObjectId('{i}')}})")
        assert s in (200, 202) and final == "cancelled" and left == 0, (at, s, final, left)
        assert http(f"/documents/{i}/retry", "POST", {})[0] in (200, 202); ready(i); out[at] = "cancelled, then retried to ready"
    audit(); return out
def delete_during():
    stub(delay=600); i = upload("delete during", 60); at = seen_state(i, {"embedding", "indexing"}); s = http(f"/documents/{i}", "DELETE")[0]; stub(delay=0); time.sleep(4)
    assert s in (200, 204) and http(f"/documents/{i}/status")[0] == 404; audit()
    return {"deletedDuring": at, "leftovers": 0}
def gateway_restart():
    stub(delay=400); i = upload("gateway restart", 60); seen_state(i, {"embedding", "indexing"}); docker("kill", name("gateway")); time.sleep(3); docker("start", name("gateway")); t = time.time(); stub(delay=0); ready(i, 120); audit()
    return {"recoverySeconds": round(time.time() - t, 1)}
def upstream_failures():
    stub(fail=4); i = upload("upstream failures"); t = time.time(); ready(i, 180); audit()
    return {"failedCalls": 4, "recoverySeconds": round(time.time() - t, 1)}
def concurrent_uploads():
    out = {}
    for n in (1, 2, 4, 8):
        reset_limits(); acks, ids, codes = [], [], []
        def one(k):
            t = time.time(); s, b, _ = http("/documents", "POST", {"title": f"load {n}-{k}", "text": text(f"load {n}-{k}")}); acks.append((time.time() - t) * 1000); codes.append(s)
            if s == 202: ids.append(json.loads(b)["documentId"])
        t = time.time(); th = [threading.Thread(target=one, args=(k,)) for k in range(n)]; [x.start() for x in th]; [x.join() for x in th]
        assert codes == [202] * n, codes; [ready(i) for i in ids]; acks.sort()
        out[str(n)] = {"ackMsP50": round(acks[(n - 1) // 2]), "ackMsMax": round(acks[-1]), "allReadySeconds": round(time.time() - t, 1)}
    audit(); return out
def restore_after_loss():
    """Dump, lose the database, restore into a new one with an empty queue, and finish pending work."""
    docker("stop", name("worker")); pending = upload("pending at backup"); doc = [d for d in json.loads(http("/documents")[1])][0]
    before = mongo("const h=db.runCommand({dbHash:1}).collections;return {d:h.documents,c:h.chunks,n:db.documents.countDocuments()}")
    dump = subprocess.run(["docker", "exec", name("mongo"), "mongodump", "--quiet", "--db", "inframind", "--archive", "--gzip"], capture_output=True, check=True).stdout
    after_backup = upload("uploaded after backup"); docker("rm", "-fv", name("mongo"), name("redis-queue")); t = time.time(); start_mongo(); start_queue()
    wait("database", lambda: mongo("return db.runCommand({ping:1}).ok")); subprocess.run(["docker", "exec", "-i", name("mongo"), "mongorestore", "--quiet", "--archive", "--gzip"], input=dump, check=True)
    assert mongo("const h=db.runCommand({dbHash:1}).collections;return {d:h.documents,c:h.chunks,n:db.documents.countDocuments()}") == before
    restored = time.time() - t; docker("start", name("worker")); wait("healthy", healthy); ready(pending, 120); searchable = time.time() - t; audit()
    lost = http(f"/documents/{after_backup}/status")[0]; assert lost == 404
    return {"dumpBytes": len(dump), "restoredSeconds": round(restored, 1), "pendingJobReadySeconds": round(searchable, 1), "uploadAfterBackup": "lost, as the recovery point allows"}
def accidental_delete():
    d = json.loads(http("/documents")[1])[0]; i = d.get("_id") or d["id"]
    dump = subprocess.run(["docker", "exec", name("mongo"), "mongodump", "--quiet", "--db", "inframind", "--archive", "--gzip"], capture_output=True, check=True).stdout
    total = mongo("return db.documents.countDocuments()"); assert http(f"/documents/{i}", "DELETE")[0] in (200, 204); keep = upload("added after delete"); ready(keep); t = time.time()
    subprocess.run(["docker", "exec", "-i", name("mongo"), "mongorestore", "--quiet", "--archive", "--gzip", "--nsFrom", "inframind.*", "--nsTo", "recovered.*"], input=dump, check=True)
    mongo(f"const r=db.getSiblingDB('recovered'),id=ObjectId('{i}');db.chunks.insertMany(r.chunks.find({{documentId:id}}).toArray());db.documents.insertOne(r.documents.findOne({{_id:id}}));r.dropDatabase();return 1")
    assert mongo("return db.documents.countDocuments()") == total + 1 and status(i)["status"] == "ready"; audit()
    return {"restoredSeconds": round(time.time() - t, 1), "laterUploadKept": True}

SCENARIOS = {
    "worker_killed_extraction": kill_at("extraction", {"extracting", "chunking", "embedding"}, 200), "worker_killed_embedding": kill_at("embedding", {"embedding"}), "worker_killed_indexing": kill_indexing,
    "worker_container_loss": worker_loss, "queue_redis_outage": queue_outage, "queue_redis_restart_aof": queue_restart, "queue_redis_state_loss": queue_loss, "cache_redis_outage": cache_outage, "cache_eviction": cache_eviction,
    "mongodb_outage": mongo_outage, "app_restart_after_upload": app_restart, "app_container_loss": app_loss, "cancel_each_stage": cancel_stages, "delete_during_processing": delete_during, "gateway_restart": gateway_restart,
    "upstream_failures": upstream_failures, "concurrent_uploads": concurrent_uploads, "accidental_document_deletion": accidental_delete, "database_and_queue_loss_restore": restore_after_loss,
}
MONGO = docker("inspect", "-f", "{{.Image}}", "inframind-mongo-1")
results = {}
try:
    docker("network", "create", "--internal", P)
    start_mongo(); start_queue(); start_cache()
    start("ollama", args.image, "--memory", "128m", "--cpus", "0.3", cmd=("node", "-e", STUB))
    start("gateway", args.image, "--memory", "128m", *HARD, "-e", "GATEWAY_UPSTREAM_URL=http://ollama:11434", "-e", "GATEWAY_AUTH_TOKEN=drill", "-e", "GATEWAY_CIRCUIT_RESET_TIMEOUT_MS=3000", cmd=("node", "dist-server/gateway/index.js"))
    start_app(); start_worker(); wait("healthy", healthy, 60); login()
    for n in (args.only.split(",") if args.only else SCENARIOS):
        t = time.time()
        try: results[n] = {"pass": True, **SCENARIOS[n]()}
        except Exception as e:
            results[n] = {"pass": False, "error": f"{type(e).__name__}: {e}"[:400]}
            for s in ("mongo", "redis-queue", "redis", "gateway", "app", "worker"): docker("start", name(s), check=False)
            try: wait("healthy", healthy, 60); stub(delay=0, fail=0)
            except Exception: pass
        results[n]["scenarioSeconds"] = round(time.time() - t, 1); print(n, json.dumps(results[n]), flush=True)
finally:
    cs = docker("ps", "-aq", "--filter", f"name=^{P}-", check=False).split()
    if cs: docker("rm", "-fv", *cs, check=False)
    docker("network", "rm", P, check=False)
if args.out: open(args.out, "w").write(json.dumps({"image": args.image, "timings": args.timings, "results": results}, indent=2) + "\n")
bad = [n for n, r in results.items() if not r["pass"]]
print(f"FAILURE_DRILL passed={len(results) - len(bad)} failed={len(bad)} {bad or ''}")
sys.exit(1 if bad else 0)
