import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rmdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const worker = await readFile(new URL('./worker.mjs', import.meta.url), 'utf8');
const filterProgram = fileURLToPath(new URL('./filter.py', import.meta.url));
export const runtimeRoot = resolve(process.env.G02_RUNTIME_ROOT ?? '.local/g02-runtime');
const rootfs = join(runtimeRoot, 'node-rootfs');
const bwrap = join(runtimeRoot, 'bwrap/usr/bin/bwrap');
const nodeFile = join(rootfs, 'usr/local/bin/node');
const ready = 'G02_READY\n';
const nodeHash = '41a74efb34cbde5c7632cdac0cf8bd1a14d0b8d73dc1e82755014d9a9ce70f5c';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = async path => (await readFile(path, 'utf8')).trim();

export class InfrastructureError extends Error {}

function digestOfRegistryFile(bytes, expected) {
  if (hash(bytes) === expected) return true;
  return bytes.at(-1) === 10 && hash(bytes.subarray(0, -1)) === expected;
}

export async function runtimeEvidence(runtime) {
  try {
    const manifestBytes = await readFile(join(runtimeRoot, 'oci-manifest.json'));
    const configBytes = await readFile(join(runtimeRoot, 'runtime-config.json'));
    const manifest = JSON.parse(manifestBytes);
    const config = JSON.parse(configBytes);
    const exact = runtime.image.split('@sha256:')[1];
    if (process.platform !== 'linux' || config.os + '/' + config.architecture !== runtime.platform ||
        !digestOfRegistryFile(manifestBytes, exact) ||
        !digestOfRegistryFile(configBytes, manifest.config.digest.replace('sha256:', '')) ||
        hash(await readFile(nodeFile)) !== nodeHash) {
      throw new Error('The checked OCI metadata or extracted Node binary differs from the pinned runtime');
    }
    const version = (await exec(bwrap, ['--version'], { timeout: 5000 })).stdout.trim();
    return { image: runtime.image, imageId: manifest.config.digest, nodeSha256: nodeHash,
      engine: version + ' with Linux cgroup v2', platform: runtime.platform, cgroups: 2 };
  } catch (error) {
    throw new InfrastructureError('Pinned runtime is unavailable: ' + error.message);
  }
}

export async function delegatedScope(dir) {
  const line = (await read('/proc/self/cgroup')).split('\n').find(item => item.startsWith('0::/'));
  if (!line || process.getuid() === 0 || basename(line) !== process.env.G02_SCOPE ||
      !line.startsWith('0::/agent-island-g02-')) {
    throw new InfrastructureError('Preflight requires a fresh delegated user cgroup');
  }
  const base = join('/sys/fs/cgroup', line.slice(3));
  const supervisor = join(base, 'supervisor');
  await mkdir(supervisor);
  await writeFile(join(supervisor, 'cgroup.procs'), String(process.pid));
  const controllers = (await read(join(base, 'cgroup.controllers'))).split(/\s+/);
  if (!['cpu', 'memory', 'pids'].every(name => controllers.includes(name))) {
    throw new InfrastructureError('The delegated cgroup lacks a required controller');
  }
  await writeFile(join(base, 'cgroup.subtree_control'), '+cpu +memory +pids');
  const filter = join(dir, 'sandbox.bpf');
  await exec('/usr/bin/python3', [filterProgram, filter], { timeout: 5000 });
  return { base, filter };
}

function execute(cgroup, filterFd, packet, limits) {
  const args = ['-ceu', 'printf "%s\n" "$$" > "$1/cgroup.procs"; shift; exec "$@"',
    'g02-case', cgroup, '/usr/bin/prlimit', '--cpu=1:2', '--core=0:0', '--',
    '/usr/bin/setpriv', '--no-new-privs', bwrap,
    '--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session', '--clearenv',
    '--uid', '65534', '--gid', '65534', '--cap-drop', 'ALL', '--ro-bind', rootfs, '/',
    '--proc', '/proc', '--dev', '/dev', '--chdir', '/', '--seccomp', '3', '--',
    '/usr/local/bin/node', '--no-warnings', '--experimental-vm-modules', '--max-old-space-size=192',
    '--input-type=module', '--eval', worker,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', args, { stdio: ['pipe', 'pipe', 'pipe', filterFd] });
    const output = [];
    let bytes = 0;
    let diagnostics = '';
    let started;
    let wall;
    let violation;
    let kill;
    let killAt;
    const boot = setTimeout(() => stop('BOOT'), 10_000);
    function stop(reason) {
      if (violation) return;
      violation = reason;
      killAt = started === undefined ? null : Math.round(performance.now() - started);
      kill = writeFile(join(cgroup, 'cgroup.kill'), '1').then(() => null, error => {
        child.kill('SIGKILL');
        return error;
      });
    }
    function clear() {
      clearTimeout(boot);
      clearTimeout(wall);
    }
    child.stdin.on('error', () => { /* Classify after the child exits. */ });
    child.stdout.on('data', chunk => {
      if (violation) return;
      bytes += chunk.length;
      if (bytes > limits.stdoutBytesPerCase) stop('OUTPUT_LIMIT');
      else output.push(chunk);
    });
    child.stderr.on('data', chunk => {
      if (started !== undefined) {
        diagnostics += chunk.toString('utf8').slice(0, 4096);
        if (diagnostics.length > 8192) stop('OUTPUT_LIMIT');
      } else {
        diagnostics += chunk.toString('utf8');
        if (diagnostics.startsWith(ready)) {
          diagnostics = diagnostics.slice(ready.length);
          clearTimeout(boot);
          started = performance.now();
          wall = setTimeout(() => stop('WALL_LIMIT'), limits.wallMillisecondsPerCase);
          child.stdin.end(JSON.stringify(packet));
        } else if (!ready.startsWith(diagnostics)) {
          stop('BOOT');
        }
      }
    });
    child.on('error', error => { clear(); reject(error); });
    child.on('close', (code, signal) => {
      clear();
      Promise.resolve(kill).then(error => {
        if (error) reject(error);
        else resolve({
          code, signal, started: started !== undefined, killAt,
          milliseconds: started === undefined ? 0 : Math.round(performance.now() - started),
          violation, bytes, output: Buffer.concat(output), diagnostics: diagnostics.slice(0, 1024),
        });
      });
    });
  });
}

function measurement(text, key) {
  return Number(text.split('\n').find(line => line.startsWith(key + ' '))?.split(' ')[1] ?? 0);
}

export function containerRunner(runtime, limits, scope) {
  if (limits.cpuMillisecondsPerCase !== 1000 || limits.wallMillisecondsPerCase !== 2000 ||
      limits.memoryBytesPerCase !== 268435456 || limits.stdoutBytesPerCase !== 524288 || limits.sourceBytes !== 65536) {
    throw new InfrastructureError('The frozen G01 limit set does not match this runner profile');
  }
  return async function run(packet) {
    const id = randomUUID();
    const cgroup = join(scope.base, 'case-' + id);
    await mkdir(cgroup);
    try {
      const settings = {
        'cpu.max': '100000 100000', 'memory.max': String(limits.memoryBytesPerCase),
        'memory.swap.max': '0', 'memory.oom.group': '1', 'pids.max': '24',
      };
      for (const [file, value] of Object.entries(settings)) await writeFile(join(cgroup, file), value);
      const profile = packet.profile && Object.fromEntries(await Promise.all(
        Object.keys(settings).map(async file => [file, await read(join(cgroup, file))]),
      ));
      const filter = await open(scope.filter, 'r');
      let trace;
      try { trace = await execute(cgroup, filter.fd, packet, limits); }
      finally { await filter.close(); }
      if (!trace.started || trace.violation === 'BOOT') throw new Error('Sandbox failed before readiness: ' + trace.diagnostics);
      const detail = { container: id, milliseconds: trace.milliseconds, stdoutBytes: trace.bytes,
        exitCode: trace.code, signal: trace.signal, limitTriggeredAtMilliseconds: trace.killAt };
      if (trace.violation) return { status: trace.violation, detail };
      if (trace.code !== 0) {
        const [memory, cpu] = await Promise.all([read(join(cgroup, 'memory.events')), read(join(cgroup, 'cpu.stat'))]);
        const oomKilled = measurement(memory, 'oom_kill') > 0;
        const chargedCpuMicroseconds = measurement(cpu, 'usage_usec');
        if (oomKilled) return { status: 'MEMORY_LIMIT', detail: { ...detail, oomKilled } };
        if (trace.code === 152 || trace.signal === 'SIGXCPU') {
          return { status: 'CPU_LIMIT', detail: { ...detail, chargedCpuMicroseconds, oomKilled } };
        }
        throw new Error('Sandbox exited without a classified contestant failure: ' + trace.code + ' ' + trace.signal);
      }
      const answer = JSON.parse(trace.output);
      if (!['ok', 'invalid-return', 'exception', 'invalid-module'].includes(answer?.status) ||
          (answer.status === 'ok' && !Object.hasOwn(answer, 'actual'))) {
        throw new Error('Worker result envelope is invalid');
      }
      if (profile) answer.actual.cgroup = profile;
      return { ...answer, detail };
    } catch (error) {
      throw new InfrastructureError('Case runner failed: ' + error.message);
    } finally {
      try {
        await writeFile(join(cgroup, 'cgroup.kill'), '1');
        for (let attempt = 0; ; attempt++) {
          try { await rmdir(cgroup); break; }
          catch (error) {
            if (error.code !== 'EBUSY' || attempt === 40) throw error;
            await delay(10);
          }
        }
      } catch (error) {
        throw new InfrastructureError('Cannot dispose of case cgroup: ' + error.message);
      }
    }
  };
}
