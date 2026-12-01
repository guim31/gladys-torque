// -----------------------------------------------------------------------------
// Scene actions (manifest `scene_actions`, Gladys 5.1+).
//
// `get_car`: where is this car, is it driving, how much fuel? A ready-made
// sentence for a message or a voice answer, and the raw values for the
// conditions of the scene. Read from what Torque already sent: no request,
// instant. The map link stays empty unless the user shares coordinates.
// -----------------------------------------------------------------------------

import { ActionFailure } from './hub.js';
import { ACTION_ERRORS, carSentence, formatTime, STATUS_LABELS, pick } from './texts.js';

const round1 = (value) =>
  value === undefined || value === null ? -1 : Math.round(value * 10) / 10;

/** OpenStreetMap link to a position. */
export function mapUrl(position) {
  const lat = position.latitude.toFixed(5);
  const lon = position.longitude.toFixed(5);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`;
}

export const SCENE_ACTIONS = {
  async get_car(hub, { fields = {} }) {
    const language = hub.config?.language ?? 'fr';
    const car = hub.carOf(fields.device);
    if (!car) {
      throw new ActionFailure(ACTION_ERRORS.unknown_car);
    }
    const view = hub.view(car);
    return {
      sentence: carSentence(view, language),
      car: view.name,
      status: pick(STATUS_LABELS, language)[view.status],
      driving: view.driving === true,
      at_home: view.atHome === true,
      distance_km: round1(view.distanceKm),
      fuel_percent: round1(view.values.fuel),
      battery_voltage: round1(view.values.voltage),
      last_upload: view.lastUpload === null ? '' : formatTime(view.lastUpload, language, hub.now()),
      map_url: hub.config?.shareCoordinates && view.position ? mapUrl(view.position) : '',
    };
  },
};
