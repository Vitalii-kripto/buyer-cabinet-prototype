const rubleFormatter = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const fractionalFormatter = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function moneyText(kopecks: number): string {
  if (!Number.isSafeInteger(kopecks) || kopecks < 0)
    throw new RangeError('Invalid kopeck amount');
  // BigInt preserves even the last kopeck near Number.MAX_SAFE_INTEGER.
  const amount = BigInt(kopecks);
  const rubles = amount / 100n;
  const remainder = amount % 100n;
  if (remainder === 0n) return rubleFormatter.format(rubles);
  return fractionalFormatter
    .formatToParts(rubles)
    .map((part) =>
      part.type === 'fraction'
        ? remainder.toString().padStart(2, '0')
        : part.value,
    )
    .join('');
}
