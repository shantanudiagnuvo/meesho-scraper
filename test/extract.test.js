import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  extractNextData, extractProduct, extractProductLinks, isBlocked, isOutOfStock, isProductUrl, productIdFromUrl,
} from '../src/extract.js';
import { appendUniqueLines, readLines, writeCsv } from '../src/storage.js';

const fx = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const URL1 = 'https://www.meesho.com/sample-cotton-kurti/p/abc123';

test('product: reads schema.org JSON-LD and ignores a malformed block', () => {
  const p = extractProduct(fx('product-jsonld.html'), URL1);
  assert.equal(p.source, 'json-ld');
  assert.equal(p.product_id, 'abc123');
  assert.equal(p.name, 'Sample Cotton Kurti, "Blue"');
  assert.equal(p.price, '349');
  assert.equal(p.currency, 'INR');
  assert.equal(p.rating, 4.1);
  assert.equal(p.rating_count, 512);
  assert.equal(p.brand, 'SampleBrand');
  assert.equal(p.seller, 'Sample Seller');
  assert.equal(p.availability, 'InStock');
  assert.equal(p.image, 'https://images.example/1.jpg');
  assert.equal(p.description, 'Soft cotton kurti.');
});

test('product: falls back to Open Graph tags', () => {
  const p = extractProduct(fx('product-meta.html'), URL1);
  assert.equal(p.source, 'meta');
  assert.equal(p.name, 'Sample Saree');
  assert.equal(p.image, 'https://images.example/saree.jpg');
  assert.equal(p.description, 'A sample saree');
  assert.equal(p.price, '');
});

test('product: empty page gives empty fields, not a crash', () => {
  const p = extractProduct('<html><body></body></html>', URL1);
  assert.equal(p.name, '');
  assert.equal(p.source, '');
});

test('listing: finds distinct product links only', () => {
  const links = extractProductLinks(fx('listing.html'), 'https://www.meesho.com/search?q=kurti');
  assert.deepEqual(links, [
    'https://www.meesho.com/sample-cotton-kurti/p/abc123',
    'https://www.meesho.com/sample-saree/p/xyz789',
  ]);
});

test('blocked: detects status codes and block pages', () => {
  assert.equal(isBlocked(403, '<html></html>'), true);
  assert.equal(isBlocked(200, fx('blocked.html')), true);
  assert.equal(isBlocked(200, fx('product-jsonld.html')), false);
  assert.equal(isBlocked(404, '<html><title>Not found</title></html>'), false);
});

test('url helpers', () => {
  assert.equal(isProductUrl(URL1), true);
  assert.equal(isProductUrl('https://www.meesho.com/search?q=/p/x'), false);
  assert.equal(productIdFromUrl(URL1 + '?a=1'), 'abc123');
});

test('next data: parsed when present, null otherwise', () => {
  assert.deepEqual(extractNextData(fx('product-jsonld.html')), { props: { pageProps: { x: 1 } } });
  assert.equal(extractNextData(fx('listing.html')), null);
});

test('storage: csv quoting and unique line appends', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meesho-'));
  const csv = path.join(dir, 'a.csv');
  writeCsv(csv, [{ a: 'x, "y"', b: 1 }, { a: 'line\nbreak', c: 2 }]);
  assert.equal(fs.readFileSync(csv, 'utf8'), '\ufeffa,b,c\n"x, ""y""",1,\n"line\nbreak",,2\n');
  const txt = path.join(dir, 'u.txt');
  assert.equal(appendUniqueLines(txt, ['a', 'b', 'a']), 2);
  assert.equal(appendUniqueLines(txt, ['b', 'c']), 1);
  assert.deepEqual(readLines(txt), ['a', 'b', 'c']);
});

test('out of stock: HTTP 410 or an OutOfStock label', () => {
  const page = (availability) => ({ jsonLd: [{ '@type': 'BreadcrumbList' }, { '@type': 'Product', offers: { availability } }] });
  assert.equal(isOutOfStock(410, null), true);
  assert.equal(isOutOfStock(200, page('OutOfStock')), true);
  assert.equal(isOutOfStock(200, page('https://schema.org/OutOfStock')), true);
  assert.equal(isOutOfStock(200, page('InStock')), false);
  assert.equal(isOutOfStock(200, { jsonLd: [] }), false);
});
