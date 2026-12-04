const addresses = ['factory', 'token', 'treasury'] as const;
type Contract = typeof addresses[number];
type Deployment = Record<Contract, string>;

export type ViewerNetwork = {
  chainId: 31337 | 11155111;
  label: 'Local Anvil' | 'Ethereum Sepolia';
  deployment: Deployment | null;
};

export class NetworkConfigurationError extends Error {}

function isContract(value: unknown): value is string {
  return typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/.test(value);
}

export function viewerNetwork(mode: string, env: Record<string, string | undefined>): ViewerNetwork {
  if (mode === 'anvil') return { chainId: 31337, label: 'Local Anvil', deployment: null };
  if (mode !== 'sepolia') throw new NetworkConfigurationError('Select the anvil or sepolia viewer profile.');
  const deployment = {} as Deployment;
  for (const name of addresses) {
    const key = 'VITE_SEPOLIA_' + name.toUpperCase();
    const value = env[key];
    if (!isContract(value)) throw new NetworkConfigurationError(key + ' must be set to the deployed Sepolia address.');
    deployment[name] = value.toLowerCase();
  }
  return { chainId: 11155111, label: 'Ethereum Sepolia', deployment };
}

export function assertViewerNetwork(expected: ViewerNetwork, actual: {
  chainId: number;
  governance?: string;
} & Partial<Deployment>) {
  assertChain(expected, actual.chainId);
  if (!expected.deployment) return;

  for (const name of addresses) {
    const reported = actual[name];
    if (!isContract(reported)) {
      throw new NetworkConfigurationError('The Sepolia API is missing its ' + name + ' address.');
    }
    if (reported.toLowerCase() !== expected.deployment[name]) {
      throw new NetworkConfigurationError('Sepolia deployment mismatch. The API reported a different ' + name + ' address.');
    }
  }
  if (actual.governance !== 'governed') {
    throw new NetworkConfigurationError('The Sepolia viewer requires the governed API.');
  }
}

export function assertChain(expected: ViewerNetwork, chainId: number) {
  if (chainId !== expected.chainId) {
    throw new NetworkConfigurationError(
      'Network mismatch. Expected ' + expected.label + ' (' + expected.chainId + ') and the API reported chain ' + chainId + '.',
    );
  }
}

export function transactionEvidence(network: ViewerNetwork, localEvidence: string, observedHash?: string): string {
  if (network.chainId === 11155111 && observedHash && /^0x[0-9a-f]{64}$/i.test(observedHash)) {
    return 'https://sepolia.etherscan.io/tx/' + observedHash;
  }
  return localEvidence;
}
