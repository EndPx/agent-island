import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { z } from 'zod';
import { keccak256, isAddressEqual, type Address, type Hex, type PublicClient } from 'viem';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const run = promisify(execFile);
export const signerAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(value => value as Address);
export const hash32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform(value => value.toLowerCase() as Hex);

export async function marketSigner(expected: Address, rpc: string) {
  if (!process.env.CREDENTIALS_DIRECTORY) throw new Error('Signer needs host-local service credentials');
  const credentials = process.env.CREDENTIALS_DIRECTORY;
  const options = ['--keystore', join(credentials, 'keystore'), '--password-file', join(credentials, 'password')];
  const cast = process.env.MARKET_CAST ?? '/home/pencari/code/agent-island/.local/bin/cast';
  async function invoke(args: string[]) {
    try {
      const { stdout } = await run(cast, [...args, ...options], {
        timeout: 25_000, maxBuffer: 128_000, env: { PATH: '/usr/bin:/bin', ETH_RPC_URL: rpc },
      });
      return stdout.trim();
    } catch { throw new Error('Host signer command failed'); }
  }
  const address = signerAddress.parse(await invoke(['wallet', 'address']));
  if (!isAddressEqual(address, expected)) throw new Error('Installed key differs from the configured role');
  return {
    address,
    async sign(digest: Hex) {
      const signature = await invoke(['wallet', 'sign', '--no-hash', digest]);
      if (!/^0x[0-9a-f]{130}$/i.test(signature)) throw new Error('Invalid signature response');
      return signature as Hex;
    },
    async send(client: PublicClient, key: string, to: Address, data: Hex) {
      if (!/^[a-z0-9-]{1,100}$/.test(key) || !process.env.MARKET_TX_DIR) throw new Error('Missing transaction journal');
      const directory = process.env.MARKET_TX_DIR;
      await mkdir(directory, { mode: 0o700, recursive: true });
      const file = join(directory, key);
      let raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      });
      if (!raw) {
        await client.call({ account: address, to, data });
        raw = await invoke(['mktx', to, data, '--chain', '11155111']);
        if (!/^0x[0-9a-f]+$/i.test(raw)) throw new Error('Invalid signed transaction');
        await writeFile(file, raw, { mode: 0o600, flag: 'wx', flush: true });
      }
      if (!/^0x[0-9a-f]+$/i.test(raw)) throw new Error('Malformed transaction journal');
      const hash = keccak256(raw as Hex);
      const known = await client.getTransaction({ hash }).catch(() => null);
      if (!known) await client.sendRawTransaction({ serializedTransaction: raw as Hex }).catch(async () => {
        if (!await client.getTransaction({ hash }).catch(() => null)) throw new Error('Transaction pending or unavailable; retry the same job');
      });
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 90_000, confirmations: 2 });
      if (receipt.status !== 'success') throw new Error('Signed transaction reverted: ' + hash);
      return receipt;
    },
  };
}
