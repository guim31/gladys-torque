// -----------------------------------------------------------------------------
// A test world: the SDK's fake Gladys, the real wiring (src/app.js), a fake
// link to the receiver driven by the test, a controlled clock, a /data in a
// temporary folder. No timers: the tests call hub.flush() / hub.tick().
// -----------------------------------------------------------------------------

import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { registerHandlers } from '../../src/app.js';
import { Store } from '../../src/store.js';

process.env.LOG_LEVEL ??= 'silent';
process.env.TZ = 'Europe/Paris';

export const UPLOADS = JSON.parse(
  readFileSync(new URL('../fixtures/torque/uploads.json', import.meta.url), 'utf8'),
);

// The time of the fixtures: 30/11/2025 11:53:22 Paris.
export const T0 = 1764500002000;

// A located Gladys house, 50 m from the "home" upload of the fixtures.
export const HOUSE = {
  id: 'h1',
  name: 'Home',
  selector: 'home',
  latitude: 43.5625,
  longitude: 1.3024,
};

export class FakeLink extends EventEmitter {
  constructor() {
    super();
    this.connected = false;
    this.configs = [];
  }

  configure(config) {
    this.configs.push(config);
  }

  start() {
    this.connected = true;
  }

  stop() {
    this.connected = false;
  }
}

/** A fixture query string -> the object the receiver forwards. */
export const queryOf = (text) => Object.fromEntries(new URLSearchParams(text));

export async function createWorld({
  config = {},
  devices = [],
  houses = [HOUSE],
  dataDir,
  timings,
} = {}) {
  const clock = { now: T0 };
  const fake = createFakeGladys({
    config: { language: 'en', token: 'a-long-secret', ...config },
    devices,
    houses,
  });
  const link = new FakeLink();
  const directory = dataDir ?? mkdtempSync(join(tmpdir(), 'gladys-torque-'));
  const app = registerHandlers(fake, {
    store: new Store(directory),
    link,
    timers: false,
    now: () => clock.now,
    timings,
  });
  await fake.connect();
  await app.ready;
  const world = {
    fake: fake.fake,
    gladys: fake,
    app,
    hub: app.hub,
    link,
    clock,
    directory,
    /** An upload forwarded by the receiver, `name` of the fixtures or a query string. */
    async upload(name, overrides = {}) {
      const query = { ...queryOf(UPLOADS[name] ?? name), ...overrides };
      link.emit('upload', { type: 'upload', query, at: clock.now });
      await world.hub.queue;
    },
    advance(ms) {
      clock.now += ms;
    },
    /** Adds every discovered device to Gladys, as the user would. */
    async addAll() {
      for (const device of fake.fake.discoveredDevices) {
        await fake.fake.deviceCreated(device);
      }
    },
    /** The last published state of a feature key of the first car. */
    state(key) {
      const states = fake.fake.states.filter((s) =>
        s.device_feature_external_id.endsWith(`:${key}`),
      );
      const last = states[states.length - 1];
      return last ? (last.text ?? last.state) : undefined;
    },
  };
  return world;
}
