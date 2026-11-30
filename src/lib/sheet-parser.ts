import * as XLSX from "xlsx";

export const ALLOWED_EXTENSIONS = new Set([".xls", ".xlsx", ".xlsb", ".csv", ".txt", ".tsv"]);
export const BLOCKED_MACRO_EXTENSIONS = new Set([".xlsm", ".xltm", ".xlam"]);
export const FAST_LANE_ROW_LIMIT = 50_000;

export interface MetricDef {
  id: number;
  code: string;
  label: string;
  category: string;
  baseUnit: string;
  direction: string;
  formulaExpr: string | null;
}

export interface AliasDef {
  rawHeaderNorm: string;
  metricId: number;
  detectedUnit: string | null;
}

export interface CompanyRef {
  id: number;
  canonicalKey: string;
  bseCode: number | null;
  nseSymbol: string | null;
  isin: string | null;
  name: string;
  sector: string;
  industry: string;
}

export interface SheetSummary {
  name: string;
  rowCount: number;
  colCount: number;
  mergeCount: number;
  suggestedHeaderRow: number; // 0-indexed
  suggestedHeaderSpan: number; // 1..3
  likelyPivot: boolean;
  hasTables: boolean;
}

export interface ParsedWorkbookMeta {
  filename: string;
  format: string;
  sheets: SheetSummary[];
  workbookHasPivotXml: boolean;
  workbookHasTableXml: boolean;
}

export interface ExtractedGrid {
  sheetName: string;
  headers: string[];
  rawHeaderNorms: string[];
  rows: Array<Array<string | number | null>>;
  totalRawRows: number;
  excludedSubtotalCount: number;
  sampleRows: Array<Array<string | number | null>>;
}

export type ColumnRole =
  | "identity_name"
  | "identity_bse"
  | "identity_nse"
  | "identity_isin"
  | "identity_sector"
  | "identity_industry"
  | "identity_date"
  | "metric"
  | "propose_metric"
  | "skip"
  | "unmapped";

export interface ColumnMapping {
  colIndex: number;
  rawHeader: string;
  normHeader: string;
  role: ColumnRole;
  autoMatched: boolean;
  metricCode: string | null;
  unit: string;
  periodType: "snapshot" | "Q" | "FY" | "TTM";
  periodEndDate: string; // YYYY-MM-DD when financial period column
  proposedLabel: string;
  proposedCategory: "technical" | "financial";
  proposedDirection: "lower" | "higher" | "neutral";
  fillDown: boolean;
}

export interface AuditSampleRow {
  companyName: string;
  uploadedVal: number;
  systemVal: number;
  deltaPct: number;
}

export interface DerivedColumnAudit {
  colIndex: number;
  metricCode: string;
  metricLabel: string;
  formulaDesc: string;
  comparedCount: number;
  mismatchCount: number;
  maxDeltaPct: number;
  samples: AuditSampleRow[];
  choice: "use_system" | "keep_uploaded";
}

export interface DryRunReport {
  totalDataRows: number;
  lane: "fast" | "bulk";
  matchedCompanies: number;
  unmatchedCompanies: number;
  unmatchedSamples: string[];
  staleHighCount: number; // CMP > 52W High
  staleHighSamples: string[];
  negMcapCount: number;
  audits: DerivedColumnAudit[];
  proposedAliasesCount: number;
  proposedMetricsCount: number;
}

export function normalizeHeader(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[₹$*,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function cleanHeaderDisplay(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function toCleanNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/[₹$,%\s]/g, "").trim();
  if (!s || s === "-" || s === "—" || /^#?n\/?a$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function bytesContainAscii(bytes: Uint8Array, needle: string): boolean {
  const nLen = needle.length;
  if (nLen === 0 || bytes.length < nLen) return false;
  const codes = new Uint8Array(nLen);
  for (let i = 0; i < nLen; i++) codes[i] = needle.charCodeAt(i);
  outer: for (let i = 0; i <= bytes.length - nLen; i++) {
    if (bytes[i] !== codes[0]) continue;
    for (let j = 1; j < nLen; j++) {
      if (bytes[i + j] !== codes[j]) continue outer;
    }
    return true;
  }
  return false;
}

function bytesContainUtf16LE(bytes: Uint8Array, needle: string): boolean {
  const nLen = needle.length;
  const byteLen = nLen * 2;
  if (byteLen === 0 || bytes.length < byteLen) return false;
  outer: for (let i = 0; i <= bytes.length - byteLen; i++) {
    if (bytes[i] !== needle.charCodeAt(0) || bytes[i + 1] !== 0) continue;
    for (let j = 1; j < nLen; j++) {
      if (bytes[i + j * 2] !== needle.charCodeAt(j) || bytes[i + j * 2 + 1] !== 0) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * Layer 1 + Layer 2 Security Gate:
 * Rejects .xlsm extensions AND inspects raw ZIP/OLE2 binary signatures for VBA macros.
 */
export function assertNoMacros(filename: string, bytes: Uint8Array): {
  ext: string;
  hasPivotXml: boolean;
  hasTableXml: boolean;
} {
  const lower = filename.toLowerCase().trim();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot) : "";

  if (BLOCKED_MACRO_EXTENSIONS.has(ext)) {
    throw new Error(
      `Macro-enabled file (${ext}) is not allowed. Save as .xlsx, .xlsb, or .csv without macros and upload again.`
    );
  }
  if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported file format (${ext}). Supported formats: .xls, .xlsx, .xlsb, .csv, .txt.`
    );
  }

  // Check ZIP signature (PK\x03\x04) for .xlsx / .xlsb / renamed .xlsm
  const isZip =
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;

  // Check legacy OLE2 signature (D0 CF 11 E0 A1 B1 1A E1) for .xls
  const isOle2 =
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1;

  if (isZip) {
    if (
      bytesContainAscii(bytes, "vbaProject.bin") ||
      bytesContainAscii(bytes, "vbaProjectSignature.bin") ||
      bytesContainAscii(bytes, "sheet.macroEnabled")
    ) {
      throw new Error(
        "Blocked: Embedded VBA macro project detected inside workbook. Strip macros and save as standard .xlsx or .csv."
      );
    }
    return {
      ext: ext || ".xlsx",
      hasPivotXml: bytesContainAscii(bytes, "xl/pivotTables/"),
      hasTableXml: bytesContainAscii(bytes, "xl/tables/"),
    };
  }

  if (isOle2) {
    if (
      bytesContainUtf16LE(bytes, "_VBA_PROJECT_CUR") ||
      bytesContainAscii(bytes, "_VBA_PROJECT_CUR")
    ) {
      throw new Error(
        "Blocked: Embedded VBA macro stream detected inside legacy .xls file. Save as macro-free .xlsx or .csv."
      );
    }
    return { ext: ext || ".xls", hasPivotXml: false, hasTableXml: false };
  }

  return { ext: ext || ".csv", hasPivotXml: false, hasTableXml: false };
}

function detectDelimiter(text: string): string {
  const sample = text.slice(0, 4000).split(/\r?\n/).slice(0, 6).join("\n");
  const candidates = [
    { d: "\t", c: (sample.match(/\t/g) || []).length },
    { d: ",", c: (sample.match(/,/g) || []).length },
    { d: "|", c: (sample.match(/\|/g) || []).length },
    { d: ";", c: (sample.match(/;/g) || []).length },
  ];
  candidates.sort((a, b) => b.c - a.c);
  return candidates[0].c > 0 ? candidates[0].d : ",";
}

export function loadWorkbookFromBytes(
  filename: string,
  buffer: ArrayBuffer
): { wb: XLSX.WorkBook; meta: ParsedWorkbookMeta } {
  const bytes = new Uint8Array(buffer);
  const { ext, hasPivotXml, hasTableXml } = assertNoMacros(filename, bytes);

  let wb: XLSX.WorkBook;
  if (ext === ".csv" || ext === ".txt" || ext === ".tsv") {
    const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
    const fs = detectDelimiter(text);
    wb = XLSX.read(text, { type: "string", FS: fs, raw: false });
  } else {
    wb = XLSX.read(bytes, { type: "array", cellDates: true, bookVBA: true });
    if (wb.vbaraw) {
      throw new Error(
        "Blocked: Macro project detected during workbook inspection. Save as macro-free .xlsx or .csv."
      );
    }
  }

  const headerKeywords = [
    "company", "name", "symbol", "bse", "nse", "isin", "sector", "industry",
    "cmp", "close", "price", "mkt cap", "market", "high", "low", "eps", "sales", "pivot",
  ];

  const sheets: SheetSummary[] = wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const ref = ws["!ref"];
    const range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    const merges = ws["!merges"] || [];

    // Score top 8 rows to guess header row & multi-row span
    let bestRow = 0;
    let bestScore = -1;
    let pivotHints = 0;

    const maxScanR = Math.min(range.e.r, 8);
    const maxScanC = Math.min(range.e.c, 60);
    for (let r = range.s.r; r <= maxScanR; r++) {
      let score = 0;
      let nonEmpty = 0;
      for (let c = range.s.c; c <= maxScanC; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (!cell || cell.v === undefined || cell.v === null || cell.v === "") continue;
        nonEmpty++;
        const s = normalizeHeader(cell.v);
        if (headerKeywords.some((k) => s.includes(k))) score += 3;
        if (s.includes("row labels") || s.includes("sum of ") || s.includes("average of ") || s.includes("grand total")) {
          pivotHints++;
        }
      }
      const totalScore = score + Math.min(nonEmpty, 12) * 0.4;
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestRow = r;
      }
    }

    // Check if there is a horizontal merge directly above bestRow (signals 2-row grouped header)
    const hasParentGroupMerge = merges.some(
      (m) => m.s.r === bestRow - 1 && m.e.c > m.s.c
    );
    const suggestedHeaderRow = hasParentGroupMerge ? Math.max(0, bestRow - 1) : bestRow;
    const suggestedHeaderSpan = hasParentGroupMerge ? 2 : 1;

    return {
      name,
      rowCount: ref ? range.e.r - range.s.r + 1 : 0,
      colCount: ref ? range.e.c - range.s.c + 1 : 0,
      mergeCount: merges.length,
      suggestedHeaderRow,
      suggestedHeaderSpan,
      likelyPivot: pivotHints > 0 || (hasPivotXml && /pivot/i.test(name)),
      hasTables: hasTableXml || Boolean(ws["!autofilter"]),
    };
  });

  return {
    wb,
    meta: {
      filename,
      format: ext,
      sheets,
      workbookHasPivotXml: hasPivotXml,
      workbookHasTableXml: hasTableXml,
    },
  };
}

function isSubtotalRow(row: Array<string | number | null>, outlineLevel?: number): boolean {
  if (outlineLevel && outlineLevel > 0) return false; // leaf row inside outline
  for (let i = 0; i < Math.min(4, row.length); i++) {
    const v = String(row[i] ?? "").trim();
    if (!v) continue;
    if (/^(grand\s*total|sub\s*-?\s*total|total|all\s+sectors|market\s+total)\b/i.test(v)) return true;
    if (/\btotal$/i.test(v) && v.length < 40) return true;
  }
  return false;
}

export function extractSheetGrid(
  wb: XLSX.WorkBook,
  sheetName: string,
  opts: {
    headerStartRow: number; // 0-indexed
    headerRowSpan: number;  // 1..3
    excludeSubtotals: boolean;
    fillDownCols: number[];
  }
): ExtractedGrid {
  const ws = wb.Sheets[sheetName];
  if (!ws || !ws["!ref"]) {
    return {
      sheetName,
      headers: [],
      rawHeaderNorms: [],
      rows: [],
      totalRawRows: 0,
      excludedSubtotalCount: 0,
      sampleRows: [],
    };
  }

  const range = XLSX.utils.decode_range(ws["!ref"]);
  const nRows = range.e.r + 1;
  const nCols = range.e.c + 1;

  // Build dense grid from worksheet
  const grid: Array<Array<string | number | null>> = Array.from({ length: nRows }, () =>
    new Array<string | number | null>(nCols).fill(null)
  );

  for (let r = range.s.r; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (!cell || cell.v === undefined || cell.v === null) continue;
      if (cell.v instanceof Date && !Number.isNaN(cell.v.getTime())) {
        grid[r][c] = cell.v.toISOString().slice(0, 10);
      } else if (typeof cell.v === "number") {
        grid[r][c] = Number.isFinite(cell.v) ? cell.v : null;
      } else {
        const s = String(cell.v).trim();
        grid[r][c] = s === "" ? null : s;
      }
    }
  }

  // Unpack all merged cells (propagates parent headers across grouped columns)
  for (const m of ws["!merges"] || []) {
    const topLeft = grid[m.s.r]?.[m.s.c] ?? null;
    if (topLeft === null) continue;
    for (let r = m.s.r; r <= Math.min(m.e.r, nRows - 1); r++) {
      for (let c = m.s.c; c <= Math.min(m.e.c, nCols - 1); c++) {
        if (grid[r][c] === null) grid[r][c] = topLeft;
      }
    }
  }

  // Flatten 1..3 header rows into clean column labels
  const hStart = Math.max(0, Math.min(opts.headerStartRow, nRows - 1));
  const hEnd = Math.min(nRows - 1, hStart + Math.max(1, opts.headerRowSpan) - 1);
  const seen = new Map<string, number>();
  const headers: string[] = [];
  const rawHeaderNorms: string[] = [];

  for (let c = 0; c < nCols; c++) {
    const parts: string[] = [];
    for (let r = hStart; r <= hEnd; r++) {
      const cleaned = cleanHeaderDisplay(grid[r]?.[c]);
      if (cleaned && parts[parts.length - 1] !== cleaned) {
        parts.push(cleaned);
      }
    }
    let label = parts.length > 0 ? parts.join(" | ") : `Column ${c + 1}`;
    const count = seen.get(label) || 0;
    seen.set(label, count + 1);
    if (count > 0) label = `${label} (${count + 1})`;
    headers.push(label);
    rawHeaderNorms.push(normalizeHeader(label));
  }

  // Extract data rows, apply optional PivotTable fill-down & subtotal filtering
  const rowMeta = ws["!rows"] || [];
  const fillSet = new Set(opts.fillDownCols);
  const lastSeen = new Map<number, string | number>();
  const dataRows: Array<Array<string | number | null>> = [];
  let totalRawRows = 0;
  let excludedSubtotalCount = 0;

  for (let r = hEnd + 1; r < nRows; r++) {
    const row = grid[r];
    if (!row || !row.some((cell) => cell !== null && String(cell).trim() !== "")) continue;
    totalRawRows++;

    if (opts.excludeSubtotals && isSubtotalRow(row, rowMeta[r]?.level)) {
      excludedSubtotalCount++;
      continue;
    }

    const outRow = row.slice();
    for (const c of fillSet) {
      if (outRow[c] !== null && String(outRow[c]).trim() !== "") {
        lastSeen.set(c, outRow[c]!);
      } else if (lastSeen.has(c)) {
        outRow[c] = lastSeen.get(c)!;
      }
    }
    dataRows.push(outRow);
  }

  return {
    sheetName,
    headers,
    rawHeaderNorms,
    rows: dataRows,
    totalRawRows,
    excludedSubtotalCount,
    sampleRows: dataRows.slice(0, 8),
  };
}

/**
 * Exact-Match Alias Mapper (Never guesses unknown columns).
 */
export function buildExactMappings(
  headers: string[],
  rawHeaderNorms: string[],
  metrics: MetricDef[],
  aliases: AliasDef[]
): ColumnMapping[] {
  const metricById = new Map(metrics.map((m) => [m.id, m]));
  const aliasMap = new Map(aliases.map((a) => [a.rawHeaderNorm, a]));

  const identityExact: Record<string, ColumnRole> = {
    "company name": "identity_name",
    "company": "identity_name",
    "bse code": "identity_bse",
    "nse symbol": "identity_nse",
    "isin": "identity_isin",
    "sector": "identity_sector",
    "industry": "identity_industry",
    "date": "identity_date",
    "trade date": "identity_date",
    "as of date": "identity_date",
  };

  const skipExact = new Set(["no", "sr. no.", "sr no", "s.no", "s no", "sl no"]);

  return headers.map((rawHeader, colIndex) => {
    const norm = rawHeaderNorms[colIndex];
    const base: ColumnMapping = {
      colIndex,
      rawHeader,
      normHeader: norm,
      role: "unmapped",
      autoMatched: false,
      metricCode: null,
      unit: "INR",
      periodType: "snapshot",
      periodEndDate: "",
      proposedLabel: rawHeader,
      proposedCategory: "financial",
      proposedDirection: "higher",
      fillDown: false,
    };

    if (skipExact.has(norm)) {
      return { ...base, role: "skip", autoMatched: true };
    }
    if (identityExact[norm]) {
      return { ...base, role: identityExact[norm], autoMatched: true };
    }

    const alias = aliasMap.get(norm);
    if (alias) {
      const m = metricById.get(alias.metricId);
      if (m) {
        return {
          ...base,
          role: "metric",
          autoMatched: true,
          metricCode: m.code,
          unit: alias.detectedUnit || m.baseUnit,
          periodType: m.category === "financial" ? "Q" : "snapshot",
        };
      }
    }

    // Unknown header -> explicitly left as 'unmapped' to prompt the user
    return base;
  });
}

function unitMultiplier(fromUnit: string, targetBaseUnit: string): number {
  if (fromUnit === targetBaseUnit) return 1;
  if (fromUnit === "INR_LAKH" && targetBaseUnit === "INR_CR") return 0.01;
  if (fromUnit === "INR" && targetBaseUnit === "INR_CR") return 1e-7;
  return 1;
}

/**
 * Runs company matching, hygiene checks, and 5-row sample verification
 * for pre-calculated derived columns.
 */
export function runDryRunAudit(
  grid: ExtractedGrid,
  mappings: ColumnMapping[],
  metrics: MetricDef[],
  companyRefs: CompanyRef[],
  existingChoices?: Record<string, "use_system" | "keep_uploaded">
): DryRunReport {
  const byBse = new Map<number, CompanyRef>();
  const byNse = new Map<string, CompanyRef>();
  const byIsin = new Map<string, CompanyRef>();
  const byName = new Map<string, CompanyRef>();

  for (const c of companyRefs) {
    if (c.bseCode) byBse.set(c.bseCode, c);
    if (c.nseSymbol) byNse.set(c.nseSymbol.toUpperCase(), c);
    if (c.isin) byIsin.set(c.isin.toUpperCase(), c);
    byName.set(normalizeHeader(c.name), c);
  }

  const colByRole = (r: ColumnRole) => mappings.find((m) => m.role === r)?.colIndex ?? -1;
  const colByMetric = (code: string) =>
    mappings.find((m) => m.role === "metric" && m.metricCode === code);

  const iName = colByRole("identity_name");
  const iBse = colByRole("identity_bse");
  const iNse = colByRole("identity_nse");
  const iIsin = colByRole("identity_isin");

  const mCmp = colByMetric("cmp");
  const mHigh52 = colByMetric("high_52w_price");
  const mLow52 = colByMetric("low_52w_price");
  const mMcap = colByMetric("market_cap_cr");
  const mEps = colByMetric("eps");
  const mDist52 = colByMetric("dist_52w_high");
  const mPivot = colByMetric("pivot");
  const mR1 = colByMetric("r1");
  const mS1 = colByMetric("s1");
  const mPe = colByMetric("pe");

  const metricByCode = new Map(metrics.map((m) => [m.code, m]));

  let matchedCompanies = 0;
  let unmatchedCompanies = 0;
  const unmatchedSamples: string[] = [];
  let staleHighCount = 0;
  const staleHighSamples: string[] = [];
  let negMcapCount = 0;

  // Derived audit accumulators
  interface AuditAcc {
    colIndex: number;
    code: string;
    label: string;
    formulaDesc: string;
    compared: number;
    mismatches: number;
    maxDeltaPct: number;
    samples: AuditSampleRow[];
  }
  const accs: Record<string, AuditAcc> = {};
  const initAcc = (m: ColumnMapping | undefined, code: string, formulaDesc: string) => {
    if (!m) return;
    accs[code] = {
      colIndex: m.colIndex,
      code,
      label: metricByCode.get(code)?.label || code,
      formulaDesc,
      compared: 0,
      mismatches: 0,
      maxDeltaPct: 0,
      samples: [],
    };
  };

  if (mDist52 && mCmp && mHigh52) initAcc(mDist52, "dist_52w_high", "(52W High - CMP) / 52W High");
  if (mPivot && mCmp && mHigh52 && mLow52) initAcc(mPivot, "pivot", "(52W High + 52W Low + CMP) / 3");
  if (mR1 && mCmp && mHigh52 && mLow52) initAcc(mR1, "r1", "2 * Pivot - 52W Low");
  if (mS1 && mCmp && mHigh52 && mLow52) initAcc(mS1, "s1", "2 * Pivot - 52W High");
  if (mPe && mCmp && mEps) initAcc(mPe, "pe", "CMP / EPS");

  const recordAudit = (code: string, compName: string, uploaded: number | null, system: number | null) => {
    const acc = accs[code];
    if (!acc || uploaded === null || system === null || !Number.isFinite(system)) return;
    // Normalize percentage scale (e.g., 16.9 vs 0.169) when auditing dist_52w_high
    let upNorm = uploaded;
    if (code === "dist_52w_high" && Math.abs(upNorm) > 1.5 && Math.abs(system) <= 1.0) {
      upNorm = upNorm / 100;
    }
    acc.compared++;
    const denom = Math.max(Math.abs(system), 1e-6);
    const deltaPct = Math.abs(upNorm - system) / denom;
    if (deltaPct > acc.maxDeltaPct) acc.maxDeltaPct = deltaPct;
    if (deltaPct > 0.01) {
      acc.mismatches++;
      if (acc.samples.length < 5) {
        acc.samples.push({
          companyName: compName,
          uploadedVal: Number(upNorm.toFixed(4)),
          systemVal: Number(system.toFixed(4)),
          deltaPct: Number((deltaPct * 100).toFixed(2)),
        });
      }
    }
  };

  for (let i = 0; i < grid.rows.length; i++) {
    const row = grid.rows[i];
    const nameStr = iName >= 0 ? String(row[iName] ?? "").trim() : `Row ${i + 1}`;
    const bseVal = iBse >= 0 ? toCleanNumber(row[iBse]) : null;
    const nseVal = iNse >= 0 ? String(row[iNse] ?? "").trim().toUpperCase() : "";
    const isinVal = iIsin >= 0 ? String(row[iIsin] ?? "").trim().toUpperCase() : "";

    const matched =
      (isinVal ? byIsin.get(isinVal) : undefined) ||
      (bseVal !== null ? byBse.get(Math.trunc(bseVal)) : undefined) ||
      (nseVal ? byNse.get(nseVal) : undefined) ||
      (iName >= 0 ? byName.get(normalizeHeader(nameStr)) : undefined);

    if (matched) {
      matchedCompanies++;
    } else {
      unmatchedCompanies++;
      if (unmatchedSamples.length < 8) unmatchedSamples.push(nameStr || nseVal || String(bseVal ?? ""));
    }

    const cmp = mCmp ? toCleanNumber(row[mCmp.colIndex]) : null;
    const h52 = mHigh52 ? toCleanNumber(row[mHigh52.colIndex]) : null;
    const l52 = mLow52 ? toCleanNumber(row[mLow52.colIndex]) : null;
    const mcap = mMcap ? toCleanNumber(row[mMcap.colIndex]) : null;
    const eps = mEps ? toCleanNumber(row[mEps.colIndex]) : null;

    if (cmp !== null && h52 !== null && h52 > 0 && cmp > h52) {
      staleHighCount++;
      if (staleHighSamples.length < 6) staleHighSamples.push(`${nameStr} (CMP ${cmp} > 52WH ${h52})`);
    }
    if (mcap !== null) {
      const mcapCr = mcap * unitMultiplier(mMcap!.unit, "INR_CR");
      if (mcapCr <= 0) negMcapCount++;
    }

    // Derived audits
    if (accs.dist_52w_high && cmp !== null && h52 !== null && h52 > 0 && cmp <= h52) {
      recordAudit("dist_52w_high", nameStr, toCleanNumber(row[mDist52!.colIndex]), (h52 - cmp) / h52);
    }
    if (cmp !== null && h52 !== null && l52 !== null) {
      const piv = (h52 + l52 + cmp) / 3;
      if (accs.pivot) recordAudit("pivot", nameStr, toCleanNumber(row[mPivot!.colIndex]), piv);
      if (accs.r1) recordAudit("r1", nameStr, toCleanNumber(row[mR1!.colIndex]), 2 * piv - l52);
      if (accs.s1) recordAudit("s1", nameStr, toCleanNumber(row[mS1!.colIndex]), 2 * piv - h52);
    }
    if (accs.pe && cmp !== null && eps !== null && eps > 0) {
      recordAudit("pe", nameStr, toCleanNumber(row[mPe!.colIndex]), cmp / eps);
    }
  }

  const audits: DerivedColumnAudit[] = Object.values(accs).map((a) => ({
    colIndex: a.colIndex,
    metricCode: a.code,
    metricLabel: a.label,
    formulaDesc: a.formulaDesc,
    comparedCount: a.compared,
    mismatchCount: a.mismatches,
    maxDeltaPct: Number((a.maxDeltaPct * 100).toFixed(2)),
    samples: a.samples,
    choice: existingChoices?.[a.code] ?? "use_system",
  }));

  const proposedAliasesCount = mappings.filter(
    (m) => m.role === "metric" && !m.autoMatched
  ).length;
  const proposedMetricsCount = mappings.filter((m) => m.role === "propose_metric").length;

  return {
    totalDataRows: grid.rows.length,
    lane: grid.rows.length > FAST_LANE_ROW_LIMIT ? "bulk" : "fast",
    matchedCompanies,
    unmatchedCompanies,
    unmatchedSamples,
    staleHighCount,
    staleHighSamples,
    negMcapCount,
    audits,
    proposedAliasesCount,
    proposedMetricsCount,
  };
}