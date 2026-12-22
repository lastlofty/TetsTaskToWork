import { money } from './metrics.js'

const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 })

function batch(lot, total) {
  const cost = lot.qty * lot.price
  const share = cost / total
  const label =
    share < 0.0005 ? '&lt; 0,1 %' : share >= 0.9995 && share < 1 ? '&gt; 99,9 %' : percent.format(share)
  const date = lot.date.split('-').reverse().join('.')
  return `<li>
    <div><strong>№${lot.id}</strong> · <time datetime="${lot.date}">${date}</time>
      <div class="fifo-units">${lot.qty} шт. × ${money(lot.price)}</div>
    </div>
    <div class="fifo-cost"><b>${money(cost)}</b><span>${label}</span></div>
    <div class="fifo-bar" aria-hidden="true"><i style="width:${share * 100}%"></i></div>
  </li>`
}

export function fifo({ allocations, cost }) {
  return `<figure class="fifo">
    <figcaption>Доля каждой партии в себестоимости</figcaption>
    <ol role="list">${allocations.map((lot) => batch(lot, cost)).join('')}</ol>
  </figure>`
}
