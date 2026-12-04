// Reference conversion · all byte counts include source formatting.
const uint256Max = (1n << 256n) - 1n;

export function solve({ amount, decimals }) {
  if (typeof amount !== 'string' || !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(amount)) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null;

  const [integer, fraction = ''] = amount.split('.');
  if (fraction.length > decimals) return null;

  const atomicUnits = BigInt(integer + fraction.padEnd(decimals, '0'));
  return atomicUnits <= uint256Max ? atomicUnits.toString() : null;
}
