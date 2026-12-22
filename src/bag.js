// A "bag" is every piece of structured data a product page gave us:
//   scripts  JSON embedded in the HTML (__NEXT_DATA__ and other JSON <script> tags)
//   jsonLd   schema.org blocks
//   api      JSON responses the page fetched while loading, keyed by URL path
// Field extraction works on bags, so it can be re-run offline from saved bags.
// 'cheerio/slim' on purpose: the full build loads its own copy of undici, which can
// take over Node's built-in fetch and break the Browserbase SDK's requests.
import * as cheerio from 'cheerio/slim';

export function buildBag(html, apiResponses = {}) {
  const $ = cheerio.load(html);
  const scripts = {};
  const jsonLd = [];

  $('script').each((i, el) => {
    const type = ($(el).attr('type') || '').toLowerCase();
    const id = $(el).attr('id');
    if (type !== 'application/json' && type !== 'application/ld+json' && id !== '__NEXT_DATA__') return;
    let parsed;
    try {
      parsed = JSON.parse($(el).contents().text());
    } catch {
      return;
    }
    if (type === 'application/ld+json') jsonLd.push(parsed);
    else scripts[id || `script_${i}`] = parsed;
  });

  return { scripts, jsonLd, api: apiResponses };
}

export const bagIsEmpty = (bag) =>
  !Object.keys(bag.scripts).length && !bag.jsonLd.length && !Object.keys(bag.api).length;

// ---------------------------------------------------------------------------
// Paths and candidates
//
// A path is a list of steps. A step is an object key, an array index, or a
// selector { k, v } meaning "the array element whose property k equals v".
// Selectors let a field be found in a list like
//   [{ title: 'Packer', name: … }, { title: 'Manufacturer', name: … }]
// even when the list order differs between products.
// ---------------------------------------------------------------------------

const LABEL_KEYS = ['name', 'title', 'key', 'label', 'type', 'heading', 'display_name', 'attribute', 'field'];
const isPrimitive = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const DAY = 86400000;
const IST_OFFSET = 5.5 * 3600000;
const MIN_DATE = Date.UTC(2012, 0, 1);
const MAX_DATE = Date.UTC(2035, 0, 1);

function toTimestamp(v) {
  if (typeof v === 'number') {
    const ms = v > 1e11 ? v : v * 1000; // epoch in ms or in seconds
    return ms >= MIN_DATE && ms <= MAX_DATE ? ms : null;
  }
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

function pairsFromArray(arr) {
  if (arr.length < 2 || !arr.every(isPlainObject)) return null;
  const parts = [];
  for (const el of arr) {
    const vals = Object.values(el).filter((x) => typeof x === 'string' || typeof x === 'number');
    if (vals.length < 2) return null;
    parts.push(`${vals[0]}: ${vals[1]}`);
  }
  return parts.join('; ');
}

/** Every value a node can yield, tagged with the "kind" of reading that produced it. */
export function candidatesAt(node) {
  const out = [];
  if (isPrimitive(node)) {
    if (node === null || node === '' || typeof node === 'boolean') return out;
    out.push({ kind: 'leaf', value: node });
    const ts = toTimestamp(node);
    if (ts !== null) {
      out.push({ kind: 'dateUtc', value: ymd(ts) });
      out.push({ kind: 'dateIst', value: ymd(ts + IST_OFFSET) });
    }
    return out;
  }
  if (Array.isArray(node)) {
    if (!node.length) return out;
    if (node.every((x) => typeof x === 'string')) out.push({ kind: 'join', value: node.join(' > ') });
    const pairs = pairsFromArray(node);
    if (pairs) out.push({ kind: 'pairs', value: pairs });
    if (node.every(isPlainObject)) {
      for (const k of LABEL_KEYS) {
        if (node.every((el) => typeof el[k] === 'string')) {
          out.push({ kind: `join:${k}`, value: node.map((el) => el[k]).join(' > ') });
        }
      }
    }
    return out;
  }
  const entries = Object.entries(node);
  if (entries.length >= 3 && entries.every(([, v]) => typeof v === 'string' || typeof v === 'number')) {
    out.push({ kind: 'mapPairs', value: entries.map(([k, v]) => `${k}: ${v}`).join('; ') });
  }
  return out;
}

/** Yields { path, kind, value } for every candidate anywhere in the bag. */
export function* walk(node, path = [], budget = { left: 600000 }) {
  for (const c of candidatesAt(node)) {
    if (budget.left-- <= 0) return;
    yield { path, ...c };
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      yield* walk(node[i], [...path, i], budget);
      const el = node[i];
      if (!isPlainObject(el)) continue;
      // Selector steps: only when the label is unique within the list. Labels that
      // are really product data (a name, say) simply never win a calibration vote.
      const labels = LABEL_KEYS.filter((key) => typeof el[key] === 'string' && el[key].length <= 60).slice(0, 3);
      for (const k of labels) {
        if (node.filter((o) => isPlainObject(o) && o[k] === el[k]).length === 1) {
          yield* walk(el, [...path, { k, v: el[k] }], budget);
        }
      }
    }
  } else if (isPlainObject(node)) {
    for (const [k, v] of Object.entries(node)) yield* walk(v, [...path, k], budget);
  }
}

export function getAt(root, path) {
  let node = root;
  for (const step of path) {
    if (node === null || node === undefined) return undefined;
    if (typeof step === 'object') {
      if (!Array.isArray(node)) return undefined;
      node = node.find((el) => isPlainObject(el) && el[step.k] === step.v);
    } else {
      node = node[step];
    }
  }
  return node;
}

/** Reads one field-map entry ({ path, kind }) out of a bag. '' when absent. */
export function resolve(bag, entry) {
  const node = getAt(bag, entry.path);
  if (node === undefined) return '';
  const hit = candidatesAt(node).find((c) => c.kind === entry.kind);
  return hit ? hit.value : '';
}

export const pathToString = (path) =>
  path.map((s) => (typeof s === 'object' ? `[${s.k}=${JSON.stringify(s.v)}]` : typeof s === 'number' ? `[${s}]` : `.${s}`))
    .join('').replace(/^\./, '');

export { DAY };
