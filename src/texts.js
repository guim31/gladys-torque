// -----------------------------------------------------------------------------
// Every text the container produces, in the four languages of the Gladys
// interface (German says "du", Spanish "usted"). Picked with the `language`
// field of the configuration: a device integration and its scene actions do
// not receive the user's language (a widget does).
// -----------------------------------------------------------------------------

export const pick = (table, language) => table[language] ?? table.en;

// Feature names (frozen at the device creation in Gladys).
export const NAMES = {
  en: {
    speed: 'Speed',
    rpm: 'Engine speed (rpm)',
    coolant: 'Coolant temperature',
    fuel: 'Fuel level',
    load: 'Engine load',
    voltage: 'Battery voltage',
    consumption: 'Average consumption (L/100 km)',
    fuel_used: 'Fuel used on the trip',
    trip_distance: 'Trip distance',
    distance_home: 'Distance from home',
    at_home: 'At home',
    driving: 'Driving',
    last_upload: 'Last upload',
    trip_start: 'Trip start',
  },
  fr: {
    speed: 'Vitesse',
    rpm: 'Régime moteur (tr/min)',
    coolant: 'Température liquide de refroidissement',
    fuel: 'Niveau de carburant',
    load: 'Charge moteur',
    voltage: 'Tension de la batterie',
    consumption: 'Consommation moyenne (L/100 km)',
    fuel_used: 'Carburant consommé sur le trajet',
    trip_distance: 'Distance du trajet',
    distance_home: 'Distance de la maison',
    at_home: 'À la maison',
    driving: 'En route',
    last_upload: 'Dernier envoi',
    trip_start: 'Début du trajet',
  },
  de: {
    speed: 'Geschwindigkeit',
    rpm: 'Motordrehzahl (U/min)',
    coolant: 'Kühlmitteltemperatur',
    fuel: 'Tankfüllstand',
    load: 'Motorlast',
    voltage: 'Batteriespannung',
    consumption: 'Durchschnittsverbrauch (L/100 km)',
    fuel_used: 'Kraftstoffverbrauch der Fahrt',
    trip_distance: 'Fahrstrecke',
    distance_home: 'Entfernung von zu Hause',
    at_home: 'Zu Hause',
    driving: 'Unterwegs',
    last_upload: 'Letzte Übertragung',
    trip_start: 'Fahrtbeginn',
  },
  es: {
    speed: 'Velocidad',
    rpm: 'Régimen del motor (rpm)',
    coolant: 'Temperatura del refrigerante',
    fuel: 'Nivel de combustible',
    load: 'Carga del motor',
    voltage: 'Tensión de la batería',
    consumption: 'Consumo medio (L/100 km)',
    fuel_used: 'Combustible consumido en el trayecto',
    trip_distance: 'Distancia del trayecto',
    distance_home: 'Distancia de casa',
    at_home: 'En casa',
    driving: 'En marcha',
    last_upload: 'Último envío',
    trip_start: 'Inicio del trayecto',
  },
};

// Status of a car: widget badge and `status` output of the scene action.
export const STATUS_LABELS = {
  en: { driving: 'Driving', home: 'At home', parked: 'Parked', unknown: 'No data' },
  fr: { driving: 'En route', home: 'À la maison', parked: 'À l’arrêt', unknown: 'Aucune donnée' },
  de: { driving: 'Unterwegs', home: 'Zu Hause', parked: 'Geparkt', unknown: 'Keine Daten' },
  es: { driving: 'En marcha', home: 'En casa', parked: 'Aparcado', unknown: 'Sin datos' },
};

// Connection status shown in the Configuration screen (multi-language).
export const CONNECTION_TEXT = {
  receiverDown: {
    en: 'The receiver of the Torque uploads does not answer: restart the integration.',
    fr: "Le récepteur des envois de Torque ne répond pas : redémarrez l'intégration.",
    de: 'Der Empfänger der Torque-Übertragungen antwortet nicht: Starte die Integration neu.',
    es: 'El receptor de los envíos de Torque no responde: reinicie la integración.',
  },
  noToken: {
    en: 'Choose a secret token of at least 8 characters: uploads are refused until then.',
    fr: "Choisissez un jeton secret d'au moins 8 caractères : les envois sont refusés en attendant.",
    de: 'Wähle ein geheimes Token mit mindestens 8 Zeichen: Bis dahin werden Übertragungen abgelehnt.',
    es: 'Elija un token secreto de al menos 8 caracteres: hasta entonces se rechazan los envíos.',
  },
  initFailed: {
    en: 'The integration could not start: see its logs.',
    fr: "L'intégration n'a pas pu démarrer : consultez ses journaux.",
    de: 'Die Integration konnte nicht starten: Sieh dir ihre Protokolle an.',
    es: 'La integración no ha podido iniciarse: consulte sus registros.',
  },
};

// Errors of the scene action and of the manual action.
export const ACTION_ERRORS = {
  unknown_car: {
    en: 'This car has not sent anything to the integration yet.',
    fr: "Cette voiture n'a encore rien envoyé à l'intégration.",
    de: 'Dieses Auto hat der Integration noch nichts gesendet.',
    es: 'Este coche todavía no ha enviado nada a la integración.',
  },
  nothing_to_forget: {
    en: 'Every car is added to Gladys: nothing to forget.',
    fr: 'Toutes les voitures sont ajoutées à Gladys : rien à oublier.',
    de: 'Alle Autos sind in Gladys hinzugefügt: Nichts zu vergessen.',
    es: 'Todos los coches están añadidos a Gladys: nada que olvidar.',
  },
};

export const ACTION_DONE = {
  forgotten: {
    en: '%d car(s) not added to Gladys forgotten.',
    fr: '%d voiture(s) non ajoutée(s) à Gladys oubliée(s).',
    de: '%d nicht in Gladys hinzugefügte(s) Auto(s) vergessen.',
    es: '%d coche(s) no añadido(s) a Gladys olvidado(s).',
  },
};

/** The default name of a car without a Torque profile name. */
export function defaultCarName(id) {
  return `Torque ${id.slice(0, 6)}`;
}

const LOCALES = { en: 'en-GB', fr: 'fr-FR', de: 'de-DE', es: 'es-ES' };

/**
 * A time for a text feature or a scene: `14:05` today, `03/11 14:05` before.
 * @param {number} ms
 * @param {string} language
 * @param {number | null} now null: always the full date
 */
export function formatTime(ms, language, now) {
  const locale = LOCALES[language] ?? LOCALES.en;
  const date = new Date(ms);
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const sameDay =
    now !== null && new Date(now).toLocaleDateString(locale) === date.toLocaleDateString(locale);
  if (sameDay) {
    return time;
  }
  const day = date.toLocaleDateString(locale, { day: '2-digit', month: '2-digit' });
  return `${day} ${time}`;
}

/** `12.3 km` with the decimal separator of the language. */
export function formatNumber(value, language, digits = 1) {
  return value.toLocaleString(LOCALES[language] ?? LOCALES.en, {
    maximumFractionDigits: digits,
  });
}

// The sentence of the scene action `get_car`.
const SENTENCES = {
  en: {
    driving: '%s is driving',
    home: '%s is at home',
    parked: '%s is parked',
    away: ', %s km from home',
    fuel: ', fuel %s %',
    unknown: '%s has sent nothing yet',
  },
  fr: {
    driving: '%s est en route',
    home: '%s est à la maison',
    parked: '%s est à l’arrêt',
    away: ', à %s km de la maison',
    fuel: ', carburant %s %',
    unknown: "%s n'a encore rien envoyé",
  },
  de: {
    driving: '%s ist unterwegs',
    home: '%s ist zu Hause',
    parked: '%s ist geparkt',
    away: ', %s km von zu Hause',
    fuel: ', Tank %s %',
    unknown: '%s hat noch nichts gesendet',
  },
  es: {
    driving: '%s está en marcha',
    home: '%s está en casa',
    parked: '%s está aparcado',
    away: ', a %s km de casa',
    fuel: ', combustible %s %',
    unknown: '%s todavía no ha enviado nada',
  },
};

/** "Clio is parked, 12.3 km from home, fuel 40 %." */
export function carSentence(view, language) {
  const texts = pick(SENTENCES, language);
  if (view.status === 'unknown') {
    return `${texts.unknown.replace('%s', view.name)}.`;
  }
  let sentence = texts[view.status].replace('%s', view.name);
  if (view.status !== 'home' && view.distanceKm !== null) {
    sentence += texts.away.replace('%s', formatNumber(view.distanceKm, language));
  }
  if (view.values.fuel !== undefined) {
    sentence += texts.fuel.replace('%s', String(Math.round(view.values.fuel)));
  }
  return `${sentence}.`;
}
