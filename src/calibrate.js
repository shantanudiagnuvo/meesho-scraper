// Calibration: learn where each master-data column lives in a page's data.
//
// For every reference product we already know the right answer (the row in
// data/reference.json). We look through that product's saved bag for values
// equal to the known answer and note the path. The path that is right for the
// most products wins, and is written to fieldmap.json.
import { pathToString, resolve, walk } from './bag.js';
import { COLUMNS } from './schema.js';

export const norm = (v) =>
  String(v).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

const toNumber = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return null;
};

/**
 * Menus and listing widgets are the same on every page, so a match there says
 * nothing about the product. The master-data category names occur only there.
 */
const SITE_WIDE = /navigation-tree|\.initialState\.(nav|hpListing)\b/;
const isSiteWide = (path) => SITE_WIDE.test(pathToString(path.slice(0, 6)));

const distinct = (values) => new Set(values.map(norm)).size;

const TEXT_KINDS = /^(leaf|pairs|mapPairs|join)/;

/** Does candidate `c` (already normalised into `cn`) carry the known value for `col`? */
function matches(col, truth, c, cn) {
  switch (col.type) {
    case 'number': {
      if (c.kind !== 'leaf') return false;
      const n = toNumber(c.value);
      if (n === null) return false;
      const diff = Math.abs(n - truth.num);
      return col.tol.abs !== undefined ? diff <= col.tol.abs : diff <= Math.abs(truth.num) * col.tol.rel;
    }
    case 'date':
      return (c.kind === 'dateUtc' || c.kind === 'dateIst') && c.value === truth.raw;
    case 'link':
      return c.kind === 'leaf' && (cn === truth.norm || cn === truth.handle);
    default:
      if (!TEXT_KINDS.test(c.kind)) return false;
      if (cn === truth.norm) return true;
      // A long attribute list may be only part of the reference "Product details".
      return col.name === 'Product details' && c.kind !== 'leaf' && cn.length >= 40 &&
        cn.length >= truth.norm.length * 0.6 && truth.norm.includes(cn);
  }
}

function prepareTruth(col, value) {
  if (value === null || value === undefined || value === '') return null;
  const t = { raw: value, norm: norm(value) };
  if (col.type === 'number') {
    t.num = toNumber(value);
    if (t.num === null) return null;
  }
  if (col.type === 'link') t.handle = norm(String(value).replace(/\/+$/, '').split('/').pop());
  return t;
}

const hintScore = (col, path) => {
  const text = pathToString(path).toLowerCase();
  return (col.hints ?? []).filter((h) => text.includes(h)).length;
};

/**
 * @param referenceRows rows keyed by master column name
 * @param bagFor        (row) => bag | undefined
 * @returns { fieldmap, report }
 */
export function calibrate(referenceRows, bagFor) {
  const cols = COLUMNS.filter((c) => c.type !== 'derived');
  const votes = new Map(cols.map((c) => [c.name, new Map()]));
  const seen = new Map(cols.map((c) => [c.name, 0])); // rows that had a known value and a bag
  let rowsUsed = 0;
  const pairs = referenceRows.map((row) => ({ row, bag: bagFor(row) })).filter((p) => p.bag);

  /** True when a path gives one fixed value for products whose known values differ. */
  const isFixedValue = (col, entry) => {
    const read = pairs
      .map((p) => ({ got: resolve(p.bag, entry), known: p.row[col.name] ?? '' }))
      .filter((r) => r.got !== '' && r.known !== '');
    return distinct(read.map((r) => r.got)) === 1 && distinct(read.map((r) => r.known)) > 1;
  };

  for (const { row, bag } of pairs) {
    rowsUsed += 1;
    const truths = cols.map((c) => prepareTruth(c, row[c.name]));
    truths.forEach((t, i) => t && seen.set(cols[i].name, seen.get(cols[i].name) + 1));
    const counted = new Set(); // one vote per (column, path, kind) per product

    for (const cand of walk(bag)) {
      if (isSiteWide(cand.path)) continue;
      const cn = norm(cand.value);
      for (let i = 0; i < cols.length; i += 1) {
        if (!truths[i] || !matches(cols[i], truths[i], cand, cn)) continue;
        const key = `${JSON.stringify(cand.path)}|${cand.kind}`;
        const voteKey = `${i}|${key}`;
        if (counted.has(voteKey)) continue;
        counted.add(voteKey);
        const m = votes.get(cols[i].name);
        const entry = m.get(key) ?? { path: cand.path, kind: cand.kind, matched: 0 };
        entry.matched += 1;
        m.set(key, entry);
      }
    }
  }

  const fieldmap = {};
  const report = [];
  for (const col of COLUMNS) {
    if (col.type === 'derived') {
      report.push({ column: col.name, status: 'derived', matched: '', of: '', path: '(computed from the URL / other columns)' });
      continue;
    }
    const of = seen.get(col.name);
    const need = Math.max(Math.min(2, of), Math.ceil(of * 0.3));
    const ranked = [...votes.get(col.name).values()]
      .filter((e) => of > 0 && e.matched >= need && !isFixedValue(col, e))
      .sort((a, b) =>
        b.matched - a.matched ||
        hintScore(col, b.path) - hintScore(col, a.path) ||
        (a.kind === 'leaf' ? 0 : 1) - (b.kind === 'leaf' ? 0 : 1) ||
        a.path.length - b.path.length)
      .slice(0, 3);

    if (ranked.length) {
      // Only the best path is used. Falling back to a runner-up would fill a
      // genuinely blank field (no importer, say) with a look-alike value.
      const { path, kind, matched } = ranked[0];
      fieldmap[col.name] = [{ path, kind, matched, of }];
      // With one known value for all products, a match cannot be told from a coincidence.
      const known = pairs.map((p) => p.row[col.name] ?? '').filter((v) => v !== '');
      const oneValue = known.length > 1 && distinct(known) === 1;
      const tied = ranked.length > 1 && ranked[1].matched === ranked[0].matched &&
        JSON.stringify(ranked[1].path) !== JSON.stringify(ranked[0].path) &&
        hintScore(col, ranked[1].path) === hintScore(col, ranked[0].path);
      report.push({
        column: col.name,
        status: oneValue ? 'one value: check'
          : ranked[0].matched === of ? (tied ? 'found (tie: check)' : 'found') : 'partial',
        matched: ranked[0].matched, of,
        path: `${pathToString(ranked[0].path)}${ranked[0].kind === 'leaf' ? '' : `  {${ranked[0].kind}}`}`,
        runner_up: ranked[1] ? `${ranked[1].matched}/${of} ${pathToString(ranked[1].path)}` : '',
      });
    } else {
      report.push({
        column: col.name,
        status: of === 0 ? 'no reference values' : 'NOT FOUND',
        matched: 0, of, path: '',
      });
    }
  }
  return { fieldmap, report, rowsUsed };
}
