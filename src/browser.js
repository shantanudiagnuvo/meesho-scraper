import Browserbase from '@browserbasehq/sdk';
import { chromium } from 'playwright-core';
import { config } from './config.js';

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
    const session = await bb.sessions.create({
      ...(config.projectId ? { projectId: config.projectId } : {}),
      proxies: [{ type: 'browserbase', geolocation: { country: config.proxyCountry } }],
      browserSettings: { solveCaptchas: true, blockAds: true },
    });
    sessionUrl = `https://browserbase.com/sessions/${session.id}`;
    browser = await chromium.connectOverCDP(session.connectUrl);
    // Ask Browserbase to end the session so it stops billing browser time.
    release = () =>
      bb.sessions.update(session.id, {
        status: 'REQUEST_RELEASE',
        ...(config.projectId ? { projectId: config.projectId } : {}),
      });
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
