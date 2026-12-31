import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createChatCancelRegistry } from './workflows.js';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, '..');
const isoScript = path.join(repoRoot, 'deploy', 'check-inference-isolation.sh');
const deployScript = path.join(repoRoot, 'deploy', 'deploy-vps.sh');

function makeMockEnv(opts: {
  netMembers?: string[];
  ollamaPorts?: string;
  appUrl?: string;
  workerUrl?: string;
  liveImage?: string;
  liveId?: string;
  targetId?: string;
  targetArch?: string;
  failConfig?: boolean;
}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'inframind-rc17-'));
  const deployDir = path.join(dir, 'deploy');
  const mockBin = path.join(dir, 'bin');
  const stateFile = path.join(dir, 'state.json');
  execFileSync('mkdir', ['-p', deployDir, mockBin]);
  writeFileSync(path.join(dir, 'compose.yaml'), 'services:\n  app:\n    image: inframind-app:local\n');
  writeFileSync(
    path.join(deployDir, 'compose.oracle-4b-optimized.yaml'),
    [
      'services:',
      '  app:',
      `    image: "${opts.liveImage ?? 'inframind-app:rc16'}"`,
      '    mem_limit: 640m',
      '  worker:',
      `    image: "${opts.liveImage ?? 'inframind-app:rc16'}"`,
      '    mem_limit: 384m',
      '  gateway:',
      '    image: "inframind-app:rc10"',
      '',
    ].join('\n'),
  );
  writeFileSync(path.join(deployDir, '.env'), 'DUMMY=1\n');
  writeFileSync(stateFile, JSON.stringify({
    liveImage: opts.liveImage ?? 'inframind-app:rc16',
    liveId: opts.liveId ?? 'sha256:aaa',
    targetId: opts.targetId ?? 'sha256:bbb',
    targetArch: opts.targetArch ?? 'arm64',
    netMembers: opts.netMembers ?? ['inframind-ollama-1', 'inframind-gateway-1'],
    ollamaPorts: opts.ollamaPorts ?? '',
    appUrl: opts.appUrl ?? 'http://gateway:11435',
    workerUrl: opts.workerUrl ?? 'http://gateway:11435',
    failConfig: Boolean(opts.failConfig),
  }));

  const dockerMock = path.join(mockBin, 'docker');
  writeFileSync(dockerMock, `#!/usr/bin/env python3
import json, pathlib, re, sys
args = sys.argv[1:]
state_path = pathlib.Path(${JSON.stringify(stateFile)})
override = pathlib.Path(${JSON.stringify(path.join(deployDir, 'compose.oracle-4b-optimized.yaml'))})
state = json.loads(state_path.read_text())

if args[:2] == ['network', 'inspect']:
    print('\\n'.join(state['netMembers']))
elif args[0] == 'inspect':
    fmt = args[args.index('-f') + 1] if '-f' in args else args[args.index('--format') + 1]
    target = args[-1]
    if 'Ports' in fmt:
        print(state['ollamaPorts'])
    elif 'Config.Env' in fmt:
        url = state['appUrl'] if 'app' in target else state['workerUrl']
        print(f'OLLAMA_URL={url}')
    elif fmt == '{{.Config.Image}}':
        print(state['liveImage'])
    elif fmt == '{{.Image}}':
        print(state['liveId'])
    elif fmt == '{{.RestartCount}}':
        print('0')
    elif fmt == '{{.State.OOMKilled}}':
        print('false')
elif args[:2] == ['image', 'inspect']:
    fmt = args[args.index('-f') + 1]
    print(state['targetId'] if 'Id' in fmt else state['targetArch'])
elif args[0] == 'compose':
    if 'config' in args:
        sys.exit(1 if state['failConfig'] else 0)
    if 'up' in args:
        m = re.search(r'app:\\n\\s+image:\\s*"([^"]+)"', override.read_text())
        if m:
            state['liveImage'] = m.group(1)
            state['liveId'] = state['targetId']
            state_path.write_text(json.dumps(state))
        sys.exit(0)
elif args[0] == 'ps':
    print('NAMES\\tIMAGE\\tSTATUS')
elif args[0] == 'exec':
    print('0')
elif args[0] == 'stats':
    print('0.10%')
elif args[0] == 'logs':
    print('')
else:
    sys.exit(0)
`);
  chmodSync(dockerMock, 0o755);

  const curlMock = path.join(mockBin, 'curl');
  writeFileSync(curlMock, '#!/bin/sh\necho ok\n');
  chmodSync(curlMock, 0o755);

  return { dir, deployDir, dockerMock, curlMock, override: path.join(deployDir, 'compose.oracle-4b-optimized.yaml'), history: path.join(deployDir, 'history.jsonl'), lock: path.join(deployDir, '.deploy.lock') };
}

test('check-inference-isolation detects rogue clients, ports, bypass URLs, and requires exclusive flag', async () => {
  const clean = makeMockEnv({});
  try {
    const ok = await execFileAsync('bash', [isoScript, '--docker', clean.dockerMock, '--json']);
    assert.equal(JSON.parse(ok.stdout).ok, true);
  } finally {
    rmSync(clean.dir, { recursive: true, force: true });
  }

  const rogue = makeMockEnv({ netMembers: ['inframind-ollama-1', 'inframind-gateway-1', 'im-rc15-gateway'] });
  try {
    await assert.rejects(execFileAsync('bash', [isoScript, '--docker', rogue.dockerMock]));
    await assert.rejects(execFileAsync('bash', [isoScript, '--docker', rogue.dockerMock, '--allow-client', 'im-rc15-gateway']));
    const allowed = await execFileAsync('bash', [isoScript, '--docker', rogue.dockerMock, '--exclusive-window', '--allow-client', 'im-rc15-gateway', '--json']);
    assert.equal(JSON.parse(allowed.stdout).ok, true);
  } finally {
    rmSync(rogue.dir, { recursive: true, force: true });
  }

  const badPort = makeMockEnv({ ollamaPorts: '11434/tcp=[{"HostIp":"0.0.0.0","HostPort":"11434"}]' });
  try {
    await assert.rejects(execFileAsync('bash', [isoScript, '--docker', badPort.dockerMock]));
  } finally {
    rmSync(badPort.dir, { recursive: true, force: true });
  }

  const badUrl = makeMockEnv({ workerUrl: 'http://ollama:11434' });
  try {
    await assert.rejects(execFileAsync('bash', [isoScript, '--docker', badUrl.dockerMock]));
  } finally {
    rmSync(badUrl.dir, { recursive: true, force: true });
  }
});

test('deploy-vps.sh enforces flock, dirty checks, expected version, isolation, history, and rollback', async (t) => {
  try {
    execFileSync('which', ['flock'], { stdio: 'ignore' });
  } catch {
    t.skip('flock is not installed on this host (verified on Linux VPS)');
    return;
  }
  const env = makeMockEnv({});
  const baseEnv = {
    ...process.env,
    INFRAMIND_ROOT: env.dir,
    INFRAMIND_DEPLOY_DIR: env.deployDir,
    DEPLOY_LOCK_FILE: env.lock,
    DEPLOY_HISTORY_FILE: env.history,
    COMPOSE_OVERRIDE: env.override,
    COMPOSE_BASE: path.join(env.dir, 'compose.yaml'),
    COMPOSE_ENV_FILE: path.join(env.deployDir, '.env'),
    DOCKER_BIN: env.dockerMock,
    CURL_BIN: env.curlMock,
  };
  try {
    // 1. Dirty build without --allow-dirty is rejected.
    await assert.rejects(
      execFileAsync('bash', [deployScript, 'deploy', '--image', 'inframind-app:rc17', '--expected-current', 'inframind-app:rc16',
        '--expected-image-id', 'sha256:bbb', '--source-rev', 'abc123', '--dirty', '1', '--dirty-files', '5'], { env: baseEnv }),
      (err: { code?: number }) => err.code === 3,
    );

    // 2. Concurrent flock owner causes immediate exit 75.
    const holder = spawn('bash', [deployScript, 'bench-lock', '--reason', 'rc17-test', '--', 'sleep', '30'], { env: baseEnv, detached: true });
    await new Promise<void>(resolve => holder.stdout.on('data', chunk => { if (String(chunk).includes('Acquired')) resolve(); }));
    try {
      await assert.rejects(
        execFileAsync('bash', [deployScript, 'deploy', '--image', 'inframind-app:rc17', '--expected-current', 'inframind-app:rc16',
          '--expected-image-id', 'sha256:bbb', '--source-rev', 'abc123', '--dirty', '0'], { env: baseEnv }),
        (err: { code?: number; stderr?: string }) => err.code === 75 && /already held/.test(err.stderr ?? ''),
      );
    } finally {
      // The wrapped command inherits the lock and keeps it, so stop the whole process group.
      const closed = new Promise(resolve => holder.once('close', resolve));
      process.kill(-holder.pid!, 'SIGTERM');
      await closed;
    }

    // 3. Expected-current mismatch aborts (exit 4) and logs history.
    await assert.rejects(
      execFileAsync('bash', [deployScript, 'deploy', '--image', 'inframind-app:rc17', '--expected-current', 'inframind-app:wrong',
        '--expected-image-id', 'sha256:bbb', '--source-rev', 'abc123', '--dirty', '0'], { env: baseEnv }),
      (err: { code?: number }) => err.code === 4,
    );

    // Low disk aborts before anything changes.
    const before = readFileSync(env.override, 'utf8');
    await assert.rejects(
      execFileAsync('bash', [deployScript, 'deploy', '--image', 'inframind-app:rc17', '--expected-current', 'inframind-app:rc16',
        '--expected-image-id', 'sha256:bbb', '--source-rev', 'abc123', '--dirty', '0'], { env: { ...baseEnv, DEPLOY_MIN_FREE_MIB: '999999999' } }),
      (err: { code?: number }) => err.code === 8,
    );
    assert.equal(readFileSync(env.override, 'utf8'), before);

    // 4. Clean deploy updates only app/worker, preserves gateway, writes backup + history.jsonl.
    const out = await execFileAsync('bash', [deployScript, 'deploy', '--image', 'inframind-app:rc17', '--expected-current', 'inframind-app:rc16',
      '--expected-image-id', 'sha256:bbb', '--source-rev', 'abc123', '--dirty', '1', '--dirty-files', '2', '--allow-dirty', '--notes', 'unit-test'], { env: baseEnv });
    assert.match(out.stdout, /DEPLOYED: inframind-app:rc17/);
    const updatedYaml = readFileSync(env.override, 'utf8');
    assert.match(updatedYaml, /app:\n\s+image: "inframind-app:rc17"/);
    assert.match(updatedYaml, /worker:\n\s+image: "inframind-app:rc17"/);
    assert.match(updatedYaml, /gateway:\n\s+image: "inframind-app:rc10"/);

    const rows = readFileSync(env.history, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, 'aborted_version_mismatch');
    assert.equal(rows[1].status, 'deployed');
    assert.equal(rows[1].dirty, true);
    assert.equal(rows[1].dirtyFiles, 2);
    assert.ok(existsSync(rows[1].backupFile));

    // A release that fails its health check is recorded, with the rollback command.
    writeFileSync(path.join(env.dir, 'bad-curl'), '#!/bin/sh\nexit 22\n', { mode: 0o755 });
    await assert.rejects(
      execFileAsync('bash', [deployScript, 'deploy', '--image', 'inframind-app:bad', '--expected-current', 'inframind-app:rc17',
        '--expected-image-id', 'sha256:bbb', '--source-rev', 'abc123', '--dirty', '0'], { env: { ...baseEnv, CURL_BIN: path.join(env.dir, 'bad-curl') } }),
      (err: { code?: number; stderr?: string }) => err.code === 9 && /rollback --backup/.test(err.stderr ?? ''),
    );
    assert.equal(JSON.parse(readFileSync(env.history, 'utf8').trim().split('\n').at(-1)!).status, 'failed_verify');

    // 5. Rollback restores rc16 cleanly and logs history.
    const rb = await execFileAsync('bash', [deployScript, 'rollback', '--backup', rows[1].backupFile, '--expected-current', 'inframind-app:bad'], { env: baseEnv });
    assert.match(rb.stdout, /ROLLED_BACK: inframind-app:rc16/);
    assert.match(readFileSync(env.override, 'utf8'), /app:\n\s+image: "inframind-app:rc16"/);
  } finally {
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test('createChatCancelRegistry separates user stops from disconnects, enforces owner scope, and reconciles races', () => {
  const reg = createChatCancelRegistry(2, 1000);
  let aborted = false;
  assert.equal(reg.register('id-1', 'owner-a', () => { aborted = true; }), true);
  assert.equal(reg.register('id-2', 'owner-b', () => {}), true);
  assert.equal(reg.register('id-3', 'owner-a', () => {}), false); // bounded maxEntries=2

  // Cross-tenant stop must be ignored.
  assert.deepEqual(reg.requestStop('id-1', 'owner-b'), { status: 'missing' });
  assert.equal(aborted, false);

  // Same-owner live stop aborts immediately.
  assert.deepEqual(reg.requestStop('id-1', 'owner-a'), { status: 'aborted' });
  assert.equal(aborted, true);
  reg.unregister('id-1');

  // Race: socket closed first, cancel call arrives slightly after.
  reg.recordDisconnected('id-race', 'owner-a', 'op-123');
  assert.deepEqual(reg.requestStop('id-race', 'owner-b'), { status: 'missing' });
  assert.deepEqual(reg.requestStop('id-race', 'owner-a'), { status: 'reconcile', opId: 'op-123' });
  assert.deepEqual(reg.requestStop('id-race', 'owner-a'), { status: 'missing' });

  // Expired entries are pruned and ignored.
  reg.recordDisconnected('id-expired', 'owner-a', 'op-old', Date.now() - 5000);
  assert.deepEqual(reg.requestStop('id-expired', 'owner-a'), { status: 'missing' });
});
