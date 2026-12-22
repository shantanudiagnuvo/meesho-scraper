import 'dotenv/config';

const num = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number, got "${raw}"`);
  return n;
};
const bool = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes'].includes(raw.toLowerCase());
};

/** undefined when unset, so the setting is not sent at all. */
const optionalBool = (name) => {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return undefined;
  if (['1', 'true', 'yes'].includes(raw)) return true;
  if (['0', 'false', 'no'].includes(raw)) return false;
  throw new Error(`${name} must be true or false, got "${raw}"`);
};
const optionalViewport = (name) => {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const m = /^([1-9]\d*)x([1-9]\d*)$/i.exec(raw);
  if (!m) throw new Error(`${name} must look like 1280x720, got "${raw}"`);
  return { width: Number(m[1]), height: Number(m[2]) };
};
const logLevel = () => {
  const raw = (process.env.LOG_LEVEL || 'info').trim().toLowerCase();
  if (!['debug', 'info', 'warn', 'error'].includes(raw)) {
    throw new Error(`LOG_LEVEL must be debug, info, warn or error, got "${raw}"`);
  }
  return raw;
};

export const config = {
  logLevel: logLevel(),

  apiKey: process.env.BROWSERBASE_API_KEY || '',
  projectId: process.env.BROWSERBASE_PROJECT_ID || '',
  proxyCountry: process.env.PROXY_COUNTRY || 'IN',

  // Opt-in session settings: undefined leaves the choice to Browserbase.
  stealth: optionalBool('BROWSERBASE_STEALTH'),
  headless: optionalBool('BROWSERBASE_HEADLESS'),
  viewport: optionalViewport('BROWSERBASE_VIEWPORT'),
  keepAlive: optionalBool('BROWSERBASE_KEEP_ALIVE'),

  pagesPerSession: num('PAGES_PER_SESSION', 10),
  minDelayMs: num('MIN_DELAY_MS', 4000),
  maxDelayMs: num('MAX_DELAY_MS', 9000),
  maxRetries: num('MAX_RETRIES', 2),
  maxConsecutiveBlocks: num('MAX_CONSECUTIVE_BLOCKS', 5),
  navTimeoutMs: num('NAV_TIMEOUT_MS', 60000),
  settleMs: num('SETTLE_MS', 4000), // wait after load for client-side data

  blockResources: (process.env.BLOCK_RESOURCES ?? 'image,media,font')
    .split(',').map((s) => s.trim()).filter(Boolean),
  saveDebug: bool('SAVE_DEBUG', true),
  outputDir: process.env.OUTPUT_DIR || 'output',

  localBrowser: bool('LOCAL_BROWSER', false),
  localChromePath: process.env.LOCAL_CHROME_PATH || '',

  baseUrl: 'https://www.meesho.com',
};

export function assertCredentials(cfg = config, debug = process.env.DEBUG ?? '') {
  if (cfg.localBrowser) return;
  if (!cfg.apiKey) {
    throw new Error('BROWSERBASE_API_KEY is not set. Copy .env.example to .env and add your key.');
  }
  if (!cfg.projectId) {
    throw new Error('BROWSERBASE_PROJECT_ID is not set. Copy it from the Browserbase dashboard (Settings) into .env.');
  }
  // With these values the SDK prints request headers and Playwright prints the connect URL.
  if (debug === 'true' || /(^|[\s,])(\*|pw:)/.test(debug)) {
    throw new Error('DEBUG is set to a value that can print the API key or connect URL. Unset DEBUG and run again.');
  }
}
