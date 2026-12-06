import { request } from 'node:http';
import { recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { domain, entryTypes, same, serialize } from './protocol.ts';

export type EntryPermit = { wallet: Address; identityHash: Hex; sourceHash: Hex; revision: bigint; deadline: bigint };

function call(socketPath: string, path: string, body?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const requestToSigner = request({ socketPath, path, method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : undefined,
      signal: AbortSignal.timeout(15_000) }, response => {
      let output = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        output += String(chunk);
        if (output.length > 512) requestToSigner.destroy(new Error('Oversized attestor response'));
      });
      response.on('error', reject);
      response.on('end', () => response.statusCode === 200 ? resolve(output) : reject(new Error('Attestor refused the request')));
    });
    requestToSigner.on('error', reject);
    requestToSigner.end(body);
  });
}

export async function verifyAttestorSocket(socket: string, expected: Address) {
  if (!same(await call(socket, '/address'), expected)) throw new Error('Attestor socket reports the wrong wallet');
}

export async function socketPermit(socket: string, expected: Address, escrow: Address, permit: EntryPermit) {
  const signature = await call(socket, '/permit', serialize({ escrow, ...permit })) as Hex;
  if (!/^0x[0-9a-f]{130}$/i.test(signature) || !same(await recoverTypedDataAddress({
    domain: domain(11155111, escrow), types: entryTypes, primaryType: 'EntryPermit', message: permit, signature,
  }), expected)) throw new Error('Attestor signature mismatch');
  return signature;
}
