// Regelmäßige Aufgaben im selben Prozess (Versand der Warteschlange, Erinnerungen).
// Eine Aufgabe läuft nie doppelt: der nächste Lauf startet erst nach dem Ende des vorigen.
// Bei mehreren Prozessen schützt die Aufgabe sich selbst (z. B. SKIP LOCKED in der Warteschlange).
const list = [];
let started = false;

/** name, everyMs, fn: async () => {} */
function register(name, everyMs, fn) {
  list.push({ name, everyMs, fn });
  if (started) schedule(list[list.length - 1], 1000);
}

function schedule(job, delay) {
  const t = setTimeout(async () => {
    try {
      await job.fn();
    } catch (err) {
      console.error(`Aufgabe ${job.name} fehlgeschlagen:`, err);
    }
    schedule(job, job.everyMs);
  }, delay);
  t.unref();
}

function start() {
  if (started) return;
  started = true;
  list.forEach((job, i) => schedule(job, 2000 + i * 500));
}

module.exports = { register, start };
