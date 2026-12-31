import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

const deploy = path.resolve(import.meta.dirname, '..', 'deploy');
const has = (tool: string) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0;
const openssl = ['/opt/homebrew/opt/openssl/bin/openssl', 'openssl'].find(bin => /^OpenSSL [3-9]/.test(spawnSync(bin, ['version']).stdout?.toString() ?? ''));

function sandbox(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'inframind-ops-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mock = (name: string, body: string) => {
    const file = path.join(dir, name);
    writeFileSync(file, body);
    chmodSync(file, 0o755);
    return file;
  };
  const run = (script: string, args: string[], env: Record<string, string>) => {
    const r = spawnSync('bash', [path.join(deploy, script), ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  return { dir, mock, run };
}

test('image cleanup keeps live and rollback images and needs the reviewed plan id', t => {
  const { dir, mock, run } = sandbox(t);
  const image = (n: number, tags: string[], layers: string[]) => ({ Id: `sha256:${n}`, RepoTags: tags, RootFS: { Layers: layers } });
  const images = [
    image(1, ['inframind-app:final'], ['base', 'a1']),
    image(2, ['inframind-app:rc18'], ['base', 'a2']),
    image(3, ['inframind-app:rc17'], ['base', 'a3']),
    image(4, ['inframind-app:rc16'], ['base', 'a4']),
    image(5, ['inframind-app:rc10'], ['base', 'a5']),
    image(6, ['inframind-app:rc9', 'elsewhere:keep'], ['base', 'a6']),
    image(7, ['inframind-app:rc8'], ['base', 'a7']),
    image(8, ['study-atlas:latest'], ['base', 'a8']),
    image(9, ['mongo:8.0'], ['m1']),
  ];
  writeFileSync(path.join(dir, 'images.json'), JSON.stringify(images));
  const log = path.join(dir, 'removed');
  const docker = mock('docker', `#!/usr/bin/env python3
import json,sys
a=sys.argv[1:]; I=json.load(open(${JSON.stringify(path.join(dir, 'images.json'))}))
if a[0]=='images': print('\\n'.join(i['Id'] for i in I))
elif a[:2]==['image','inspect']: print(json.dumps([i for i in I if i['Id'] in a]))
elif a[0]=='ps': print('c1\\nc2')
elif a[0]=='inspect': print(json.dumps([{'Image':'sha256:1','Name':'/inframind-app-1'},{'Image':'sha256:5','Name':'/inframind-gateway-1'}]))
elif a[0]=='history':
    print('100|own'); print('0|env'); print('1000|base')
elif a[0]=='rmi': open(${JSON.stringify(log)},'a').write(a[-1]+'\\n')
`);
  const override = path.join(dir, 'compose.oracle-4b-optimized.yaml');
  writeFileSync(override, 'services:\n  app:\n    image: "inframind-app:final"\n');
  writeFileSync(`${override}.bak-pre-20270101T000000Z`, 'services:\n  app:\n    image: "inframind-app:rc18"\n');
  writeFileSync(path.join(dir, 'history.jsonl'), ['rc16', 'rc17', 'rc18', 'final'].map(v => JSON.stringify({ status: 'deployed', image: `inframind-app:${v}` })).join('\n'));
  const env = { DOCKER_BIN: docker, INFRAMIND_DEPLOY_DIR: dir };

  const dry = run('cleanup-inframind-images.sh', [], env);
  assert.equal(dry.code, 0, dry.err);
  const plan = JSON.parse(dry.out.slice(0, dry.out.indexOf('DRY_RUN')));
  assert.deepEqual(Object.keys(plan.keep).sort(), ['final', 'rc10', 'rc16', 'rc17', 'rc18'].map(v => `inframind-app:${v}`));
  assert.deepEqual(plan.remove, ['inframind-app:rc8', 'inframind-app:rc9']);
  // rc9 also carries another repository's tag, so only rc8's own layer is reclaimed.
  assert.equal(plan.estimatedReclaimableBytes, 100);
  assert.equal(existsSync(log), false);

  assert.equal(run('cleanup-inframind-images.sh', ['--execute', 'stale'], env).code, 4);
  assert.equal(run('cleanup-inframind-images.sh', ['--keep-previous', '1'], env).code, 2);
  assert.equal(existsSync(log), false);
  if (!has('flock')) return;
  assert.equal(run('cleanup-inframind-images.sh', ['--execute', plan.planId], env).code, 0);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), plan.remove);
});

test('health check reports each operational failure with the right severity', t => {
  const { dir, mock, run } = sandbox(t);
  const state = path.join(dir, 'state.json');
  const healthy = {
    gateway: { ready: true, circuit: 'CLOSED' },
    worker: { worker: { running: true }, queue: { waiting: 0 }, redisQueue: { ready: true, aofLastWriteStatus: 'ok', aofCurrentSizeBytes: 1 } },
    age: 0, restarts: 0, curl: 0, disk: 50, backup: { ok: true },
  };
  const docker = mock('docker', `#!/usr/bin/env python3
import json,sys
a=sys.argv[1:]; s=json.load(open(${JSON.stringify(state)}))
if a[0]=='inspect': print('running', s['restarts'], 'false', a[-1])
elif 'gateway' in a[1]: print(json.dumps(s['gateway']))
elif 'worker' in a[1]: print(json.dumps(s['worker']))
else: print(s['age'])
`);
  const curl = mock('curl', `#!/usr/bin/env python3\nimport json,sys\nsys.exit(json.load(open(${JSON.stringify(state)}))['curl'])\n`);
  const backup = mock('backup', `#!/usr/bin/env python3\nimport json,sys\nb=json.load(open(${JSON.stringify(state)}))['backup']\nprint(json.dumps(b,indent=2));sys.exit(0 if b['ok'] else 1)\n`);
  mock('df', `#!/usr/bin/env python3\nimport json\nprint('h');print('/dev/x 1 1 9999',str(json.load(open(${JSON.stringify(state)}))['disk'])+'%','/')\n`);
  const check = (change: object) => {
    rmSync(path.join(dir, 'health'), { recursive: true, force: true });
    writeFileSync(state, JSON.stringify({ ...healthy, ...change }));
    return run('check-health.sh', [], { DOCKER_BIN: docker, CURL_BIN: curl, BACKUP_SCRIPT: backup, INFRAMIND_HEALTH_DIR: path.join(dir, 'health'), PATH: `${dir}:${process.env.PATH}` });
  };
  const cases: Array<[object, number, RegExp]> = [
    [{}, 0, /RESULT: healthy/],
    [{ disk: 85 }, 1, /WARN: disk 85%/],
    [{ disk: 93, backup: { ok: false, offServer: false } }, 2, /CRIT: disk[\s\S]*WARN: latest backup is only on this server/],
    [{ backup: { ok: false } }, 2, /CRIT: backup is missing, stale or failing/],
    [{ curl: 7 }, 2, /CRIT: app or MongoDB is down/],
    [{ gateway: { ready: false, circuit: 'OPEN' } }, 2, /CRIT: gateway circuit breaker is open/],
    [{ gateway: {} }, 2, /CRIT: gateway is unreachable/],
    [{ worker: {} }, 2, /CRIT: worker is stopped/],
    [{ worker: { ...healthy.worker, queue: { waiting: 30 } } }, 1, /WARN: queue depth 30/],
    [{ worker: { ...healthy.worker, redisQueue: { ready: false } } }, 2, /CRIT: queue Redis is unavailable/],
    [{ age: 5000 }, 1, /WARN: oldest unfinished document has waited 5000s/],
    [{ age: 'x' }, 2, /CRIT: MongoDB cannot be queried/],
    [{ restarts: 4 }, 2, /restarted 4 times since the last check/],
  ];
  for (const [change, code, text] of cases) {
    const r = check(change);
    assert.equal(r.code, code, JSON.stringify(change) + r.out + r.err);
    assert.match(r.out, text);
  }
});

function keys(dir: string) {
  execFileSync(openssl!, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=test'], { stdio: 'ignore' });
}

const linux = process.platform === 'linux' && has('flock') && Boolean(openssl);
test('backup encrypts, uploads, resumes writers and refuses damaged archives', { skip: !linux && 'needs Linux with flock' }, t => {
  const { dir, mock, run } = sandbox(t);
  keys(dir);
  for (const d of ['deploy', 'store', 'bucket']) mkdirSync(path.join(dir, d));
  writeFileSync(path.join(dir, 'deploy', '.env'), 'SECRET=never-in-plaintext\n');
  writeFileSync(path.join(dir, 'url'), 'https://example.invalid/p/token/n/ns/b/bk/o/\n');
  const calls = path.join(dir, 'calls');
  const docker = mock('docker', `#!/usr/bin/env python3
import os,sys
a=sys.argv[1:]; p=${JSON.stringify(path.join(dir, 'paused-'))}
open(${JSON.stringify(calls)},'a').write(' '.join(a[:3]).split('\\n')[0]+'\\n')
if a[0]=='pause': open(p+a[1],'w').close()
elif a[0]=='unpause':
    for c in a[1:]:
        if os.path.exists(p+c): os.remove(p+c)
elif a[0]=='ps': print('inframind-app-1')
elif a[0]=='inspect' and 'Paused' in a[2]: print('true' if os.path.exists(p+a[-1]) else 'false')
elif a[0]=='inspect': print('/inframind-app-1|inframind-app:x|sha256:1')
elif a[0]=='exec' and 'mongosh' in a: print('{"counts":{"documents":2},"hashes":{"documents":"h"}}')
elif a[0]=='exec' and 'ollama' in a: print('model')
elif a[0]=='exec':
    if os.environ.get('DUMP_FAILS'): sys.exit(1)
    print('dump')
`);
  const curl = mock('curl', `#!/usr/bin/env python3
import base64,hashlib,os,sys
url=sys.stdin.read().split('"')[1]; a=sys.argv
assert 'token' not in ' '.join(a)
data=open(a[a.index('--upload-file')+1],'rb').read()
if os.environ.get('UPLOAD_FAILS'): print('503',end=''); sys.exit(0)
open(${JSON.stringify(path.join(dir, 'bucket'))}+'/'+url.rsplit('/',1)[1],'wb').write(data)
md5='bad' if os.environ.get('UPLOAD_CORRUPT') else base64.b64encode(hashlib.md5(data).digest()).decode()
open(a[a.index('-D')+1],'w').write('HTTP/1.1 200 OK\\r\\nopc-content-md5: '+md5+'\\r\\n')
print('200',end='')
`);
  const store = path.join(dir, 'store');
  const env = {
    DOCKER_BIN: docker, CURL_BIN: curl, OPENSSL_BIN: openssl!, INFRAMIND_ROOT: dir, INFRAMIND_BACKUP_DIR: store,
    BACKUP_RECIPIENT_CERT: path.join(dir, 'cert.pem'), BACKUP_UPLOAD_URL_FILE: path.join(dir, 'url'),
    BACKUP_VERIFY_RESTORE: 'never', BACKUP_RETRIES: '1', BACKUP_RETRY_WAIT_SEC: '0', BACKUP_MIN_FREE_MIB: '1',
  };
  const stillPaused = () => readdirSync(dir).filter(f => f.startsWith('paused-'));

  for (const failure of ['DUMP_FAILS', 'UPLOAD_FAILS', 'UPLOAD_CORRUPT']) {
    const r = run('backup-inframind.sh', ['run'], { ...env, [failure]: '1' });
    assert.equal(r.code, 1, failure + r.err);
    assert.deepEqual(stillPaused(), []);
    assert.deepEqual(readdirSync(path.join(store, 'archives')), []);
    assert.deepEqual(readdirSync(path.join(store, 'tmp')), []);
    assert.equal(run('backup-inframind.sh', ['status'], env).code, 1);
  }
  const good = run('backup-inframind.sh', ['run'], env);
  assert.equal(good.code, 0, good.err);
  assert.match(good.out, /BACKUP_OK .*offServer=true/);
  assert.deepEqual(stillPaused(), []);
  assert.equal(run('backup-inframind.sh', ['status'], env).code, 0);
  const uploaded = readdirSync(path.join(dir, 'bucket')).filter(f => f.endsWith('.cms')).at(-1)!;
  const archive = path.join(dir, 'bucket', uploaded);
  assert.equal(readFileSync(archive).includes('never-in-plaintext'), false);

  const decrypt = (file: string, out: string) => run('decrypt-backup.sh', [file, path.join(dir, 'key.pem'), path.join(dir, out)], { OPENSSL_BIN: openssl! });
  const opened = decrypt(archive, 'opened');
  assert.equal(opened.code, 0, opened.err);
  assert.equal(readFileSync(path.join(dir, 'opened/payload/config/.env'), 'utf8'), 'SECRET=never-in-plaintext\n');
  const bytes = readFileSync(archive);
  bytes[bytes.length - 40]! ^= 1;
  writeFileSync(archive, bytes);
  assert.equal(decrypt(archive, 'damaged').code, 1);
  assert.equal(existsSync(path.join(dir, 'damaged')), false);

  // Interrupted run: the next command must release the app.
  writeFileSync(path.join(store, '.paused'), '');
  writeFileSync(path.join(dir, 'paused-inframind-app-1'), '');
  assert.equal(run('backup-inframind.sh', ['resume'], env).code, 0);
  assert.deepEqual(stillPaused(), []);

  // Retention keeps the newest and the last verified backup even after a long gap.
  const archives = path.join(store, 'archives');
  for (let d = 1; d <= 28; d++) writeFileSync(path.join(archives, `inframind-202501${String(d).padStart(2, '0')}T000000Z.tar.cms`), '');
  assert.equal(run('backup-inframind.sh', ['prune'], env).code, 0);
  const left = readdirSync(archives).filter(f => f.endsWith('.cms')).sort();
  assert.ok(left.length >= 7 && left.length <= 11, String(left.length));
  assert.ok(left.includes(JSON.parse(readFileSync(path.join(store, 'last-success.json'), 'utf8')).backupId + '.tar.cms'));
});
