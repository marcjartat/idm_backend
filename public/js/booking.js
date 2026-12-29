// Öffentliches Buchungsformular: Personen hinzufügen und entfernen, „Ich nehme selbst teil“, Gesamtpreis.
/** Betrag der gewählten Zusätze in root (skip: Teil, der nicht dazugehört). group: Preisgruppe, persons: Personen */
function addonSum(root, { group, persons, skip = '' }) {
  let sum = 0;
  root.querySelectorAll('[data-addon]').forEach((el) => {
    if (skip && el.closest(skip)) return;
    const n = el.type === 'checkbox' ? (el.checked ? 1 : 0) : Math.max(0, Math.floor(Number(el.value) || 0));
    const a = JSON.parse(el.dataset.addon);
    if (!n || a.open || a.free || !a.prices.length) return;
    const p = a.prices.find((x) => x.g === group) || a.prices[0];
    sum += p.f ? p.t : p.t * (a.persons ? persons : n);
  });
  return sum;
}
const PERSON = '[data-bk-self-fields], [data-bk-person]';

document.querySelectorAll('[data-booking-form]').forEach((form) => {
  const qty = form.querySelector('[data-bk-qty]');
  if (qty) { quantityTotal(form, qty); return; }
  const people = form.querySelector('[data-bk-people]');
  const template = form.querySelector('[data-bk-template]');
  const self = form.querySelector('[data-bk-self]');
  const selfFields = form.querySelector('[data-bk-self-fields]');
  const totalBox = form.querySelector('[data-bk-total]');
  let next = Math.max(-1, ...[...people.querySelectorAll('[name$="_first"]')].map((el) => Number(/^p(\d+)_/.exec(el.name)[1]))) + 1;

  const money = (cents) => new Intl.NumberFormat(form.dataset.locale || 'de-AT', { style: 'currency', currency: form.dataset.currency || 'EUR' }).format(cents / 100);

  function addPerson() {
    const html = template.innerHTML.replace(/__i__/g, String(next++));
    people.insertAdjacentHTML('beforeend', html);
    const row = people.lastElementChild;
    row.querySelector('input').focus();
    update();
  }

  /** Gesamtsumme aus den gewählten Preisen; pauschale Preise zählen einmal */
  function update() {
    if (selfFields) selfFields.hidden = !self.checked;
    if (!totalBox) return;
    const rows = [...people.querySelectorAll('[data-bk-person]')].filter((r) => r.querySelector('[name$="_first"]').value.trim());
    let sum = 0; let complete = true; const flats = new Set();
    const add = (sel) => {
      if (totalBox.dataset.single !== '') {
        if (totalBox.dataset.singleFlat === '1') { if (!flats.has('single')) { flats.add('single'); sum += Number(totalBox.dataset.single); } } else sum += Number(totalBox.dataset.single);
        return;
      }
      const opt = sel && sel.selectedOptions[0];
      if (!opt || !opt.value) { complete = false; return; }
      if (opt.dataset.flat === '1') { if (flats.has(opt.value)) return; flats.add(opt.value); }
      sum += Number(opt.dataset.total);
    };
    if (self.checked) add(selfFields && selfFields.querySelector('[data-bk-price]'));
    rows.forEach((r) => add(r.querySelector('[data-bk-price]')));
    const count = rows.length + (self.checked ? 1 : 0);
    const groupIn = (row) => { const sel = row && row.querySelector('[data-bk-price]'); return sel ? sel.value.split('|')[0] : totalBox.dataset.singleGroup; };
    const active = [...(self.checked && selfFields ? [selfFields] : []), ...rows];
    active.forEach((r) => { sum += addonSum(r, { group: groupIn(r), persons: 1 }); });
    sum += addonSum(form, { group: groupIn(active[0]), persons: count, skip: PERSON });
    totalBox.hidden = !count || !complete;
    totalBox.querySelector('[data-bk-sum]').textContent = money(sum);
  }

  form.querySelector('[data-bk-add]').addEventListener('click', addPerson);
  people.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bk-remove]');
    if (!btn) return;
    btn.closest('[data-bk-person]').remove();
    update();
  });
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  // Wer nicht selbst teilnimmt, braucht mindestens eine Zeile; wieder angehakt fallen leere Zeilen weg
  const isEmpty = (row) => [...row.querySelectorAll('input:not([type=checkbox]):not([type=file]), select')].every((el) => !el.value.trim())
    && ![...row.querySelectorAll('input[type=checkbox], input[type=file]')].some((el) => el.checked || (el.files && el.files.length));
  self.addEventListener('change', () => {
    if (!self.checked && !people.children.length) addPerson();
    else if (self.checked) { people.querySelectorAll('[data-bk-person]').forEach((r) => { if (isEmpty(r)) r.remove(); }); update(); }
  });
  update();
});

/** Nur Anzahl: Summe aus Anzahl × Preis; pauschale Preise zählen einmal */
function quantityTotal(form, qty) {
  // Zeilen mit Anzahl hervorheben (bei nur einem Feld nicht nötig)
  const rows = qty.querySelectorAll('.bk-qty-row');
  const mark = () => { if (rows.length > 1) rows.forEach((r) => r.classList.toggle('on', Number(r.querySelector('input').value) > 0)); };
  qty.addEventListener('input', mark);
  mark();
  const totalBox = form.querySelector('[data-bk-total]');
  if (!totalBox) return;
  const money = (cents) => new Intl.NumberFormat(form.dataset.locale || 'de-AT', { style: 'currency', currency: form.dataset.currency || 'EUR' }).format(cents / 100);
  const update = () => {
    let sum = 0; let count = 0; let group = null;
    qty.querySelectorAll('input').forEach((el) => {
      const n = Math.max(0, Math.floor(Number(el.value) || 0));
      if (!n) return;
      count += n;
      if (group === null) group = el.dataset.group || totalBox.dataset.singleGroup;
      if (el.dataset.total) sum += el.dataset.flat === '1' ? Number(el.dataset.total) : n * Number(el.dataset.total);
    });
    sum += addonSum(form, { group, persons: count });
    totalBox.hidden = !count;
    totalBox.querySelector('[data-bk-sum]').textContent = money(sum);
  };
  form.addEventListener('input', update);
  update();
}
