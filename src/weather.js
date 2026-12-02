'use strict';
// Weather for Ask Theo. Gemini on a free key can't look anything up, so when a question is about
// the weather Theo fetches the forecast himself from Open-Meteo (free, no key or sign-up:
// https://open-meteo.com) and hands it to Gemini with the question, to answer in his own words.
// Only the place name goes to Open-Meteo (to find it), then its coordinates (for the forecast).

const GEO = 'https://geocoding-api.open-meteo.com';
const FORECAST = 'https://api.open-meteo.com';
const ARCHIVE = 'https://archive-api.open-meteo.com';
const FORECAST_DAYS = 16;            // as far ahead as Open-Meteo forecasts
const TIMEOUT_MS = 8000;

// Is this question about the weather?
//  · "weather" itself always is;
//  · rain, snow, umbrella… are when it's a question about now or later ("is it raining?",
//    "rain tomorrow?", "rain in Cardiff?"), not "who sang Purple Rain" or "what is acid rain";
//  · forecast, temperature, hot, cold, what to wear… only with a when or a place
//    ("forecast for Manchester", "is it cold in Edinburgh"), not "the sales forecast".
const WEATHER = /\bweather\b/i;
const STRONG = /\b(rain(s|ing|y)?|snow(s|ing|y)?|sunny|sunshine|umbrella|windy|thunder(storms?)?|frost(y)?|fog(gy)?|humid(ity)?|drizzle|sleet|hail(ing)?|storms?|showers)\b/i;
const MILD = /\b(forecast|temperatures?|hot|cold|warm|chilly|freezing|cloudy|sunrise|sunset|degrees|wear|jacket|coat)\b|°/i;
const WHEN = /\b(today|tomorrow|tonight|weekend|this (morning|afternoon|evening|week)|next week|outside|right now|later|(mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;
const ASK = /\b(is it|will it|is there|are there|going to|gonna|should i|do i need|chance of|any)\b/i;
function isWeatherQuestion(text) {
  const t = String(text || '');
  if (WEATHER.test(t)) return true;
  const strong = STRONG.test(t), mild = MILD.test(t);
  if (!strong && !mild) return false;
  if (WHEN.test(t) || findPlace(t)) return true;
  return strong && ASK.test(t);
}

// Words that end a place name ("in Nottingham tomorrow" -> "Nottingham"), or mean it isn't one
// ("in the morning", "for tomorrow", "in my area").
const STOP = new Set(('today tomorrow tonight morning afternoon evening night week weekend weekdays days day hours hour minutes ' +
  'now later moment next this these that the a an my our your here there outside general celsius fahrenheit ' +
  'monday tuesday wednesday thursday friday saturday sunday christmas easter ' +
  'january february march april may june july august september october november december month months year ' +
  'be is are was will would going to like please then and or but if so when what how do does it its with ' +
  'weather forecast rain snow sun wind temperature report update updates app map warning warnings alert alerts ' +
  'right during until from over about by around near in at for').split(' '));
// these can be inside a name ("Stoke on Trent", "Rio de Janeiro") unless a when follows ("Rio on Saturday")
const SOFT = new Set(['on', 'upon']);
const stopWord = w => STOP.has(String(w || '').toLowerCase().replace(/[,.?!]+$/, '')) || /^\d/.test(w || '');

// Reads a place from a list of words, stopping at the first word that isn't part of it.
// Keeps a comma before a region or country ("Paris, Texas").
function takePlace(words) {
  const keep = [];
  if (words.length > 1 && /^the$/i.test(words[0])) words = words.slice(1);   // "in the US", "in the Lake District"
  for (let i = 0; i < words.length && keep.length < 5; i++) {
    const w = words[i], bare = w.replace(/[,.?!]+$/, '');
    if (!bare || stopWord(bare)) break;
    if (SOFT.has(bare.toLowerCase()) && (i === words.length - 1 || stopWord(words[i + 1]))) break;
    const next = words[i + 1];
    if (/,$/.test(w) && next && /^\p{Lu}/u.test(next) && !stopWord(next)) { keep.push(bare + ','); continue; }
    keep.push(bare);
    if (/[,.?!]$/.test(w)) break;
  }
  if (keep.length && SOFT.has(keep[keep.length - 1].toLowerCase())) keep.pop();
  const place = keep.join(' ').replace(/[,.\-']+$/, '').trim();
  // a real place name starts with a letter and isn't endless ("]] ignore…", "🐱", 5000 letters)
  return place && keep.length <= 4 && place.length <= 60 && /^\p{L}/u.test(place) ? place : null;
}

/** Finds the place in a question ("weather in New York this weekend" -> "New York"), or null. */
function findPlace(text) {
  const t = String(text || '').replace(/[’]/g, "'");
  // "in/at/for/near/around <place>"
  for (const m of t.matchAll(/\b(?:in|at|for|near|around)\s+(.+)$/giu)) {
    const place = takePlace(m[1].split(/\s+/));
    if (place) return place;
  }
  // "weather <place>" ("weather nottingham", "forecast Leeds tomorrow")
  const after = /\b(?:weather|forecast)\s+(.+)$/iu.exec(t);
  if (after) { const place = takePlace(after[1].split(/\s+/)); if (place) return place; }
  // "<place> weather" ("Nottingham weather tomorrow"; not "<place> forecast": "sales forecast")
  const before = /([\p{L}][\p{L}'.\-]*(?:\s+[\p{L}][\p{L}'.\-]*){0,2})\s+weather\b/iu.exec(t);
  if (before) {
    const words = before[1].split(/\s+/);
    while (words.length && STOP.has(words[0].toLowerCase().replace(/'.*$/, ''))) words.shift();
    const place = words.join(' ');
    if (words.length && words.every(w => !stopWord(w) && !/'/.test(w)) && place.length <= 60) return place;
  }
  return null;
}

// What Open-Meteo's weather codes (WMO) mean
const CODES = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Freezing fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Light freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Light freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Light showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Light snow showers', 86: 'Snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with light hail', 99: 'Thunderstorm with hail',
};
const sky = c => CODES[c] || `weather code ${c}`;
const r0 = x => Math.round(Number(x));
const mph = kmh => r0(Number(kmh) * 0.621371);

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// "2026-12-03" -> "Thu 3 Dec", or "Thursday 3 December 2026" in full (the same on every computer)
function dayName(iso, full) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const w = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return full ? `${w} ${d} ${MONTHS[m - 1]} ${y}` : `${w.slice(0, 3)} ${d} ${MONTHS[m - 1].slice(0, 3)}`;
}

/** Turns Open-Meteo's place + forecast into plain text for Gemini. */
function describe(place, f) {
  const us = place.country_code === 'US';
  const temp = c => us ? `${r0(c)}°C (${r0(c * 9 / 5 + 32)}°F)` : `${r0(c)}°C`;
  const where = [place.name, place.admin1 && place.admin1 !== place.name ? place.admin1 : null, place.country].filter(Boolean).join(', ');
  const cur = f.current || {};
  const nowLocal = String(cur.time || '').replace('T', ' ');
  const today = (f.daily && f.daily.time && f.daily.time[0]) || String(cur.time || '').slice(0, 10);
  const lines = [
    `Weather for ${where} from Open-Meteo, fetched just now. Local time there: ${nowLocal}` +
      (today ? ` (today is ${dayName(today, true)}).` : '.'),
  ];
  if (cur.temperature_2m != null) {
    lines.push(`Now: ${sky(cur.weather_code)}, ${temp(cur.temperature_2m)} (feels like ${temp(cur.apparent_temperature)}), ` +
      `wind ${r0(cur.wind_speed_10m)} km/h (${mph(cur.wind_speed_10m)} mph), precipitation ${cur.precipitation} mm.`);
  }
  const d = f.daily || {};
  if (Array.isArray(d.time) && d.time.length) {
    lines.push('Day by day:');
    d.time.forEach((day, i) => {
      const label = dayName(day) + (i === 0 ? ' (today)' : i === 1 ? ' (tomorrow)' : '');
      const bits = [sky(d.weather_code[i]), `${temp(d.temperature_2m_min[i])} to ${temp(d.temperature_2m_max[i])}`];
      if (d.precipitation_probability_max && d.precipitation_probability_max[i] != null) bits.push(`chance of rain or snow ${d.precipitation_probability_max[i]}%`);
      if (d.precipitation_sum && d.precipitation_sum[i] != null) bits.push(`${d.precipitation_sum[i]} mm`);
      if (d.wind_speed_10m_max && d.wind_speed_10m_max[i] != null) bits.push(`wind up to ${r0(d.wind_speed_10m_max[i])} km/h (${mph(d.wind_speed_10m_max[i])} mph)`);
      if (d.sunrise && d.sunset) bits.push(`sunrise ${String(d.sunrise[i]).slice(11)}, sunset ${String(d.sunset[i]).slice(11)}`);
      lines.push(`- ${label}: ${bits.join(', ')}`);
    });
  }
  return lines.join('\n');
}

// A date further ahead than the forecast goes ("in March", "on 25 January", "next month"):
// returns { start, end, label } for the month or day asked about, else null.
// `today` is "YYYY-MM-DD" (the place's own date).
const MONTH_RE = /\b(?:(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:\s+(\d{1,2})(?:st|nd|rd|th)?\b)?/i;
const iso = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const daysIn = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
function farAhead(text, today) {
  const [ty, tm, td] = String(today).split('-').map(Number);
  if (!ty) return null;
  const t0 = Date.UTC(ty, tm - 1, td);
  let y, m, day = null;
  const n = /\bnext month\b/i.test(text) ? 1 : (/\bin (\d{1,2}|two|three|four|five|six) months?\b/i.exec(text) || [])[1];
  const mm = MONTH_RE.exec(text);
  if (n) {
    const k = { two: 2, three: 3, four: 4, five: 5, six: 6 }[String(n).toLowerCase()] || Number(n);
    m = (tm - 1 + k) % 12; y = ty + Math.floor((tm - 1 + k) / 12);
  } else if (mm && !(/^may$/i.test(mm[2]) && !mm[1] && !mm[3] && !/\bin may\b/i.test(text))) {   // "may" the verb
    m = MONTHS.findIndex(x => x.toLowerCase().startsWith(mm[2].toLowerCase().slice(0, 3)));
    day = Number(mm[1] || mm[3]) || null;
    if (day && day > daysIn(ty, m)) day = null;
    y = ty;
    // the next time that month (or day) comes round
    if (Date.UTC(y, m, day || daysIn(y, m)) < t0) y++;
  } else return null;
  const from = Date.UTC(y, m, day || 1);
  if ((from - t0) / 864e5 < FORECAST_DAYS) return null;      // the forecast covers it
  return day ? { start: iso(y, m, day), end: iso(y, m, day), label: `${day} ${MONTHS[m]} ${y}`, month: m, year: y, day }
    : { start: iso(y, m, 1), end: iso(y, m, daysIn(y, m)), label: `${MONTHS[m]} ${y}`, month: m, year: y, day };
}

// Last year's weather for that month (or the week around that day), summed up for Gemini.
function lastYear(far, a) {
  const d = a && a.daily;
  if (!d || !Array.isArray(d.time) || !d.time.length) return null;
  const ok = arr => (arr || []).filter(x => x != null && Number.isFinite(Number(x))).map(Number);
  const hi = ok(d.temperature_2m_max), lo = ok(d.temperature_2m_min), pr = ok(d.precipitation_sum);
  if (!hi.length || !lo.length) return null;
  const avg = xs => Math.round(xs.reduce((s, x) => s + x, 0) / xs.length * 10) / 10;
  const when = far.day ? `the week around ${far.day} ${MONTHS[far.month]} ${far.year - 1}` : `${MONTHS[far.month]} ${far.year - 1}`;
  return `Last year, in ${when}, it was like this here: highs averaged ${avg(hi)}°C and lows ${avg(lo)}°C ` +
    `(warmest ${Math.max(...hi)}°C, coldest ${Math.min(...lo)}°C); it rained or snowed on ${pr.filter(x => x >= 1).length} of ${d.time.length} days ` +
    `(${Math.round(pr.reduce((s, x) => s + x, 0))} mm in all).`;
}

// Countries, states and regions have no one forecast: Theo uses their main city ("Town, Region", so
// the right namesake is found) and says the weather varies across the area. ("weather in UK" once
// found a village called Uk in Russia, and "Texas" a village in Mexico.)
const AREA = {};
for (const [names, city] of [
  ['uk|united kingdom|great britain|britain|england', 'London, England'], ['scotland', 'Edinburgh, Scotland'], ['wales', 'Cardiff, Wales'],
  ['northern ireland', 'Belfast, Northern Ireland'], ['ireland|republic of ireland', 'Dublin, Ireland'],
  ['us|usa|united states|united states of america|america', 'New York, New York'], ['canada', 'Toronto, Ontario'],
  ['mexico', 'Mexico City, Mexico'], ['brazil', 'São Paulo, Brazil'], ['argentina', 'Buenos Aires, Argentina'],
  ['france', 'Paris, France'], ['spain', 'Madrid, Spain'], ['portugal', 'Lisbon, Portugal'], ['italy', 'Rome, Italy'],
  ['germany', 'Berlin, Germany'], ['netherlands|holland', 'Amsterdam, Netherlands'], ['belgium', 'Brussels, Belgium'],
  ['switzerland', 'Zurich, Switzerland'], ['austria', 'Vienna, Austria'], ['poland', 'Warsaw, Poland'], ['sweden', 'Stockholm, Sweden'],
  ['norway', 'Oslo, Norway'], ['denmark', 'Copenhagen, Denmark'], ['finland', 'Helsinki, Finland'], ['greece', 'Athens, Greece'],
  ['turkey|türkiye', 'Istanbul, Turkey'], ['russia', 'Moscow, Russia'], ['ukraine', 'Kyiv, Ukraine'], ['china', 'Beijing, China'],
  ['japan', 'Tokyo, Japan'], ['korea|south korea', 'Seoul, South Korea'], ['india', 'Delhi, India'], ['pakistan', 'Karachi, Pakistan'],
  ['nigeria', 'Lagos, Nigeria'], ['kenya', 'Nairobi, Kenya'], ['south africa', 'Johannesburg, South Africa'], ['egypt', 'Cairo, Egypt'],
  ['australia', 'Sydney, New South Wales'], ['new zealand', 'Auckland, New Zealand'],
  // US states (not Georgia or Washington: those are also a country and a city), by their biggest city
  ['alabama', 'Birmingham, Alabama'], ['alaska', 'Anchorage, Alaska'], ['arizona', 'Phoenix, Arizona'], ['arkansas', 'Little Rock, Arkansas'],
  ['california', 'Los Angeles, California'], ['colorado', 'Denver, Colorado'], ['connecticut', 'Bridgeport, Connecticut'],
  ['delaware', 'Wilmington, Delaware'], ['florida', 'Jacksonville, Florida'], ['hawaii', 'Honolulu, Hawaii'], ['idaho', 'Boise, Idaho'],
  ['illinois', 'Chicago, Illinois'], ['indiana', 'Indianapolis, Indiana'], ['iowa', 'Des Moines, Iowa'], ['kansas', 'Wichita, Kansas'],
  ['kentucky', 'Louisville, Kentucky'], ['louisiana', 'New Orleans, Louisiana'], ['maine', 'Portland, Maine'], ['maryland', 'Baltimore, Maryland'],
  ['massachusetts', 'Boston, Massachusetts'], ['michigan', 'Detroit, Michigan'], ['minnesota', 'Minneapolis, Minnesota'],
  ['mississippi', 'Jackson, Mississippi'], ['missouri', 'Kansas City, Missouri'], ['montana', 'Billings, Montana'], ['nebraska', 'Omaha, Nebraska'],
  ['nevada', 'Las Vegas, Nevada'], ['new hampshire', 'Manchester, New Hampshire'], ['new jersey', 'Newark, New Jersey'],
  ['new mexico', 'Albuquerque, New Mexico'], ['new york state', 'New York, New York'], ['north carolina', 'Charlotte, North Carolina'],
  ['north dakota', 'Fargo, North Dakota'], ['ohio', 'Columbus, Ohio'], ['oklahoma', 'Oklahoma City, Oklahoma'], ['oregon', 'Portland, Oregon'],
  ['pennsylvania', 'Philadelphia, Pennsylvania'], ['rhode island', 'Providence, Rhode Island'], ['south carolina', 'Charleston, South Carolina'],
  ['south dakota', 'Sioux Falls, South Dakota'], ['tennessee', 'Nashville, Tennessee'], ['texas', 'Houston, Texas'], ['utah', 'Salt Lake City, Utah'],
  ['vermont', 'Burlington, Vermont'], ['virginia', 'Virginia Beach, Virginia'], ['west virginia', 'Charleston, West Virginia'],
  ['wisconsin', 'Milwaukee, Wisconsin'], ['wyoming', 'Cheyenne, Wyoming'],
  ['ontario', 'Toronto, Ontario'], ['quebec|québec', 'Montreal, Quebec'], ['british columbia', 'Vancouver, British Columbia'],
  ['alberta', 'Calgary, Alberta'], ['manitoba', 'Winnipeg, Manitoba'], ['nova scotia', 'Halifax, Nova Scotia'],
  ['new south wales', 'Sydney, New South Wales'], ['queensland', 'Brisbane, Queensland'], ['western australia', 'Perth, Western Australia'],
  ['south australia', 'Adelaide, South Australia'], ['tasmania', 'Hobart, Tasmania'],
]) for (const n of names.split('|')) AREA[n] = city;
// too big for one city to stand for
const BIG = new Set('europe|asia|africa|south america|north america|antarctica|the world|world|earth|middle east|scandinavia'.split('|'));
const areaKey = name => name.toLowerCase().replace(/\./g, '').replace(/^the\s+/, '').trim();

async function getJSON(fetchImpl, url, signal) {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  if (signal) { if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true }); }
  const timer = setTimeout(stop, TIMEOUT_MS);
  try {
    const r = await fetchImpl(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', stop);
  }
}

/**
 * If the question is about the weather, fetches the forecast.
 * @returns {Promise<null | {ok:boolean, context:string, place?:string}>}
 *   null: not a weather question. Otherwise `context` is what Gemini should know: the forecast
 *   (ok) or why there isn't one (no place given, place not found, service unreachable).
 *   `place` is the place to remember for next time ("what's the weather tomorrow?").
 */
async function lookupWeather(text, { fetchImpl, signal, savedPlace, geoBase, forecastBase, archiveBase, country } = {}) {
  if (!isWeatherQuestion(text)) return null;
  const f = fetchImpl || fetch;
  const asked = findPlace(text);
  let name = asked || (typeof savedPlace === 'string' && savedPlace.trim().slice(0, 80)) || null;
  if (!name) {
    return { ok: false, context: 'Theo’s weather check: the user didn’t say where, so no forecast was fetched. If they want the weather, ask which town or city (Theo remembers it after that). Don’t guess the weather.' };
  }
  try {
    // a whole country or continent has no one forecast: ask which town ("weather in UK" once found
    // a village called Uk in Russia)
    if (BIG.has(areaKey(name))) {
      return { ok: false, context: `Theo’s weather check: “${name}” is a whole continent or region, so there’s no one forecast for it. Ask which town or city the user means. Don’t guess the weather.` };
    }
    // a country or state: its main city stands in for it
    const area = AREA[areaKey(name)] ? name : null;
    if (area) name = AREA[areaKey(name)];
    // "Paris, Texas": look up "Paris", then pick the one in Texas
    const [town, ...rest] = name.split(',').map(x => x.trim()).filter(Boolean);
    const region = rest.join(' ').toLowerCase();
    const q = encodeURIComponent(town.slice(0, 80));
    const geo = await getJSON(f, `${geoBase || GEO}/v1/search?name=${q}&count=10&language=en&format=json`, signal);
    const found = (geo && Array.isArray(geo.results) ? geo.results : []).filter(p => p && p.latitude != null && p.longitude != null);
    const inRegion = p => [p.admin1, p.admin2, p.country, p.country_code].some(x => x && String(x).toLowerCase().startsWith(region));
    // several places with this name: the one in the user's own country, unless the best-known one is a
    // big city ("Richmond" from the UK is Richmond in London; "Paris" is still Paris, France)
    const home = !region && country && found.find(p => p.country_code === country);
    const place = (region && found.find(inRegion)) || (home && !(found[0].population >= 100000) ? home : found[0]);
    if (place && /^(PCL|CONT|ADM1)/.test(place.feature_code || '') && !region) {   // one not on the list above
      return { ok: false, context: `Theo’s weather check: “${name}” is a whole country or region, so there’s no one forecast for it. Ask which town or city the user means. Don’t guess the weather.` };
    }
    if (!place) {
      return { ok: false, context: `Theo’s weather check: no place called “${name}” was found. Ask the user to check the spelling or name a nearby town. Don’t guess the weather.` };
    }
    const params = [
      `latitude=${place.latitude}`, `longitude=${place.longitude}`, 'timezone=auto', `forecast_days=${FORECAST_DAYS}`,
      'current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation',
      'daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,sunrise,sunset',
    ].join('&');
    const fc = await getJSON(f, `${forecastBase || FORECAST}/v1/forecast?${params}`, signal);
    if (!fc || (!fc.current && !(fc.daily && Array.isArray(fc.daily.time) && fc.daily.time.length))) throw new Error('no forecast in the reply');
    let context = describe(place, fc);
    if (area) context += `\nThe user asked about ${area}, a whole country or region; this is the weather in ${place.name}, its main city. The weather varies across ${area}: say this is for ${place.name}, and that they can ask about a particular town.`;
    // further ahead than the forecast goes: no one knows yet, but last year's weather then gives an idea
    const today = (fc.daily && fc.daily.time && fc.daily.time[0]) || String((fc.current || {}).time || '').slice(0, 10);
    const far = farAhead(text, today);
    if (far) {
      let past = null;
      try {
        const s = new Date(far.start + 'T00:00Z'), e = new Date(far.end + 'T00:00Z');
        if (far.day) { s.setUTCDate(s.getUTCDate() - 3); e.setUTCDate(e.getUTCDate() + 3); }
        const back = x => { x.setUTCFullYear(x.getUTCFullYear() - 1); return x.toISOString().slice(0, 10); };
        const q2 = [`latitude=${place.latitude}`, `longitude=${place.longitude}`, `start_date=${back(s)}`, `end_date=${back(e)}`,
          'daily=temperature_2m_max,temperature_2m_min,precipitation_sum', 'timezone=auto'].join('&');
        past = lastYear(far, await getJSON(f, `${archiveBase || ARCHIVE}/v1/archive?${q2}`, signal));
      } catch (e) { if (signal && signal.aborted) throw e; }
      context += `\nThe user asked about ${far.label}. That is further ahead than any forecast goes (the forecast above covers the next ${FORECAST_DAYS} days), so nobody knows that weather yet. ` +
        (past ? `${past} Give this as a rough idea of what it is usually like then, saying clearly that it is last year’s weather and not a forecast.`
          : 'Say so; you can say what it is usually like there at that time of year in general terms, but don’t make up numbers.');
    }
    // another place with the same name (Springfield, Paris…): say which one this is
    const others = region || area ? [] : found.filter(p => p !== place && p.name === place.name).slice(0, 3)
      .map(p => [p.admin1, p.country].filter(Boolean).join(', '));
    if (others.length) context += `\nThis is the best-known place called ${place.name}. There are others (${others.join('; ')}): if the user may mean another, mention it, and that they can ask with the region, like “${place.name}, ${others[0].split(', ')[0]}”.`;
    // a small place sharing its name with somewhere bigger ("Texas" finds a village in Mexico):
    // let Gemini check it's the right one, and don't remember it as the user's place
    const small = !region && !area && found.length > 1 && !(place.population >= 2000);
    if (small) context += `
Careful: this is a small place (${place.population ? 'population ' + place.population : 'population unknown'}) in ${[place.admin1, place.country].filter(Boolean).join(', ')}. If the user meant somewhere else, such as a state, region or country with that name, don’t use this forecast: ask which town or city they mean.`;
    const remember = small || area ? null : region && place.admin1 ? `${place.name}, ${place.admin1}` : place.name;
    return { ok: true, context, place: remember };
  } catch (e) {
    if (signal && signal.aborted) throw e;
    return { ok: false, context: 'Theo’s weather check: the weather service (Open-Meteo) couldn’t be reached just now. Say so, and don’t guess the weather.' };
  }
}

module.exports = { lookupWeather, isWeatherQuestion, findPlace, describe, farAhead };
