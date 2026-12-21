import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { isProductUrl, productIdFromUrl } from './extract.js';

export const outPath = (...parts) => path.join(config.outputDir, ...parts);

export function ensureDirs() {
  fs.mkdirSync(outPath('debug'), { recursive: true });
}

export function readLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

export function readJsonl(file) {
  return readLines(file).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
}

export const appendJsonl = (file, row) => fs.appendFileSync(file, JSON.stringify(row) + '\n');

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Rewrites a CSV from rows; the UTF-8 BOM makes Excel read Hindi/₹ correctly. */
export function writeCsv(file, rows, columns) {
  if (!rows.length) return;
  const cols = columns ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const lines = [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))];
  fs.writeFileSync(file, '\ufeff' + lines.join('\n') + '\n');
}

/** Appends lines to a text file, skipping ones already present. Returns count added. */
export function appendUniqueLines(file, lines) {
  const seen = new Set(readLines(file));
  const fresh = [...new Set(lines)].filter((l) => !seen.has(l));
  if (fresh.length) fs.appendFileSync(file, fresh.join('\n') + '\n');
  return fresh.length;
}

export function saveDebug(name, content) {
  if (!config.saveDebug) return;
  fs.writeFileSync(outPath('debug', name), content);
}

/** Stable file name for a URL: products by id, other pages by slug + short hash. */
export function debugName(url) {
  if (isProductUrl(url)) return `p_${productIdFromUrl(url)}`;
  const slug = url.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '_').slice(0, 60);
  return `${slug}_${createHash('sha1').update(url).digest('hex').slice(0, 8)}`;
}

/** Bags are what calibrate / reextract read, so they are saved for product pages. */
export function saveBag(url, bag) {
  if (!config.saveDebug || !isProductUrl(url)) return;
  fs.writeFileSync(
    outPath('debug', `${debugName(url)}.bag.json`),
    JSON.stringify({ url, fetched_at: new Date().toISOString(), bag }),
  );
}

/** All saved product bags: [{ url, fetched_at, bag }]. */
export function loadBags() {
  const dir = outPath('debug');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.bag.json')).sort().flatMap((f) => {
    try {
      return [JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))];
    } catch {
      return [];
    }
  });
}

export function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
