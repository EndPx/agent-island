const role = process.argv[2];
if (role === 'attestor') {
  process.argv[2] = 'verify';
  await import('./market-attestor.ts');
} else {
  process.argv[3] = 'verify';
  await import('./market-operator.ts');
}
