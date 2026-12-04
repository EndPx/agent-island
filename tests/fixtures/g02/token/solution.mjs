const maximum = (2n ** 256n) - 1n;

export function solve({ amount, decimals }) {
  if (typeof amount !== 'string' || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null;
  const parts = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(amount);
  if (!parts || parts[0] !== amount) return null;
  const fraction = parts[2] ?? '';
  if (fraction.length > decimals) return null;
  const raw = BigInt(parts[1] + fraction) * 10n ** BigInt(decimals - fraction.length);
  return raw > maximum ? null : raw.toString();
}
