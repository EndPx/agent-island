import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function loadPackage(directory) {
  const bytes = await readFile(new URL('manifest.json', directory));
  const manifest = JSON.parse(bytes);
  if (process.versions.node !== manifest.runtime.version) {
    throw new Error('Use Node.js ' + manifest.runtime.version + ' for this package.');
  }
  for (const [path, digest] of Object.entries(manifest.files)) {
    if (sha256(await readFile(new URL(path, directory))) !== digest) {
      throw new Error('Package artifact digest mismatch: ' + path);
    }
  }
  const publicCases = await readJson(new URL('public/cases.json', directory));
  if (publicCases.length !== manifest.rules.publicCount) {
    throw new Error('Public case count does not match the manifest.');
  }
  return { manifest, publicCases, manifestSha256: sha256(bytes) };
}

async function loadFinal(directory, config, manifest) {
  const cases = await config.readFinal(directory);
  const salt = (await readFile(new URL('evaluator/final/reveal-salt.hex', directory), 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/.test(salt) || cases.length !== manifest.finalSuite.count) {
    throw new Error('Final suite count or salt is invalid.');
  }
  const digest = sha256(canonicalJson([manifest.finalSuite.domain, salt, cases]));
  if (digest !== manifest.finalSuite.commitmentSha256) {
    throw new Error('Final suite commitment mismatch.');
  }
  return cases;
}

const positionFields = ['blockNumber', 'transactionIndex', 'logIndex'];
const comparePosition = (left, right) => {
  for (const field of positionFields) {
    if (left[field] !== right[field]) return left[field] - right[field];
  }
  return 0;
};

function selectFinalRevisions({ cutoffBlock, registrations }) {
  if (!Number.isSafeInteger(cutoffBlock) || cutoffBlock < 0 || !Array.isArray(registrations)) {
    throw new Error('Expected a nonnegative cutoffBlock and a registrations array.');
  }
  const occupied = new Set();
  for (const entry of registrations) {
    if (typeof entry.wallet !== 'string' || !entry.wallet ||
        typeof entry.source !== 'string' || basename(entry.source) !== 'solution.mjs' ||
        !/^[a-f0-9]{64}$/.test(entry.registeredSha256) ||
        positionFields.some(key => !Number.isSafeInteger(entry[key]) || entry[key] < 0)) {
      throw new Error('Invalid registration record.');
    }
    const position = positionFields.map(key => entry[key]).join('/');
    if (occupied.has(position)) throw new Error('Duplicate canonical registration position.');
    occupied.add(position);
  }
  const finalEntries = new Map();
  for (const entry of [...registrations].sort(comparePosition)) {
    if (entry.blockNumber <= cutoffBlock) finalEntries.set(entry.wallet.toLowerCase(), entry);
  }
  return [...finalEntries.values()].sort(comparePosition);
}

// This adapter imports trusted local controls only. G02 supplies isolated execution.
let localModule = 0;
async function loadLocalSolve(rawSource) {
  const url = 'data:text/javascript;base64,' + rawSource.toString('base64') + '#' + localModule++;
  const { solve } = await import(url);
  if (typeof solve !== 'function') throw new Error('Missing solve export.');
  return solve;
}

async function runCases(solve, cases, validOutput, sourceFailure) {
  const results = [];
  for (const { case: id, input, expected } of cases) {
    const result = { case: id, input, expected, passed: false };
    if (sourceFailure) {
      result.reason = sourceFailure;
    } else {
      try {
        const actual = await solve(structuredClone(input));
        if (!validOutput(actual)) {
          result.reason = 'Invalid return value';
        } else {
          result.actual = structuredClone(actual);
          result.passed = isDeepStrictEqual(result.actual, expected);
          if (!result.passed) result.reason = 'Output mismatch';
        }
      } catch {
        result.reason = 'Solution threw during case';
      }
    }
    results.push(result);
  }
  return results;
}

async function evaluate(source, config, limits, publicCases, finalCases, registeredSha256) {
  const rawSource = await readFile(source);
  const sourceSha256 = sha256(rawSource);
  if (registeredSha256 !== undefined && sourceSha256 !== registeredSha256) {
    throw new Error('Registered source digest mismatch.');
  }
  let solve;
  let sourceFailure;
  if (rawSource.length > limits.sourceBytes) {
    sourceFailure = 'Source exceeds the registered byte limit';
  } else {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(rawSource);
      solve = await loadLocalSolve(rawSource);
    } catch {
      sourceFailure = 'Invalid UTF-8, module, or solve export';
    }
  }
  const publicResults = await runCases(solve, publicCases, config.validOutput, sourceFailure);
  const finalResults = await runCases(solve, finalCases, config.validOutput, sourceFailure);
  return {
    sourceSha256,
    sourceBytes: rawSource.length,
    publicPassed: publicResults.filter(result => result.passed).length,
    finalPassed: finalResults.filter(result => result.passed).length,
    publicResults,
    finalResults,
  };
}

export async function verifyPackage(directory, config, reveal = false) {
  const { manifest, manifestSha256 } = await loadPackage(directory);
  if (reveal) await loadFinal(directory, config, manifest);
  return { round: manifest.round, manifestSha256, finalSuiteCommitment: manifest.finalSuite.commitmentSha256, revealVerified: reveal };
}

export async function grade(directory, config, registrationFile) {
  const { manifest, publicCases, manifestSha256 } = await loadPackage(directory);
  const finalCases = await loadFinal(directory, config, manifest);
  const snapshot = await readJson(registrationFile);
  const ranked = [];
  const disqualified = [];
  for (const entry of selectFinalRevisions(snapshot)) {
    const source = new URL(entry.source, registrationFile);
    const result = await evaluate(source, config, manifest.limits, publicCases, finalCases, entry.registeredSha256);
    const position = Object.fromEntries(positionFields.map(key => [key, entry[key]]));
    const row = { wallet: entry.wallet, position, ...result };
    const reason = result.publicPassed !== publicCases.length ? 'Public gate failed' :
      config.finalGate(result.finalPassed, finalCases.length);
    if (reason) disqualified.push({ ...row, reason });
    else ranked.push(row);
  }
  ranked.sort((left, right) => config.compare(left, right) || comparePosition(left.position, right.position));
  const leaderboard = ranked.map((entry, index) => ({ rank: index + 1, ...entry }));
  const winner = leaderboard[0];
  const report = {
    round: manifest.round,
    runtimeVersion: manifest.runtime.version,
    manifestSha256,
    finalSuiteCommitment: manifest.finalSuite.commitmentSha256,
    cutoffBlock: snapshot.cutoffBlock,
    status: winner ? 'winner' : 'no-eligible-winner',
    winner: winner ? { wallet: winner.wallet, position: winner.position, sourceSha256: winner.sourceSha256 } : null,
    leaderboard,
    disqualified,
  };
  return { ...report, reportSha256: sha256(canonicalJson(report)) };
}

export async function runCli(moduleUrl, config) {
  const directory = new URL('./', moduleUrl);
  const [action, argument, extra] = process.argv.slice(2);
  let output;
  if (action === 'verify' && !extra && (!argument || argument === '--reveal')) {
    output = await verifyPackage(directory, config, argument === '--reveal');
  } else if (action === 'preview' && argument && !extra) {
    const { manifest, publicCases } = await loadPackage(directory);
    const result = await evaluate(argument, config, manifest.limits, publicCases, []);
    const { sourceSha256, sourceBytes, publicPassed, publicResults } = result;
    output = { round: manifest.round, mode: 'preview', sourceSha256, sourceBytes, publicPassed, publicResults };
  } else if (action === 'grade' && argument && !extra) {
    const { resolve } = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    output = await grade(directory, config, pathToFileURL(resolve(argument)));
  } else {
    throw new Error('Usage: grader.mjs verify [--reveal] | preview <solution.mjs> | grade <registrations.json>');
  }
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

export function isMain(moduleUrl) {
  return process.argv[1] === fileURLToPath(moduleUrl);
}
