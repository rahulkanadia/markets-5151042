import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  companies,
  metricDefinitions,
  headerAliases,
  uploadBatches,
  marketSnapshots,
} from "../src/db/schema";

config({ path: ".env.local" });
config({ path: ".env" });

function findSeedWorkbook(): string {
  const candidates = [process.cwd(), path.join(process.cwd(), "data")];
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".xlsx") && !f.startsWith("~$"));
    if (files.length > 0) return path.join(dir, files[0]);
  }
  throw new Error("No .xlsx seed file found in project root or data/.");
}

function normHeader(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "object" && v !== null && "result" in v) {
    return toNum((v as { result: unknown }).result);
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toIsoDate(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return v.toISOString().slice(0, 10);
  }
  if (typeof v === "string") {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  return null;
}

const STARTER_METRICS = [
  { code: "market_cap_cr", label: "Market-cap (Cr)", category: "technical", baseUnit: "INR_CR", direction: "higher" },
  { code: "cmp", label: "CMP", category: "technical", baseUnit: "INR", direction: "neutral" },
  { code: "high_52w_price", label: "52 Wk High Price", category: "technical", baseUnit: "INR", direction: "neutral" },
  { code: "high_52w_date", label: "52 Wk High Date", category: "meta", baseUnit: "DATE", direction: "neutral" },
  { code: "low_52w_price", label: "52 Wk Low Price", category: "technical", baseUnit: "INR", direction: "neutral" },
  { code: "low_52w_date", label: "52 Wk Low Date", category: "meta", baseUnit: "DATE", direction: "neutral" },
  { code: "r1", label: "Pivot R1", category: "technical", baseUnit: "INR", direction: "neutral" },
  { code: "pivot", label: "Pivot", category: "technical", baseUnit: "INR", direction: "neutral" },
  { code: "s1", label: "Pivot S1", category: "technical", baseUnit: "INR", direction: "neutral" },
  { code: "s2", label: "Pivot S2", category: "technical", baseUnit: "INR", direction: "neutral" },
  { code: "r2", label: "Pivot R2", category: "technical", baseUnit: "INR", direction: "neutral" },
  { code: "face_value", label: "Face Value", category: "meta", baseUnit: "INR", direction: "neutral" },
  { code: "dist_52w_high", label: "Distance from 52W High", category: "derived", baseUnit: "PCT", direction: "lower", formulaExpr: "(high_52w_price - cmp) / high_52w_price" },
  { code: "eps", label: "EPS", category: "financial", baseUnit: "INR", direction: "higher" },
  { code: "sales", label: "Sales / Revenue", category: "financial", baseUnit: "INR_CR", direction: "higher" },
  { code: "net_profit", label: "Net Profit", category: "financial", baseUnit: "INR_CR", direction: "higher" },
  { code: "opm_pct", label: "Operating Profit Margin %", category: "financial", baseUnit: "PCT", direction: "higher" },
  { code: "pe", label: "P/E Ratio", category: "derived", baseUnit: "RATIO", direction: "lower" },
  { code: "roe_pct", label: "ROE %", category: "financial", baseUnit: "PCT", direction: "higher" },
  { code: "roce_pct", label: "ROCE %", category: "financial", baseUnit: "PCT", direction: "higher" },
];

const STARTER_ALIASES: Array<[string, string, string]> = [
  ["mkt cap", "market_cap_cr", "INR_CR"],
  ["market-cap", "market_cap_cr", "INR_CR"],
  ["cmp", "cmp", "INR"],
  ["52 wk high price", "high_52w_price", "INR"],
  ["52 wk high date", "high_52w_date", "DATE"],
  ["52 wk low price", "low_52w_price", "INR"],
  ["52 wk low date", "low_52w_date", "DATE"],
  ["r1", "r1", "INR"],
  ["pivot", "pivot", "INR"],
  ["s1", "s1", "INR"],
  ["fv", "face_value", "INR"],
];

async function main() {
  const db = getDb();
  const xlsxPath = findSeedWorkbook();
  console.log(`Reading workbook: ${path.basename(xlsxPath)}`);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsxPath);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("Workbook has no sheets.");

  // Seed canonical metrics & approved starter aliases
  for (const m of STARTER_METRICS) {
    await db.insert(metricDefinitions).values(m).onConflictDoNothing({ target: metricDefinitions.code });
  }
  const allMetrics = await db.select().from(metricDefinitions);
  const metricByCode = new Map(allMetrics.map((m) => [m.code, m.id]));

  for (const [alias, code, unit] of STARTER_ALIASES) {
    const metricId = metricByCode.get(code);
    if (!metricId) continue;
    await db
      .insert(headerAliases)
      .values({ rawHeaderNorm: alias, metricId, detectedUnit: unit, status: "approved" })
      .onConflictDoNothing({ target: headerAliases.rawHeaderNorm });
  }

  // Row 2 has column headers in BSE Listed Stocks 13.11.2026 Pivot Point Strat.xlsx
  const headerRow = ws.getRow(2);
  const colIdx = new Map<string, number>();
  headerRow.eachCell((cell, colNumber) => {
    colIdx.set(normHeader(cell.value), colNumber);
  });

  const idx = {
    name: colIdx.get("company name")!,
    mcap: colIdx.get("mkt cap")!,
    hDate: colIdx.get("52 wk high date")!,
    hPrice: colIdx.get("52 wk high price")!,
    lDate: colIdx.get("52 wk low date")!,
    lPrice: colIdx.get("52 wk low price")!,
    cmp: colIdx.get("cmp")!,
    r1: colIdx.get("r1")!,
    pivot: colIdx.get("pivot")!,
    s1: colIdx.get("s1")!,
    sector: colIdx.get("sector")!,
    industry: colIdx.get("industry")!,
    fv: colIdx.get("fv")!,
    bse: colIdx.get("bse code")!,
    nse: colIdx.get("nse symbol")!,
  };

  const parsed: Array<{
    canonicalKey: string;
    bseCode: number | null;
    nseSymbol: string | null;
    name: string;
    sector: string;
    industry: string;
    marketCapCr: number | null;
    cmp: number | null;
    high52wDate: string | null;
    high52wPrice: number | null;
    low52wDate: string | null;
    low52wPrice: number | null;
    faceValue: number | null;
    r1: number | null;
    pivot: number | null;
    s1: number | null;
  }> = [];

  for (let r = 3; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const name = String(row.getCell(idx.name).value ?? "").trim();
    if (!name) continue;

    const bseNum = toNum(row.getCell(idx.bse).value);
    const bseCode = bseNum !== null ? Math.trunc(bseNum) : null;
    const nseRaw = String(row.getCell(idx.nse).value ?? "").trim();
    const nseSymbol = nseRaw ? nseRaw : null;
    const canonicalKey = bseCode ? `BSE:${bseCode}` : nseSymbol ? `NSE:${nseSymbol}` : `NAME:${name.toUpperCase()}`;

    parsed.push({
      canonicalKey,
      bseCode,
      nseSymbol,
      name,
      sector: String(row.getCell(idx.sector).value ?? "Unclassified").trim(),
      industry: String(row.getCell(idx.industry).value ?? "Unclassified").trim(),
      marketCapCr: toNum(row.getCell(idx.mcap).value),
      cmp: toNum(row.getCell(idx.cmp).value),
      high52wDate: toIsoDate(row.getCell(idx.hDate).value),
      high52wPrice: toNum(row.getCell(idx.hPrice).value),
      low52wDate: toIsoDate(row.getCell(idx.lDate).value),
      low52wPrice: toNum(row.getCell(idx.lPrice).value),
      faceValue: toNum(row.getCell(idx.fv).value),
      r1: toNum(row.getCell(idx.r1).value),
      pivot: toNum(row.getCell(idx.pivot).value),
      s1: toNum(row.getCell(idx.s1).value),
    });
  }

  console.log(`Parsed ${parsed.length} companies. Upserting into Neon...`);

  // Record seed batch
  const [batch] = await db
    .insert(uploadBatches)
    .values({
      filename: path.basename(xlsxPath),
      lane: "seed",
      submitterLabel: "system-seed",
      asOfDate: "2026-11-13",
      scope: "na",
      rowCount: parsed.length,
      insertedCount: parsed.length,
      quarantinedCount: 0,
      status: "committed",
    })
    .returning();

  // Upsert companies in chunks of 250
  const CHUNK = 250;
  for (let i = 0; i < parsed.length; i += CHUNK) {
    const slice = parsed.slice(i, i + CHUNK).map((p) => ({
      canonicalKey: p.canonicalKey,
      bseCode: p.bseCode,
      nseSymbol: p.nseSymbol,
      name: p.name,
      sector: p.sector,
      industry: p.industry,
    }));
    await db
      .insert(companies)
      .values(slice)
      .onConflictDoUpdate({
        target: companies.canonicalKey,
        set: {
          name: sql`excluded.name`,
          sector: sql`excluded.sector`,
          industry: sql`excluded.industry`,
          bseCode: sql`excluded.bse_code`,
          nseSymbol: sql`excluded.nse_symbol`,
          updatedAt: sql`now()`,
        },
      });
  }

  // Fetch company IDs
  const allCompanies = await db.select({ id: companies.id, canonicalKey: companies.canonicalKey }).from(companies);
  const idByKey = new Map(allCompanies.map((c) => [c.canonicalKey, c.id]));

  // Upsert 2026-11-13 snapshots in chunks of 250
  for (let i = 0; i < parsed.length; i += CHUNK) {
    const slice = parsed.slice(i, i + CHUNK).map((p) => ({
      companyId: idByKey.get(p.canonicalKey)!,
      asOfDate: "2026-11-13",
      marketCapCr: p.marketCapCr,
      cmp: p.cmp,
      high52wDate: p.high52wDate,
      high52wPrice: p.high52wPrice,
      low52wDate: p.low52wDate,
      low52wPrice: p.low52wPrice,
      faceValue: p.faceValue,
      r1: p.r1,
      pivot: p.pivot,
      s1: p.s1,
      batchId: batch.id,
    }));
    await db
      .insert(marketSnapshots)
      .values(slice)
      .onConflictDoUpdate({
        target: [marketSnapshots.companyId, marketSnapshots.asOfDate],
        set: {
          marketCapCr: sql`excluded.market_cap_cr`,
          cmp: sql`excluded.cmp`,
          high52wDate: sql`excluded.high_52w_date`,
          high52wPrice: sql`excluded.high_52w_price`,
          low52wDate: sql`excluded.low_52w_date`,
          low52wPrice: sql`excluded.low_52w_price`,
          r1: sql`excluded.r1`,
          pivot: sql`excluded.pivot`,
          s1: sql`excluded.s1`,
          batchId: sql`excluded.batch_id`,
          updatedAt: sql`now()`,
        },
      });
  }

  console.log(`Seed complete! Loaded ${parsed.length} companies & 2026-11-13 snapshots (Batch #${batch.id}).`);
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});