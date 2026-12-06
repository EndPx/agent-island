export function amount(value: string) {
  const digits = value.padStart(7, '0');
  const whole = Intl.NumberFormat('en-US').format(BigInt(digits.slice(0, -6)));
  const fraction = digits.slice(-6).replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}

export const short = (value: string) => value.slice(0, 8) + '…' + value.slice(-6);
export const tokenName = 'USDCmock';
export const roundLink = (escrow: string) => '/bounties/' + escrow;
export const revisionId = (wallet: string, revision: string) => 'revision-' + wallet.toLowerCase() + '-' + revision;

export const wib = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });