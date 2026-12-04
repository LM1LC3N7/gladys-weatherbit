// -----------------------------------------------------------------------------
// Entry point: SDK wiring only. Every handler is registered BEFORE connect(),
// and delegates to the WeatherbitApp (src/app.js).
//
// Environment variables provided by the Gladys supervisor, read by the SDK:
// GLADYS_HOST_API_URL, GLADYS_INTEGRATION_TOKEN, GLADYS_INTEGRATION_SELECTOR.
// -----------------------------------------------------------------------------

import { GladysIntegration, logger } from '@gladysassistant/integration-sdk';
import { WeatherbitApp } from './src/app.js';
import { ACTIONS } from './src/constants.js';

const gladys = new GladysIntegration();
const app = new WeatherbitApp({ gladys });

// --- Weather provider (manifest type "weather") ----------------------------------
// Answered under 15 s: from the copies of the location, after the calls due.
gladys.onWeatherGet((options) => app.getWeather(options));

// --- Configuration screen button ------------------------------------------------
gladys.onAction(ACTIONS.TEST, () => app.testConnection());

// --- Configuration changed by the user ----------------------------------------
gladys.onConfigUpdated(async (config) => {
  logger.info('Configuration updated: restarting');
  await app.start(config);
  gladys.requestWeatherRefresh();
});

// --- Connection lifecycle ------------------------------------------------------
gladys.on('connected', () => app.onConnected());
gladys.on('disconnected', () => app.onDisconnected());
gladys.handleShutdown(() => app.stop());

logger.info('Starting the Weatherbit integration...');
gladys.connect().catch((err) => {
  logger.error('Initial connection failed', err?.message ?? err);
  process.exit(1);
});
