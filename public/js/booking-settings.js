// Abschnitt Buchung: Felder je nach Buchungsart und „eigene Buchungsart“ ein- und ausblenden.
document.querySelectorAll('[data-booking-settings]').forEach((box) => {
  const own = box.querySelector('[data-bk-own]');
  const editor = box.querySelector('[data-bk-editor]');
  const mode = box.querySelector('[data-bk-mode]');
  const update = () => {
    if (own) editor.hidden = !own.checked;
    box.querySelectorAll('[data-bk-show]').forEach((el) => { el.hidden = !el.dataset.bkShow.split(' ').includes(mode.value); });
  };
  if (own) own.addEventListener('change', update);
  mode.addEventListener('change', update);
  update();
});
