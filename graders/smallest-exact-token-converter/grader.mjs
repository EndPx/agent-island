import { isMain, readJson, runCli } from '../shared/local-grader.mjs';

export const config = {
  readFinal: directory => readJson(new URL('evaluator/final/cases.json', directory)),
  validOutput: value => value === null || (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)),
  finalGate: (passed, total) => passed === total ? null : 'Final correctness gate failed',
  compare: (left, right) => left.sourceBytes - right.sourceBytes,
};

if (isMain(import.meta.url)) await runCli(import.meta.url, config);
