// -----------------------------------------------------------------------------
// The hub against the SDK's fake Gladys, with uploads replayed in the exact
// format of Torque Pro (test/fixtures/torque/uploads.json).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { createWorld, UPLOADS } from './helpers/world.js';

const MINUTE = 60_000;
const CAR = '3f9a1c0b7e2d4a5f8c6b1e0d9a7f3c21';
const DEVICE = `ext:test-integration:car:${CAR}`;

/**
 * A world where the car is added to Gladys and parked: its first trip (the
 * one that made it appear) ended before T0. `events()` lists the scene events
 * fired since.
 */
async function addedWorld(options) {
  const world = await createWorld(options);
  world.clock.now -= 10 * MINUTE;
  await world.upload('profile', { time: String(world.clock.now) });
  await world.addAll();
  world.clock.now += 10 * MINUTE;
  await world.hub.tick();
  const base = world.fake.sceneEvents.length;
  world.events = () => world.fake.sceneEvents.slice(base);
  return world;
}

const keysOf = (device) => device.features.map((f) => f.external_id.split(':').pop());

test('a first upload makes one car, named after the Torque profile', async (t) => {
  const world = await createWorld();
  t.after(() => world.app.stop());
  await world.upload('profile');
  await world.upload('labels');
  await world.upload('away');
  const devices = world.fake.discoveredDevices;
  assert.equal(devices.length, 1);
  assert.equal(devices[0].name, 'Clio');
  assert.equal(devices[0].should_poll, false);
  assert.equal(devices[0].external_id, DEVICE);
  assert.deepEqual(keysOf(devices[0]), [
    'speed',
    'rpm',
    'coolant',
    'fuel',
    'load',
    'voltage',
    'consumption',
    'fuel_used',
    'trip_distance',
    'distance_home',
    'at_home',
    'driving',
    'last_upload',
    'trip_start',
  ]);
  // Not added yet: no state, no scene event.
  assert.equal(world.fake.states.length, 0);
  assert.equal(world.fake.sceneEvents.length, 0);
});

test('without a located house: no distance nor at-home feature', async (t) => {
  const world = await createWorld({ houses: [{ id: 'h', name: 'H', selector: 'h' }] });
  t.after(() => world.app.stop());
  await world.upload('away');
  const keys = keysOf(world.fake.discoveredDevices[0]);
  assert.ok(!keys.includes('distance_home') && !keys.includes('at_home'));
  assert.equal(world.fake.discoveredDevices[0].name, 'Torque 3f9a1c');
});

test('added car: rounded states, every one again on creation', async (t) => {
  const world = await addedWorld();
  t.after(() => world.app.stop());
  await world.upload('away');
  await world.hub.flush();
  assert.equal(world.state('speed'), 49);
  assert.equal(world.state('rpm'), 1850);
  assert.equal(world.state('coolant'), 86);
  assert.equal(world.state('fuel'), 41);
  assert.equal(world.state('load'), 33);
  assert.equal(world.state('voltage'), 14.1);
  assert.equal(world.state('consumption'), 6.4);
  assert.equal(world.state('fuel_used'), 0.8);
  assert.equal(world.state('trip_distance'), 12.7);
  assert.equal(world.state('distance_home'), 12.3);
  assert.equal(world.state('at_home'), 0);
  assert.equal(world.state('driving'), 1);
  assert.equal(world.state('last_upload'), '30/11 11:53');
  assert.equal(world.state('trip_start'), '30/11 11:53');

  // Same values again: nothing new published.
  const count = world.fake.states.length;
  world.advance(2000);
  await world.upload('away', { time: String(world.clock.now) });
  await world.hub.flush();
  assert.equal(world.fake.states.length, count);

  // "Update" in the Discovery tab: everything again.
  await world.fake.deviceUpdated(world.fake.devices[0]);
  assert.ok(world.fake.states.length >= count + 14);
});

test('units: mph, °F and miles per gallon converted, no GPS fix ignored', async (t) => {
  const world = await createWorld();
  t.after(() => world.app.stop());
  world.clock.now = 1764600001000;
  await world.upload('imperial');
  await world.addAll();
  await world.hub.flush();
  assert.equal(world.state('speed'), 48);
  assert.equal(world.state('coolant'), 90);
  assert.equal(world.state('consumption'), 5.9);
  assert.equal(world.state('voltage'), 12.6);
  assert.equal(world.state('distance_home'), undefined);
  assert.equal(world.state('at_home'), undefined);
});

test('malformed uploads are ignored, bad values dropped one by one', async (t) => {
  const world = await createWorld();
  t.after(() => world.app.stop());
  for (const query of UPLOADS.malformed.slice(0, 3)) {
    await world.upload(query);
  }
  assert.equal(world.hub.cars.size, 0);
  await world.upload(UPLOADS.malformed[3]);
  const car = world.hub.cars.get(CAR);
  assert.deepEqual(car.values, {});
  assert.equal(car.position, null, 'a latitude without longitude is no position');
});

test('the e-mail filter refuses the other Torque accounts', async (t) => {
  const world = await createWorld({ config: { allowed_emails: 'Driver@example.com; x@y.z' } });
  t.after(() => world.app.stop());
  await world.upload('away');
  world.clock.now = 1764600001000;
  await world.upload('imperial');
  assert.deepEqual([...world.hub.cars.keys()], [CAR]);
});

test('trip started, arrived home, trip ended with its figures', async (t) => {
  const world = await addedWorld();
  t.after(() => world.app.stop());
  await world.upload('away');
  world.advance(10 * MINUTE);
  await world.upload('home', { time: String(world.clock.now) });
  const events = world.events().map((e) => e.key);
  assert.deepEqual(events, ['trip_started', 'arrived_home']);
  const arrived = world.fake.sceneEvents.at(-1).data;
  assert.equal(arrived.device, DEVICE);
  assert.equal(arrived.car, 'Clio');

  world.advance(2 * MINUTE);
  await world.hub.tick();
  assert.equal(world.events().length, 2, 'not yet: 3 minutes');
  world.advance(MINUTE);
  await world.hub.tick();
  const ended = world.fake.sceneEvents.at(-1);
  assert.equal(ended.key, 'trip_ended');
  assert.deepEqual(ended.data, {
    device: DEVICE,
    car: 'Clio',
    duration_minutes: 10,
    distance_km: 21.5,
    fuel_used_l: 1.4,
    consumption: 6.5,
  });
  assert.equal(world.state('driving'), 0);
  assert.equal(world.state('speed'), 0, 'a parked car is at 0 km/h');
  assert.equal(world.state('at_home'), 1);
});

test('a new Torque session while driving ends the trip and starts another', async (t) => {
  const world = await addedWorld();
  t.after(() => world.app.stop());
  await world.upload('away');
  world.advance(MINUTE);
  await world.upload('away', {
    session: String(world.clock.now),
    time: String(world.clock.now),
  });
  assert.deepEqual(
    world.events().map((e) => e.key),
    ['trip_started', 'trip_ended', 'trip_started'],
  );
});

test('battery low: two low readings, once, armed again 0.3 V above', async (t) => {
  const world = await addedWorld({ config: { low_voltage: '12.2' } });
  t.after(() => world.app.stop());
  const send = async (voltage) => {
    world.advance(2000);
    await world.upload('away', { time: String(world.clock.now), k42: String(voltage) });
  };
  const lows = () => world.fake.sceneEvents.filter((e) => e.key === 'battery_low');
  await send(11.9);
  assert.equal(lows().length, 0, 'one dip is not enough');
  await send(11.8);
  assert.equal(lows().length, 1);
  assert.deepEqual(lows()[0].data, {
    device: DEVICE,
    car: 'Clio',
    voltage: 11.8,
    threshold: 12.2,
  });
  await send(11.7);
  await send(12.3);
  await send(11.6);
  await send(11.6);
  assert.equal(lows().length, 1, 'not armed again below 12.5 V');
  await send(12.6);
  await send(11.5);
  await send(11.5);
  assert.equal(lows().length, 2);
});

test('an out-of-order sample is ignored, a phone clock behind is not', async (t) => {
  const world = await addedWorld();
  t.after(() => world.app.stop());
  // The phone clock is 30 minutes behind: still live data.
  world.advance(30 * 60_000);
  await world.upload('away');
  assert.equal(world.hub.cars.get(CAR).values.speed, 49);
  world.advance(2000);
  await world.upload('home', { time: String(1764500001000) });
  assert.equal(world.hub.cars.get(CAR).values.speed, 49, 'older than the last sample');
});

test('a new session while driving: the ended trip keeps its own figures', async (t) => {
  const world = await addedWorld();
  t.after(() => world.app.stop());
  await world.upload('away');
  world.advance(60_000);
  await world.upload('away', {
    session: String(world.clock.now),
    time: String(world.clock.now),
    kff1204: '0.1',
    kff1271: '0.01',
  });
  const ended = world.events().find((e) => e.key === 'trip_ended');
  assert.equal(ended.data.distance_km, 12.7);
  assert.equal(ended.data.fuel_used_l, 0.8);
  assert.equal(ended.data.duration_minutes, 0);
  assert.equal(world.hub.cars.get(CAR).values.consumption, 6.42, 'sent again by this upload');
});

test('battery low counts only the uploads that carry a voltage', async (t) => {
  const world = await addedWorld({ config: { low_voltage: '12.2' } });
  t.after(() => world.app.stop());
  world.advance(2000);
  await world.upload('away', { time: String(world.clock.now), k42: '11.9' });
  world.advance(2000);
  await world.upload(UPLOADS.malformed[3].replace('&k42=999', ''));
  assert.equal(world.events().filter((e) => e.key === 'battery_low').length, 0);
});

test('the cars not added to Gladys fire no scene event', async (t) => {
  const world = await createWorld();
  t.after(() => world.app.stop());
  await world.upload('away');
  world.advance(5 * MINUTE);
  await world.hub.tick();
  assert.equal(world.fake.sceneEvents.length, 0);
});

test('Gladys Plus webhook: Torque gets OK!, no token needed', async (t) => {
  const world = await createWorld();
  t.after(() => world.app.stop());
  const query = Object.fromEntries(new URLSearchParams(UPLOADS.away));
  const ack = await world.fake.webhook('upload', { method: 'GET', query }, { mode: 'sync' });
  assert.equal(ack.success, true);
  assert.equal(ack.data.status, 200);
  assert.equal(ack.data.body, 'OK!');
  assert.equal(world.hub.cars.size, 1);
  const bad = await world.fake.webhook('upload', { method: 'GET', query: {} }, { mode: 'sync' });
  assert.equal(bad.data.status, 400);
});

test('connection status: the token, then the receiver link', async (t) => {
  const short = await createWorld({ config: { token: 'short' } });
  t.after(() => short.app.stop());
  assert.equal(short.fake.connectionStatus.connected, false);
  assert.equal(typeof short.fake.connectionStatus.message, 'object');
  assert.match(short.fake.connectionStatus.message.fr, /jeton/);

  const world = await createWorld();
  t.after(() => world.app.stop());
  assert.equal(world.fake.connectionStatus.connected, true);
  assert.deepEqual(world.link.configs.at(-1), { token: 'a-long-secret' });
  await world.fake.configUpdated({ ...world.fake.config, token: 'another-secret' });
  assert.deepEqual(world.link.configs.at(-1), { token: 'another-secret' });
});

test('restart: the cars come back from /data, never with a GPS position', async (t) => {
  const world = await addedWorld();
  await world.upload('away');
  await world.app.stop();
  const saved = await readFile(join(world.directory, 'torque-cars.json'), 'utf8');
  assert.ok(!saved.includes('43.60'), 'no latitude on disk');
  assert.ok(!saved.includes('latitude'));

  const again = await createWorld({ dataDir: world.directory, devices: world.fake.devices });
  t.after(() => again.app.stop());
  assert.equal(again.fake.discoveredDevices[0].name, 'Clio');
  assert.equal(again.hub.cars.get(CAR).values.fuel, 41.17647);
});

test('scene action get_car: a sentence and the values; an unknown car fails', async (t) => {
  const world = await addedWorld({ config: { language: 'fr', share_coordinates: true } });
  t.after(() => world.app.stop());
  await world.upload('away');
  const ok = await world.fake.sceneAction('get_car', { device: DEVICE });
  assert.equal(ok.success, true);
  assert.equal(
    ok.data.outputs.sentence,
    'Clio est en route, à 12,3 km de la maison, carburant 41 %.',
  );
  assert.equal(ok.data.outputs.driving, true);
  assert.equal(ok.data.outputs.fuel_percent, 41.2);
  assert.match(ok.data.outputs.map_url, /^https:\/\/www\.openstreetmap\.org\/\?mlat=43\.60450/);

  const failed = await world.fake.sceneAction('get_car', { device: 'torque:car:nope' });
  assert.equal(failed.success, false);
  assert.match(failed.error.fr, /voiture/);
});

test('action forget_cars: fails when every car is added, forgets the others', async (t) => {
  const world = await addedWorld();
  t.after(() => world.app.stop());
  const none = await world.fake.action('forget_cars', {});
  assert.equal(none.success, false);
  assert.ok(none.error.fr);

  world.clock.now = 1764600001000;
  await world.upload('imperial');
  assert.equal(world.fake.discoveredDevices.length, 2);
  const ok = await world.fake.action('forget_cars', {});
  assert.equal(ok.success, true);
  assert.equal(world.fake.discoveredDevices.length, 1);
});

test('widget: valid content, the Gladys name, the status badge', async (t) => {
  const world = await addedWorld();
  t.after(() => world.app.stop());
  const empty = await createWorld();
  t.after(() => empty.app.stop());
  const nothing = await empty.fake.widgetGet('cars', { language: 'de' });
  assert.deepEqual(validateWidgetContent(nothing.data.content), []);

  await world.upload('away');
  await world.fake.deviceUpdated({ ...world.fake.devices[0], name: 'Family car' });
  for (const language of ['en', 'fr', 'de', 'es']) {
    const ack = await world.fake.widgetGet('cars', { language });
    assert.equal(ack.success, true);
    assert.deepEqual(validateWidgetContent(ack.data.content), []);
    const item = ack.data.content.components[0].items[0];
    assert.equal(item.title, 'Family car');
    assert.ok(item.badge.text);
    assert.ok(item.description.includes('14'));
  }
});

test('quiet logs: a normal drive writes nothing at info', async (t) => {
  const lines = [];
  const original = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  const previous = process.env.LOG_LEVEL;
  const world = await addedWorld();
  t.after(() => world.app.stop());
  process.env.LOG_LEVEL = 'info';
  process.stdout.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  process.stderr.write = process.stdout.write;
  try {
    for (let i = 0; i < 5; i += 1) {
      world.advance(2000);
      await world.upload('away', { time: String(world.clock.now) });
      await world.hub.flush();
    }
    world.advance(5 * MINUTE);
    await world.hub.tick();
  } finally {
    process.stdout.write = original;
    process.stderr.write = originalErr;
    process.env.LOG_LEVEL = previous;
  }
  assert.deepEqual(lines, []);
});
