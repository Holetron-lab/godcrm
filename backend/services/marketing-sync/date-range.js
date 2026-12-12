const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function assertDate(value) {
  const match = DATE_PATTERN.exec(String(value || ''));
  if (!match) throw new Error(`Invalid date: ${value}`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (date.toISOString().slice(0, 10) !== value) throw new Error(`Invalid date: ${value}`);
  return value;
}

export function shiftDate(value, days) {
  const date = new Date(`${assertDate(value)}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function todayInTimezone(timeZone = 'Europe/Moscow', now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function resolvePeriod(config, now = new Date()) {
  const yesterday = shiftDate(todayInTimezone(config.timezone, now), -1);
  const date1 = config.date1 || shiftDate(yesterday, -(Number(config.lookback_days || 7) - 1));
  const end = config.date2 || yesterday;
  assertDate(date1);
  assertDate(end);
  if (date1 > end) throw new Error('date1 must not be after date2');
  if (end > yesterday) throw new Error('Only completed dates can be synchronized');
  return { date1, date2: end };
}
