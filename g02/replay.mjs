import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { containerRunner, delegatedScope, InfrastructureError, runtimeEvidence } from './container.mjs';
import { grade, gradeUploaded, graderRoot, loadPackages, registeredSource, sha256 } from './grade.mjs';

const expectedHashes = {
  'A round': 'afa8c9dd66a0bb65bf674e1ccca0b85bf3254491576522dabfd633f85186c9de',
  'A no-winner': 'bbddb16bed0fe29cee58dbb56b619725a3d039551ead1d0c420c034acc074ea2',
  'B round': 'bc7b126b811fb7c752233c595f7003efad324400244e8e53701cde9a7adb4aa0',
  'B no-winner': '0512a9c6074228bcd661b8d32fc5b193438de7303b85de855e44c2683490cfb3',
};
const packRoot = graderRoot();
const encode = source => Buffer.from(source).toString('base64');
const json = value => JSON.stringify(value, null, 2) + '\n';

async function probes(pack, run, dir) {
  const { runtime, limits } = pack.manifest;
  const canary = join(dir, 'host-only.canary');
  await writeFile(canary, 'Synthetic boundary marker\n', { mode: 0o600, flag: 'wx' });

  const kernel = await run({ profile: true, canary });
  assert.equal(kernel.status, 'ok');
  assert.deepEqual(kernel.actual, {
    node: runtime.version, arch: 'x64', uid: 65534, capabilityMask: '0000000000000000',
    noNewPrivileges: '1', seccomp: '2', interfaces: ['lo'], socketDenied: true, rootReadonly: true,
    socketVisible: false, canaryFileVisible: false, hostEnvVisible: false,
    cpuLimit: ['1', '2'],
    cgroup: { 'cpu.max': '100000 100000', 'memory.max': String(limits.memoryBytesPerCase),
      'memory.swap.max': '0', 'memory.oom.group': '1', 'pids.max': '24' },
  });

  const source = (text, input = null) => run({ source: encode(text), input });
  const boundary = await source('export const solve = input => [input, typeof process, typeof fetch, typeof require, typeof Buffer];', { value: 3 });
  assert.deepEqual(boundary.actual, [{ value: 3 }, 'undefined', 'undefined', 'undefined', 'undefined']);
  assert.equal((await source('import "node:fs"; export const solve=()=>null;')).status, 'invalid-module');
  assert.equal((await source('export const solve=()=>import("node:net");')).status, 'exception');
  assert.equal((await source('export const absence=1;')).status, 'invalid-module');
  assert.equal((await source('export const solve=()=>undefined;')).status, 'invalid-return');
  assert.equal((await source('export const solve=()=>{throw new Error("test");};')).status, 'exception');

  const counter = 'let seen = 0; export const solve = () => ++seen;';
  const first = await source(counter);
  const second = await source(counter);
  assert.equal(first.actual, 1);
  assert.equal(second.actual, 1);
  assert.notEqual(first.detail.container, second.detail.container);

  const cpu = await source('export function solve(){while(true) {}}');
  assert.equal(cpu.status, 'CPU_LIMIT');
  assert.ok(cpu.detail.exitCode === 152 || cpu.detail.signal === 'SIGXCPU');
  assert.ok(cpu.detail.chargedCpuMicroseconds >= 990000 && cpu.detail.chargedCpuMicroseconds < 1250000);
  const wall = await source('export function solve(){return new Promise(()=>{});}');
  assert.equal(wall.status, 'WALL_LIMIT');
  assert.ok(wall.detail.limitTriggeredAtMilliseconds >= 1900 && wall.detail.limitTriggeredAtMilliseconds < 2200);
  assert.ok(wall.detail.milliseconds < 2400, 'Wall kill completed after ' + wall.detail.milliseconds + ' ms');
  const memory = await source('export function solve(){const a=[];for(let i=0;i<48;i++)a.push(new Uint8Array(8*1024*1024).fill(i+1));return null;}');
  assert.equal(memory.status, 'MEMORY_LIMIT');
  assert.equal(memory.detail.oomKilled, true);

  const framing = Buffer.byteLength(JSON.stringify({ status: 'ok', actual: '' }));
  const exact = 'export const solve=count=>"x".repeat(count);';
  const within = await source(exact, limits.stdoutBytesPerCase - framing);
  assert.equal(within.status, 'ok');
  assert.equal(within.detail.stdoutBytes, limits.stdoutBytesPerCase);
  const output = await source(exact, limits.stdoutBytesPerCase - framing + 1);
  assert.equal(output.status, 'OUTPUT_LIMIT');
  assert.equal(output.detail.stdoutBytes, limits.stdoutBytesPerCase + 1);

  const sourcePath = join(dir, 'solution.mjs');
  const valid = Buffer.from('export const solve=()=>null;'.padEnd(limits.sourceBytes));
  const invalid = Buffer.concat([valid, Buffer.from(' ')]);
  await writeFile(sourcePath, valid, { mode: 0o600, flag: 'wx' });
  assert.equal((await registeredSource(sourcePath, sha256(valid), limits.sourceBytes)).reason, null);
  assert.equal((await source(valid)).status, 'ok');
  await writeFile(sourcePath, invalid);
  assert.equal((await registeredSource(sourcePath, sha256(invalid), limits.sourceBytes)).reason, 'Source exceeds the registered byte limit');
  await assert.rejects(registeredSource(sourcePath, sha256(valid), limits.sourceBytes), InfrastructureError);
  await assert.rejects(registeredSource(join(dir, 'missing', 'solution.mjs'), sha256(valid), limits.sourceBytes), InfrastructureError);
  await assert.rejects(runtimeEvidence({ ...runtime, image: 'node@sha256:' + '0'.repeat(64) }), InfrastructureError);

  return {
    kernel: kernel.actual,
    sourceBytes: { accepted: valid.length, rejected: invalid.length },
    cpu: cpu.detail,
    wall: wall.detail,
    memory: memory.detail,
    output: { accepted: within.detail.stdoutBytes, rejected: output.detail.stdoutBytes },
    freshCaseContainers: [first.detail.container, second.detail.container],
    gatedFailures: ['missing source', 'modified source', 'missing pinned image'],
    rejectedModules: ['external imports', 'missing solve export'],
    invalidReturnsAndExceptions: 'case failures',
  };
}

const summarize = report => {
  const row = item => ({
    wallet: item.wallet, sourceSha256: item.sourceSha256, rank: item.rank, publicPassed: item.publicPassed, finalPassed: item.finalPassed,
    sourceBytes: item.sourceBytes, reason: item.reason, position: item.position,
  });
  return {
    reportSha256: report.reportSha256, status: report.status, winner: report.winner,
    leaderboard: report.leaderboard.map(row), disqualified: report.disqualified.map(row),
  };
};

async function cleanRunner(dir, limitsOnly, registeredFile) {
  const packages = await loadPackages(packRoot);
  const profile = packages[0].manifest;
  assert.deepEqual(packages[1].manifest.runtime, profile.runtime);
  assert.deepEqual(packages[1].manifest.limits, profile.limits);
  const runtime = await runtimeEvidence(profile.runtime);
  const sandbox = containerRunner(profile.runtime, profile.limits, await delegatedScope(dir));
  const containers = new Set();
  const run = async packet => {
    const result = await sandbox(packet);
    assert.ok(!containers.has(result.detail.container), 'A case container was reused');
    containers.add(result.detail.container);
    return result;
  };
  const packet = registeredFile ? await readFile(registeredFile) : null;
  const limits = packet ? undefined : await probes(packages[0], run, dir);
  if (limits) process.stderr.write('Resource and isolation probes passed in ' + basenameForLabel(dir) + '\n');
  const reports = {};
  const caseCounts = {};
  if (packet) {
    const snapshot = JSON.parse(packet);
    const pack = packages.find(item => item.manifest.bounty === snapshot.package);
    if (!pack) throw new InfrastructureError('Unapproved package in the registration snapshot');
    const report = await gradeUploaded(pack, snapshot, run);
    const tag = pack.manifest.round + ' registered';
    reports[tag] = summarize(report);
    caseCounts[tag] = containers.size;
  } else if (!limitsOnly) {
    for (const pack of packages) {
      for (const scenario of ['round', 'no-winner']) {
        const tag = pack.manifest.round + ' ' + scenario;
        const count = containers.size;
        const report = await grade(pack, new URL('controls/' + scenario + '.json', pack.directory), run);
        assert.equal(report.reportSha256, expectedHashes[tag], 'Unexpected canonical report for ' + tag);
        caseCounts[tag] = containers.size - count;
        reports[tag] = summarize(report);
        process.stderr.write('Replayed ' + tag + ' in ' + basenameForLabel(dir) + ' (' + caseCounts[tag] + ' cases)\n');
      }
    }
  }
  await writeFile(join(dir, 'runner.json'), json({
    runner: basenameForLabel(dir), runtime, limits, reports, caseCounts, uniqueContainers: containers.size,
    requestSha256: packet ? sha256(packet) : undefined,
    manifests: packages.map(pack => ({
      round: pack.manifest.round, manifestSha256: pack.digest, suiteCommitment: pack.manifest.finalSuite.commitmentSha256,
    })),
  }), { mode: 0o600, flag: 'wx' });
}

function basenameForLabel(path) {
  return path.split(/[\\/]/).at(-1);
}

async function main() {
  const [action, path, mode, input] = process.argv.slice(2);
  if (action === '--runner' && path) return cleanRunner(path, mode === '--limits-only', mode === '--registered' ? input : undefined);
  assert.ok(action === '--compare' && path && ['limits', 'replay', 'registered'].includes(mode),
    'Run the Linux preflight through g02/linux-replay.sh.');
  const limitsOnly = mode === 'limits';
  const evidenceDir = resolve(path);
  const snapshots = await Promise.all((limitsOnly ? ['runner-a'] : ['runner-a', 'runner-b'])
    .map(async name => JSON.parse(await readFile(join(evidenceDir, name, 'runner.json'), 'utf8'))));
  if (!limitsOnly) {
    assert.equal(snapshots[0].requestSha256, snapshots[1].requestSha256);
    assert.deepEqual(snapshots[0].reports, snapshots[1].reports);
    assert.deepEqual(snapshots[0].caseCounts, snapshots[1].caseCounts);
    assert.deepEqual(snapshots[0].manifests, snapshots[1].manifests);
    assert.deepEqual(snapshots[0].runtime, snapshots[1].runtime);
  }
  const summary = {
    status: limitsOnly ? 'LIMITS_ONLY' : 'PASS_LOCAL', mode, requestSha256: snapshots[0].requestSha256,
    hostBootId: (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim(),
    evidenceDir,
    runtime: snapshots[0].runtime,
    manifests: snapshots[0].manifests,
    reports: snapshots[0].reports,
    caseCounts: snapshots[0].caseCounts,
    runners: snapshots.map(item => ({ name: item.runner, uniqueContainers: item.uniqueContainers, limits: item.limits })),
  };
  await writeFile(join(evidenceDir, 'summary.json'), json(summary), { mode: 0o600, flag: 'wx' });
  process.stdout.write(json(summary));
}

try { await main(); }
catch (error) {
  process.stderr.write('REVIEW_BLOCKED ' + error.message + '\n');
  process.exitCode = 1;
}
