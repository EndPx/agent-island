import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const result = spawn(process.execPath, ['--test', 'tests/anvil.test.ts'], {
  env: { ...process.env, SPECTATOR_BROWSER: '1',
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? resolve('.local/playwright') },
  stdio: 'inherit',
});
result.once('error', error => { console.error(error.message); process.exitCode = 1; });
result.once('exit', code => { process.exitCode = code ?? 1; });
