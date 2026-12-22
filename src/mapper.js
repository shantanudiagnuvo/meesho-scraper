// Turns a bag into one row of the master-data schema.
import { DAY, resolve } from './bag.js';
import { config } from './config.js';
import { productIdFromUrl } from './extract.js';
import { COLUMNS, emptyRow } from './schema.js';

const first = (v) => (Array.isArray(v) ? v[0] : v);

/** schema.org Product block, if the page has one: a fallback for the basics. */
function fromJsonLd(bag) {
  const items = bag.jsonLd.flatMap((b) => (Array.isArray(b) ? b : b?.['@graph'] ?? [b]));
  const ld = items.find((x) => x && [].concat(x['@type'] ?? []).includes('Product'));
  if (!ld) return {};
  const offer = first(ld.offers) ?? {};
  const rating = ld.aggregateRating ?? {};
  return {
    'Product name': ld.name,
    'Price (INR)': offer.price ?? offer.lowPrice,
    Rating: rating.ratingValue,
    'Total ratings': rating.ratingCount,
    'Total reviews': rating.reviewCount,
    Description: ld.description,
    'Supplier store name': offer.seller?.name,
  };
}

/**
 * "Product details" is two attribute lists on the page: highlights, then the rest.
 * They are not one JSON value, so calibration cannot find them.
 */
function productDetails(bag) {
  const details = bag.scripts.__NEXT_DATA__?.props?.pageProps?.initialState?.product?.details?.data?.product_details;
  return [details?.product_highlights, details?.additional_details]
    .flatMap((list) => list?.attributes ?? [])
    .filter((a) => a?.display_name && a.value)
    .map((a) => `${a.display_name}: ${a.value}`)
    .join('; ');
}

const blank = (v) => v === '' || v === null || v === undefined;

export function toMasterRow(bag, url, fieldmap = {}, now = new Date()) {
  const row = emptyRow();
  const sources = {};

  // 1. Calibrated paths (fieldmap.json), best path first.
  for (const col of COLUMNS) {
    for (const entry of fieldmap[col.name] ?? []) {
      const v = resolve(bag, entry);
      if (!blank(v)) {
        row[col.name] = v;
        sources[col.name] = 'fieldmap';
        break;
      }
    }
  }

  // 2. schema.org fallback for anything still empty.
  for (const [name, v] of Object.entries(fromJsonLd(bag))) {
    if (blank(row[name]) && !blank(v)) {
      row[name] = v;
      sources[name] = 'json-ld';
    }
  }

  // The page's own attribute lists.
  if (blank(row['Product details'])) {
    const v = productDetails(bag);
    if (v) {
      row['Product details'] = v;
      sources['Product details'] = 'attributes';
    }
  }

  // 3. Values computed from the URL or from other columns.
  const derive = (name, v) => {
    if (blank(row[name]) && !blank(v)) {
      row[name] = v;
      sources[name] = 'derived';
    }
  };
  row['Product ID'] = productIdFromUrl(url);
  row['Product link'] = url;
  const pathParts = String(row['Full subcategory path']).split(' > ').map((s) => s.trim()).filter(Boolean);
  if (pathParts.length > 1) {
    derive('Parent category', pathParts[0]);
    derive('Subcategory ', pathParts[pathParts.length - 1]);
  }
  const origin = `${row.Description}\n${row['Product details']}`.match(/Country of Origin:\s*([^\n;]+)/i);
  derive('Country of origin', origin?.[1].trim());
  // In the reference data this column is always "<store name> c/o Meesho".
  derive('Supplier information', row['Supplier store name'] && `${row['Supplier store name']} c/o Meesho`);
  const listed = Date.parse(row['Listed on Meesho']);
  if (!Number.isNaN(listed)) row['Days since live'] = Math.floor((now.getTime() - listed) / DAY);

  // 4. Tidy types.
  const link = row['Supplier store link'];
  if (!blank(link) && !/^https?:\/\//i.test(link)) {
    row['Supplier store link'] = `${config.baseUrl}/${String(link).replace(/^\/+/, '')}`;
  }
  for (const col of COLUMNS) {
    const v = row[col.name];
    if (typeof v !== 'string') continue;
    const numeric = col.type === 'number' && /^\s*-?\d+(\.\d+)?\s*$/.test(v);
    row[col.name] = numeric ? Number(v) : v.trim();
  }

  const filled = COLUMNS.filter((c) => !blank(row[c.name])).length;
  return { row, meta: { filled, total: COLUMNS.length, sources } };
}
