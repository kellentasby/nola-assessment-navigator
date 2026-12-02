// Nearby similar homes and nearby recorded sales for one looked-up property.
// Roll values (market, assessed, exemptions, taxable) are OFFICIAL numbers from the 2026 roll.
// Taxes, "similar", medians and percentages are this project's ESTIMATES. Not an appraisal.
//
// Data: data/parcels.csv.gz (roll), data/geo.csv.gz (parcel -> block group + ZIP, S24),
//       data/sales.csv.gz (built by build_sales.py on the Mac from the roll's last transfer):
//       residential, single-parcel, "SAL*" instruments, price >= $25,000, Jul 2021 - Jun 2024,
//       trimmed to roll/sale between 0.3 and 3. No owner names. (source tag S27 in kb.mjs)
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

// Data files may be uploaded as .csv.gz or as base64 text (.b64) when binary upload is unavailable; .b64 wins if present.
function readData(name) { try { return Buffer.from(readFileSync(new URL(`../data/${name}.b64`, import.meta.url), "utf8").replace(/\s+/g, ""), "base64"); } catch { return readFileSync(new URL(`../data/${name}.csv.gz`, import.meta.url)); } }
import { rawRecord, assessRaw } from "./parcels.mjs";
import { neighbors } from "./market.mjs";

let SALES = null;
function loadSales() {
  if (SALES) return SALES;
  SALES = new Map();
  try {
    const lines = gunzipSync(readData("sales")).toString("utf8").split("\n");
    for (let i = 1; i < lines.length; i++) {
      const [pid, ym, p] = lines[i].split(",");
      if (pid) SALES.set(pid, { sold: `20${ym.slice(0, 2)}-${ym.slice(2)}`, price: Number(p) * 100 });
    }
  } catch { /* sales file not uploaded yet: similar homes still work */ }
  return SALES;
}

// Citywide check of the roll against these sales (computed when the file was built).
export const CITYWIDE = { sales: 11415, period: "Jul 2021 - Jun 2024", median_roll_to_sale: 0.92, cod: 11.2 };

const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pctDiff = (a, b) => (a && b ? Math.round((a / b - 1) * 100) + 0 : null); // + 0 turns -0 into 0
const isHome = r => r && r.occ === "RESIDENTIAL" && r.status !== "EX" && r.mv > 0 && r.impr > 0 && !r.multi;
// Similar = building value within 0.6x-1.67x (stands in for size/quality, which the roll lacks) and land value close.
const score = (r, s) => Math.abs(Math.log(r.impr / s.impr)) + 0.5 * Math.abs(Math.log(Math.max(r.land, 1) / Math.max(s.land, 1)));
const okSize = (r, s) => r.impr >= s.impr * 0.6 && r.impr <= s.impr * 1.67;
const okValue = (r, s) => r.mv >= s.mv * 0.75 && r.mv <= s.mv * 1.33; // sold homes must also be close in roll value

export function comps(rec, nHomes = 5, nSales = 5) {
  if (!rec || rec.status !== "MATCHED") return null;
  const s = rawRecord(rec.parcel_id);
  if (!isHome(s)) return { note: "Nearby comparisons are only shown for taxable homes with a building on the roll." };
  const nb = neighbors(), g = nb.geo(s.pid);
  if (!g) return { note: "This parcel couldn't be placed in a neighborhood (about 14% of roll records weren't geocoded), so nearby comparisons aren't available." };
  const sales = loadSales();
  // Condo/apartment units (address has a unit) are compared only with other units, houses with houses.
  const pick = ids => ids.filter(id => id !== s.pid).map(rawRecord).filter(r => isHome(r) && okSize(r, s) && !!r._unit === !!s._unit);

  let area = "same Census block group (a few blocks)", pool = pick(nb.bg(g.bg));
  if (pool.length < 4 && g.zip) { area = `same ZIP (${g.zip}); too few similar homes in its block group`; pool = pick(nb.zip(g.zip)); }
  pool.sort((a, b) => score(a, s) - score(b, s));

  const ll = id => { const q = nb.geo(id); return q && q.lat != null ? { lat: q.lat, lon: q.lon } : {}; };
  const homes = pool.slice(0, nHomes).map(r => { const a = assessRaw(r); return { ...ll(r.pid),
    parcel_id: r.pid, address: r.addr, market_value: r.mv, building_value: r.impr, land_value: r.land,
    assessed_pct_of_market: a.assessed_pct_of_market, homestead: r.hs > 0, frozen: !!r.frz, taxable_value: r.tav, est_2026_tax: a.est_2026_tax }; });

  // Sales: similar homes nearby with a recorded sale; widen to the ZIP if the block group has fewer than 3.
  const sold_ = r => sales.has(r.pid) && okValue(r, s);
  let salePool = pick(nb.bg(g.bg)).filter(sold_).sort((a, b) => score(a, s) - score(b, s)), saleArea = "same Census block group (a few blocks)";
  if (salePool.length < 3 && g.zip) {
    saleArea = `same ZIP (${g.zip}); fewer than 3 similar sales in its block group`;
    salePool = pick(nb.zip(g.zip)).filter(sold_).sort((a, b) => score(a, s) - score(b, s));
  }
  const sold = salePool.slice(0, nSales).map(r => { const x = sales.get(r.pid); return { ...ll(r.pid),
    parcel_id: r.pid, address: r.addr, sold: x.sold, sale_price: x.price, roll_value: r.mv, roll_to_sale: Math.round(r.mv / x.price * 100) / 100 }; });

  const out = {
    sources: ["S21", "S24", "S27"],
    labels: { official: "market, assessed, exemption and taxable values (2026 roll)", estimate: "taxes, which homes count as similar, medians and % differences (this project)" },
    method: `Similar = same use (residential${s._unit ? ", condo/apartment units only" : ", houses only (no units)"}), ${area}, building value within 0.6x-1.67x of this home's ${"$" + s.impr.toLocaleString("en-US")} and close land value. The roll has no square feet, bedrooms or condition, so building value stands in for size and quality.`,
    area, similar_homes: homes,
    this_home_location: g.lat != null ? { lat: g.lat, lon: g.lon } : null,
  };
  if (homes.length) {
    const mv = median(homes.map(h => h.market_value)), tx = median(homes.map(h => h.est_2026_tax));
    out.similar_summary = { count: homes.length, median_market_value: mv, this_home_vs_median_pct: pctDiff(s.mv, mv),
      median_est_tax: Math.round(tx), this_home_tax_vs_median_pct: pctDiff(rec.est_2026_tax, tx),
      with_homestead: homes.filter(h => h.homestead).length };
  }
  if (sold.length) {
    const mp = median(sold.map(x => x.sale_price)), mr = median(sold.map(x => x.roll_to_sale));
    out.sales_area = saleArea;
    out.sales_method = "Sold homes also had to be within 0.75x-1.33x of this home's roll value. Sales from Jul 2021 to Jun 2024, recorded as sales, $25,000 or more, one parcel.";
    out.nearby_sales = sold;
    out.sales_summary = { count: sold.length, median_sale_price: mp, this_home_roll_vs_median_sale_pct: pctDiff(s.mv, mp),
      median_roll_to_sale: Math.round(mr * 100) / 100,
      reading: "Roll ÷ sale under 1.00 means the 2023 roll value is below what the home sold for; over 1.00 means above. Sale dates differ from the Jan 1, 2023 valuation date." };
    const own = sales.get(s.pid);
    if (own) out.this_home_sale = { sold: own.sold, sale_price: own.price, roll_to_sale: Math.round(s.mv / own.price * 100) / 100 };
  } else if (!sales.size) out.sales_note = "Nearby sales data isn't loaded on the site yet.";
  else out.sales_note = "No recorded sales of similar homes nearby between Jul 2021 and Jun 2024.";
  out.citywide = CITYWIDE;
  return out;
}
