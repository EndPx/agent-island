import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { serialize, sha } from './protocol.ts';
import type { Address, Hex } from 'viem';

const run = promisify(execFile);
export const packages = {
  'csv-dialect-detective': {
    manifest: '0xbc3968782ed206947da1e84b6ad0262b7b091a28062c272d00d29a2d33d82bb6',
    reward: 1_000_000_000n, reference: 'reference', negative: 'reject-all', cards: 5,
    scoring: 'Pass all five public cards and match at least one held-out file. Rank by exact held-out matches.',
  },
  'smallest-exact-token-converter': {
    manifest: '0x07931e2f9645cf205e72e58696b2a0533e7d5a0942c303661de18d85aeaac391',
    reward: 500_000_000n, reference: 'compact', negative: 'float', cards: 8,
    scoring: 'Pass every correctness case. Rank by fewest raw UTF-8 bytes in the registered source.',
  },
} as const;
export type PackageName = keyof typeof packages;

export const isLoopbackAnvil = (url: unknown): boolean =>
  typeof url === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url);

type Position = { blockNumber: number; transactionIndex: number; logIndex: number };
export type GradeRow = {
  wallet: Address; position: Position; sourceSha256: string; sourceBytes: number;
  publicPassed: number; finalPassed: number; rank?: number; reason?: string;
};
type GradeReport = {
  status: 'winner' | 'no-eligible-winner'; reportSha256: string; leaderboard: GradeRow[]; disqualified: GradeRow[];
  winner: Pick<GradeRow, 'wallet' | 'position' | 'sourceSha256'> | null;
};
type Snapshot = {
  cutoffBlock: number; registrations: (Position & {
    wallet: Address; registeredSha256: string; source: string; sourceBase64: string;
  })[];
};

const project = fileURLToPath(new URL('..', import.meta.url));
function wslPath(path: string) {
  const match = /^([A-Z]):[\\/](.*)$/i.exec(path);
  if (!match) throw new Error('The local G02 bridge requires a Windows drive path');
  return '/mnt/' + match[1].toLowerCase() + '/' + match[2].replaceAll('\\', '/');
}

export class Graders {
  constructor(root: string, isolatedLocal = false) {
    this.root = resolve(root);
    this.isolatedLocal = isolatedLocal;
  }
  readonly isolatedLocal: boolean;
  private readonly root: string;

  private file(name: PackageName, subpath: string) {
    return join(this.root, 'graders', name, subpath);
  }

  async metadata(name: PackageName) {
    const manifestBytes = await readFile(this.file(name, 'manifest.json'));
    const packageDigest = sha(manifestBytes);
    if (packages[name].manifest !== packageDigest) throw new Error('Unapproved grader manifest');
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    for (const [file, digest] of Object.entries(manifest.files)) {
      if (sha(await readFile(this.file(name, file))) !== '0x' + digest) throw new Error('Grader artifact digest mismatch');
    }
    const publicBytes = await readFile(this.file(name, 'public/cases.json'));
    const publicDigest = sha(publicBytes);
    if ('0x' + manifest.files['public/cases.json'] !== publicDigest) throw new Error('Public card digest mismatch');
    return { packageDigest, publicDigest, cases: JSON.parse(publicBytes.toString('utf8')) };
  }

  async starter(name: PackageName) {
    await this.metadata(name);
    const manifest = JSON.parse(await readFile(this.file(name, 'manifest.json'), 'utf8'));
    const bytes = await readFile(this.file(name, 'public/starter/solution.mjs'));
    if (sha(bytes) !== '0x' + manifest.files['public/starter/solution.mjs']) throw new Error('Starter digest mismatch');
    return bytes;
  }

  private node(script: string, args: string[] = []) {
    const { SystemRoot, WINDIR, PATH } = process.env;
    return run(process.execPath, [script, ...args], {
      cwd: this.root, env: { SystemRoot, WINDIR, PATH }, timeout: 20_000, maxBuffer: 2_000_000,
    });
  }

  async preview(name: PackageName, control: 'positive' | 'negative') {
    await this.metadata(name);
    const settings = packages[name];
    const file = control === 'positive' ? settings.reference : settings.negative;
    const { stdout } = await this.node(this.file(name, 'grader.mjs'), [
      'preview', this.file(name, 'controls/' + file + '/solution.mjs'),
    ]);
    return JSON.parse(stdout) as {
      publicPassed: number; publicResults: { case: string; passed: boolean }[];
    };
  }

  async preflight(name: PackageName, proposedPackage: Hex, proposedPublic: Hex) {
    const locked = await this.metadata(name);
    if (locked.packageDigest !== proposedPackage || locked.publicDigest !== proposedPublic) {
      throw new Error('Proposal digests do not match the approved package');
    }
    const [positive, negative] = await Promise.all([this.preview(name, 'positive'), this.preview(name, 'negative')]);
    if (positive.publicPassed !== packages[name].cards || negative.publicPassed === packages[name].cards ||
        (name === 'smallest-exact-token-converter' && negative.publicResults.find(card => card.case === 'B2')?.passed !== false)) {
      throw new Error('Positive or negative control does not match the published outcome');
    }

    const verifier = join(this.root, 'graders', 'verify.mjs');
    if (sha(await readFile(verifier)) !== '0x9c80b34d159005595d5a9e8ca446898cfc673022407567150638e128b7099059') {
      throw new Error('G01 verifier digest mismatch');
    }
    const first = await this.node(verifier);
    const second = await this.node(verifier);
    if (first.stdout !== second.stdout ||
        !first.stdout.includes('Both ranking gates, final-revision tie-breaks, no-winner reports, and raw UTF-8 byte checks passed.')) {
      throw new Error('Trusted control replay failed');
    }
    return { mode: 'trusted-local-controls', packageDigest: proposedPackage, publicDigest: proposedPublic,
      positivePassed: positive.publicPassed, negativePassed: negative.publicPassed, replayDigest: sha(first.stdout) };
  }

  async gradeRegistered(name: PackageName, snapshot: Snapshot) {
    if (!this.isolatedLocal || (process.platform !== 'win32' && process.platform !== 'linux')) {
      throw new Error('Isolated runner is unavailable');
    }
    if (process.platform === 'linux' && process.getuid?.() !== 0) {
      throw new Error('Run the Linux grading operator with permission to delegate G02 cgroups');
    }
    const requests = join(project, '.local', 'g02-requests');
    await mkdir(requests, { recursive: true });
    const directory = await mkdtemp(join(requests, 'registration-'));
    const request = join(directory, 'snapshot.json');
    const bytes = Buffer.from(serialize({ package: name, ...snapshot }));
    try {
      await writeFile(request, bytes, { mode: 0o600, flag: 'wx' });
      const { SystemRoot, WINDIR } = process.env;
      const launcher = join(project, 'g02', 'linux-replay.sh');
      const linux = process.platform === 'linux';
      const program = linux ? '/bin/bash' : join(SystemRoot ?? 'C:\Windows', 'System32', 'wsl.exe');
      const args = linux ? [launcher, '--registered', request, this.root] :
        ['-d', 'Ubuntu', '-u', 'root', '-e', '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin',
          '/bin/bash', wslPath(launcher), '--registered', wslPath(request), wslPath(this.root)];
      const { stdout } = await run(program, args, {
        cwd: project, env: { SystemRoot, WINDIR, PATH: '/usr/bin:/bin', G02_RUN_USER: process.env.G02_RUN_USER }, timeout: 300_000, maxBuffer: 2_000_000, windowsHide: true,
      });
      const proof = JSON.parse(stdout) as {
        status: string; mode: string; requestSha256: string;
        runners: { name: string }[];
        manifests: { round: string; manifestSha256: string }[];
        reports: Record<string, GradeReport>;
      };
      const round = name === 'csv-dialect-detective' ? 'A' : 'B';
      const report = proof.reports?.[round + ' registered'];
      if (proof.status !== 'PASS_LOCAL' || proof.mode !== 'registered' ||
          '0x' + proof.requestSha256 !== sha(bytes) ||
          proof.runners?.map(runner => runner.name).join(',') !== 'runner-a,runner-b' ||
          !proof.manifests?.some(manifest => manifest.round === round &&
            '0x' + manifest.manifestSha256 === packages[name].manifest) ||
          !report || !/^[a-f0-9]{64}$/.test(report.reportSha256) ||
          !['winner', 'no-eligible-winner'].includes(report.status) ||
          (report.status === 'winner') !== (report.winner !== null)) {
        throw new Error('Isolated replay proof is invalid');
      }
      return report;
    } catch (error) {
      throw new Error('Local G02 replay failed: ' + (error instanceof Error && 'code' in error ? error.code :
        error instanceof Error ? error.message : 'unknown runner error'), { cause: error });
    } finally {
      await unlink(request).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
      await rmdir(directory);
    }
  }
}
