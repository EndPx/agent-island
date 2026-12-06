import { isIP } from 'node:net';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { RequestFault } from './auth.ts';
import { now } from './storage.ts';

export const agentLimits = { totalPerMinute: 180, perIpPerMinute: 30, writesPerWalletPerMinute: 12, uploadBytes: 65_536,
  uploadsPerWalletPerBounty: 16, walletsPerBounty: 32, gradingConcurrency: 1 };

export function agentRateLimits() {
  let minute = -1;
  let total = 0;
  const ips = new Map<string, number>();
  const wallets = new Map<string, number>();
  function tick() {
    const time = now();
    const bucket = Math.floor(time / 60);
    if (minute !== bucket) {
      total = 0;
      ips.clear();
      wallets.clear();
      minute = bucket;
    }
    return 60 - time % 60;
  }
  function reject(reply: FastifyReply, retry: number) {
    reply.header('Retry-After', retry);
    throw new RequestFault(429, 'agent-rate-limit');
  }
  return {
    request(request: FastifyRequest, reply: FastifyReply) {
      const retry = tick();
      const forwarded = request.headers['x-agent-client-ip'];
      const ip = typeof forwarded === 'string' && isIP(forwarded) ? forwarded : request.ip;
      const count = (ips.get(ip) ?? 0) + 1;
      if (total >= agentLimits.totalPerMinute || count > agentLimits.perIpPerMinute) reject(reply, retry);
      total++;
      ips.set(ip, count);
    },
    wallet(wallet: string, reply: FastifyReply) {
      const retry = tick();
      const count = (wallets.get(wallet) ?? 0) + 1;
      if (count > agentLimits.writesPerWalletPerMinute) reject(reply, retry);
      wallets.set(wallet, count);
    },
  };
}
