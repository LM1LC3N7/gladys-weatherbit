// -----------------------------------------------------------------------------
// Weatherbit weather codes and alerts -> the pivot values of Gladys (pure).
// Codes: weatherbit.io/api/codes.
// -----------------------------------------------------------------------------

import { WEATHER_CONDITIONS as C } from '@gladysassistant/integration-sdk';

// Anything not listed is `unknown`, never guessed.
const CONDITIONS = new Map([
  [200, C.THUNDERSTORM], // thunderstorm with light rain
  [201, C.THUNDERSTORM],
  [202, C.THUNDERSTORM],
  [230, C.THUNDERSTORM], // thunderstorm with drizzle
  [231, C.THUNDERSTORM],
  [232, C.THUNDERSTORM],
  [233, C.THUNDERSTORM], // thunderstorm with hail
  [300, C.DRIZZLE],
  [301, C.DRIZZLE],
  [302, C.DRIZZLE],
  [500, C.RAIN], // light rain
  [501, C.RAIN], // moderate rain
  [502, C.POURING], // heavy rain
  [511, C.FREEZING_RAIN],
  [520, C.RAIN], // light shower rain
  [521, C.RAIN],
  [522, C.POURING], // heavy shower rain
  [600, C.SNOW],
  [601, C.SNOW],
  [602, C.SNOW],
  [610, C.SLEET], // mix snow/rain
  [611, C.SLEET],
  [612, C.SLEET],
  [621, C.SNOW], // snow shower
  [622, C.SNOW],
  [623, C.SNOW], // flurries
  [700, C.FOG], // mist
  [711, C.FOG], // smoke
  [721, C.FOG], // haze
  [731, C.SANDSTORM], // sand/dust
  [741, C.FOG],
  [751, C.FREEZING_FOG],
  [800, C.CLEAR],
  [801, C.PARTLY_CLOUDY], // few clouds
  [802, C.PARTLY_CLOUDY], // scattered clouds
  [803, C.CLOUD], // broken clouds
  [804, C.CLOUD], // overcast
  [900, C.UNKNOWN], // unknown precipitation
]);

export function toCondition(code) {
  return Number.isInteger(code) && CONDITIONS.has(code) ? CONDITIONS.get(code) : C.UNKNOWN;
}

// Weatherbit severities (Advisory, Watch, Warning) -> CAP. Anything else is
// kept as the lowest level (an alert is never dropped for its level).
const SEVERITIES = { warning: 'severe', watch: 'moderate', advisory: 'minor' };
export const SEVERITY_RANK = { extreme: 4, severe: 3, moderate: 2, minor: 1 };

export function toSeverity(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return Object.hasOwn(SEVERITIES, key) ? SEVERITIES[key] : 'minor';
}

// The phenomenon, from the alert title (English, French, German, Spanish).
// Order matters: "thunderstorm" before "storm", "wind chill" before "wind",
// "freezing rain" before "rain". No match: no type (the core keeps the text).
const TYPES = [
  ['thunderstorm', /thunder|orage|gewitter|tormenta/],
  ['avalanche', /avalanche|lawine|alud/],
  ['flood', /flood|inondation|crue|hochwasser|überflutung|inundaci/],
  ['coastal', /coastal|storm surge|high surf|rip current|submersion|vagues|sturmflut|costero/],
  ['cold', /wind chill|extreme cold|grand froid|kälte|frío/],
  ['snow', /snow|blizzard|ice storm|winter|freezing|neige|verglas|schnee|glätte|glatteis|nieve/],
  ['heat', /heat|canicule|chaleur|hitze|calor/],
  ['cold', /cold|frost|freeze|froid|gel\b/],
  ['wind', /wind|gale|hurricane|tornado|cyclone|vent|sturm|orkan|viento/],
  ['rain', /rain|pluie|regen|lluvia/],
  ['fog', /fog|brouillard|nebel|niebla/],
];

export function toAlertType(title) {
  if (typeof title !== 'string') return undefined;
  const lower = title.toLowerCase();
  return TYPES.find(([, re]) => re.test(lower))?.[0];
}
