// -----------------------------------------------------------------------------
// Registers every SDK handler on a GladysIntegration (or the SDK's fake Gladys)
// and returns the hub, so index.js stays a few lines and the tests drive the
// very same wiring. (Adapted from guim31/gladys-syslog.)
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { normalizeConfig } from './config.js';
import { TorqueHub, WEBHOOK_KEY } from './hub.js';
import { ReceiverLink } from './link.js';
import { SCENE_ACTIONS } from './scenes.js';
import { Store } from './store.js';
import { CONNECTION_TEXT } from './texts.js';
import { WIDGETS } from './widgets.js';

const logger = createLogger({ name: 'torque-app' });

/**
 * @param {object} gladys GladysIntegration instance
 * @param {object} [options] test seams: store, link, timers, timings, now
 */
export function registerHandlers(gladys, options = {}) {
  const hub = new TorqueHub({
    gladys,
    store: options.store ?? new Store(),
    link: options.link ?? new ReceiverLink(),
    timers: options.timers ?? true,
    timings: options.timings,
    now: options.now,
  });

  // Resolved once the hub has started; every handler waits for it.
  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });
  let started = false;
  const whenReady =
    (fn) =>
    async (...args) => {
      await ready;
      return fn(...args);
    };

  gladys.on('connected', async () => {
    try {
      const config = normalizeConfig(await gladys.getConfig());
      if (started) {
        // A reconnection (Gladys restarted): send again what Gladys may have lost.
        await hub.resync(config);
        return;
      }
      started = true;
      await hub.start(config);
    } catch (err) {
      logger.error('Initialization failed', err);
      await gladys.setConnectionStatus(false, CONNECTION_TEXT.initFailed).catch(() => {});
    } finally {
      resolveReady();
    }
  });

  gladys.onScanRequest(whenReady(() => hub.rediscover()));

  // The devices are published with should_poll: false (states are pushed as
  // uploads arrive); this only serves a Gladys that would poll anyway.
  gladys.onPoll(whenReady(() => hub.flush()));

  gladys.onDeviceCreated(whenReady((device) => hub.onDeviceCreated(device)));
  // "Update" in the Discovery tab (a house located since): same as a creation.
  gladys.onDeviceUpdated(whenReady((device) => hub.onDeviceCreated(device)));
  // A renamed or deleted car: the widget shows the names given in Gladys.
  gladys.onDeviceDeleted(whenReady(() => hub.refreshWidget(true)));

  gladys.onConfigUpdated(
    whenReady(async (newConfig) => {
      await hub.reconfigure(normalizeConfig(newConfig));
    }),
  );

  gladys.onAction(
    'forget_cars',
    whenReady(() => hub.forgetUnadded()),
  );

  gladys.onWebhook(
    WEBHOOK_KEY,
    whenReady((request) => hub.handleWebhook(request)),
  );

  for (const [key, action] of Object.entries(SCENE_ACTIONS)) {
    gladys.onSceneAction(
      key,
      whenReady((fields) => action(hub, { fields })),
    );
  }

  for (const [key, widget] of Object.entries(WIDGETS)) {
    gladys.onWidgetGet(
      key,
      whenReady((request) => widget.get(hub, request)),
    );
  }

  return {
    hub,
    ready,
    stop: () => hub.stop(),
  };
}
