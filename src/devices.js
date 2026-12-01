// -----------------------------------------------------------------------------
// A car seen by Torque Pro -> Gladys device, and car view -> feature states.
//
// One device per phone running Torque, keyed on the `id` Torque sends (an MD5
// of the phone, stable for the life of the app): the car is the one the phone
// lives in. Named after the vehicle profile of Torque when it sends one.
//
// Couples chosen among those the Gladys front knows (test/gladys-rules.test.js).
// Two features of the same couple make the dashboard show their names instead
// of the generic label of the couple: speed and RPM (speed-sensor/integer),
// fuel level and engine load (level-sensor/liquid-level-percent), consumption
// and fuel used (volume-sensor/decimal; Gladys has no L/100 km unit, written
// in the name), trip distance and distance from home (distance-sensor/decimal),
// last upload and trip start (text/text).
// Driving is motion-sensor/binary (1 = moving, as every motion sensor), at
// home presence-sensor/binary. No coordinates in any feature: they stay in the
// container (a map link only when the user shares them, in the widget and the
// scene action).
//
// Feature keys are forever: never renamed.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as CAT,
  DEVICE_FEATURE_TYPES as TYPE,
  DEVICE_FEATURE_UNITS as UNIT,
} from '@gladysassistant/integration-sdk';
import { RANGES } from './torque/readings.js';
import { formatTime, NAMES } from './texts.js';

export const DEVICE_TYPE = 'car';
export const MAX_DISTANCE_KM = 20_040; // half the Earth's circumference

const range = (key) => ({ min: RANGES[key][0], max: RANGES[key][1] });

// key -> feature fields, in the order of the device. `round` gives the step
// of the published value: a reading every second must not become a state
// every second.
export const FEATURES = {
  speed: {
    category: CAT.SPEED_SENSOR,
    type: TYPE.SPEED_SENSOR.INTEGER,
    unit: UNIT.KILOMETER_PER_HOUR,
    ...range('speed'),
    round: 1,
  },
  rpm: { category: CAT.SPEED_SENSOR, type: TYPE.SPEED_SENSOR.INTEGER, ...range('rpm'), round: 50 },
  coolant: {
    category: CAT.TEMPERATURE_SENSOR,
    type: TYPE.SENSOR.DECIMAL,
    unit: UNIT.CELSIUS,
    ...range('coolant'),
    round: 1,
  },
  fuel: {
    category: CAT.LEVEL_SENSOR,
    type: TYPE.LEVEL_SENSOR.LIQUID_LEVEL_PERCENT,
    unit: UNIT.PERCENT,
    ...range('fuel'),
    round: 1,
  },
  load: {
    category: CAT.LEVEL_SENSOR,
    type: TYPE.LEVEL_SENSOR.LIQUID_LEVEL_PERCENT,
    unit: UNIT.PERCENT,
    ...range('load'),
    round: 1,
  },
  voltage: {
    category: CAT.ENERGY_SENSOR,
    type: TYPE.ENERGY_SENSOR.VOLTAGE,
    unit: UNIT.VOLT,
    ...range('voltage'),
    round: 0.1,
  },
  consumption: {
    category: CAT.VOLUME_SENSOR,
    type: TYPE.VOLUME_SENSOR.DECIMAL,
    ...range('consumption'),
    round: 0.1,
  },
  fuel_used: {
    category: CAT.VOLUME_SENSOR,
    type: TYPE.VOLUME_SENSOR.DECIMAL,
    unit: UNIT.LITER,
    ...range('fuel_used'),
    round: 0.1,
  },
  trip_distance: {
    category: CAT.DISTANCE_SENSOR,
    type: TYPE.SENSOR.DECIMAL,
    unit: UNIT.KM,
    ...range('trip_distance'),
    round: 0.1,
  },
  distance_home: {
    category: CAT.DISTANCE_SENSOR,
    type: TYPE.SENSOR.DECIMAL,
    unit: UNIT.KM,
    min: 0,
    max: MAX_DISTANCE_KM,
    round: 0.1,
    needsHouse: true,
  },
  at_home: {
    category: CAT.PRESENCE_SENSOR,
    type: TYPE.SENSOR.BINARY,
    min: 0,
    max: 1,
    needsHouse: true,
  },
  driving: { category: CAT.MOTION_SENSOR, type: TYPE.SENSOR.BINARY, min: 0, max: 1 },
  last_upload: { category: CAT.TEXT, type: TYPE.TEXT.TEXT, min: 0, max: 0 },
  trip_start: { category: CAT.TEXT, type: TYPE.TEXT.TEXT, min: 0, max: 0 },
};

export function deviceIds(gladys, id) {
  return gladys.externalIds(DEVICE_TYPE, id);
}

/** The feature key of a feature external id (`...:car:abc:speed` -> `speed`). */
export function featureKeyOf(externalId) {
  return externalId.slice(externalId.lastIndexOf(':') + 1);
}

/**
 * @param {object} gladys
 * @param {{ id: string, name: string }} car
 * @param {{ language: string, hasHouse: boolean }} options
 */
export function buildDevice(gladys, car, { language, hasHouse }) {
  const names = NAMES[language] ?? NAMES.en;
  const ids = deviceIds(gladys, car.id);
  const features = Object.entries(FEATURES)
    .filter(([, spec]) => hasHouse || !spec.needsHouse)
    .map(([key, { category, type, unit, min, max }]) => ({
      name: names[key],
      external_id: ids.feature(key),
      selector: ids.feature(key),
      category,
      type,
      ...(unit ? { unit } : {}),
      min,
      max,
      read_only: true,
      has_feedback: false,
    }));
  return {
    name: car.name,
    external_id: ids.device,
    selector: ids.device,
    model: 'Torque Pro',
    // Pushed by the uploads of Torque: never polled.
    should_poll: false,
    features,
  };
}

const rounded = (value, step) => Math.round(value / step) * step;

/**
 * The states of a car view, for the features the device has (`keys`).
 * @returns {{ device_feature_external_id: string, state?: number, text?: string }[]}
 */
export function buildStates(gladys, view, { language, keys }) {
  const ids = deviceIds(gladys, view.id);
  const states = [];
  const add = (key, value) => {
    if (!keys.has(key) || value === null || value === undefined) {
      return;
    }
    if (typeof value === 'string') {
      if (value !== '') {
        states.push({ device_feature_external_id: ids.feature(key), text: value });
      }
      return;
    }
    const step = FEATURES[key].round;
    const state = step ? Number(rounded(value, step).toFixed(step < 1 ? 1 : 0)) : value;
    states.push({ device_feature_external_id: ids.feature(key), state });
  };
  for (const key of [
    'speed',
    'rpm',
    'coolant',
    'fuel',
    'load',
    'voltage',
    'consumption',
    'fuel_used',
    'trip_distance',
  ]) {
    // A parked car shows 0 km/h and 0 rpm, not the last value of the trip.
    if (!view.driving && (key === 'speed' || key === 'rpm')) {
      add(key, view.lastUpload === null ? null : 0);
      continue;
    }
    add(key, view.values[key]);
  }
  if (view.distanceKm !== null) {
    add('distance_home', view.distanceKm);
  }
  if (view.atHome !== null) {
    add('at_home', view.atHome ? 1 : 0);
  }
  if (view.lastUpload !== null) {
    add('driving', view.driving ? 1 : 0);
    add('last_upload', formatTime(view.lastUpload, language, null));
  }
  if (view.session !== null) {
    add('trip_start', formatTime(view.session, language, null));
  }
  return states;
}
