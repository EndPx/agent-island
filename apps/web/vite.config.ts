import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { viewerNetwork } from './src/network.ts';

export const root = fileURLToPath(new URL('.', import.meta.url));

export function spectatorProxy(target = 'http://127.0.0.1:3000') {
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(target)) {
    throw new Error('SPECTATOR_API_URL must point to a loopback HTTP API.');
  }
  return { '/v1': { target }, '/SKILL.md': { target } };
}

export default defineConfig(({ mode }) => ({
  root,
  define: { __VIEWER_NETWORK__: JSON.stringify(viewerNetwork(mode, loadEnv(mode, process.cwd(), 'VITE_'))) },
  build: { outDir: 'dist/' + mode },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: spectatorProxy(process.env.SPECTATOR_API_URL) },
  preview: { host: '127.0.0.1', proxy: spectatorProxy(process.env.SPECTATOR_API_URL) },
}));
