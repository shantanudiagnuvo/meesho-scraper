#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { assertCredentials, config } from './config.js';
import {
  calibrate, check, collectLinks, reextract, run, scrapeProducts, searchUrl,
} from './commands.js';
import { createLogger, redactSecrets } from './log.js';
import { readLines } from './storage.js';

const HELP = `
meesho-scraper

  node src/cli.js check <urls.txt>
      Feasibility test. Loads each URL and reports loaded / blocked, and
      saves each page's data for calibration.
      -> output/check.csv, output/debug/

  node src/cli.js calibrate [reference.json]
      No browser. Compares the saved pages with known-correct rows
      (default: data/reference.json) to learn where each column lives.
      -> fieldmap.json, output/calibration_report.csv

  node src/cli.js reextract
      No browser. Rebuilds the product files from every saved page using
      the current fieldmap.json.
      -> output/products.csv, output/products.jsonl

  node src/cli.js search <query-or-listing-url> [more...] [--scrolls 5] [--max 200]
      Collects product links from search or category pages.
      -> output/product_urls.txt

  node src/cli.js products [urls.txt] [--max 200]
      Scrapes product pages (default input: output/product_urls.txt) into
      the 35-column master-data format. Safe to re-run: done URLs are skipped.
      -> output/products.csv, output/products.jsonl, output/failed_urls.txt

  node src/cli.js run <query> [--scrolls 5] [--max 100]
      search + products in one go.

Options
  --scrolls N   times to scroll a listing page to load more products (default 5)
  --max N       stop after N products
  -h, --help    show this help

Settings (API key, pacing, proxy country) live in .env; see .env.example.
`;

function fail(msg) {
  console.error(`Error: ${msg}\n${HELP}`);
  process.exit(1);
}

function intOpt(value, name, fallback) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) fail(`--${name} must be a whole number`);
  return n;
}

function urlsFromFile(file) {
  if (!fs.existsSync(file)) fail(`file not found: ${file}`);
  const urls = readLines(file).filter((l) => /^https?:\/\//i.test(l));
  if (!urls.length) fail(`no URLs found in ${file}`);
  return urls;
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        scrolls: { type: 'string' },
        max: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (err) {
    fail(err.message);
  }
  const { values, positionals } = parsed;
  const [command, ...args] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return;
  }
  const scrolls = intOpt(values.scrolls, 'scrolls', 5);
  const max = intOpt(values.max, 'max', 0);

  const log = createLogger('start');
  log.info(`command: ${[command, ...args].join(' ')}`);
  if (command === 'calibrate') return calibrate(args[0] ?? 'data/reference.json');
  if (command === 'reextract') return reextract();

  assertCredentials();
  const shown = (v) => (v === undefined ? 'not set' : typeof v === 'object' ? `${v.width}x${v.height}` : v);
  log.info(config.localBrowser ? 'browser: Chrome on this computer' : `browser: Browserbase, proxy country ${config.proxyCountry}, API key and project ID are set`);
  log.info(`session settings: stealth ${shown(config.stealth)}, headless ${shown(config.headless)}, viewport ${shown(config.viewport)}, keepAlive ${shown(config.keepAlive)}`);
  log.info(`pacing: ${config.minDelayMs / 1000}-${config.maxDelayMs / 1000}s between pages, new session every ${config.pagesPerSession} pages, ${config.maxRetries} retries per page`);

  switch (command) {
    case 'check':
      if (!args[0]) fail('check needs a file of URLs');
      return check(urlsFromFile(args[0]));
    case 'search':
      if (!args.length) fail('search needs a query or listing URL');
      return collectLinks(
        args.map((a) => (/^https?:\/\//i.test(a) ? a : searchUrl(a))),
        { scrolls, max },
      );
    case 'products':
      return scrapeProducts(urlsFromFile(args[0] ?? 'output/product_urls.txt'), { max });
    case 'run':
      if (!args[0]) fail('run needs a search query');
      return run(args.join(' '), { scrolls, max });
    default:
      fail(`unknown command "${command}"`);
  }
}

main().catch((err) => {
  console.error(`\nError: ${redactSecrets(err.message ?? err)}`);
  process.exit(1);
});
