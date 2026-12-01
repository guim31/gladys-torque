// -----------------------------------------------------------------------------
// The "Upload to web server" request of the Torque Pro Android app, turned
// into a plain object. Torque sends one HTTP GET per interval, every field in
// the query string:
//
//   eml=<the e-mail set in Torque>  v=<protocol version>  id=<MD5 of the phone>
//   session=<trip start, ms>  time=<sample time, ms>
//   k<PID in hex>=<value>                      a reading, e.g. kd=54, kff1006=48.85
//   userUnit<PID>= / defaultUnit<PID>=         the units (sent once per trip)
//   userShortName<PID>= / userFullName<PID>=   the names (sent once per trip)
//   profileName= profileFuelType= ...          the vehicle profile in Torque
//
// and expects the body `OK!` back. Format as documented by the open-source
// receivers of the protocol (econpy/torque, MIT; Home Assistant `torque`,
// Apache 2.0). PIDs are normalized to lowercase hex without leading zeros
// (`k0D` and `kd` are the same reading).
// -----------------------------------------------------------------------------

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const VALUE_KEY = /^k([0-9a-f]{1,8})$/i;
const LABEL_KEY = /^(userUnit|defaultUnit|userShortName|userFullName)([0-9a-f]{1,8})$/i;
const MAX_TEXT = 64;

/** `0D`, `0d`, `d` -> `d`; null for anything that is not a PID. */
export function normalizePid(raw) {
  const number = Number.parseInt(raw, 16);
  return Number.isFinite(number) ? number.toString(16) : null;
}

function text(value) {
  if (typeof value !== 'string') {
    return '';
  }
  // Torque escapes the degree sign as the literal `\xC2\xB0` in some versions.
  return (
    value
      .replace(/\\xC2\\xB0/gi, '°')
      // eslint-disable-next-line no-control-regex -- removing control characters is the point
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, MAX_TEXT)
  );
}

function timestamp(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

/**
 * @param {Record<string, string | string[]> | URLSearchParams} query
 * @returns {{
 *   id: string, email: string, session: number | null, time: number | null,
 *   profile: string, values: Map<string, number>,
 *   units: Map<string, string>, names: Map<string, string>
 * } | null} null when it is not a Torque upload (no valid `id`)
 */
export function parseUpload(query) {
  const entries =
    query instanceof URLSearchParams
      ? [...query.entries()]
      : Object.entries(query ?? {}).map(([key, value]) => [
          key,
          Array.isArray(value) ? value[value.length - 1] : value,
        ]);
  const fields = new Map(entries.filter(([, value]) => typeof value === 'string'));
  const id = fields.get('id');
  if (typeof id !== 'string' || !ID.test(id)) {
    return null;
  }
  const upload = {
    id,
    email: text(fields.get('eml')).toLowerCase(),
    session: timestamp(fields.get('session')),
    time: timestamp(fields.get('time')),
    profile: text(fields.get('profileName')),
    values: new Map(),
    units: new Map(),
    names: new Map(),
  };
  for (const [key, raw] of fields) {
    const value = VALUE_KEY.exec(key);
    if (value) {
      const number = raw.trim() === '' ? NaN : Number(raw);
      const pid = normalizePid(value[1]);
      if (pid !== null && Number.isFinite(number)) {
        upload.values.set(pid, number);
      }
      continue;
    }
    const label = LABEL_KEY.exec(key);
    if (label) {
      const pid = normalizePid(label[2]);
      const kind = label[1].toLowerCase();
      if (pid === null) {
        continue;
      }
      if (kind === 'defaultunit') {
        upload.units.set(pid, text(raw));
      } else if (kind === 'userfullname') {
        upload.names.set(pid, text(raw));
      }
    }
  }
  return upload;
}
