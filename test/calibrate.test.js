import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBag, candidatesAt, getAt, resolve, walk } from '../src/bag.js';
import { calibrate } from '../src/calibrate.js';
import { toMasterRow } from '../src/mapper.js';
import { COLUMN_NAMES } from '../src/schema.js';

// Invented page structure: the real one is learned by calibration, not assumed.
const product = (id, o) => ({
  ref: {
    'Product ID': id, 'Product link': `https://www.meesho.com/x/p/${id}`,
    'Supplier ID': String(o.sid), 'Supplier store name': o.shop, 'Product name': o.name,
    'Price (INR)': o.price, 'Total ratings': o.ratings, '5★ ratings': o.five,
    'Full subcategory path': 'Bags & Footwear > Kids Footwear > Boys Shoes',
    'Supplier store link': `https://www.meesho.com/${o.handle}`,
    'Product details': 'Type: Sneakers; Color: White',
    'Manufacturer name': o.maker, 'Importer name': o.importer ?? null, 'Packer name': o.packer,
    'Listed on Meesho': o.listed,
  },
  bag: {
    scripts: { state: { p: {
      name: o.name, price: o.price + 5, supplier: { id: o.sid, shop: o.shop, handle: o.handle },
      crumbs: [{ name: 'Bags & Footwear' }, { name: 'Kids Footwear' }, { name: 'Boys Shoes' }],
      attrs: [{ label: 'Type', val: 'Sneakers' }, { label: 'Color', val: 'White' }],
      created: Date.parse(`${o.listed}T22:30:00+05:30`), // late evening IST = previous... same UTC day
      // list order differs between products, so only a selector path is stable
      info: o.flip
        ? [{ title: 'Packer', who: o.packer }, { title: 'Importer', who: o.importer ?? null }, { title: 'Manufacturer', who: o.maker }]
        : [{ title: 'Manufacturer', who: o.maker }, { title: 'Importer', who: o.importer ?? null }, { title: 'Packer', who: o.packer }],
    } } },
    jsonLd: [],
    api: { '/api/reviews/{id}': { total: Math.round(o.ratings * 1.05), map: { 5: Math.round(o.five * 1.05), 1: 3 } } },
  },
});
const P = [
  product('aaa111', { sid: 11, shop: 'Shop A', name: 'Shoe A', price: 300, ratings: 1000, five: 600, handle: 'shopa', maker: 'Maker A', packer: 'Maker A', importer: 'Imp A', listed: '2024-12-04' }),
  product('bbb222', { sid: 22, shop: 'Shop B', name: 'Shoe B', price: 410, ratings: 5000, five: 2500, handle: 'shopb', maker: 'Maker B', packer: 'Pack B', listed: '2023-07-16', flip: true }),
  product('ccc333', { sid: 33, shop: 'Shop C', name: 'Shoe C', price: 220, ratings: 240, five: 90, handle: 'shopc', maker: 'Maker C', packer: 'Pack C', importer: 'Imp C', listed: '2024-01-02', flip: true }),
];
const bags = new Map(P.map((p) => [p.ref['Product ID'], p.bag]));
const { fieldmap, report } = calibrate(P.map((p) => p.ref), (row) => bags.get(row['Product ID']));
const status = (col) => report.find((r) => r.column === col).status;

test('calibrate: finds plain fields, tolerating drift in live numbers', () => {
  assert.deepEqual(fieldmap['Supplier ID'][0].path, ['scripts', 'state', 'p', 'supplier', 'id']);
  assert.deepEqual(fieldmap['Price (INR)'][0].path, ['scripts', 'state', 'p', 'price']);
  assert.deepEqual(fieldmap['Total ratings'][0].path, ['api', '/api/reviews/{id}', 'total']);
  assert.deepEqual(fieldmap['5★ ratings'][0].path, ['api', '/api/reviews/{id}', 'map', '5']);
  assert.equal(status('Supplier ID'), 'found');
});

test('calibrate: uses a label selector when list order varies', () => {
  assert.deepEqual(fieldmap['Manufacturer name'][0].path,
    ['scripts', 'state', 'p', 'info', { k: 'title', v: 'Manufacturer' }, 'who']);
  assert.deepEqual(fieldmap['Packer name'][0].path,
    ['scripts', 'state', 'p', 'info', { k: 'title', v: 'Packer' }, 'who']);
  assert.equal(fieldmap['Manufacturer name'][0].matched, 3);
});

test('calibrate: composite fields (breadcrumb, attribute list, date, store handle)', () => {
  assert.equal(fieldmap['Full subcategory path'][0].kind, 'join:name');
  assert.equal(fieldmap['Product details'][0].kind, 'pairs');
  assert.match(fieldmap['Listed on Meesho'][0].kind, /^date/);
  assert.deepEqual(fieldmap['Supplier store link'][0].path, ['scripts', 'state', 'p', 'supplier', 'handle']);
});

test('calibrate: reports columns it cannot find or has no reference for', () => {
  assert.equal(status('Description'), 'no reference values');
  assert.equal(status('Product ID'), 'derived');
  const { report: r2 } = calibrate([{ ...P[0].ref, Description: 'not on the page' }, P[1].ref], (row) => bags.get(row['Product ID']));
  assert.equal(r2.find((r) => r.column === 'Description').status, 'NOT FOUND');
});

test('mapper: builds a full master row and leaves real blanks blank', () => {
  const now = new Date('2026-12-22T06:00:00Z');
  const { row, meta } = toMasterRow(P[1].bag, P[1].ref['Product link'], fieldmap, now);
  assert.deepEqual(Object.keys(row), COLUMN_NAMES);
  assert.equal(row['Product ID'], 'bbb222');
  assert.equal(row['Supplier ID'], 22);
  assert.equal(row['Price (INR)'], 415);
  assert.equal(row['Supplier store link'], 'https://www.meesho.com/shopb');
  assert.equal(row['Full subcategory path'], 'Bags & Footwear > Kids Footwear > Boys Shoes');
  assert.equal(row['Parent category'], 'Bags & Footwear');
  assert.equal(row['Subcategory '], 'Boys Shoes');
  assert.equal(row['Product details'], 'Type: Sneakers; Color: White');
  assert.equal(row['Manufacturer name'], 'Maker B');
  assert.equal(row['Packer name'], 'Pack B');
  assert.equal(row['Importer name'], '', 'no importer must stay blank, not borrow another field');
  assert.equal(row['Listed on Meesho'], '2023-07-16');
  assert.equal(row['Days since live'], 1255);
  assert.equal(row['Supplier information'], 'Shop B c/o Meesho');
  assert.equal(meta.sources['Supplier information'], 'derived');
});

test('mapper: without a field map, falls back to schema.org data', () => {
  const html = `<script type="application/ld+json">{"@type":"Product","name":"LD Shoe","offers":{"price":"199"},"aggregateRating":{"ratingValue":4.2,"ratingCount":10}}</script>`;
  const { row } = toMasterRow(buildBag(html), 'https://www.meesho.com/ld-shoe/p/zzz999');
  assert.equal(row['Product name'], 'LD Shoe');
  assert.equal(row['Price (INR)'], 199);
  assert.equal(row.Rating, 4.2);
  assert.equal(row['Supplier ID'], '');
});

test('bag: script JSON, selectors and candidates', () => {
  const bag = buildBag('<script id="__NEXT_DATA__" type="application/json">{"a":[{"title":"X","v":1}]}</script><script>var x=1</script>');
  assert.deepEqual(Object.keys(bag.scripts), ['__NEXT_DATA__']);
  assert.equal(getAt(bag, ['scripts', '__NEXT_DATA__', 'a', { k: 'title', v: 'X' }, 'v']), 1);
  assert.equal(getAt(bag, ['scripts', 'nope', 0, 'x']), undefined);
  assert.equal(resolve(bag, { path: ['scripts', 'missing'], kind: 'leaf' }), '');
  assert.deepEqual(candidatesAt(1733270400).map((c) => c.kind), ['leaf', 'dateUtc', 'dateIst']);
  assert.deepEqual(candidatesAt(312).map((c) => c.kind), ['leaf']);
  assert.ok([...walk(bag)].length >= 4);
});

// Three products whose page has the real values plus look-alikes that never change.
const lookalike = (id, rating, sub) => ({
  row: { 'Product ID': id, Rating: rating, 'Subcategory ': sub },
  bag: { jsonLd: [], api: { '/api/v1/mweb-navigation-tree': { top: { title: 'Boys Shoes' } } }, scripts: { __NEXT_DATA__: { props: { pageProps: { initialState: {
    nav: { navUrls: [{ title: 'Boys Shoes' }] },
    other: { fixed: 4 },
    product: { details: { data: { review: { average_rating: rating } } } },
  } } } } } },
});
const runLookalikes = (list) => calibrate(list.map((x) => x.row), (row) => list.find((x) => x.row === row).bag);

test('calibrate: rejects a fixed value and ignores site menus', () => {
  // The fixed 4 is within tolerance of every rating; the real path misses once, so it has fewer matches.
  const list = [lookalike('a', 3.9, 'Boys Shoes'), lookalike('b', 4.1, 'Boys Shoes'), lookalike('c', 4.2, 'Boys Shoes')];
  list[2].bag.scripts.__NEXT_DATA__.props.pageProps.initialState.product.details.data.review.average_rating = 3.2;
  const { fieldmap: fm, report: rep } = runLookalikes(list);
  assert.equal(fm.Rating[0].path.at(-1), 'average_rating');
  assert.equal(fm['Subcategory '], undefined);
  assert.equal(rep.find((r) => r.column === 'Subcategory ').status, 'NOT FOUND');
});

test('calibrate: warns when all products share one known value', () => {
  const list = [lookalike('a', 4, ''), lookalike('b', 4, '')];
  assert.equal(runLookalikes(list).report.find((r) => r.column === 'Rating').status, 'one value: check');
});

test('mapper: product details join both attribute lists', () => {
  const attrs = (...a) => ({ attributes: a.map(([display_name, value]) => ({ display_name, value })) });
  const data = { product_details: { product_highlights: attrs(['Material', 'Mesh']), additional_details: attrs(['Type', 'Sneakers'], ['Empty', '']) } };
  const bag = { jsonLd: [], api: {}, scripts: { __NEXT_DATA__: { props: { pageProps: { initialState: { product: { details: { data } } } } } } } };
  assert.equal(toMasterRow(bag, 'https://www.meesho.com/x/p/a1').row['Product details'], 'Material: Mesh; Type: Sneakers');
});
