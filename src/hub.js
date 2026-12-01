// -----------------------------------------------------------------------------
// The hub: the cars seen by Torque Pro, their states, the scene events, the
// link to the receiver sub-container and the connection status.
//
// Two ways in, the same handling (`handleUpload`):
// - the local receiver (src/receiver.js, published port), which checks the
//   token and forwards the upload over the private link;
// - the Gladys Plus webhook `upload` (manifest `webhooks`, mode sync), for a
//   phone away from home: the public URL built by Gladys holds the Open API
//   key, it is the secret (as for every Gladys Plus webhook); a `token`
//   parameter is not needed there.
//
// Torque uploads every 1 to 5 s while the engine runs: the readings are kept
// in memory and the states published every 15 s, only the changed ones
// (publishChangedStates, heartbeat 12 h), for the cars added to Gladys. The
// scene events fire at once. "Driving" ends after `driving_timeout` minutes
// without upload (checked every 20 s by a timer of the container).
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { buildDevice, buildStates, deviceIds } from './devices.js';
import { ProblemLog } from './problems.js';
import { parseUpload } from './torque/parse.js';
import { haversineKm, readingsOf } from './torque/readings.js';
import {
  ACTION_DONE,
  ACTION_ERRORS,
  CONNECTION_TEXT,
  defaultCarName,
  formatTime,
  pick,
} from './texts.js';

const logger = createLogger({ name: 'torque' });

export const RECEIVER_CONTAINER = 'receiver';
export const WIDGET_KEY = 'cars';
export const WEBHOOK_KEY = 'upload';
export const TRIGGERS = ['trip_started', 'trip_ended', 'arrived_home', 'battery_low'];
export const MAX_CARS = 20;
// Figures of the trip computer of Torque, reset when a trip starts.
const TRIP_VALUES = ['consumption', 'fuel_used', 'trip_distance'];

const HEARTBEAT_MS = 12 * 60 * 60 * 1000;
// Below the threshold on two uploads in a row (a single dip at cranking does
// not count), armed again 0.3 V above it.
const LOW_VOLTAGE_SAMPLES = 2;
const LOW_VOLTAGE_HYSTERESIS = 0.3;
// A sample time further in the future than this is a wrong phone clock.
const MAX_FUTURE_MS = 5 * 60 * 1000;

export const DEFAULT_TIMINGS = {
  flushMs: 15_000,
  tickMs: 20_000,
  saveMs: 60_000,
  houseMs: 60 * 60 * 1000,
  restartAfterFailures: 3,
  restartIntervalMs: 5 * 60 * 1000,
};

/** An error whose message is the multi-language object (shown red by Gladys). */
export class ActionFailure extends Error {
  constructor(text) {
    super(text.en);
    this.message = text;
  }
}

export class TorqueHub {
  constructor({ gladys, store, link, timers = true, timings, now = () => Date.now() }) {
    this.gladys = gladys;
    this.store = store;
    this.link = link;
    this.timers = timers;
    this.timings = { ...DEFAULT_TIMINGS, ...timings };
    this.now = now;
    this.problems = new ProblemLog(logger);
    /** @type {Map<string, object>} cars by Torque id */
    this.cars = new Map();
    this.house = null;
    this.config = null;
    this.status = null;
    this.restartAt = -Infinity;
    this.stopped = false;
    this.queue = Promise.resolve();
    this.intervals = [];
  }

  // --- lifecycle --------------------------------------------------------------

  async start(config) {
    this.config = config;
    const saved = await this.store.load();
    for (const entry of Array.isArray(saved.cars) ? saved.cars : []) {
      const car = this.#restore(entry);
      if (car) this.cars.set(car.id, car);
    }
    await this.#loadHouse();
    this.link.on('upload', (item) => {
      this.handleUpload(item.query, Math.min(Number(item.at) || this.now(), this.now())).catch(
        (err) => logger.error('Torque upload failed', err),
      );
    });
    this.link.on('stats', (stats) => this.handleStats(stats));
    this.link.on('up', () => this.onLinkUp());
    this.link.on('down', (info) => this.onLinkDown(info));
    this.link.configure({ token: config.token });
    this.link.start();
    if (this.timers) {
      const every = (ms, fn) => {
        const timer = setInterval(() => fn().catch(() => {}), ms);
        timer.unref?.();
        this.intervals.push(timer);
      };
      every(this.timings.flushMs, () => this.flush());
      every(this.timings.tickMs, () => this.tick());
      every(this.timings.saveMs, () => this.save());
      every(this.timings.houseMs, () => this.#loadHouse());
    }
    await this.publishDevices();
    await this.updateStatus();
    logger.info(`Torque Pro integration started, ${this.cars.size} car(s) known`);
  }

  /** Gladys restarted: send again what it may have lost. */
  async resync(config) {
    this.config = config;
    this.link.configure({ token: config.token });
    await this.#loadHouse();
    this.gladys.forgetPublishedStates?.();
    await this.publishDevices();
    this.status = null;
    await this.updateStatus();
    await this.flush();
  }

  async reconfigure(config) {
    const houseChanged = config.house !== this.config.house;
    this.config = config;
    this.link.configure({ token: config.token });
    if (houseChanged) {
      await this.#loadHouse();
    }
    for (const car of this.cars.values()) {
      this.#locate(car);
      car.dirty = true;
    }
    this.gladys.forgetPublishedStates?.();
    await this.publishDevices();
    await this.updateStatus();
    await this.flush();
    this.refreshWidget(true);
  }

  async stop() {
    this.stopped = true;
    for (const timer of this.intervals) clearInterval(timer);
    this.link.stop();
    await this.queue;
    await this.save();
    await this.store.flush();
  }

  // --- uploads ----------------------------------------------------------------

  /**
   * One upload of Torque, from the receiver or the webhook.
   * @returns {Promise<boolean>} false when it is not a Torque upload or refused
   */
  handleUpload(query, at = this.now()) {
    return this.#serialized(() => this.#apply(query, at));
  }

  /** The Gladys Plus webhook (sync): Torque waits for `OK!`. */
  async handleWebhook({ query } = {}) {
    const accepted = await this.handleUpload(query ?? {}, this.now());
    if (accepted === undefined) {
      return { status: 503, contentType: 'text/plain', body: 'Stopping' };
    }
    return accepted
      ? { status: 200, contentType: 'text/plain', body: 'OK!' }
      : { status: 400, contentType: 'text/plain', body: 'Not a Torque upload' };
  }

  async #apply(query, at) {
    const upload = parseUpload(query);
    if (!upload) {
      logger.debug('Upload without a valid Torque id: ignored');
      return false;
    }
    const { allowedEmails } = this.config;
    if (allowedEmails.length && !allowedEmails.includes(upload.email)) {
      this.problems.fail(`email:${upload.id}`, `Upload from a Torque e-mail not allowed: ignored`);
      return false;
    }
    let car = this.cars.get(upload.id);
    let isNew = false;
    if (!car) {
      if (this.cars.size >= MAX_CARS) {
        this.problems.fail('max-cars', `More than ${MAX_CARS} cars: upload of a new one ignored`);
        return false;
      }
      car = this.#newCar(upload.id);
      this.cars.set(car.id, car);
      isNew = true;
      logger.info(`New car seen by Torque: ${upload.profile || car.name}`);
    }
    if (upload.profile && upload.profile !== car.profile) {
      car.profile = upload.profile;
      car.name = upload.profile;
      car.renamed = true;
    }
    // Liveness follows the reception time (a phone clock can be off); the
    // sample time only detects a sample older than the last one, sent late.
    if (upload.time !== null && car.lastSampleTime !== null && upload.time < car.lastSampleTime) {
      logger.debug(`Out-of-order sample from car ${upload.id} ignored`);
      // Torque is still sending (a phone clock stepping back): the trip goes on.
      if (car.driving) car.lastUpload = at;
      return true;
    }
    if (upload.time !== null && upload.time <= at + MAX_FUTURE_MS) {
      car.lastSampleTime = upload.time;
    }
    if (upload.email) car.email = upload.email;
    for (const [pid, unit] of upload.units) car.units[pid] = unit;

    const wasDriving = car.driving;
    const newSession = upload.session !== null && upload.session !== car.session;
    const newTrip = !wasDriving || newSession;
    if (wasDriving && newSession) {
      // The previous trip ends with its own figures, before this upload.
      await this.#endTrip(car);
    }
    if (newTrip) {
      // The trip computer of Torque restarts: no figure of the last trip.
      for (const key of TRIP_VALUES) delete car.values[key];
      car.lowCount = 0;
    }

    const readings = readingsOf(upload, new Map(Object.entries(car.units)));
    const { latitude, longitude, ...values } = readings;
    Object.assign(car.values, values);
    if (latitude !== undefined) {
      car.position = { latitude, longitude };
    }
    car.lastUpload = at;
    car.driving = true;
    if (upload.session !== null) car.session = upload.session;
    if (newTrip) {
      // The Torque session is the start of the trip, unless the same session
      // goes on after a silence longer than the timeout: a new trip from now.
      car.tripStart = newSession ? upload.session : at;
      await this.#fire('trip_started', car, { time: formatTime(car.tripStart, this.#lang, at) });
    }

    const wasHome = car.atHome;
    this.#locate(car);
    if (wasHome === false && car.atHome === true) {
      await this.#fire('arrived_home', car, { time: formatTime(at, this.#lang, at) });
    }
    if (values.voltage !== undefined) {
      await this.#checkVoltage(car);
    }

    car.dirty = true;
    this.saveNeeded = true;
    if (isNew || car.renamed) {
      car.renamed = false;
      await this.publishDevices();
    }
    if (!wasDriving || wasHome !== car.atHome) {
      this.refreshWidget();
    }
    return true;
  }

  async #checkVoltage(car) {
    const voltage = car.values.voltage;
    if (voltage === undefined || !car.driving) return;
    const threshold = this.config.lowVoltage;
    if (voltage >= threshold + LOW_VOLTAGE_HYSTERESIS) {
      car.lowCount = 0;
      car.lowFired = false;
      return;
    }
    if (voltage >= threshold) {
      car.lowCount = 0;
      return;
    }
    car.lowCount = (car.lowCount ?? 0) + 1;
    if (car.lowCount >= LOW_VOLTAGE_SAMPLES && !car.lowFired) {
      car.lowFired = true;
      await this.#fire('battery_low', car, {
        voltage: Math.round(voltage * 10) / 10,
        threshold,
      });
    }
  }

  async #endTrip(car) {
    const duration = Math.max(
      0,
      (car.lastUpload ?? this.now()) - (car.tripStart ?? car.lastUpload),
    );
    const round1 = (value) => (value === undefined ? -1 : Math.round(value * 10) / 10);
    await this.#fire('trip_ended', car, {
      duration_minutes: Math.round(duration / 60_000),
      distance_km: round1(car.values.trip_distance),
      fuel_used_l: round1(car.values.fuel_used),
      consumption: round1(car.values.consumption),
    });
  }

  /** Ends the trips of the cars silent for `driving_timeout`. */
  tick() {
    return this.#serialized(async () => {
      const now = this.now();
      let changed = false;
      for (const car of this.cars.values()) {
        if (car.driving && now - car.lastUpload >= this.config.drivingTimeoutMs) {
          car.driving = false;
          car.dirty = true;
          changed = true;
          await this.#endTrip(car);
        }
      }
      if (changed) {
        this.saveNeeded = true;
        this.refreshWidget();
        await this.#flushNow();
      }
    });
  }

  // --- states -----------------------------------------------------------------

  flush() {
    return this.#serialized(() => this.#flushNow());
  }

  async #flushNow() {
    const created = this.#createdDevices();
    const states = [];
    for (const car of this.cars.values()) {
      if (!car.dirty) continue;
      const device = created.get(deviceIds(this.gladys, car.id).device);
      if (!device) continue;
      const keys = new Set(
        (device.features ?? []).map((f) => f.external_id.slice(f.external_id.lastIndexOf(':') + 1)),
      );
      states.push(...buildStates(this.gladys, this.view(car), { language: this.#lang, keys }));
      car.dirty = false;
    }
    if (!states.length) return;
    try {
      await this.gladys.publishChangedStates(states, { heartbeat: HEARTBEAT_MS });
      this.problems.recover('states', 'States accepted by Gladys again');
    } catch (err) {
      this.problems.fail('states', `States refused by Gladys: ${err.message}`);
    }
  }

  /** A device just added (or updated) in Gladys: every state, at once. */
  async onDeviceCreated(device) {
    const car = this.carOf(device?.external_id);
    if (car) {
      car.dirty = true;
      await this.flush();
    }
    this.refreshWidget(true);
  }

  // --- discovery ------------------------------------------------------------------

  async publishDevices() {
    const devices = [...this.cars.values()].map((car) =>
      buildDevice(this.gladys, car, { language: this.#lang, hasHouse: this.house !== null }),
    );
    try {
      await this.gladys.publishDiscoveredDevices(devices);
      this.problems.recover('discovery');
    } catch (err) {
      this.problems.fail('discovery', `Discovered devices refused by Gladys: ${err.message}`);
    }
  }

  async rediscover() {
    await this.#loadHouse();
    await this.publishDevices();
  }

  /** Action `forget_cars`: the cars never added to Gladys leave the Discovery tab. */
  async forgetUnadded() {
    const created = this.#createdDevices();
    const forgotten = [...this.cars.values()].filter(
      (car) => !created.has(deviceIds(this.gladys, car.id).device),
    );
    if (!forgotten.length) {
      throw new ActionFailure(ACTION_ERRORS.nothing_to_forget);
    }
    for (const car of forgotten) this.cars.delete(car.id);
    logger.info(`${forgotten.length} car(s) not added to Gladys forgotten`);
    this.saveNeeded = true;
    await this.save();
    await this.publishDevices();
    const text = {};
    for (const [language, value] of Object.entries(ACTION_DONE.forgotten)) {
      text[language] = value.replace('%d', String(forgotten.length));
    }
    return text;
  }

  // --- views ---------------------------------------------------------------------

  get #lang() {
    return this.config?.language ?? 'fr';
  }

  #createdDevices() {
    return new Map((this.gladys.devices ?? []).map((device) => [device.external_id, device]));
  }

  /** The car of a device external id, or null. */
  carOf(externalId) {
    if (typeof externalId !== 'string') return null;
    for (const car of this.cars.values()) {
      if (deviceIds(this.gladys, car.id).device === externalId) return car;
    }
    return null;
  }

  /** What the widget, the scenes and the states show of a car. */
  view(car) {
    const externalId = deviceIds(this.gladys, car.id).device;
    const device = this.#createdDevices().get(externalId);
    let status = 'unknown';
    if (car.lastUpload !== null) {
      status = car.driving ? 'driving' : car.atHome ? 'home' : 'parked';
    }
    return {
      id: car.id,
      externalId,
      added: device !== undefined,
      name: device?.name || car.name,
      values: { ...car.values },
      position: car.position,
      distanceKm: car.distanceKm,
      atHome: car.atHome,
      driving: car.driving,
      lastUpload: car.lastUpload,
      session: car.tripStart,
      status,
    };
  }

  // --- house ----------------------------------------------------------------------

  #locate(car) {
    if (!this.house || !car.position) {
      if (!this.house) {
        car.distanceKm = null;
        car.atHome = null;
      }
      return;
    }
    car.distanceKm = haversineKm(car.position, this.house);
    car.atHome = car.distanceKm * 1000 <= this.config.homeRadius;
  }

  async #loadHouse() {
    let houses;
    try {
      houses = await this.gladys.getHouses();
      this.problems.recover('houses', 'Gladys houses read again');
    } catch (err) {
      this.problems.fail('houses', `Cannot read the Gladys houses (${err.message})`);
      return;
    }
    const located = (houses ?? []).filter(
      (house) => typeof house.latitude === 'number' && typeof house.longitude === 'number',
    );
    const wanted = this.config.house.toLowerCase();
    const house =
      (wanted && located.find((h) => String(h.name).toLowerCase() === wanted)) || located[0];
    this.house = house ? { latitude: house.latitude, longitude: house.longitude } : null;
  }

  // --- scene events ----------------------------------------------------------------

  async #fire(key, car, data) {
    // Only the cars added to Gladys fire: a scene "any car" must not run for
    // one the user left out.
    const view = this.view(car);
    if (!view.added) return;
    logger.debug(`Scene event ${key} for car ${car.id}`);
    try {
      await this.gladys.publishSceneEvent(key, {
        device: view.externalId,
        car: view.name,
        ...data,
      });
      this.problems.recover('scene');
    } catch (err) {
      this.problems.fail('scene', `Scene event refused by Gladys: ${err.message}`);
    }
  }

  // --- receiver link and status ----------------------------------------------------

  async onLinkUp() {
    this.problems.recover('link', 'Receiver reachable again');
    await this.updateStatus();
  }

  async onLinkDown({ wasConnected, failures, error }) {
    const reason = error?.code ?? error?.message ?? 'closed';
    if (wasConnected) {
      this.problems.fail('link', `Lost the link to the receiver (${reason})`);
    } else {
      logger.debug(`Receiver not reachable (${reason}), attempt ${failures}`);
    }
    if (failures < this.timings.restartAfterFailures) return;
    this.problems.fail('link', 'The receiver does not answer');
    await this.updateStatus();
    const now = this.now();
    if (now - this.restartAt < this.timings.restartIntervalMs) return;
    this.restartAt = now;
    try {
      await this.gladys.startContainer(RECEIVER_CONTAINER);
      logger.info('Receiver container started again');
    } catch (err) {
      logger.warn(`Cannot start the receiver container: ${err.message}`);
    }
  }

  handleStats({ unauthorized = 0, limited = 0, malformed = 0, dropped = 0 }) {
    if (unauthorized) {
      this.problems.fail('unauthorized', 'Uploads refused: wrong or missing token in the URL');
    } else {
      this.problems.recover('unauthorized');
    }
    if (limited) {
      this.problems.fail('limited', 'Too many requests: uploads refused (HTTP 429)');
    } else {
      this.problems.recover('limited');
    }
    if (malformed) logger.debug(`${malformed} request(s) that are not Torque uploads`);
    if (dropped) {
      this.problems.fail('dropped', 'Uploads dropped while the link to the receiver was down');
    }
  }

  async updateStatus() {
    let connected = this.link.connected;
    let message;
    if (!this.config.tokenValid) {
      connected = false;
      message = CONNECTION_TEXT.noToken;
    } else if (!connected) {
      message = CONNECTION_TEXT.receiverDown;
    }
    const key = JSON.stringify([connected, message && pick(message, 'en')]);
    if (key === this.status) return;
    try {
      await this.gladys.setConnectionStatus(connected, message);
      this.status = key;
      this.problems.recover('status');
    } catch (err) {
      this.problems.fail('status', `Connection status refused: ${err.message}`);
    }
  }

  refreshWidget(force = false) {
    const now = this.now();
    if (!force && now - (this.widgetAt ?? -Infinity) < 10_000) return;
    this.widgetAt = now;
    Promise.resolve(this.gladys.requestWidgetRefresh(WIDGET_KEY)).catch(() => {});
  }

  // --- persistence ----------------------------------------------------------------

  #newCar(id) {
    const now = this.now();
    return {
      id,
      name: defaultCarName(id),
      profile: '',
      email: '',
      firstSeen: now,
      lastUpload: null,
      session: null,
      tripStart: null,
      driving: false,
      values: {},
      units: {},
      position: null,
      distanceKm: null,
      atHome: null,
      lowCount: 0,
      lowFired: false,
      lastSampleTime: null,
      dirty: false,
    };
  }

  #restore(entry) {
    if (!entry || typeof entry.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(entry.id)) {
      return null;
    }
    const car = this.#newCar(entry.id);
    const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
    car.name = typeof entry.name === 'string' && entry.name ? entry.name : car.name;
    car.profile = typeof entry.profile === 'string' ? entry.profile : '';
    car.firstSeen = number(entry.firstSeen) ?? car.firstSeen;
    car.lastUpload = number(entry.lastUpload);
    car.tripStart = number(entry.tripStart);
    car.session = number(entry.session);
    car.distanceKm = number(entry.distanceKm);
    car.atHome = typeof entry.atHome === 'boolean' ? entry.atHome : null;
    for (const [key, value] of Object.entries(entry.values ?? {})) {
      if (number(value) !== null) car.values[key] = value;
    }
    for (const [key, value] of Object.entries(entry.units ?? {})) {
      if (typeof value === 'string') car.units[key] = value;
    }
    // A restart mid-trip: still driving until the timeout.
    car.driving =
      car.lastUpload !== null && this.now() - car.lastUpload < this.config.drivingTimeoutMs;
    car.dirty = true;
    return car;
  }

  async save() {
    if (!this.saveNeeded) return;
    this.saveNeeded = false;
    // Never the GPS position: only what the widget and the states need.
    const cars = [...this.cars.values()].map((car) => ({
      id: car.id,
      name: car.name,
      profile: car.profile,
      firstSeen: car.firstSeen,
      lastUpload: car.lastUpload,
      tripStart: car.tripStart,
      session: car.session,
      distanceKm: car.distanceKm,
      atHome: car.atHome,
      values: car.values,
      units: car.units,
    }));
    await this.store.save({ version: 1, cars });
  }

  /** Runs fn after the previous uploads: states stay in order. */
  #serialized(fn) {
    const run = this.queue.then(() => (this.stopped ? undefined : fn()));
    this.queue = run.catch((err) => logger.error('Torque update failed', err));
    return run;
  }
}
