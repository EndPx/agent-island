import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { sha } from './protocol.ts';
import type { Hex } from 'viem';

const run = promisify(execFile);
export const packages = {
  'csv-dialect-detective': {
    manifest: '0xbc3968782ed206947da1e84b6ad0262b7b091a28062c272d00d29a2d33d82bb6',
    reward: 1_000_000_000n, reference: 'reference', negative: 'reject-all', cards: 5,
  },
  'smallest-exact-token-converter': {
    manifest: '0x07931e2f9645cf205e72e58696b2a0533e7d5a0942c303661de18d85aeaac391',
    reward: 500_000_000n, reference: 'compact', negative: 'float', cards: 8,
  },
} as const;
export type PackageName = keyof typeof packages;

export class Graders {
  constructor(root: string) { this.root = resolve(root); }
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

  async trustedSourceLocation(name: PackageName, hash: Hex) {
    const control = await this.approvedSource(name, hash);
    if (!control) throw new Error('Only a registered trusted control can be run locally');
    const file = this.file(name, 'controls/' + control + '/solution.mjs');
    if (sha(await readFile(file)) !== hash) throw new Error('Registered source digest mismatch');
    return pathToFileURL(file).href;
  }

  async gradeReplay(name: PackageName, registrationsFile: string) {
    await this.metadata(name);
    const script = this.file(name, 'grader.mjs');
    const first = await this.node(script, ['grade', registrationsFile]);
    const second = await this.node(script, ['grade', registrationsFile]);
    if (first.stdout !== second.stdout) throw new Error('Final report replay diverged');
    return JSON.parse(first.stdout);
  }
  async approvedSource(name: PackageName, hash: Hex) {
    await this.metadata(name);
    const manifest = JSON.parse(await readFile(this.file(name, 'manifest.json'), 'utf8'));
    const approved = name === 'smallest-exact-token-converter' ? ['compact', 'reference-bom'] : ['reference'];
    return approved.find(control => manifest.files['controls/' + control + '/solution.mjs'] === hash.slice(2));
  }
}
