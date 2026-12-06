import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { packages } from './grading.ts';

const evidence = z.object({
  status: z.literal('PASS_LOCAL'), mode: z.literal('replay'), hostBootId: z.string().uuid(),
  runtime: z.object({ image: z.string(), nodeSha256: z.string() }),
  manifests: z.array(z.object({ round: z.string(), manifestSha256: z.string() })),
  reports: z.record(z.string(), z.object({ reportSha256: z.string() })),
  runners: z.array(z.object({
    name: z.string(),
    limits: z.object({ memory: z.object({ oomKilled: z.literal(true) }),
      kernel: z.object({ socketDenied: z.literal(true), canaryFileVisible: z.literal(false),
        hostEnvVisible: z.literal(false), rootReadonly: z.literal(true), seccomp: z.literal('2'),
        cgroup: z.object({ 'memory.max': z.literal('268435456'), 'memory.swap.max': z.literal('0') }) }),
      output: z.object({ accepted: z.literal(524288), rejected: z.literal(524289) }),
      cpu: z.object({ exitCode: z.number().nullable(), signal: z.string().nullable() }),
      wall: z.object({ limitTriggeredAtMilliseconds: z.number().min(1900).max(2200) }),
    }),
  })),
});

export async function requireHostPreflight(path: string | undefined) {
  if (!path || process.platform !== 'linux') throw new Error('Sepolia activation requires a native Linux G02 preflight summary');
  const report = evidence.parse(JSON.parse(await readFile(path, 'utf8')));
  const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  const reports = {
    'A round': 'afa8c9dd66a0bb65bf674e1ccca0b85bf3254491576522dabfd633f85186c9de',
    'B round': 'bc7b126b811fb7c752233c595f7003efad324400244e8e53701cde9a7adb4aa0',
    'A no-winner': 'bbddb16bed0fe29cee58dbb56b619725a3d039551ead1d0c420c034acc074ea2',
    'B no-winner': '0512a9c6074228bcd661b8d32fc5b193438de7303b85de855e44c2683490cfb3',
  };
  if (boot !== report.hostBootId || report.runners.map(runner => runner.name).join(',') !== 'runner-a,runner-b' ||
      report.runners.some(runner => runner.limits.cpu.exitCode !== 152 && runner.limits.cpu.signal !== 'SIGXCPU') ||
      report.runtime.image !== 'docker.io/library/node@sha256:d45d78e7929b46875bbd4e29bea672d5bc48186c6c3588306521c815e78352d6' ||
      report.runtime.nodeSha256 !== '41a74efb34cbde5c7632cdac0cf8bd1a14d0b8d73dc1e82755014d9a9ce70f5c' ||
      Object.entries(reports).some(([key, digest]) => report.reports[key]?.reportSha256 !== digest) ||
      Object.values(packages).some(pkg => !report.manifests.some(m => '0x' + m.manifestSha256 === pkg.manifest))) {
    throw new Error('The G02 replay proof does not match this host boot and the locked suites');
  }
}
