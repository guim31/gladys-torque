// -----------------------------------------------------------------------------
// Torque PIDs -> the readings of the integration, in Gladys units.
//
// Torque sends every value in the unit of its PID (`defaultUnit…`): km/h, °C,
// V, %, km, litres; the units the user picked for display (`userUnit…`) only
// change the app's screens. A few PIDs exist in several units (km per litre,
// miles per gallon, litres per 100 km): they are converted here, and a
// `defaultUnit` in an imperial unit (mph, °F, miles, gallons) is converted
// too, in case a version of the app sends one. PIDs not listed here are ignored.
//
// PIDs: standard OBD-II mode 01 (0x0D speed, 0x0C RPM, 0x05 coolant, 0x2F fuel
// level, 0x04 engine load, 0x42 control module voltage) and Torque's own
// `ff1xxx` PIDs (GPS, trip computer), as listed by econpy/torque (MIT).
// -----------------------------------------------------------------------------

const MPG_US_TO_L100 = 235.214583;

/** A defaultUnit as Torque writes it -> a short canonical form. */
export function canonicalUnit(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/°|º|deg(rees?)?/g, 'deg')
    .replace(/\s+/g, '');
}

const SPEED = { mph: (v) => v * 1.609344, 'mi/h': (v) => v * 1.609344 };
const TEMPERATURE = { degf: (v) => ((v - 32) * 5) / 9, f: (v) => ((v - 32) * 5) / 9 };
const DISTANCE = { miles: (v) => v * 1.609344, mi: (v) => v * 1.609344, mile: (v) => v * 1.609344 };
const VOLUME = { gal: (v) => v * 3.785411784, gallons: (v) => v * 3.785411784 };

/**
 * Each reading: the PIDs to read, the first one present wins, with a
 * conversion of the raw value; `units` converts an unexpected defaultUnit.
 */
export const READINGS = {
  speed: { pids: [['d'], ['ff1001']], units: SPEED },
  rpm: { pids: [['c']] },
  coolant: { pids: [['5']], units: TEMPERATURE },
  fuel: { pids: [['2f']] },
  load: { pids: [['4']] },
  voltage: { pids: [['42'], ['ff1238']] },
  consumption: {
    // Trip average: litres per 100 km, km per litre, miles per gallon.
    pids: [
      ['ff1208'],
      ['ff1206', (v) => (v > 0 ? 100 / v : null)],
      ['ff1205', (v) => (v > 0 ? MPG_US_TO_L100 / v : null)],
    ],
  },
  fuel_used: { pids: [['ff1271']], units: VOLUME },
  trip_distance: { pids: [['ff1204']], units: DISTANCE },
  latitude: { pids: [['ff1006']] },
  longitude: { pids: [['ff1005']] },
};

// Plausible ranges: a value outside is a glitch of the adapter, dropped.
export const RANGES = {
  speed: [0, 400],
  rpm: [0, 16000],
  coolant: [-40, 215],
  fuel: [0, 100],
  load: [0, 100],
  voltage: [0, 30],
  consumption: [0, 100],
  fuel_used: [0, 500],
  trip_distance: [0, 10000],
  latitude: [-90, 90],
  longitude: [-180, 180],
};

/**
 * @param {{ values: Map<string, number> }} upload
 * @param {Map<string, string>} units the defaultUnit of each PID seen so far
 * @returns {Record<string, number>} the readings present in this upload
 */
export function readingsOf(upload, units = new Map()) {
  const readings = {};
  for (const [key, { pids, units: conversions }] of Object.entries(READINGS)) {
    for (const [pid, convert] of pids) {
      if (!upload.values.has(pid)) {
        continue;
      }
      let value = upload.values.get(pid);
      if (convert) {
        value = convert(value);
      }
      const unitConversion = conversions?.[canonicalUnit(units.get(pid))];
      if (unitConversion && value !== null) {
        value = unitConversion(value);
      }
      const [min, max] = RANGES[key];
      // A trip average of 0 is the very start of a trip: no figure yet.
      const empty = key === 'consumption' && value === 0;
      if (value !== null && !empty && Number.isFinite(value) && value >= min && value <= max) {
        readings[key] = value;
        break;
      }
    }
  }
  // No GPS fix: Torque sends 0/0.
  if (readings.latitude === 0 && readings.longitude === 0) {
    delete readings.latitude;
    delete readings.longitude;
  }
  if ((readings.latitude === undefined) !== (readings.longitude === undefined)) {
    delete readings.latitude;
    delete readings.longitude;
  }
  return readings;
}

/** Great-circle distance in km. */
export function haversineKm(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}
