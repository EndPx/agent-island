import { readFile } from 'node:fs/promises';
import { isMain, readJson, runCli } from '../shared/local-grader.mjs';

export const config = {
  async readFinal(directory) {
    const index = await readJson(new URL('evaluator/final/cases.json', directory));
    return Promise.all(index.map(async ({ case: id, family, expected }) => {
      const bytes = await readFile(new URL('evaluator/final/inputs/' + id + '.csv', directory));
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      return { case: id, family, input: { text }, expected };
    }));
  },
  validOutput(value) {
    return value === null || (
      value && Object.getPrototypeOf(value) === Object.prototype &&
      Object.keys(value).length === 2 && [',', ';', '\t'].includes(value.delimiter) &&
      Array.isArray(value.rows) &&
      value.rows.every(row => Array.isArray(row) && row.every(field => typeof field === 'string'))
    );
  },
  finalGate: passed => passed === 0 ? 'No exact held-out file match' : null,
  compare: (left, right) => right.finalPassed - left.finalPassed,
};

if (isMain(import.meta.url)) await runCli(import.meta.url, config);
