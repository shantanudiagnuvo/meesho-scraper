// Pure HTML -> data functions. No browser needed, so they are unit-tested in test/.
// 'cheerio/slim' on purpose: the full build loads its own copy of undici, which can
// take over Node's built-in fetch and break the Browserbase SDK's requests.
import * as cheerio from 'cheerio/slim';

const BLOCK_STATUSES = new Set([403, 429, 503]);
const BLOCK_MARKERS = ['access denied', 'errors.edgesuite.net', 'pardon our interruption'];

/** True when the response looks like a bot-protection page, not Meesho content. */
export function isBlocked(status, html) {
  if (BLOCK_STATUSES.has(status)) return true;
  const $ = cheerio.load(html);
  const text = `${$('title').text()} ${$('body').text().slice(0, 3000)}`.toLowerCase();
  return BLOCK_MARKERS.some((m) => text.includes(m));
}

export const isProductUrl = (url) => /\/p\/[a-z0-9]+/i.test(new URL(url).pathname);

/** Product id is the last path segment of a /p/<id> URL. */
export function productIdFromUrl(url) {
  const m = new URL(url).pathname.match(/\/p\/([a-z0-9]+)/i);
  return m ? m[1] : '';
}

/** Meesho often answers with this status for an unavailable product; a repeat visit may get 200. */
export const GONE = 410;

/** True when a product is not for sale: HTTP 410, or its schema.org data says OutOfStock. */
export function isOutOfStock(status, bag) {
  if (status === GONE) return true;
  const items = (bag?.jsonLd ?? []).flatMap((b) => (Array.isArray(b) ? b : b?.['@graph'] ?? [b]));
  const ld = items.find((x) => x && typeIs(x, 'Product'));
  return /OutOfStock$/.test(first(ld?.offers)?.availability ?? '');
}

function jsonLdBlocks($) {
  const out = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const parsed = JSON.parse($(el).contents().text());
      const items = Array.isArray(parsed) ? parsed : parsed['@graph'] ?? [parsed];
      out.push(...items.filter((x) => x && typeof x === 'object'));
    } catch {
      /* malformed block: skip */
    }
  });
  return out;
}

const first = (v) => (Array.isArray(v) ? v[0] : v);
const typeIs = (item, t) => [].concat(item['@type'] ?? []).includes(t);

/**
 * Best-effort product extraction, in order of reliability:
 * 1. schema.org Product JSON-LD   2. Open Graph meta tags   3. <h1>
 * Fields that cannot be found are left as empty strings.
 */
export function extractProduct(html, url) {
  const $ = cheerio.load(html);
  const product = {
    product_id: productIdFromUrl(url),
    url,
    name: '',
    price: '',
    currency: '',
    rating: '',
    rating_count: '',
    brand: '',
    seller: '',
    availability: '',
    image: '',
    description: '',
    source: '',
  };

  const ld = jsonLdBlocks($).find((x) => typeIs(x, 'Product'));
  if (ld) {
    const offer = first(ld.offers) ?? {};
    const rating = ld.aggregateRating ?? {};
    const img = first(ld.image);
    Object.assign(product, {
      name: ld.name ?? '',
      price: offer.price ?? offer.lowPrice ?? '',
      currency: offer.priceCurrency ?? '',
      rating: rating.ratingValue ?? '',
      rating_count: rating.ratingCount ?? rating.reviewCount ?? '',
      brand: (typeof ld.brand === 'object' ? ld.brand?.name : ld.brand) ?? '',
      seller: offer.seller?.name ?? '',
      availability: String(offer.availability ?? '').split('/').pop(),
      image: (typeof img === 'object' ? img?.url : img) ?? '',
      description: String(ld.description ?? '').replace(/\s+/g, ' ').trim(),
      source: 'json-ld',
    });
    return product;
  }

  const meta = (prop) =>
    $(`meta[property="${prop}"]`).attr('content') ?? $(`meta[name="${prop}"]`).attr('content') ?? '';
  product.name = meta('og:title') || $('h1').first().text().trim();
  product.image = meta('og:image');
  product.description = meta('og:description').replace(/\s+/g, ' ').trim();
  product.price = meta('product:price:amount') || meta('og:price:amount');
  product.currency = meta('product:price:currency') || meta('og:price:currency');
  product.source = product.name ? 'meta' : '';
  return product;
}

/** All distinct product links (/p/<id>) on a search or category page. */
export function extractProductLinks(html, baseUrl) {
  const $ = cheerio.load(html);
  const links = new Set();
  $('a[href*="/p/"]').each((_, el) => {
    try {
      const u = new URL($(el).attr('href'), baseUrl);
      if (isProductUrl(u.href)) links.add(`${u.origin}${u.pathname}`);
    } catch {
      /* bad href: skip */
    }
  });
  return [...links];
}

/** Next.js page data, if the page embeds it. Saved for debugging / tuning only. */
export function extractNextData(html) {
  const $ = cheerio.load(html);
  const raw = $('script#__NEXT_DATA__').contents().text();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
