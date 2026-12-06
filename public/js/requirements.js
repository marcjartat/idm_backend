// Abschnitt Voraussetzungen: Optionen nur bei ausgewählten Einträgen, Tage nur bei „nachreichen“.
document.querySelectorAll('[data-rq-row]').forEach((row) => {
  const on = row.querySelector('[data-rq-on]');
  const opts = row.querySelector('[data-rq-opts]');
  const timing = row.querySelector('[data-rq-timing]');
  const days = row.querySelector('[data-rq-days]');
  const update = () => { opts.hidden = !on.checked; days.hidden = timing.value !== 'later'; };
  on.addEventListener('change', update);
  timing.addEventListener('change', update);
  update();
});
