function timeContext(instant, timezone) {
  const now = new Date(instant);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    now: now.toISOString(), timezone,
    localDate: `${value.year}-${value.month}-${value.day}`,
    localTime: `${value.hour}:${value.minute}:${value.second}`
  };
}

module.exports = timeContext;
