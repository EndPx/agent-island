import { chmod } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { createPublicClient, hashTypedData, http, type Address, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { z } from 'zod';
import { now } from '../apps/api/storage.ts';
import { requireHostPreflight } from '../packages/host-preflight.ts';
import { packages, type PackageName } from '../packages/grading.ts';
import { domain, entryTypes, escrowAbi, factoryAbi, lower, same } from '../packages/protocol.ts';
import { hash32, marketSigner, signerAddress } from './market-signers.ts';

const config = z.object({ RPC_URL: z.url(), FACTORY: signerAddress, ATTESTOR: signerAddress, EVALUATOR: signerAddress,
  ATTESTOR_VALIDATION_ESCROW: signerAddress, DB_PATH: z.string().min(1), SEPOLIA_ATTESTOR_SOCKET: z.string().startsWith('/run/') }).parse(process.env);
const client = createPublicClient({ chain: sepolia, transport: http(config.RPC_URL, { timeout: 8000, retryCount: 0 }) });
if (await client.getChainId() !== 11155111 || same(config.ATTESTOR, config.EVALUATOR)) throw new Error('Invalid signer network or roles');
const signer = await marketSigner(config.ATTESTOR, config.RPC_URL);
const role = (escrow: Address, name: string, blockNumber?: bigint) => client.readContract({
  address: escrow, abi: escrowAbi, functionName: name, blockNumber,
});
if (!same(String(await role(config.ATTESTOR_VALIDATION_ESCROW, 'attestor')), signer.address) ||
    !same(String(await role(config.ATTESTOR_VALIDATION_ESCROW, 'evaluator')), config.EVALUATOR)) {
  throw new Error('Signer roles differ from the Sepolia escrow');
}
if (process.argv[2] === 'verify') {
  console.log('Verified Sepolia attestor ' + signer.address);
} else {
  await requireHostPreflight(process.env.G02_HOST_PREFLIGHT);
  const db = new DatabaseSync(config.DB_PATH, { readOnly: true });
  db.exec('PRAGMA busy_timeout=5000');
  const int = z.string().regex(/^[1-9][0-9]{0,19}$/).transform(BigInt).refine(n => n <= (1n << 64n) - 1n);
  const permit = z.strictObject({ escrow: signerAddress, wallet: signerAddress, identityHash: hash32,
    sourceHash: hash32, revision: int, deadline: int });
  const app = Fastify({ bodyLimit: 2048 });
  let running = 0;
  app.setErrorHandler((_err, _req, reply) => reply.code(422).send('Permit rejected'));
  app.get('/address', () => signer.address);
  app.post('/permit', async (request, reply) => {
    if (running >= 2) return reply.code(429).send('Signer busy');
    running++;
    try {
      const { escrow, ...message } = permit.parse(request.body);
      const block = await client.getBlock();
      const row = db.prepare(`SELECT b.draft_id,b.submit_until,b.rules_hash,d.package_name,d.package_digest
        FROM bounties b JOIN drafts d USING(chain_id,draft_id) WHERE b.chain_id=11155111 AND b.escrow=?`).get(lower(escrow));
      const grant = db.prepare(`SELECT 1 FROM artifact_grants g JOIN ens_snapshots s ON s.identity_hash=g.identity_hash
        WHERE g.chain_id=11155111 AND g.escrow=? AND g.hash=? AND s.identity_hash=? AND s.wallet=? AND s.expires_at>?`)
        .get(lower(escrow), message.sourceHash, message.identityHash, lower(message.wallet), now());
      const approved = packages[String(row?.package_name) as PackageName];
      if (!row || !grant || !approved || approved.manifest !== row.package_digest || message.deadline <= block.timestamp ||
          message.deadline > block.timestamp + 300n || message.deadline > BigInt(String(row.submit_until))) throw new Error('Outside permit policy');
      const [mapped, attestor, evaluator, state, cutoff, rulesHash, registered] = await Promise.all([
        client.readContract({ address: config.FACTORY, abi: factoryAbi, functionName: 'childOf', args: [row.draft_id as Hex],
          blockNumber: block.number }),
        role(escrow, 'attestor', block.number), role(escrow, 'evaluator', block.number), role(escrow, 'state', block.number),
        role(escrow, 'submitUntil', block.number), role(escrow, 'rulesHash', block.number),
        client.readContract({ address: escrow, abi: escrowAbi, functionName: 'entries', args: [message.wallet], blockNumber: block.number }),
      ]);
      if (!same(String(mapped), escrow) || !same(String(attestor), signer.address) || !same(String(evaluator), config.EVALUATOR) ||
          state !== 0 || String(cutoff) !== row.submit_until || !same(String(rulesHash), String(row.rules_hash)) ||
          message.revision !== (registered as [bigint, Hex, Hex])[0] + 1n) throw new Error('Wrong escrow or revision');
      return await signer.sign(hashTypedData({ domain: domain(11155111, escrow), types: entryTypes, primaryType: 'EntryPermit', message }));
    } finally { running--; }
  });
  await app.listen({ path: config.SEPOLIA_ATTESTOR_SOCKET });
  await chmod(config.SEPOLIA_ATTESTOR_SOCKET, 0o600);
  console.log('Verified Sepolia attestor ' + signer.address);
}
