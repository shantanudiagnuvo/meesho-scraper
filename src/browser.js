import Browserbase from '@browserbasehq/sdk';
import { chromium } from 'playwright-core';
import { config } from './config.js';

const PROXIED_ATTEMPTS = 3; // the first try plus two retries
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Hides the API key and any connect URL (which embeds a credential) in text to be shown. */
export function redactSecrets(text, apiKey = config.apiKey) {
  const out = String(text).replace(/wss?:\/\/[^\s"'<>]+/gi, '[connect URL hidden]');
  return apiKey ? out.replaceAll(apiKey, '[API key hidden]') : out;
}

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
export async function createSession(bb, cfg = config, { log = console.log, wait = sleep } = {}) {
  let attempt = 1;
  for (;;) {
    const proxied = attempt <= PROXIED_ATTEMPTS;
    const label = proxied
      ? `attempt ${attempt}/${PROXIED_ATTEMPTS}, ${cfg.proxyCountry} proxy`
      : 'fallback attempt, NO proxy';
    try {
      // maxRetries 0: the SDK's own silent retries would multiply the attempts logged here.
      const session = await bb.sessions.create(sessionParams(cfg, { proxied }), { maxRetries: 0 });
      log(`  session created (${label})`);
      return session;
    } catch (err) {
      const reason = redactSecrets(err?.message ?? err, cfg.apiKey).split('\n')[0].slice(0, 300);
      log(`  session creation failed (${label}): ${reason}`);
      // A wrong key or project fails the same way with or without proxies.
      if (!proxied || [401, 404].includes(err?.status)) throw err;
      // These refusals do not change on a repeat, but may be about proxies: go to the fallback.
      const refused = [400, 402, 403, 422].includes(err?.status);
      if (!refused) await wait(2000 * attempt);
      attempt = refused ? PROXIED_ATTEMPTS + 1 : attempt + 1;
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
    browser = await chromium.launch({
      headless: true,
      ...(config.localChromePath ? { executablePath: config.localChromePath } : { channel: 'chrome' }),
    });
  } else {
    const bb = new Browserbase({ apiKey: config.apiKey });
    const session = await createSession(bb);
    sessionUrl = `https://browserbase.com/sessions/${session.id}`;
    // Ask Browserbase to end the session so it stops billing browser time.
    release = () =>
      bb.sessions.update(session.id, { status: 'REQUEST_RELEASE', projectId: config.projectId });
    try {
      browser = await chromium.connectOverCDP(session.connectUrl);
    } catch (err) {
      await release().catch(() => {});
      // Playwright puts the connect URL in its error message, so do not pass the original on.
      throw new Error(redactSecrets(err?.message ?? err));
    }
  }

  const context = browser.contexts()[0] ?? (await browser.newContext());
  if (config.blockResources.length) {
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
      await browser.close().catch(() => {});
      await release().catch(() => {});
    },
  };
}
