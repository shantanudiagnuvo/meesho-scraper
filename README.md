# meesho-scraper

Scrapes public product data from meesho.com using Browserbase cloud browsers
(Playwright over CDP) with an India residential proxy.

## Status: what is and is not verified

| Verified | Not verified |
|---|---|
| Every command, end to end, against local test pages | Anything against the live Meesho site |
| Output matches the master-data format: 35 columns, same names and order | Your Browserbase account and proxy |
| Calibration reproduces all 44 reference rows exactly on a test site (`npm test` for the unit tests) | Whether basic stealth gets past Meesho's bot protection |
| Browserbase calls match SDK v2.31 type definitions | Where each field sits in Meesho's real page data (calibration finds this) |

## Setup

`data/reference.json` (the master-data rows used for calibration) is not in this
repository because it contains supplier details. Put your copy at that path
before running `calibrate`. `fieldmap.json`, which calibration produces, is
also kept local.

Requires Node.js 18.17 or newer and a Browserbase Developer plan or higher
(built-in proxies are not on the free plan).

```bash
npm install
cp .env.example .env      # then put your BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID in .env
```

## Usage

### First time: test access and calibrate

```bash
# 1. Load the 44 reference products. Reports loaded vs blocked, saves each page's data.
node src/cli.js check data/reference_urls.txt

# 2. Learn where each column lives (no browser, free to re-run)
node src/cli.js calibrate

# 3. Rebuild the product file from the saved pages and compare with your master data
node src/cli.js reextract
```

### After that: scrape

```bash
# Collect product links from a search term or a category URL
node src/cli.js search "boys shoes" --scrolls 5 --max 200

# Scrape them (re-run any time; finished URLs are skipped)
node src/cli.js products

# Or both together
node src/cli.js run "boys shoes" --max 100
```

## How calibration works

`data/reference.json` holds the 44 rows from `Master data (Raw)`. They are known-correct
answers for 44 products. `calibrate` looks through the data each of those pages
delivered (JSON embedded in the HTML, and JSON the page fetched while loading)
for values equal to the known answers, and records the path that is right for
the most products in `fieldmap.json`. Nothing about Meesho's internal field
names is assumed.

- Live numbers drift, so price may differ by up to 30% and rating counts by 15% and still count as a match.
- The report lists each column as `found`, `partial`, `NOT FOUND`, or `derived`.
  `found (tie: check)` means two different paths matched equally; glance at the runner-up in `output/calibration_report.csv`.
- `Importer address` and `Importer pincode` are empty in all 44 reference rows, so they cannot be calibrated from this file.
- `one value: check` means all reference products have the same value there, so a wrong location could look right.
- A location that gives one fixed value for products with different known values is rejected. Menus and listing
  widgets are ignored, and so are saved pages of out-of-stock products.
- `Parent category`, `Full subcategory path` and `Subcategory ` stay blank. The reference values are browse-menu
  names. The product page has its own, different category names (for example "Kids > Kids - Boys Footwear > Sneakers").
- `NOT FOUND` means the value is not in the page's JSON data. If many columns come back that way,
  the page delivers its data in a form this tool does not read yet, and extraction needs a different approach.

To calibrate against other products, export rows in the same format to JSON
and run `node src/cli.js calibrate your-file.json` after loading those pages with `check`.

### Columns that are computed, not read

| Column | Rule |
|---|---|
| Product ID, Product link | From the URL |
| Days since live | Scrape date minus `Listed on Meesho` |
| Parent category, Subcategory | First and last part of the category path, if not found directly |
| Product details | The two attribute lists on the page, joined |
| Country of origin | The "Country of Origin:" line in the description or details, if not found directly |
| Supplier information | `<store name> c/o Meesho`, if not found directly (true for all 43 reference rows that have it) |

## Output (in `output/`)

| File | Contents |
|---|---|
| `products.csv` | One row per product in the master-data format (35 columns) |
| `products.jsonl` | The same rows plus `_scraped_at` and `_out_of_stock` |
| `check.csv` | Per URL: HTTP status, loaded, out of stock, blocked, attempts, fields filled |
| `product_urls.txt` | Product links found by `search` |
| `failed_urls.txt` | Product URLs that were blocked or errored; feed back into `products` later |
| `calibration_report.csv` | Per column: status, match count, path, runner-up |
| `debug/` | Page HTML and data (`p_<id>.bag.json`) for every page loaded |

`debug/` can reach about a megabyte per product. Set `SAVE_DEBUG=false` in `.env` for
large runs once calibration is done.

## How it behaves

- **Sessions:** a new Browserbase session (and proxy IP) every 10 pages.
- **Session creation:** up to two retries with the proxy, then one attempt without it. The log says
  which attempt worked. Without the proxy, the site does not see an India IP address.
- **Session settings:** stealth, headless, viewport and keepAlive are opt-in; see `.env.example`.
- **Logging:** each step is printed with its time, level and part of the program. Set `LOG_LEVEL=debug`
  for more detail or `LOG_LEVEL=warn` for problems only. The API key and connect URL are always hidden.
- **Pacing:** a random 4 to 9 second wait between pages, one page at a time.
- **Retries:** a blocked or failed page is retried twice, each time on a fresh session.
- **Out of stock:** HTTP 410, or a page that Meesho marks `OutOfStock`, is shown as `OUT OF STOCK`. It is not
  retried and does not use a new session. These pages have no price or rating.
- **Circuit breaker:** 5 blocked pages in a row stops the run (exit code 2). Progress is kept.
- **Bandwidth:** images, media and fonts are not downloaded. Image URLs are still captured.

All of these are settings in `.env`.

## Search assumptions

`search` assumes the search URL is `/search?q=<term>` and that product links
contain `/p/<id>` (all 44 reference links do). If `search` reports 0 links on a
page that loaded, open the saved HTML in `output/debug/` and adjust
`extractProductLinks()` in `src/extract.js`.

## If you get blocked

- Look at the session recording (the URL is printed for each session) to see what the site showed.
- Slow down: raise `MIN_DELAY_MS` / `MAX_DELAY_MS`, lower `PAGES_PER_SESSION`.
- If the block rate stays high, basic stealth is not enough for this site. The
  options are Browserbase's Scale plan (its stronger "Verified" identity level)
  or a scraping API that specialises in this.

## Costs to watch

Browser time and proxy data are both metered by Browserbase. After the `check`
run, look at the dashboard for data used per page and multiply by your target
volume before starting a large run.

## Responsible use

- Read Meesho's terms of use before running this at volume. Most marketplaces
  restrict automated collection; getting past bot protection does not change that.
- Keep the pacing slow. Do not raise concurrency to speed things up.
- Collect product data only. Do not collect reviewer names or other personal data
  (India's DPDP Act applies to it).

## Local mode (debugging)

`LOCAL_BROWSER=true` in `.env` runs Chrome on your own computer instead of
Browserbase: no proxy, no stealth, no cost. Useful for developing extraction
against saved pages; expect the live site to block it.

## Layout

```
src/cli.js        command-line entry point
src/commands.js   check / calibrate / reextract / search / products / run
src/scraper.js    page loading, session rotation, retries, circuit breaker
src/browser.js    Browserbase session + Playwright connection
src/log.js        step-by-step log, hides secrets
src/bag.js        collects a page's structured data; paths into it
src/calibrate.js  learns column -> path from the reference rows
src/mapper.js     page data -> one master-data row
src/schema.js     the 35 columns
src/extract.js    block detection, product links, URL helpers
src/storage.js    CSV / JSONL / debug files
src/config.js     settings from .env
data/             reference rows and their URLs
test/             unit tests and HTML fixtures
```
