import fs from 'node:fs';
import { bagIsEmpty } from './bag.js';
import { calibrate as runCalibration } from './calibrate.js';
import { config } from './config.js';
import { extractProductLinks, isOutOfStock, isProductUrl, productIdFromUrl } from './extract.js';
import { createLogger } from './log.js';
import { toMasterRow } from './mapper.js';
import { COLUMN_NAMES } from './schema.js';
import { Scraper, SessionSetupError, TooManyBlocksError } from './scraper.js';
import {
  appendJsonl, appendUniqueLines, ensureDirs, loadBags, outPath, readJson, readJsonl, readLines, writeCsv,
} from './storage.js';

const log = createLogger('run');

export const FIELDMAP_FILE = 'fieldmap.json';
export const searchUrl = (query) => `${config.baseUrl}/search?q=${encodeURIComponent(query)}`;

const resultLabel = (res) =>
  res.outOfStock ? 'OUT OF STOCK' : res.ok ? 'OK     ' : res.blocked ? 'BLOCKED' : 'ERROR  ';
const loadFieldmap = () => readJson(FIELDMAP_FILE, {});
const writeProductsCsv = () => writeCsv(outPath('products.csv'), readJsonl(outPath('products.jsonl')), COLUMN_NAMES);

/** Runs `work(scraper)`, always closing the browser and printing the summary. */
async function withScraper(work) {
  ensureDirs();
  log.info(`results go to the "${config.outputDir}" folder`);
  const scraper = new Scraper();
  try {
    await work(scraper);
  } catch (err) {
    if (!(err instanceof TooManyBlocksError) && !(err instanceof SessionSetupError)) throw err;
    console.error(`\nStopped: ${err.message}`);
    process.exitCode = err instanceof TooManyBlocksError ? 2 : 1;
  } finally {
    await scraper.close();
    console.log(`\nSummary: ${scraper.summary()}`);
  }
}

/** check: can we load these pages at all? Writes output/check.csv. */
export async function check(urls) {
  log.info(`checking ${urls.length} URLs, one at a time`);
  const fieldmap = loadFieldmap();
  const rows = [];
  await withScraper(async (scraper) => {
    try {
      for (const [i, url] of urls.entries()) {
        log.info(`URL ${i + 1} of ${urls.length}`);
        const product = isProductUrl(url);
        const res = await scraper.fetch(url, { scrolls: product ? 0 : 2 });
        const row = {
          url, status: res.status, loaded: res.ok ? 'yes' : 'no',
          out_of_stock: res.outOfStock ? 'yes' : 'no',
          blocked: res.blocked ? 'yes' : 'no', attempts: res.attempts, error: res.error,
          data_found: '', fields_filled: '', links_found: '',
        };
        if (res.ok && product) {
          row.data_found = bagIsEmpty(res.bag) ? 'no' : 'yes';
          const { meta } = toMasterRow(res.bag, url, fieldmap);
          row.fields_filled = `${meta.filled}/${meta.total}`;
          log.info(`product data found: ${row.data_found}, fields filled: ${row.fields_filled}`);
        } else if (res.ok) {
          row.links_found = extractProductLinks(res.html, url).length;
        }
        rows.push(row);
        console.log(`[${i + 1}/${urls.length}] ${resultLabel(res)} ${url}${res.error ? `\n         ${res.error}` : ''}`);
      }
    } finally {
      writeCsv(outPath('check.csv'), rows);
    }
  });
  console.log(`Wrote ${outPath('check.csv')}`);
  if (rows.some((r) => r.data_found === 'yes')) {
    console.log('Next: node src/cli.js calibrate   (learns where each column lives, using the pages just saved)');
  }
}

/** search: collect product URLs from search / category pages into output/product_urls.txt. */
export async function collectLinks(listingUrls, { scrolls, max }) {
  const file = outPath('product_urls.txt');
  log.info(`collecting product links from ${listingUrls.length} listing page(s)`);
  let total = 0;
  await withScraper(async (scraper) => {
    for (const url of listingUrls) {
      const res = await scraper.fetch(url, { scrolls });
      if (!res.ok) {
        console.log(`  ${res.blocked ? 'BLOCKED' : 'ERROR'} ${url} ${res.error}`);
        continue;
      }
      let links = extractProductLinks(res.html, url);
      if (max) links = links.slice(0, Math.max(0, max - total));
      const added = appendUniqueLines(file, links);
      total += links.length;
      console.log(`  ${links.length} product links (${added} new) from ${url}`);
      if (max && total >= max) break;
    }
  });
  console.log(`Product URLs are in ${file}`);
  return file;
}

/**
 * products: scrape product pages into output/products.jsonl + products.csv
 * in the master-data schema. Resumable: URLs already scraped are skipped.
 */
export async function scrapeProducts(urls, { max } = {}) {
  ensureDirs();
  const fieldmap = loadFieldmap();
  if (!Object.keys(fieldmap).length) {
    console.log(`Note: no ${FIELDMAP_FILE} yet, so only basic fields can be filled. Run "calibrate" first for the full schema.`);
  }
  const jsonl = outPath('products.jsonl');
  const failedFile = outPath('failed_urls.txt');
  const done = new Set(readJsonl(jsonl).map((r) => r['Product link']));
  log.info(`${done.size} products were already scraped in earlier runs`);
  let todo = [...new Set(urls)].filter((u) => isProductUrl(u) && !done.has(u));
  const skipped = urls.length - todo.length;
  if (max) todo = todo.slice(0, max);
  console.log(`${todo.length} products to scrape (${skipped} skipped: already done, duplicate or not a product URL)`);

  await withScraper(async (scraper) => {
    try {
      for (const [i, url] of todo.entries()) {
        log.info(`product ${i + 1} of ${todo.length}`);
        const res = await scraper.fetch(url);
        if (!res.ok) {
          appendUniqueLines(failedFile, [url]);
          console.log(`[${i + 1}/${todo.length}] ${res.blocked ? 'BLOCKED' : 'ERROR  '} ${url}${res.error ? `\n         ${res.error}` : ''}`);
          continue;
        }
        const { row, meta } = toMasterRow(res.bag, url, fieldmap);
        log.debug(`saving the product to ${jsonl}`);
        appendJsonl(jsonl, { ...row, _scraped_at: new Date().toISOString(), _out_of_stock: res.outOfStock });
        console.log(`[${i + 1}/${todo.length}] ${resultLabel(res)} ${meta.filled}/${meta.total} fields  ${String(row['Product name']).slice(0, 50) || url}`);
      }
    } finally {
      writeProductsCsv();
    }
  });
  console.log(`Wrote ${outPath('products.csv')} and ${jsonl}`);
}

/** run: search for a query, then scrape the products it finds. */
export async function run(query, { scrolls, max }) {
  const file = await collectLinks([searchUrl(query)], { scrolls, max });
  if (process.exitCode) return;
  await scrapeProducts(readLines(file), { max });
}

/**
 * calibrate: offline. Compares saved pages with the reference rows for the
 * same products and writes fieldmap.json.
 */
export function calibrate(referenceFile) {
  if (!fs.existsSync(referenceFile)) throw new Error(`reference file not found: ${referenceFile}`);
  log.info(`reading the known-correct rows from ${referenceFile}`);
  const reference = readJson(referenceFile, []);
  const saved = loadBags();
  // Pages of unavailable products have almost no data to learn from.
  const inStock = saved.filter((b) => !isOutOfStock(b.status, b.bag));
  log.info(`${saved.length - inStock.length} of ${saved.length} saved pages are out of stock and not used`);
  const bags = new Map(inStock.map((b) => [productIdFromUrl(b.url), b.bag]));
  const idOf = (row) => String(row['Product ID'] ?? '') || productIdFromUrl(row['Product link'] ?? 'https://x/');
  const usable = reference.filter((r) => bags.has(idOf(r)));
  if (!usable.length) {
    throw new Error(
      `none of the ${reference.length} reference products have a saved in-stock page in ${outPath('debug')}. ` +
        'Run "node src/cli.js check data/reference_urls.txt" first.',
    );
  }

  log.info(`comparing ${usable.length} saved pages with their ${reference.length} reference rows`);
  const { fieldmap, report, rowsUsed } = runCalibration(reference, (row) => bags.get(idOf(row)));
  fs.writeFileSync(FIELDMAP_FILE, JSON.stringify(fieldmap, null, 1) + '\n');
  ensureDirs();
  writeCsv(outPath('calibration_report.csv'), report);

  console.log(`Calibrated on ${rowsUsed} of ${reference.length} reference products.\n`);
  for (const r of report) {
    const score = r.of === '' ? '' : `${r.matched}/${r.of}`;
    console.log(`${r.status.padEnd(20)} ${score.padEnd(7)} ${r.column.padEnd(24)} ${r.path}`);
  }
  const missing = report.filter((r) => r.status === 'NOT FOUND').map((r) => r.column);
  console.log(`\nWrote ${FIELDMAP_FILE} and ${outPath('calibration_report.csv')}`);
  if (missing.length) console.log(`Not found in the page data (${missing.length}): ${missing.join(', ')}`);
  console.log('Next: node src/cli.js reextract   (rebuilds products.csv from the saved pages, no browser needed)');
}

/** reextract: offline. Rebuilds products.jsonl / .csv from every saved page. */
export function reextract() {
  ensureDirs();
  const fieldmap = loadFieldmap();
  const saved = loadBags();
  if (!saved.length) throw new Error(`no saved pages in ${outPath('debug')}`);
  log.info(`rebuilding products from ${saved.length} saved pages`);
  const jsonl = outPath('products.jsonl');
  fs.writeFileSync(jsonl, '');
  let filled = 0;
  for (const { url, fetched_at: at, bag } of saved) {
    const { row, meta } = toMasterRow(bag, url, fieldmap, new Date(at));
    appendJsonl(jsonl, { ...row, _scraped_at: at });
    filled += meta.filled;
  }
  writeProductsCsv();
  console.log(`Rebuilt ${saved.length} products, ${(filled / saved.length).toFixed(1)}/${COLUMN_NAMES.length} fields filled on average.`);
  console.log(`Wrote ${outPath('products.csv')} and ${jsonl}`);
}
