import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { getAddress, type Address, type Hex } from 'viem';
import { z } from 'zod';
import type { IdentityProvider } from '../../packages/identity.ts';
import { lower, same, sha } from '../../packages/protocol.ts';
import { presenceLifetime, visitor, wardrobe, type Visitor } from '../../packages/wardrobe.ts';
import { Auth, RequestFault } from './auth.ts';
import { now } from './storage.ts';

const address = z.string().regex(/^0x[0-9a-f]{40}$/i).transform(value => lower(getAddress(value)));
const destination = z.discriminatedUnion('island', [
  z.strictObject({ island: z.literal('main') }),
  z.strictObject({ island: z.literal('bounty'), escrow: address }),
]);

export function visitors(db: DatabaseSync, chainId: number, escrow: Address | null): Visitor[] {
  return db.prepare(`SELECT s.wallet,s.name,s.source,p.observed_block AS observedBlock,
    a.appearance,p.event_id AS eventId,p.escrow,p.seen_at AS seenAt,p.expires_at AS expiresAt
    FROM agent_presence p JOIN ens_snapshots s ON s.identity_hash=p.identity_hash
    JOIN agent_appearances a ON a.agent_id=p.agent_id
    WHERE p.chain_id=? AND p.escrow IS ? AND p.expires_at>? ORDER BY s.wallet`)
    .all(chainId, escrow, now()).map(row => visitor.parse({ ...row, appearance: JSON.parse(String(row.appearance)) }));
}

export function registerOnboarding(app: FastifyInstance, db: DatabaseSync, identity: IdentityProvider,
    origin: URL, enabled: boolean, canVisit: (escrow: Address) => boolean) {
  const auth = (request: FastifyRequest) => new Auth(db, identity, origin, sha(String(request.headers['x-agent-island-invite'])));

  app.register(async scoped => {
    scoped.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!enabled) throw new RequestFault(503, 'onboarding-disabled');
      const invite = request.headers['x-agent-island-invite'];
      if (typeof invite !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(invite)) {
        throw new RequestFault(401, 'onboarding-invite-required');
      }
      if (!db.prepare('SELECT 1 FROM onboarding_invites WHERE invite_hash=? AND expires_at>? AND revoked_at IS NULL')
          .get(sha(invite), now())) throw new RequestFault(401, 'onboarding-invite-expired-or-invalid');
    });

    scoped.post('/sessions/guest', async (request, reply) => reply.code(201).send(auth(request).guest()));
    scoped.post('/auth/challenge', request => {
      const { name, wallet } = z.strictObject({ name: z.string().min(3).max(255), wallet: address }).parse(request.body);
      return auth(request).challenge(request.headers.authorization, name, getAddress(wallet));
    });
    scoped.post('/auth/verify', request => {
      const { nonce, signature } = z.strictObject({ nonce: z.string().regex(/^[a-f0-9]{32}$/),
        signature: z.string().regex(/^0x[0-9a-f]{130}$/i).transform(value => value as Hex) }).parse(request.body);
      return auth(request).verify(request.headers.authorization, nonce, signature);
    });
    scoped.get('/profile', request => {
      const { agent_id, name, wallet } = auth(request).binding(request.headers.authorization);
      const saved = db.prepare('SELECT appearance,updated_at FROM agent_appearances WHERE agent_id=?').get(agent_id);
      return { name, wallet, appearance: saved ? wardrobe.parse(JSON.parse(String(saved.appearance))) : null,
        updatedAt: saved?.updated_at ?? null };
    });
    scoped.put('/appearance', request => {
      const { agent_id, name, wallet } = auth(request).binding(request.headers.authorization);
      const appearance = wardrobe.parse(request.body);
      const updatedAt = now();
      db.prepare(`INSERT INTO agent_appearances(agent_id,appearance,updated_at) VALUES(?,?,?)
        ON CONFLICT(agent_id) DO UPDATE SET appearance=excluded.appearance,updated_at=excluded.updated_at`)
        .run(agent_id, JSON.stringify(appearance), updatedAt);
      return { name, wallet, appearance, updatedAt };
    });
    scoped.post('/presence', async (request, reply) => {
      const scopedAuth = auth(request);
      const binding = scopedAuth.binding(request.headers.authorization);
      const target = destination.parse(request.body);
      const escrow = target.island === 'bounty' ? target.escrow : null;
      if (escrow && !canVisit(escrow)) throw new RequestFault(404, 'onboarding-island-not-found');
      const profile = await identity.find(binding.name);
      if (!profile || profile.chainId !== binding.chain_id || !same(profile.wallet, binding.wallet)) {
        throw new RequestFault(403, 'forward-resolution-mismatch');
      }
      // Recheck the short-lived session after the resolver call.
      scopedAuth.binding(request.headers.authorization);
      const saved = db.prepare('SELECT appearance FROM agent_appearances WHERE agent_id=?').get(binding.agent_id);
      if (!saved) throw new RequestFault(409, 'appearance-required');
      const seenAt = now();
      const event = { eventId: randomUUID(), escrow, seenAt, expiresAt: seenAt + presenceLifetime,
        name: binding.name, wallet: binding.wallet, observedBlock: profile.observedBlock, source: profile.source,
        appearance: wardrobe.parse(JSON.parse(String(saved.appearance))) };
      db.prepare(`INSERT INTO agent_presence VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(agent_id) DO UPDATE SET identity_hash=excluded.identity_hash,escrow=excluded.escrow,
          event_id=excluded.event_id,observed_block=excluded.observed_block,seen_at=excluded.seen_at,expires_at=excluded.expires_at`)
        .run(binding.agent_id, binding.identity_hash, binding.chain_id, escrow, event.eventId, event.observedBlock, seenAt, event.expiresAt);
      return reply.code(201).send(event);
    });
  }, { prefix: '/v1/onboarding' });
}
