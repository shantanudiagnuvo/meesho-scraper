import Browserbase from '@browserbasehq/sdk';
import { chromium } from 'playwright-core';
import { config } from './config.js';
import { createLogger, redactSecrets } from './log.js';

const PROXIED_ATTEMPTS = 3; // the first try plus two retries
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sessionLog = createLogger('session');

/** The sessions.create payload. Opt-in settings are sent only when set in .env. */
export function sessionParams(cfg, { proxied = true } = {}) {
  const browserSettings = { solveCaptchas: true, blockAds: true };
  // `stealth` and `headless` are not in the SDK's type definitions; the SDK sends them unchanged.
  for (const key of ['stealth', 'headless', 'viewport']) {
    if (cfg[key] !== undefined) browserSettings[key] = cfg[key];
  }
  return {
    projectId: cfg.projectId,
    browserSettings,
    ...(cfg.keepAlive !== undefined ? { keepAlive: cfg.keepAlive } : {}),
    ...(proxied ? { proxies: [{ type: 'browserbase', geolocation: { country: cfg.proxyCountry } }] } : {}),
  };
}

/**
 * Creates a session: up to three proxied attempts, then one without proxies.
 * Logs every failure and which attempt worked.
 */
export async function createSession(bb, cfg = config, { log = sessionLog, wait = sleep } = {}) {
  let attempt = 1;
  for (;;) {
    const proxied = attempt <= PROXIED_ATTEMPTS;
    const label = proxied
      ? `attempt ${attempt}/${PROXIED_ATTEMPTS}, ${cfg.proxyCountry} proxy`
      : 'fallback attempt, NO proxy';
    const params = sessionParams(cfg, { proxied });
    log.info(`creating a Browserbase session (${label})`);
    log.debug(`browser settings: ${JSON.stringify(params.browserSettings)}, keepAlive: ${params.keepAlive ?? 'not set'}`);
    try {
      // maxRetries 0: the SDK's own silent retries would multiply the attempts logged here.
      const session = await bb.sessions.create(params, { maxRetries: 0 });
      log.info(`session created (${label})`);
      return session;
    } catch (err) {
      const reason = redactSecrets(err?.message ?? err, cfg.apiKey).split('\n')[0].slice(0, 300);
      log.warn(`session creation failed (${label}): ${reason}`);
      // A wrong key or project fails the same way with or without proxies.
      if (!proxied || [401, 404].includes(err?.status)) {
        log.error('no more session attempts: giving up');
        throw err;
      }
      // These refusals do not change on a repeat, but may be about proxies: go to the fallback.
      if ([400, 402, 403, 422].includes(err?.status)) {
        log.warn(`HTTP ${err.status} will not change on a retry: trying once without the proxy`);
        attempt = PROXIED_ATTEMPTS + 1;
      } else {
        log.info(`waiting ${2 * attempt}s before the next attempt`);
        await wait(2000 * attempt);
        attempt += 1;
      }
    }
  }
}

/**
 * Opens one browser and returns { page, sessionUrl, close }.
 * Each call on Browserbase is a new session, which also means a new proxy IP.
 */
export async function openBrowser() {
  let browser;
  let release = async () => {};
  let sessionUrl = 'local Chrome';

  if (config.localBrowser) {
    sessionLog.info('starting Chrome on this computer (LOCAL_BROWSER is on, no proxy)');
    browser = await chromium.launch({
      headless: true,
      ...(config.localChromePath ? { executablePath: config.localChromePath } : { channel: 'chrome' }),
    });
  } else {
    const bb = new Browserbase({ apiKey: config.apiKey });
    const session = await createSession(bb);
    sessionUrl = `https://browserbase.com/sessions/${session.id}`;
    // Ask Browserbase to end the session so it stops billing browser time.
    release = async () => {
      try {
        await bb.sessions.update(session.id, { status: 'REQUEST_RELEASE', projectId: config.projectId });
        sessionLog.info('session released, browser billing stops');
      } catch (err) {
        sessionLog.warn(`could not release the session, check it at ${sessionUrl}: ${err?.message ?? err}`);
      }
    };
    sessionLog.info('connecting Playwright to the cloud browser');
    try {
      browser = await chromium.connectOverCDP(session.connectUrl);
    } catch (err) {
      sessionLog.error('could not connect to the cloud browser');
      await release();
      // Playwright puts the connect URL in its error message, so do not pass the original on.
      throw new Error(redactSecrets(err?.message ?? err));
    }
  }
  sessionLog.info(`browser ready: ${sessionUrl}`);

  const context = browser.contexts()[0] ?? (await browser.newContext());
  if (config.blockResources.length) {
    sessionLog.debug(`these resource types will not be downloaded: ${config.blockResources.join(', ')}`);
    const blocked = new Set(config.blockResources);
    await context.route('**/*', (route) =>
      blocked.has(route.request().resourceType()) ? route.abort() : route.continue(),
    );
  }
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultNavigationTimeout(config.navTimeoutMs);

  return {
    page,
    sessionUrl,
    close: async () => {
      sessionLog.info('closing the browser');
      await browser.close().catch((err) => sessionLog.debug(`browser was already closed: ${err?.message ?? err}`));
      await release();
    },
  };
}
