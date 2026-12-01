// -----------------------------------------------------------------------------
// Dashboard widget (manifest `widgets`, Gladys 5.1+): `cars`.
//
// Every car on one card, in a `card-list`: its name (as given in Gladys), its
// status as a colored badge (driving, at home, parked), the time of its last
// upload and its fuel level in the subtitle. Tapping a car opens the detail
// panel of the core: battery voltage, coolant, distance from home, trip, and a
// map link (OpenStreetMap) when the user shares coordinates.
//
// In a `card-list`, a `date` replaces the subtitle (core front, v5.2.0): the
// time is written in the subtitle instead.
// -----------------------------------------------------------------------------

import { WIDGET_COLORS } from '@gladysassistant/integration-sdk';
import { WIDGET_KEY } from './hub.js';
import { mapUrl } from './scenes.js';
import { formatNumber, formatTime, NAMES, pick, STATUS_LABELS } from './texts.js';

export { WIDGET_KEY };

// A `list` card-list shows 8 items at most.
export const MAX_ITEMS = 8;

export const TEXT = {
  empty: {
    en: 'No car has sent anything yet: set the upload URL in Torque Pro.',
    fr: "Aucune voiture n'a encore rien envoyé : réglez l'adresse d'envoi dans Torque Pro.",
    de: 'Noch kein Auto hat etwas gesendet: Trage die Upload-Adresse in Torque Pro ein.',
    es: 'Ningún coche ha enviado nada todavía: configure la dirección de envío en Torque Pro.',
  },
  more: {
    en: '%d more car(s) not shown.',
    fr: '%d autre(s) voiture(s) non affichée(s).',
    de: '%d weitere(s) Auto(s) nicht angezeigt.',
    es: '%d coche(s) más no mostrado(s).',
  },
  map: { en: 'Map', fr: 'Carte', de: 'Karte', es: 'Mapa' },
};

const BADGE_COLORS = {
  driving: WIDGET_COLORS.INFO,
  home: WIDGET_COLORS.SUCCESS,
  parked: WIDGET_COLORS.NEUTRAL,
  unknown: WIDGET_COLORS.NEUTRAL,
};

function detail(view, language) {
  // French typography: a space before the colon.
  const line = (label, value) => `${label}${language === 'fr' ? ' : ' : ': '}${value}`;
  const names = NAMES[language];
  const { values } = view;
  const lines = [];
  const add = (key, value, unit, digits = 1) => {
    if (value !== undefined && value !== null) {
      lines.push(line(names[key], `${formatNumber(value, language, digits)}${unit}`));
    }
  };
  add('voltage', values.voltage, ' V');
  add('coolant', values.coolant, ' °C', 0);
  add('distance_home', view.distanceKm, ' km');
  add('trip_distance', values.trip_distance, ' km');
  add('consumption', values.consumption, '');
  if (view.session !== null)
    lines.push(line(names.trip_start, formatTime(view.session, language, null)));
  return lines.join('\n');
}

/**
 * @param {object} hub
 * @param {{ language?: string }} request
 */
export function buildContent(hub, { language = 'en' } = {}) {
  const lang = NAMES[language] ? language : 'en';
  const views = [...hub.cars.values()]
    .map((car) => hub.view(car))
    .filter((view) => view.added)
    .sort((a, b) => a.name.localeCompare(b.name, lang));
  if (views.length === 0) {
    return {
      ttl_seconds: 60,
      components: [{ type: 'text', variant: 'body', text: pick(TEXT.empty, lang) }],
    };
  }
  const now = hub.now();
  const share = hub.config?.shareCoordinates === true;
  const items = views.slice(0, MAX_ITEMS).map((view) => {
    const parts = [];
    if (view.lastUpload !== null) parts.push(formatTime(view.lastUpload, lang, now));
    if (view.values.fuel !== undefined) {
      parts.push(`${NAMES[lang].fuel} ${Math.round(view.values.fuel)} %`);
    }
    const item = {
      title: view.name,
      badge: { text: pick(STATUS_LABELS, lang)[view.status], color: BADGE_COLORS[view.status] },
    };
    if (parts.length) item.subtitle = parts.join(' · ');
    const description = detail(view, lang);
    if (description) item.description = description;
    if (share && view.position) {
      item.links = [{ url: mapUrl(view.position), label: pick(TEXT.map, lang) }];
    }
    return item;
  });
  const components = [{ type: 'card-list', display: 'list', items }];
  if (views.length > MAX_ITEMS) {
    components.push({
      type: 'text',
      variant: 'caption',
      text: pick(TEXT.more, lang).replace('%d', String(views.length - MAX_ITEMS)),
    });
  }
  // The hub nudges the widget when a trip starts or ends and on arrival: the
  // TTL refreshes the values while driving.
  return { ttl_seconds: 60, components };
}

export const WIDGETS = {
  [WIDGET_KEY]: {
    get(hub, request) {
      return buildContent(hub, request ?? {});
    },
  },
};
