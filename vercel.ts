function readOrigin(value: string | undefined) {
  if (!value) throw new Error('Set STARFRUIT_VIEWER_ORIGIN to the verified public HTTPS read-only upstream.');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      url.pathname !== '/' || url.search || url.hash ||
      !url.hostname.includes('.') || /(^|\.)(localhost|local|internal|test)$|^\d+\.\d+\./i.test(url.hostname)) {
    throw new Error('STARFRUIT_VIEWER_ORIGIN must be a public HTTPS hostname without a path.');
  }
  return url.origin;
}

const backend = readOrigin(process.env.STARFRUIT_VIEWER_ORIGIN);

export const config = {
  framework: null,
  installCommand: 'npm ci',
  buildCommand: 'npm run build:web:sepolia',
  outputDirectory: 'apps/web/dist/sepolia',
  rewrites: [
    { source: '/v1/:path*', destination: backend + '/v1/:path*' },
    { source: '/SKILL.md', destination: backend + '/SKILL.md' },
    { source: '/island', destination: '/index.html' },
    { source: '/bounties/:escrow', destination: '/index.html' },
  ],
};
