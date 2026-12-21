// The master-data schema: column names and order match the reference workbook
// exactly (including the trailing space in "Subcategory "), so scraped rows can
// be appended to it directly.
//
// type:  text | number | date | link | derived
// tol:   for numbers, how far a live value may drift from the reference value
//        and still count as "the same field" during calibration
//        (rel = fraction of the value, abs = absolute difference)
// hints: words that suggest a JSON key belongs to this column; used only to
//        break ties when several paths match equally well

export const COLUMNS = [
  { name: 'Supplier ID', type: 'text', hints: ['supplier', 'seller', 'id'] },
  { name: 'Supplier store name', type: 'text', hints: ['supplier', 'seller', 'shop', 'store', 'name'] },
  { name: 'Product ID', type: 'derived' },
  { name: 'Product name', type: 'text', hints: ['name', 'title'] },
  { name: 'Price (INR)', type: 'number', tol: { rel: 0.3 }, hints: ['price'] },
  { name: 'Total ratings', type: 'number', tol: { rel: 0.15 }, hints: ['rating', 'count', 'total'] },
  { name: 'Rating', type: 'number', tol: { abs: 0.3 }, hints: ['average', 'avg', 'rating'] },
  { name: 'Total reviews', type: 'number', tol: { rel: 0.15 }, hints: ['review', 'count', 'total'] },
  { name: '5★ ratings', type: 'number', tol: { rel: 0.15 }, hints: ['5', 'five', 'rating'] },
  { name: '4★ ratings', type: 'number', tol: { rel: 0.15 }, hints: ['4', 'four', 'rating'] },
  { name: '3★ ratings', type: 'number', tol: { rel: 0.15 }, hints: ['3', 'three', 'rating'] },
  { name: '2★ ratings', type: 'number', tol: { rel: 0.15 }, hints: ['2', 'two', 'rating'] },
  { name: '1★ ratings', type: 'number', tol: { rel: 0.15 }, hints: ['1', 'one', 'rating'] },
  { name: 'Parent category', type: 'text', hints: ['parent', 'category'] },
  { name: 'Full subcategory path', type: 'text', hints: ['breadcrumb', 'category', 'path'] },
  { name: 'Subcategory ', type: 'text', hints: ['sub', 'category'] },
  { name: 'Product link', type: 'derived' },
  { name: 'Supplier store link', type: 'link', hints: ['supplier', 'shop', 'store', 'handle', 'url', 'link'] },
  { name: 'Product details', type: 'text', hints: ['detail', 'attribute', 'spec'] },
  { name: 'Description', type: 'text', hints: ['description'] },
  { name: 'Country of origin', type: 'text', hints: ['country', 'origin'] },
  { name: 'Manufacturer name', type: 'text', hints: ['manufactur', 'name'] },
  { name: 'Manufacturer address', type: 'text', hints: ['manufactur', 'address'] },
  { name: 'Manufacturer pincode', type: 'text', hints: ['manufactur', 'pin'] },
  { name: 'Importer name', type: 'text', hints: ['import', 'name'] },
  { name: 'Importer address', type: 'text', hints: ['import', 'address'] },
  { name: 'Importer pincode', type: 'text', hints: ['import', 'pin'] },
  { name: 'Packer name', type: 'text', hints: ['pack', 'name'] },
  { name: 'Packer address', type: 'text', hints: ['pack', 'address'] },
  { name: 'Packer pincode', type: 'text', hints: ['pack', 'pin'] },
  { name: 'Net weight', type: 'text', hints: ['weight', 'value'] },
  { name: 'Net weight unit', type: 'text', hints: ['weight', 'unit'] },
  { name: 'Supplier information', type: 'text', hints: ['supplier', 'sold', 'info'] },
  { name: 'Listed on Meesho', type: 'date', hints: ['created', 'listed', 'live', 'date', 'activated'] },
  { name: 'Days since live', type: 'derived' },
];

export const COLUMN_NAMES = COLUMNS.map((c) => c.name);
export const emptyRow = () => Object.fromEntries(COLUMN_NAMES.map((n) => [n, '']));
