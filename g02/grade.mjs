import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { InfrastructureError } from './container.mjs';

const locks = [
  ['csv-dialect-detective', 'bc3968782ed206947da1e84b6ad0262b7b091a28062c272d00d29a2d33d82bb6'],
  ['smallest-exact-token-converter', '07931e2f9645cf205e72e58696b2a0533e7d5a0942c303661de18d85aeaac391'],
];
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async path => JSON.parse(await readFile(path, 'utf8'));

export async function loadPackages(root) {
  return Promise.all(locks.map(async ([name, digest]) => {
    const path = join(root, 'graders', name);
    const directory = pathToFileURL(path + '/');
    const bytes = await readFile(new URL('manifest.json', directory));
    if (sha256(bytes) !== digest) throw new InfrastructureError('Unapproved manifest for ' + name);
    const manifest = JSON.parse(bytes);
    for (const [file, expected] of Object.entries(manifest.files)) {
      if (sha256(await readFile(new URL(file, directory))) !== expected) {
        throw new InfrastructureError('Frozen artifact changed for ' + name + ': ' + file);
      }
    }
    const { config } = await import(new URL('grader.mjs', directory));
    const { canonicalJson } = await import(new URL('../shared/local-grader.mjs', directory));
    const publicCases = await json(new URL('public/cases.json', directory));
    const finalCases = await config.readFinal(directory);
    const salt = (await readFile(new URL('evaluator/final/reveal-salt.hex', directory), 'utf8')).trim();
    const finalDigest = sha256(canonicalJson([manifest.finalSuite.domain, salt, finalCases]));
    if (manifest.runtime.version !== process.versions.node || publicCases.length !== manifest.rules.publicCount ||
        finalCases.length !== manifest.finalSuite.count || !/^[a-f0-9]{64}$/.test(salt) ||
        finalDigest !== manifest.finalSuite.commitmentSha256) {
      throw new InfrastructureError('Version, case count, or final reveal differs from the frozen package ' + name);
    }
    return { directory, manifest, digest, publicCases, finalCases, canonicalJson, config };
  })).catch(error => {
    if (error instanceof InfrastructureError) throw error;
    throw new InfrastructureError('Cannot load the approved grader packages: ' + error.message);
  });
}

const positionFields = ['blockNumber', 'transactionIndex', 'logIndex'];
const compare = (a, b) => a.blockNumber - b.blockNumber || a.transactionIndex - b.transactionIndex || a.logIndex - b.logIndex;

function latest({ cutoffBlock, registrations }) {
  if (!Number.isSafeInteger(cutoffBlock) || cutoffBlock < 0 || !Array.isArray(registrations)) {
    throw new InfrastructureError('Invalid cutoff or registration snapshot');
  }
  const ordered = [...registrations].sort(compare);
  const slots = new Set();
  const wallets = new Map();
  for (const entry of ordered) {
    if (typeof entry.wallet !== 'string' || !entry.wallet || typeof entry.source !== 'string' ||
        basename(entry.source) !== 'solution.mjs' || !/^[a-f0-9]{64}$/.test(entry.registeredSha256) ||
        positionFields.some(field => !Number.isSafeInteger(entry[field]) || entry[field] < 0)) {
      throw new InfrastructureError('Invalid registration record');
    }
    const slot = positionFields.map(field => entry[field]).join('/');
    if (slots.has(slot)) throw new InfrastructureError('Duplicate canonical registration position');
    slots.add(slot);
    if (entry.blockNumber <= cutoffBlock) wallets.set(entry.wallet.toLowerCase(), entry);
  }
  return [...wallets.values()].sort(compare);
}

const reasons = {
  'invalid-return': 'Invalid return value',
  'invalid-module': 'Invalid UTF-8, module, or solve export',
  exception: 'Solution threw during case',
  CPU_LIMIT: 'CPU time limit exceeded',
  WALL_LIMIT: 'Wall-time limit exceeded',
  MEMORY_LIMIT: 'Memory limit exceeded',
  OUTPUT_LIMIT: 'Output limit exceeded',
};

export async function registeredSource(file, expected, maxBytes) {
  const bytes = await readFile(file).catch(error => {
    throw new InfrastructureError('Registered source unavailable: ' + error.code);
  });
  return sourceBytes(bytes, expected, maxBytes);
}

function sourceBytes(bytes, expected, maxBytes) {
  if (sha256(bytes) !== expected) throw new InfrastructureError('Registered source digest mismatch');
  if (bytes.length > maxBytes) return { bytes, reason: 'Source exceeds the registered byte limit' };
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return { bytes, reason: 'Invalid UTF-8, module, or solve export' }; }
  return { bytes, reason: null };
}

async function orderedMap(items, concurrency, run) {
  let index = 0;
  let failure;
  const results = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failure && index < items.length) {
      const i = index++;
      try { results[i] = await run(items[i]); }
      catch (error) { failure = error; }
    }
  }));
  if (failure) throw failure;
  return results;
}

export async function grade(pack, registrationFile, run, concurrency = 6) {
  const snapshot = await json(registrationFile).catch(error => {
    throw new InfrastructureError('Registration snapshot unavailable: ' + error.message);
  });
  return gradeSnapshot(pack, snapshot, (entry, maxBytes) =>
    registeredSource(new URL(entry.source, registrationFile), entry.registeredSha256, maxBytes), run, concurrency);
}

export async function gradeUploaded(pack, snapshot, run, concurrency = 6) {
  return gradeSnapshot(pack, snapshot, (entry, maxBytes) => {
    if (entry.source !== 'solution.mjs' || typeof entry.sourceBase64 !== 'string') {
      throw new InfrastructureError('Registered upload is missing its source bytes');
    }
    const bytes = Buffer.from(entry.sourceBase64, 'base64');
    if (bytes.toString('base64') !== entry.sourceBase64) throw new InfrastructureError('Registered upload encoding is invalid');
    return sourceBytes(bytes, entry.registeredSha256, maxBytes);
  }, run, concurrency);
}

async function gradeSnapshot(pack, snapshot, readSource, run, concurrency) {
  const { config, manifest, publicCases, finalCases } = pack;
  const ranked = [];
  const disqualified = [];
  const entries = latest(snapshot);

  // Resolve every selected artifact before evaluating any entrant.
  const sources = await Promise.all(entries.map(entry =>
    readSource(entry, manifest.limits.sourceBytes)));
  for (const [i, entry] of entries.entries()) {
    const { bytes, reason } = sources[i];
    const encoded = bytes.toString('base64');
    const results = await orderedMap([...publicCases, ...finalCases], concurrency, async ({ case: id, input, expected }) => {
      const row = { case: id, input, expected, passed: false };
      if (reason) return { ...row, reason };
      const result = await run({ source: encoded, input });
      if (result.status !== 'ok') return { ...row, reason: reasons[result.status] };
      if (!config.validOutput(result.actual)) return { ...row, reason: 'Invalid return value' };
      row.actual = result.actual;
      row.passed = isDeepStrictEqual(row.actual, expected);
      if (!row.passed) row.reason = 'Output mismatch';
      return row;
    });
    const publicResults = results.slice(0, publicCases.length);
    const finalResults = results.slice(publicCases.length);
    const row = {
      wallet: entry.wallet, position: Object.fromEntries(positionFields.map(field => [field, entry[field]])),
      sourceSha256: entry.registeredSha256, sourceBytes: bytes.length,
      publicPassed: publicResults.filter(test => test.passed).length,
      finalPassed: finalResults.filter(test => test.passed).length,
      publicResults, finalResults,
    };
    const gate = row.publicPassed !== publicCases.length ? 'Public gate failed' : config.finalGate(row.finalPassed, finalCases.length);
    if (gate) disqualified.push({ ...row, reason: gate });
    else ranked.push(row);
  }
  ranked.sort((a, b) => config.compare(a, b) || compare(a.position, b.position));
  const leaderboard = ranked.map((entry, index) => ({ rank: index + 1, ...entry }));
  const head = leaderboard[0];
  const report = {
    round: manifest.round, runtimeVersion: manifest.runtime.version, manifestSha256: pack.digest,
    finalSuiteCommitment: manifest.finalSuite.commitmentSha256, cutoffBlock: snapshot.cutoffBlock,
    status: head ? 'winner' : 'no-eligible-winner',
    winner: head ? { wallet: head.wallet, position: head.position, sourceSha256: head.sourceSha256 } : null,
    leaderboard, disqualified,
  };
  return { ...report, reportSha256: sha256(pack.canonicalJson(report)) };
}

export function graderRoot(value = process.env.G02_GRADER_ROOT ?? '.local') {
  return resolve(value);
}
