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

export const config = {
  apiKey: process.env.BROWSERBASE_API_KEY || '',
  projectId: process.env.BROWSERBASE_PROJECT_ID || '',
  proxyCountry: process.env.PROXY_COUNTRY || 'IN',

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

export function assertCredentials() {
  if (config.localBrowser) return;
  if (!config.apiKey) {
    throw new Error('BROWSERBASE_API_KEY is not set. Copy .env.example to .env and add your key.');
  }
}
