// -----------------------------------------------------------------------------
// Runtime texts shown in Gladys (connection status, test button) in English
// and French. They name fields, never their values.
// -----------------------------------------------------------------------------

const minutes = (ms) => Math.max(1, Math.ceil(ms / 60_000));
const duration = (ms) => {
  const m = minutes(ms);
  return m < 120 ? `${m} min` : `${Math.ceil(m / 60)} h`;
};

const FIELD_NAMES = {
  api_key: { en: 'API key', fr: "clé d'API" },
  refresh_minutes: { en: 'refresh interval', fr: 'intervalle de lecture' },
  daily_budget: { en: 'daily budget', fr: 'budget quotidien' },
  hourly: { en: 'hourly forecast', fr: 'prévisions horaires' },
  alerts: { en: 'alerts', fr: 'alertes' },
};

const DATASET_NAMES = {
  daily: { en: 'daily forecast', fr: 'prévisions par jour' },
  hourly: { en: 'hourly forecast', fr: 'prévisions horaires' },
  alerts: { en: 'alerts', fr: 'alertes' },
};

const names = (fields, lang) => fields.map((f) => FIELD_NAMES[f]?.[lang] ?? f).join(', ');
const sets = (list, lang) => list.map((d) => DATASET_NAMES[d]?.[lang] ?? d).join(', ');

export const T = {
  notConfigured: {
    en: 'Enter the API key of your Weatherbit account.',
    fr: "Saisissez la clé d'API de votre compte Weatherbit.",
  },
  invalid: (fields) => ({
    en: `Invalid configuration: ${names(fields, 'en')}. Nothing is sent to Weatherbit until it is fixed.`,
    fr: `Configuration invalide : ${names(fields, 'fr')}. Rien n'est envoyé à Weatherbit avant correction.`,
  }),
  ready: {
    en: 'Ready: waiting for the first weather request of Gladys.',
    fr: 'Prêt : en attente de la première demande météo de Gladys.',
  },
  ok: (notInPlan) => ({
    en: `Weatherbit answers.${notInPlan.length ? ` Not in your plan: ${sets(notInPlan, 'en')} (asked again in 24 h).` : ''}`,
    fr: `Weatherbit répond.${notInPlan.length ? ` Hors de votre abonnement : ${sets(notInPlan, 'fr')} (redemandé dans 24 h).` : ''}`,
  }),
  refused: {
    en: 'Weatherbit refused this API key twice in a row (HTTP 401/403): nothing more is sent with it. A new key can take a while to be activated: check it on weatherbit.io, then save a new key or press "Test Weatherbit".',
    fr: "Weatherbit a refusé cette clé d'API deux fois de suite (HTTP 401/403) : plus rien n'est envoyé avec elle. Une nouvelle clé peut mettre un moment à être activée : vérifiez-la sur weatherbit.io, puis enregistrez une nouvelle clé ou appuyez sur « Tester Weatherbit ».",
  },
  paused429: (ms) => ({
    en: `Weatherbit asked to slow down or the daily quota is used up (HTTP 429): next request in ${duration(ms)}.`,
    fr: `Weatherbit a demandé de ralentir ou le quota du jour est épuisé (HTTP 429) : prochaine requête dans ${duration(ms)}.`,
  }),
  pausedError: (reason, ms) => ({
    en: `Weatherbit did not answer properly (${reason}): next request in ${duration(ms)}.`,
    fr: `Weatherbit n'a pas répondu correctement (${reason}) : prochaine requête dans ${duration(ms)}.`,
  }),
  budget: (budget, ms) => ({
    en: `Daily budget reached (${budget} calls in 24 hours): next request in ${duration(ms)}. The kept copies are served meanwhile.`,
    fr: `Budget quotidien atteint (${budget} appels en 24 heures) : prochaine requête dans ${duration(ms)}. Les copies gardées sont servies en attendant.`,
  }),
  notServed: (reason) => ({
    en: `Weatherbit has no data for this location (${reason}): asked again after one refresh interval.`,
    fr: `Weatherbit n'a pas de données pour ce lieu (${reason}) : redemandé après un intervalle de lecture.`,
  }),
  noTime: {
    en: 'Not enough time left to ask Weatherbit before Gladys gives up: nothing sent.',
    fr: "Plus assez de temps pour interroger Weatherbit avant que Gladys n'abandonne : rien envoyé.",
  },
  unreadable: (reason) => ({
    en: `Weatherbit answered, but the answer is unreadable (${reason}).`,
    fr: `Weatherbit a répondu, mais la réponse est illisible (${reason}).`,
  }),
  stateUnreadable: {
    en: '/data/state.json is unreadable: read again every 10 s, nothing is sent to Weatherbit meanwhile.',
    fr: "/data/state.json est illisible : relu toutes les 10 s, rien n'est envoyé à Weatherbit en attendant.",
  },
  notWritable: {
    en: '/data/state.json cannot be written: the calls cannot be counted, nothing is sent to Weatherbit until a write succeeds.',
    fr: "/data/state.json ne peut pas être écrit : les appels ne peuvent pas être comptés, rien n'est envoyé à Weatherbit avant qu'une écriture réussisse.",
  },
  reserveUsed: (ms) => ({
    en: `/data/state.json cannot be written: the reserve of 2 calls is used, nothing more is sent until a write succeeds (or for ${duration(ms)}).`,
    fr: `/data/state.json ne peut pas être écrit : la réserve de 2 appels est utilisée, plus rien n'est envoyé avant qu'une écriture réussisse (ou pendant ${duration(ms)}).`,
  }),
  configUnread: (ms) => ({
    en: `The configuration could not be read from Gladys: new try in ${Math.ceil(ms / 1000)} s.`,
    fr: `La configuration n'a pas pu être lue depuis Gladys : nouvel essai dans ${Math.ceil(ms / 1000)} s.`,
  }),
  badLocation: {
    en: 'Invalid coordinates.',
    fr: 'Coordonnées invalides.',
  },
  stopped: {
    en: 'The integration is stopping: nothing sent.',
    fr: "L'intégration s'arrête : rien envoyé.",
  },
  testWait: (ms) => ({
    en: `A test ran less than 30 s ago: try again in ${Math.ceil(ms / 1000)} s.`,
    fr: `Un test a eu lieu il y a moins de 30 s : réessayez dans ${Math.ceil(ms / 1000)} s.`,
  }),
  testOk: ({ temperature, calls, budget }) => ({
    en: `Weatherbit accepted the API key (${temperature} °C at your house now). Calls in the last 24 hours: ${calls} of ${budget}.`,
    fr: `Weatherbit a accepté la clé d'API (${temperature} °C à votre maison en ce moment). Appels sur les dernières 24 heures : ${calls} sur ${budget}.`,
  }),
};

/** The English text of a message, for the errors that Gladys logs. */
export const en = (message) => message.en;
