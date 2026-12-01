// -----------------------------------------------------------------------------
// DEFAULT_CONFIG mirrors the manifest defaults (test/manifest.test.js checks
// it), normalizeConfig turns what Gladys returns into checked values.
// -----------------------------------------------------------------------------

export const LANGUAGES = ['en', 'fr', 'de', 'es'];

// Thresholds of the "battery low" trigger, in volts (a `select`: the number
// fields of Gladys only accept integers).
export const LOW_VOLTAGES = ['11.5', '11.8', '12.0', '12.2', '12.4', '13.0'];

export const MIN_TOKEN_LENGTH = 8;

export const DEFAULT_CONFIG = {
  token: '',
  allowed_emails: '',
  house: '',
  home_radius: 150,
  driving_timeout: 3,
  low_voltage: '12.0',
  share_coordinates: false,
  language: 'fr',
};

export const LIMITS = {
  home_radius: { min: 20, max: 5000 },
  driving_timeout: { min: 1, max: 60 },
};

const text = (value) => (typeof value === 'string' ? value.trim() : '');

function integer(value, key) {
  const number = typeof value === 'string' ? Number(value.replace(',', '.')) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) {
    return DEFAULT_CONFIG[key];
  }
  const { min, max } = LIMITS[key];
  return Math.min(max, Math.max(min, Math.round(number)));
}

function bool(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

/**
 * @param {Record<string, unknown>} raw the configuration returned by the SDK
 */
export function normalizeConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const token = text(source.token);
  const voltage = text(source.low_voltage).replace(',', '.');
  return {
    token,
    tokenValid: token.length >= MIN_TOKEN_LENGTH,
    allowedEmails: text(source.allowed_emails)
      .split(/[\s,;]+/)
      .map((email) => email.toLowerCase())
      .filter(Boolean),
    house: text(source.house),
    homeRadius: integer(source.home_radius ?? DEFAULT_CONFIG.home_radius, 'home_radius'),
    drivingTimeoutMs:
      integer(source.driving_timeout ?? DEFAULT_CONFIG.driving_timeout, 'driving_timeout') * 60_000,
    lowVoltage: Number(LOW_VOLTAGES.includes(voltage) ? voltage : DEFAULT_CONFIG.low_voltage),
    shareCoordinates: bool(source.share_coordinates, DEFAULT_CONFIG.share_coordinates),
    language: LANGUAGES.includes(source.language) ? source.language : DEFAULT_CONFIG.language,
  };
}
