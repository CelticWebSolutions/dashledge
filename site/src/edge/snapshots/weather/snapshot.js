// Demo stand-in for the Weather collector's snapshot.js: a calm, partly cloudy late-autumn
// evening in Chicago. The date is today's in Chicago; the clock is pinned to 6:40 PM so the
// page always shows the same evening sky. Shape: collector/collect.mjs + collector/weather.mjs.
(() => {
  const now = Date.now();
  const pad = n => String(n).padStart(2, '0');
  // Today's date in Chicago, then whole days after it, as "YYYY-MM-DD".
  const today = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'}).format(now);
  const [y, m, d] = today.split('-').map(Number);
  const dateAfter = n => { const t = new Date(Date.UTC(y, m - 1, d + n)); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); };
  const at = (day, h, min = 0) => dateAfter(day) + 'T' + pad(h) + ':' + pad(min);

  // The next 24 hours from 7 PM: °C, chance of precipitation, sky.
  const temps = [3.6, 3.1, 2.7, 2.2, 1.8, 1.4, 1.1, 0.8, 0.5, 0.3, 0.1, 0.0, 0.4, 1.3, 2.6, 4.0, 5.3, 6.4, 7.1, 7.4, 7.2, 6.5, 5.6, 4.9];
  const rain = [5, 5, 4, 3, 3, 2, 2, 2, 3, 5, 6, 8, 10, 12, 10, 8, 10, 14, 18, 22, 28, 34, 38, 30];
  const kinds = ['partly', 'partly', 'clear', 'clear', 'clear', 'clear', 'clear', 'clear', 'partly', 'partly', 'partly', 'partly',
    'partly', 'partly', 'partly', 'clear', 'clear', 'partly', 'partly', 'cloudy', 'cloudy', 'cloudy', 'cloudy', 'cloudy'];
  const hours = temps.map((temp, i) => {
    const h = (19 + i) % 24, day = 19 + i >= 24 ? 1 : 0;
    return {time: at(day, h), temp, precip: rain[i], kind: kinds[i], isDay: h >= 7 && h < 16};
  });

  // Seven days: today first.
  const week = [
    {high: 7.8, low: 0.6, kind: 'partly', precip: 8, uv: 2},
    {high: 7.4, low: 0.0, kind: 'cloudy', precip: 38, uv: 2},
    {high: 9.1, low: 4.2, kind: 'rain', precip: 72, uv: 1},
    {high: 5.3, low: -1.4, kind: 'partly', precip: 15, uv: 2},
    {high: 2.4, low: -3.8, kind: 'clear', precip: 4, uv: 2},
    {high: 1.6, low: -2.9, kind: 'snow', precip: 46, uv: 1},
    {high: 4.0, low: -1.1, kind: 'partly', precip: 12, uv: 2},
  ];
  const days = week.map((w, i) => ({date: dateAfter(i), ...w,
    sunrise: at(i, 6, 58 + Math.min(i, 1)),
    sunset: at(i, 16, 21 - (i > 2 ? 1 : 0))}));

  const weather = {
    time: at(0, 18, 40), temp: 4.1, feelsLike: 0.6, kind: 'partly', label: 'Partly cloudy', isDay: false,
    high: 7.8, low: 0.6, humidity: 68, wind: 17.4, gusts: 31.2, windFrom: 242, pressure: 1018.6, uv: 0,
    timezone: 'America/Chicago', hours, days,
  };
  // Read a few minutes ago, on the collector's ten-minute rhythm.
  const read = Math.floor(now / 600000) * 600000 - 120000;
  window.weatherSample({at: now, places: {chicago: {
    query: 'Chicago', state: 'ready',
    place: {name: 'Chicago', region: 'Illinois', country: 'United States', countryCode: 'US',
      latitude: 41.85, longitude: -87.65, timezone: 'America/Chicago'},
    weather, at: read, error: null, failures: 0,
  }}});
})();
