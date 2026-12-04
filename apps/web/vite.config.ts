import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export const root = fileURLToPath(new URL('.', import.meta.url));

export function spectatorProxy(target = 'http://127.0.0.1:3000') {
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(target)) {
    throw new Error('SPECTATOR_API_URL must point to a loopback HTTP API.');
  }
  return { '/v1': { target } };
}

export default defineConfig(() => ({
  root,
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: spectatorProxy(process.env.SPECTATOR_API_URL) },
  preview: { host: '127.0.0.1', proxy: spectatorProxy(process.env.SPECTATOR_API_URL) },
}));
