import { openBrowser } from './browser.js';
import { config } from './config.js';
import { bagIsEmpty, buildBag } from './bag.js';
import { GONE, isBlocked, isOutOfStock, productIdFromUrl } from './extract.js';
import { createLogger, redactSecrets } from './log.js';
import { debugName, saveBag, saveDebug } from './storage.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = createLogger('page');
const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

/** Random wait between pages, to keep the load on the site low. */
function politeDelay() {
  const ms = config.minDelayMs + Math.random() * Math.max(0, config.maxDelayMs - config.minDelayMs);
  log.info(`waiting ${seconds(ms)} before the next page`);
  return sleep(ms);
}

export class TooManyBlocksError extends Error {}

/** Browserbase refused to start a browser for a reason retrying will not fix. */
export class SessionSetupError extends Error {}

const SETUP_HINTS = {
  400: 'Browserbase rejected the request. Check BROWSERBASE_PROJECT_ID and the optional BROWSERBASE_* settings in .env.',
  401: 'The API key was not accepted. Check BROWSERBASE_API_KEY in .env: no quotes, no spaces, the whole key.',
  402: 'The plan does not cover this: proxies need the Developer plan or higher, or the included browser hours are used up.',
  403: 'The API key is not allowed to do this. Check it belongs to the right project and that the plan includes proxies.',
  404: 'Browserbase could not find the project. Check BROWSERBASE_PROJECT_ID in .env.',
  422: 'Browserbase rejected the session settings. Check BROWSERBASE_PROJECT_ID and the optional BROWSERBASE_* settings in .env.',
};
const oneLine = (err) => redactSecrets(err?.message ?? err).split('\n')[0].slice(0, 300);

/** Network errors hide the useful part in a chain of `cause`s: dig it out. */
function rootCause(err) {
  let e = err;
  for (let i = 0; i < 5 && e?.cause; i += 1) e = e.cause;
  if (e === err) return '';
  return [e.code, oneLine(e)].filter(Boolean).join(' ');
}
const NETWORK_HINTS = [
  [/ENOTFOUND|EAI_AGAIN/, 'This computer could not look up api.browserbase.com. Check the internet connection and DNS.'],
  [/CERT|certificate|SELF_SIGNED/i, 'Something on this network is inspecting HTTPS traffic (common on office networks and with some antivirus or VPN software). Try another network, or point NODE_EXTRA_CA_CERTS at your organisation\'s root certificate.'],
  [/ECONNREFUSED|ECONNRESET|ETIMEDOUT|UND_ERR|timeout/i, 'The connection to api.browserbase.com was refused or dropped. A VPN, firewall or proxy is the usual cause: try with the VPN off or on another network.'],
];

/**
 * Loads pages one at a time through a pool of one browser session.
 * Handles session rotation, retries on a fresh session, pacing, and a circuit
 * breaker that stops the run when the site is clearly refusing us.
 */
export class Scraper {
  #browser = null;
  #pagesInSession = 0;
  #consecutiveBlocks = 0;
  stats = { ok: 0, outOfStock: 0, blocked: 0, errors: 0, sessions: 0 };

  async #page() {
    if (this.#browser && this.#pagesInSession >= config.pagesPerSession) {
      log.info(`${this.#pagesInSession} pages done in this session: switching to a new one`);
      await this.close();
    }
    if (!this.#browser) {
      try {
        this.#browser = await openBrowser();
      } catch (err) {
        const hint = SETUP_HINTS[err?.status];
        if (hint) throw new SessionSetupError(`could not start a Browserbase session (HTTP ${err.status}): ${oneLine(err)}\n${hint}`);
        // Could not reach Browserbase at all (createSession has already retried).
        if (!config.localBrowser && err?.status === undefined && this.stats.sessions === 0) {
          const cause = rootCause(err);
          const hint = NETWORK_HINTS.find(([re]) => re.test(cause))?.[1] ??
            'This computer could not reach api.browserbase.com. Check the internet connection, VPN, firewall and proxy settings.';
          throw new SessionSetupError(`could not reach Browserbase: ${oneLine(err)}${cause ? ` (${cause})` : ''}\n${hint}`);
        }
        const cause = rootCause(err);
        throw new Error(`could not start a browser: ${oneLine(err)}${cause ? ` (${cause})` : ''}`);
      }
      this.#pagesInSession = 0;
      this.stats.sessions += 1;
    }
    this.#pagesInSession += 1;
    return this.#browser.page;
  }

  async close() {
    if (!this.#browser) return;
    await this.#browser.close();
    this.#browser = null;
  }

  /**
   * Fetches one URL. Returns { ok, outOfStock, status, blocked, error, html, bag, attempts }.
   * An unavailable product is `ok` with `outOfStock` set: there is nothing to retry.
   * `bag` holds the page's structured data, including JSON the page fetched.
   * `scrolls` > 0 scrolls the page that many times (for infinite-scroll listings).
   */
  async fetch(url, { scrolls = 0 } = {}) {
    let last = { ok: false, outOfStock: false, status: 0, blocked: false, error: '', html: '', bag: null, attempts: 0 };
    const id = productIdFromUrl(url);
    const host = new URL(url).hostname;

    for (let attempt = 1; attempt <= config.maxRetries + 1; attempt += 1) {
      last.attempts = attempt;
      log.info(`opening ${url} (try ${attempt}/${config.maxRetries + 1})`);
      try {
        const page = await this.#page();
        // Keep the JSON the page itself fetches from the site while loading.
        const api = {};
        const onResponse = async (r) => {
          try {
            if (!(r.headers()['content-type'] ?? '').includes('json')) return;
            const u = new URL(r.url());
            if (u.hostname !== host && !u.hostname.endsWith('meesho.com')) return;
            const key = id ? u.pathname.split(id).join('{id}') : u.pathname;
            api[key] = await r.json();
          } catch {
            /* body unavailable or not JSON: skip */
          }
        };
        page.on('response', onResponse);
        let resp;
        try {
          resp = await page.goto(url, { waitUntil: 'domcontentloaded' });
          log.info(`page answered with HTTP ${resp?.status() ?? 'unknown'}, waiting ${seconds(config.settleMs)} for its data`);
          await page.waitForTimeout(config.settleMs);
          for (let i = 0; i < scrolls; i += 1) {
            log.info(`scrolling for more products (${i + 1}/${scrolls})`);
            await page.mouse.wheel(0, 5000);
            await page.waitForTimeout(1500);
          }
        } finally {
          page.off('response', onResponse);
        }
        const status = resp?.status() ?? 0;
        const html = await page.content();
        const blocked = isBlocked(status, html);
        const ok = !blocked && (status < 400 || (status === GONE && Boolean(id)));
        const bag = ok ? buildBag(html, api) : null;
        const outOfStock = ok && Boolean(id) && isOutOfStock(status, bag);
        last = { ...last, status, html, blocked, error: '', ok, outOfStock, bag };
        if (!last.ok && !blocked) last.error = `HTTP ${status}`;
        log.debug(`received ${html.length} characters of HTML and ${Object.keys(api).length} JSON responses`);
        if (outOfStock) log.info(`product is not for sale (${status === GONE ? 'HTTP 410' : 'marked OutOfStock'}): no retry needed`);
        else if (ok) log.info('page loaded, data collected');
        else log.warn(blocked ? `the site blocked this page (HTTP ${status})` : `page failed (HTTP ${status})`);
      } catch (err) {
        if (err instanceof SessionSetupError) throw err; // same answer every time: stop now
        last = { ...last, ok: false, error: oneLine(err) };
        log.warn(`page failed: ${last.error}`);
      }

      if (last.ok) break;
      if (last.status === 404) {
        log.info('product not found (404): no retry');
        break; // a missing product will not appear on retry
      }
      // Blocked or failed: drop this session so the retry gets a new browser + IP.
      await this.close();
      if (attempt <= config.maxRetries) {
        log.info(`waiting ${5 * attempt}s, then retrying with a new session`);
        await sleep(5000 * attempt);
      } else {
        log.warn(`giving up on this page after ${attempt} tries`);
      }
    }

    if (last.html) saveDebug(`${debugName(url)}.html`, last.html);
    // An empty 410 page must not replace data saved while the product was for sale.
    if (last.bag && !(last.outOfStock && bagIsEmpty(last.bag))) saveBag(url, last.bag);
    if (last.html && config.saveDebug) log.debug(`saved the page as ${debugName(url)} in the debug folder`);

    if (last.ok) {
      this.stats.ok += 1;
      if (last.outOfStock) this.stats.outOfStock += 1;
      this.#consecutiveBlocks = 0;
    } else if (last.blocked) {
      this.stats.blocked += 1;
      this.#consecutiveBlocks += 1;
      log.warn(`blocked pages in a row: ${this.#consecutiveBlocks} (the run stops at ${config.maxConsecutiveBlocks || 'no limit'})`);
    } else {
      this.stats.errors += 1;
    }

    if (config.maxConsecutiveBlocks && this.#consecutiveBlocks >= config.maxConsecutiveBlocks) {
      throw new TooManyBlocksError(
        `${this.#consecutiveBlocks} pages in a row were blocked. Stopping so the run does not burn ` +
          'browser time and proxy data. Progress is saved; see the README section "If you get blocked".',
      );
    }

    await politeDelay();
    return last;
  }

  summary() {
    const { ok, outOfStock, blocked, errors, sessions } = this.stats;
    const total = ok + blocked + errors;
    const pct = total ? Math.round((ok / total) * 100) : 0;
    return `loaded ${ok}/${total} (${pct}%), out of stock ${outOfStock}, blocked ${blocked}, errors ${errors}, sessions used ${sessions}`;
  }
}
