const formatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
export function money(n) {
  const digits = String(Math.abs(n)).padStart(3, '0')
  return formatter.format((n < 0 ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2)) + ' ₽'
}

// Round the ratio once, to tenths of a percentage point, including negative ties.
export function margin({ profit, revenue }) {
  if (!revenue) return '—'
  const denominator = BigInt(revenue)
  const tenths = (BigInt(Math.abs(profit)) * 1000n + denominator / 2n) / denominator
  const sign = profit < 0 && tenths !== 0n ? '−' : ''
  return sign + tenths / 10n + ',' + (tenths % 10n) + ' %'
}

export const sum = (rows, key) => rows.reduce((n, x) => n + x[key], 0)
export function breakdown(sales, dimension) {
  return Object.entries(Object.groupBy(sales, (x) => x[dimension]))
    .map(([key, rows]) => ({
      key,
      name: dimension === 'product' ? 'Товар ' + key : key === 'WB' ? 'Wildberries' : key,
      ...Object.fromEntries(
        ['qty', 'revenue', 'cost', 'expenses', 'profit'].map((k) => [k, sum(rows, k)]),
      ),
    }))
    .sort((a, b) => b.profit - a.profit)
}
