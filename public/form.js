function moneyField(name, title, initial = '') {
  return `<label>${title}, ₽
    <input name="${name}" inputmode="decimal" required pattern="[0-9]+([.,][0-9]{1,2})?"
      title="Введите сумму в рублях, например 1250,50" placeholder="0,00" value="${initial}">
  </label>`
}

// Parse decimal digits directly so rounding in binary arithmetic can't change a kopeck.
function kopecks(value) {
  const [whole, fraction = ''] = value.split(/[.,]/)
  const amount = Number(whole + fraction.padEnd(2, '0'))
  if (!Number.isSafeInteger(amount)) throw new Error('Слишком большая сумма')
  return amount
}

export function openForm(onSave, date) {
  if (document.querySelector('.operation-dialog')) return
  const dialog = document.createElement('dialog')
  dialog.className = 'operation-dialog'
  dialog.setAttribute('aria-labelledby', 'operation-title')
  dialog.innerHTML = `
    <form autocomplete="off">
      <div class="op-heading">
        <h2 id="operation-title">Новая операция</h2>
        <button type="button" aria-label="Закрыть" class="op-close">×</button>
      </div>
      <fieldset class="op-type" aria-label="Тип операции">
        <label><input type="radio" name="type" value="receipt" checked>Поступление</label>
        <label><input type="radio" name="type" value="sale">Продажа</label>
      </fieldset>
      <fieldset class="op-grid">
        <label>Дата<input type="date" name="date" min="1000-01-01" max="9999-12-31" required></label>
        <label>Товар<select name="product">
          <option value="А">Товар А</option><option value="Б">Товар Б</option>
        </select></label>
        <label>Количество, шт.<input name="qty" type="number" min="1" step="1" value="1" required></label>
        ${moneyField('price', 'Цена за шт.')}
      </fieldset>
      <fieldset class="op-grid op-sale" hidden disabled>
        <label>Площадка<select name="market">
          <option>Ozon</option><option>WB</option>
        </select></label>
        ${moneyField('commission', 'Комиссия', '0')}
        ${moneyField('logistics', 'Логистика', '0')}
        ${moneyField('ads', 'Реклама', '0')}
        <small>Укажите расходы за всю продажу.</small>
      </fieldset>
      <div class="op-error" role="alert"></div>
      <button class="op-submit" type="submit">Добавить поступление</button>
    </form>`
  const form = dialog.querySelector('form')
  const saleFields = form.querySelector('.op-sale')
  const submit = form.querySelector('.op-submit')
  const error = form.querySelector('.op-error')
  form.elements.date.value = date
  form.oninput = () => {
    error.textContent = ''
    const sale = form.elements.type.value === 'sale'
    saleFields.hidden = saleFields.disabled = !sale
    submit.textContent = sale ? 'Добавить продажу' : 'Добавить поступление'
  }
  dialog.oncancel = (event) => {
    if (submit.disabled) event.preventDefault()
  }
  dialog.onclose = () => dialog.remove()
  const close = form.querySelector('.op-close')
  close.onclick = () => dialog.close()
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (submit.disabled) return
    const op = Object.fromEntries(new FormData(form))
    try {
      op.qty = Number(op.qty)
      if (!Number.isSafeInteger(op.qty)) throw new Error('Проверьте количество')
      op.price = kopecks(op.price)
      if (!op.price) throw new Error('Цена должна быть больше нуля')
      if (op.type === 'sale') {
        for (const key of ['commission', 'logistics', 'ads']) op[key] = kopecks(op[key])
      }
      close.disabled = submit.disabled = true
      for (const group of form.querySelectorAll('fieldset')) group.disabled = true
      await onSave(op)
      dialog.close()
    } catch (reason) {
      close.disabled = submit.disabled = false
      for (const group of form.querySelectorAll('fieldset')) group.disabled = group.hidden
      error.textContent = reason.message
    }
  }
  document.body.append(dialog)
  dialog.showModal()
}
