// Gli istanti hanno un fuso. Una data civile, come quella stampata su un DDT, resta tale.
const rome = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function businessDayOf(instant: Date | string): string {
  return rome.format(typeof instant === 'string' ? new Date(instant) : instant);
}

export function businessToday(now = new Date()): string {
  return businessDayOf(now);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const romeClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
});

/** Un datetime-local italiano deve individuare un solo istante, anche nei cambi d'ora. */
export function romeLocalInstant(value: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::[0-5]\d(?:\.\d{1,3})?)?$/.exec(value);
  if (!m) return null;
  const wall = Date.parse(value + 'Z');
  if (!Number.isFinite(wall)) return null;
  const matches = [1, 2].map(hours => new Date(wall - hours * 3600000))
    .filter(d => businessDayOf(d) === m[1] && romeClock.format(d) === m[2]);
  return matches.length === 1 ? matches[0].toISOString() : null;
}
