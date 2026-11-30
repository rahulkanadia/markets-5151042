"use client";

import { useEffect, useRef, useState } from "react";
import {
  buildExactMappings,
  type AliasDef,
  type ColumnMapping,
  type ColumnRole,
  type CompanyRef,
  type DryRunReport,
  type MetricDef,
  type ParsedWorkbookMeta,
} from "@/lib/sheet-parser";

interface ExtractPreview {
  sheetName: string;
  headers: string[];
  rawHeaderNorms: string[];
  totalRawRows: number;
  dataRowCount: number;
  excludedSubtotalCount: number;
  sampleRows: Array<Array<string | number | null>>;
}

export default function UploadPage() {
  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef(0);
  const pendingRef = useRef(
    new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  );

  // Live metadata from Neon
  const [metrics, setMetrics] = useState<MetricDef[]>([]);
  const [aliases, setAliases] = useState<AliasDef[]>([]);
  const [companies, setCompanies] = useState<CompanyRef[]>([]);
  const [metaReady, setMetaReady] = useState(false);

  // Wizard state (1..4)
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pasteText, setPasteText] = useState("");

  // Step 2: Sheet & Header cleaning
  const [wbMeta, setWbMeta] = useState<ParsedWorkbookMeta | null>(null);
  const [sheetName, setSheetName] = useState("");
  const [headerStartRow, setHeaderStartRow] = useState(0);
  const [headerRowSpan, setHeaderRowSpan] = useState(1);
  const [excludeSubtotals, setExcludeSubtotals] = useState(true);
  const [fillDownCols, setFillDownCols] = useState<number[]>([]);
  const [preview, setPreview] = useState<ExtractPreview | null>(null);

  // Step 3: Batch metadata & Column mappings
  const [asOfDate, setAsOfDate] = useState(new Date().toISOString().slice(0, 10));
  const [scope, setScope] = useState<"consolidated" | "standalone" | "na">("na");
  const [submitterLabel, setSubmitterLabel] = useState("");
  const [mappings, setMappings] = useState<ColumnMapping[]>([]);

  // Step 4: Auditor & Dry-Run report
  const [auditChoices, setAuditChoices] = useState<Record<string, "use_system" | "keep_uploaded">>({});
  const [report, setReport] = useState<DryRunReport | null>(null);

  useEffect(() => {
    fetch("/api/markets/metadata")
      .then((r) => r.json())
      .then((d) => {
        if (!d.ok) throw new Error(d.error || "Failed to load metadata");
        setMetrics(d.metrics);
        setAliases(d.aliases);
        setCompanies(d.companies);
        setMetaReady(true);
      })
      .catch((e) => setError(`Metadata load error: ${(e as Error).message}`));

    const w = new Worker(new URL("../../workers/sheet-parser.worker.ts", import.meta.url));
    w.onmessage = (evt: MessageEvent<{ id: number; ok: boolean; payload?: unknown; error?: string }>) => {
      const { id, ok, payload, error: errMsg } = evt.data;
      const p = pendingRef.current.get(id);
      if (!p) return;
      pendingRef.current.delete(id);
      if (ok) p.resolve(payload);
      else p.reject(new Error(errMsg || "Worker error"));
    };
    workerRef.current = w;
    return () => {
      w.terminate();
      workerRef.current = null;
    };
  }, []);

  function callWorker<T>(msg: Record<string, unknown>, transfer?: Transferable[]): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!workerRef.current) return reject(new Error("Parser worker not initialized."));
      const id = ++reqIdRef.current;
      pendingRef.current.set(id, { resolve: resolve as (v: unknown) => void, reject });
      workerRef.current.postMessage({ ...msg, id }, transfer || []);
    });
  }

  async function extractAndPreview(
    sName: string,
    hStart: number,
    hSpan: number,
    exSub: boolean,
    fillCols: number[]
  ) {
    setBusy(true);
    setError("");
    try {
      const ex = await callWorker<ExtractPreview>({
        type: "EXTRACT",
        sheetName: sName,
        headerStartRow: hStart,
        headerRowSpan: hSpan,
        excludeSubtotals: exSub,
        fillDownCols: fillCols,
      });
      setPreview(ex);
      const initialMaps = buildExactMappings(ex.headers, ex.rawHeaderNorms, metrics, aliases);
      setMappings(initialMaps);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleBuffer(filename: string, buffer: ArrayBuffer) {
    setBusy(true);
    setError("");
    setReport(null);
    try {
      const meta = await callWorker<ParsedWorkbookMeta>(
        { type: "LOAD", filename, buffer },
        [buffer]
      );
      setWbMeta(meta);
      const first = meta.sheets[0];
      if (!first) throw new Error("Workbook contains no sheets.");
      setSheetName(first.name);
      setHeaderStartRow(first.suggestedHeaderRow);
      setHeaderRowSpan(first.suggestedHeaderSpan);
      setFillDownCols([]);
      await extractAndPreview(
        first.name,
        first.suggestedHeaderRow,
        first.suggestedHeaderSpan,
        excludeSubtotals,
        []
      );
      setStep(2);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    const buf = await file.arrayBuffer();
    await handleBuffer(file.name, buf);
  }

  async function handlePasteParse() {
    if (!pasteText.trim()) {
      setError("Paste tabular rows from Excel first.");
      return;
    }
    const enc = new TextEncoder().encode(pasteText);
    await handleBuffer("pasted-data.tsv", enc.buffer);
  }

  function updateMapping(colIndex: number, patch: Partial<ColumnMapping>) {
    setMappings((prev) =>
      prev.map((m) => (m.colIndex === colIndex ? { ...m, ...patch } : m))
    );
  }

  const unmappedCount = mappings.filter((m) => m.role === "unmapped").length;
  const hasCompanyIdentifier = mappings.some((m) =>
    ["identity_name", "identity_bse", "identity_nse", "identity_isin"].includes(m.role)
  );

  async function runAuditStep() {
    setBusy(true);
    setError("");
    try {
      const rep = await callWorker<DryRunReport>({
        type: "AUDIT",
        mappings,
        metrics,
        companies,
        existingChoices: auditChoices,
      });
      setReport(rep);
      setStep(4);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#0f2942]">Universal Spreadsheet Upload</h1>
          <p className="text-xs text-slate-600">
            Accepts <code className="font-mono">.xls .xlsx .xlsb .csv .txt</code> or Excel paste ·{" "}
            <span className="text-red-700 font-semibold">.xlsm / VBA macros strictly blocked</span> · Parsed locally in browser
          </p>
        </div>
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          {([1, 2, 3, 4] as const).map((n) => (
            <button
              key={n}
              type="button"
              disabled={n > step && !(n === 2 && wbMeta) && !(n === 3 && preview)}
              onClick={() => n <= step && setStep(n)}
              className={"px-2.5 py-1 rounded-md border " + (
                step === n
                  ? "bg-[#0f2942] text-white border-[#0f2942]"
                  : n < step
                  ? "bg-emerald-50 text-emerald-800 border-emerald-300 cursor-pointer"
                  : "bg-white text-slate-400 border-slate-200 cursor-not-allowed"
              )}
            >
              {n}. {["Source", "Clean", "Map", "Audit"][n - 1]}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-300 text-red-800 rounded-lg px-4 py-3 text-sm font-medium">
          {error}
        </div>
      )}

      {/* STEP 1: FILE UPLOAD / EXCEL PASTE */}
      {step === 1 && (
        <div className="bg-white rounded-lg border border-slate-200 p-5 space-y-5 shadow-xs">
          <label
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleFileSelect(e.dataTransfer.files?.[0]);
            }}
            className="block border-2 border-dashed border-slate-300 hover:border-sky-500 hover:bg-sky-50/40 rounded-lg p-8 text-center cursor-pointer transition"
          >
            <input
              type="file"
              accept=".xls,.xlsx,.xlsb,.csv,.txt,.tsv,.xlsm"
              className="hidden"
              disabled={!metaReady || busy}
              onChange={(e) => {
                handleFileSelect(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <div className="text-sm font-bold text-[#0f2942]">
              {busy
                ? "Inspecting workbook for macros & structure…"
                : !metaReady
                ? "Loading Canonical Metric Dictionary from Neon…"
                : "Drop .xls, .xlsx, .xlsb, .csv, or .txt here — or tap to browse"}
            </div>
            <div className="text-xs text-slate-500 mt-1">
              Supports multi-row headers, merged cells, Excel Tables &amp; PivotTables · Up to 5+ years daily data
            </div>
          </label>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase text-slate-600">
                Or Paste Directly from MS Excel (Ctrl+C → Ctrl+V)
              </span>
              <button
                type="button"
                disabled={!metaReady || busy}
                onClick={handlePasteParse}
                className="px-3 py-1 bg-[#0f2942] text-white text-xs font-semibold rounded-md hover:bg-[#1e3a5f] disabled:opacity-50"
              >
                Parse Pasted Rows
              </button>
            </div>
            <textarea
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={5}
              placeholder="Paste cells including header rows here…"
              className="w-full font-mono text-xs p-2.5 border border-slate-300 rounded-md"
            />
          </div>
        </div>
      )}

      {/* STEP 2: SHEET PICKER, MERGED HEADER FLATTENING & PIVOT CLEANER */}
      {step === 2 && wbMeta && preview && (
        <div className="bg-white rounded-lg border border-slate-200 p-5 space-y-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div className="text-sm font-bold text-[#0f2942]">
              {wbMeta.filename} ·{" "}
              <span className="font-mono text-sky-700">
                {preview.dataRowCount.toLocaleString("en-IN")} data rows
              </span>{" "}
              · {preview.headers.length} columns
            </div>
            <div className="flex gap-2">
              {wbMeta.workbookHasPivotXml && (
                <span className="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold">
                  PivotTable XML Detected
                </span>
              )}
              {wbMeta.workbookHasTableXml && (
                <span className="text-xs px-2 py-0.5 rounded bg-sky-100 text-sky-900 font-semibold">
                  Excel Table Detected
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-50 p-3 rounded-md border border-slate-200 text-xs">
            <label className="space-y-1">
              <span className="font-semibold text-slate-600 block">Worksheet</span>
              <select
                value={sheetName}
                onChange={(e) => {
                  const s = wbMeta.sheets.find((x) => x.name === e.target.value)!;
                  setSheetName(s.name);
                  setHeaderStartRow(s.suggestedHeaderRow);
                  setHeaderRowSpan(s.suggestedHeaderSpan);
                  setFillDownCols([]);
                  extractAndPreview(s.name, s.suggestedHeaderRow, s.suggestedHeaderSpan, excludeSubtotals, []);
                }}
                className="w-full p-1.5 bg-white border border-slate-300 rounded"
              >
                {wbMeta.sheets.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name} ({s.rowCount}r × {s.colCount}c){s.likelyPivot ? " [Pivot]" : ""}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-semibold text-slate-600 block">Header Starts at Row</span>
              <select
                value={headerStartRow}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setHeaderStartRow(v);
                  extractAndPreview(sheetName, v, headerRowSpan, excludeSubtotals, fillDownCols);
                }}
                className="w-full p-1.5 bg-white border border-slate-300 rounded"
              >
                {[0, 1, 2, 3, 4, 5].map((r) => (
                  <option key={r} value={r}>Row {r + 1}</option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-semibold text-slate-600 block">Header Row Span (Merged)</span>
              <select
                value={headerRowSpan}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setHeaderRowSpan(v);
                  extractAndPreview(sheetName, headerStartRow, v, excludeSubtotals, fillDownCols);
                }}
                className="w-full p-1.5 bg-white border border-slate-300 rounded"
              >
                <option value={1}>1 Row</option>
                <option value={2}>2 Rows (Flatten Parent | Child)</option>
                <option value={3}>3 Rows</option>
              </select>
            </label>

            <label className="flex items-center gap-2 pt-4 cursor-pointer">
              <input
                type="checkbox"
                checked={excludeSubtotals}
                onChange={(e) => {
                  const v = e.target.checked;
                  setExcludeSubtotals(v);
                  extractAndPreview(sheetName, headerStartRow, headerRowSpan, v, fillDownCols);
                }}
              />
              <span className="font-semibold text-slate-700">
                Drop Total/Subtotal rows ({preview.excludedSubtotalCount} removed)
              </span>
            </label>
          </div>

          <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
            <span className="font-semibold">Pivot Fill-Down Blank Cells (optional):</span>
            {preview.headers.slice(0, 6).map((h, idx) => {
              const active = fillDownCols.includes(idx);
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    const next = active
                      ? fillDownCols.filter((c) => c !== idx)
                      : [...fillDownCols, idx];
                    setFillDownCols(next);
                    extractAndPreview(sheetName, headerStartRow, headerRowSpan, excludeSubtotals, next);
                  }}
                  className={"px-2 py-0.5 rounded border text-xs " + (
                    active ? "bg-sky-600 text-white border-sky-600" : "bg-white text-slate-700 border-slate-300"
                  )}
                >
                  {h}
                </button>
              );
            })}
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-md">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-[#0f2942] text-white">
                <tr>
                  {preview.headers.slice(0, 14).map((h, i) => (
                    <th key={i} className="px-2.5 py-2 text-left whitespace-nowrap border-r border-white/10">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.sampleRows.map((r, ri) => (
                  <tr key={ri} className="border-t border-slate-200 odd:bg-slate-50">
                    {preview.headers.slice(0, 14).map((_, ci) => (
                      <td key={ci} className="px-2.5 py-1.5 whitespace-nowrap font-mono text-slate-800">
                        {String(r[ci] ?? "")}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex justify-between pt-2">
            <button type="button" onClick={() => setStep(1)} className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-md">
              ← Change File
            </button>
            <button type="button" onClick={() => setStep(3)} className="px-4 py-1.5 text-xs font-semibold bg-[#0f2942] text-white rounded-md hover:bg-[#1e3a5f]">
              Continue to Alias Mapping →
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: EXACT-MATCH ALIAS MAPPER (ASK, NEVER GUESS) */}
      {step === 3 && (
        <div className="bg-white rounded-lg border border-slate-200 p-5 space-y-4 shadow-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 p-3 rounded-md border border-slate-200 text-xs">
            <label className="space-y-1">
              <span className="font-semibold text-slate-700 block">Snapshot / As-Of Date *</span>
              <input
                type="date"
                value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value)}
                className="w-full p-1.5 bg-white border border-slate-300 rounded"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700 block">Financial Scope</span>
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as "consolidated" | "standalone" | "na")}
                className="w-full p-1.5 bg-white border border-slate-300 rounded"
              >
                <option value="na">N/A (Technical / Price Sheet)</option>
                <option value="consolidated">Consolidated Financials</option>
                <option value="standalone">Standalone Financials</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700 block">Uploaded By (Optional Handle)</span>
              <input
                type="text"
                value={submitterLabel}
                onChange={(e) => setSubmitterLabel(e.target.value)}
                placeholder="e.g. Rahul (helps moderator)"
                className="w-full p-1.5 bg-white border border-slate-300 rounded"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className={unmappedCount > 0 ? "text-amber-800 font-semibold" : "text-emerald-700 font-semibold"}>
              {unmappedCount > 0
                ? `${unmappedCount} unknown header(s) require your confirmation (system never guesses)`
                : "All columns resolved!"}
            </span>
            {unmappedCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  setMappings((prev) =>
                    prev.map((m) => (m.role === "unmapped" ? { ...m, role: "skip" } : m))
                  )
                }
                className="px-2.5 py-1 border border-slate-300 rounded text-xs hover:bg-slate-50"
              >
                Skip All Remaining Unknowns
              </button>
            )}
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-md">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-[#0f2942] text-white">
                <tr>
                  <th className="p-2 text-left">Raw Header</th>
                  <th className="p-2 text-left">Status</th>
                  <th className="p-2 text-left">Mapping Action</th>
                  <th className="p-2 text-left">Canonical Metric / Proposal</th>
                  <th className="p-2 text-left">Unit &amp; Period</th>
                </tr>
              </thead>
              <tbody>
                {mappings.map((m) => (
                  <tr
                    key={m.colIndex}
                    className={"border-t border-slate-200 " + (
                      m.role === "unmapped" ? "bg-amber-50/70" : m.role === "skip" ? "bg-slate-50 opacity-65" : ""
                    )}
                  >
                    <td className="p-2 font-semibold text-slate-900">{m.rawHeader}</td>
                    <td className="p-2 whitespace-nowrap">
                      {m.autoMatched ? (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">Exact Alias</span>
                      ) : m.role === "unmapped" ? (
                        <span className="px-1.5 py-0.5 rounded bg-amber-200 text-amber-900 font-semibold">Ask User</span>
                      ) : (
                        <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 font-semibold">Mapped</span>
                      )}
                    </td>
                    <td className="p-2">
                      <select
                        value={m.role}
                        onChange={(e) => {
                          const role = e.target.value as ColumnRole;
                          updateMapping(m.colIndex, {
                            role,
                            autoMatched: false,
                            metricCode: role === "metric" ? m.metricCode || metrics[0]?.code || null : null,
                          });
                        }}
                        className="p-1 bg-white border border-slate-300 rounded"
                      >
                        <option value="unmapped">— Choose Action —</option>
                        <option value="metric">Map to Existing Metric</option>
                        <option value="propose_metric">Propose New Metric</option>
                        <option value="identity_name">ID: Company Name</option>
                        <option value="identity_bse">ID: BSE Code</option>
                        <option value="identity_nse">ID: NSE Symbol</option>
                        <option value="identity_isin">ID: ISIN</option>
                        <option value="identity_sector">ID: Sector</option>
                        <option value="identity_industry">ID: Industry</option>
                        <option value="identity_date">ID: Trade / Snapshot Date</option>
                        <option value="skip">Skip / Ignore</option>
                      </select>
                    </td>
                    <td className="p-2">
                      {m.role === "metric" && (
                        <select
                          value={m.metricCode || ""}
                          onChange={(e) => {
                            const code = e.target.value;
                            const found = metrics.find((x) => x.code === code);
                            updateMapping(m.colIndex, {
                              metricCode: code,
                              unit: found?.baseUnit || m.unit,
                              periodType: found?.category === "financial" ? "Q" : "snapshot",
                            });
                          }}
                          className="p-1 bg-white border border-slate-300 rounded w-full max-w-[220px]"
                        >
                          {metrics.map((def) => (
                            <option key={def.code} value={def.code}>
                              {def.label} ({def.baseUnit})
                            </option>
                          ))}
                        </select>
                      )}
                      {m.role === "propose_metric" && (
                        <div className="flex flex-wrap gap-1.5">
                          <input
                            type="text"
                            value={m.proposedLabel}
                            onChange={(e) => updateMapping(m.colIndex, { proposedLabel: e.target.value })}
                            placeholder="Metric name"
                            className="p-1 border border-slate-300 rounded w-36 bg-white"
                          />
                          <select
                            value={m.proposedCategory}
                            onChange={(e) =>
                              updateMapping(m.colIndex, {
                                proposedCategory: e.target.value as "technical" | "financial",
                              })
                            }
                            className="p-1 border border-slate-300 rounded bg-white"
                          >
                            <option value="financial">Financial</option>
                            <option value="technical">Technical</option>
                          </select>
                        </div>
                      )}
                    </td>
                    <td className="p-2">
                      {(m.role === "metric" || m.role === "propose_metric") && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            value={m.unit}
                            onChange={(e) => updateMapping(m.colIndex, { unit: e.target.value })}
                            className="p-1 bg-white border border-slate-300 rounded"
                          >
                            <option value="INR">₹ (Per Share / Price)</option>
                            <option value="INR_CR">₹ Crores</option>
                            <option value="INR_LAKH">₹ Lakhs (auto ÷100)</option>
                            <option value="PCT">%</option>
                            <option value="RATIO">Ratio</option>
                            <option value="DATE">Date</option>
                          </select>
                          <select
                            value={m.periodType}
                            onChange={(e) =>
                              updateMapping(m.colIndex, {
                                periodType: e.target.value as "snapshot" | "Q" | "FY" | "TTM",
                              })
                            }
                            className="p-1 bg-white border border-slate-300 rounded"
                          >
                            <option value="snapshot">As-Of Snapshot</option>
                            <option value="Q">Quarter (Q)</option>
                            <option value="FY">Annual (FY)</option>
                            <option value="TTM">TTM</option>
                          </select>
                          {m.periodType !== "snapshot" && (
                            <input
                              type="date"
                              title="Calendar period end date (e.g. 2026-09-30)"
                              value={m.periodEndDate}
                              onChange={(e) => updateMapping(m.colIndex, { periodEndDate: e.target.value })}
                              className="p-1 bg-white border border-slate-300 rounded"
                            />
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex justify-between pt-2">
            <button type="button" onClick={() => setStep(2)} className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-md">
              ← Back to Cleaner
            </button>
            <button
              type="button"
              disabled={busy || unmappedCount > 0 || !hasCompanyIdentifier}
              onClick={runAuditStep}
              className="px-4 py-1.5 text-xs font-semibold bg-[#0f2942] text-white rounded-md hover:bg-[#1e3a5f] disabled:opacity-50"
            >
              {busy ? "Auditing…" : "Run Pre-Calculated Audit & Hygiene Check →"}
            </button>
          </div>
        </div>
      )}

      {/* STEP 4: PRE-CALCULATED METRIC AUDITOR & HYGIENE SUMMARY */}
      {step === 4 && report && (
        <div className="bg-white rounded-lg border border-slate-200 p-5 space-y-5 shadow-xs">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3 rounded-md bg-slate-50 border border-slate-200">
              <div className="text-[11px] font-bold uppercase text-slate-500">Ingestion Lane</div>
              <div className="text-base font-bold text-[#0f2942] mt-0.5">
                {report.lane === "fast" ? "Fast Lane (Neon)" : "Bulk Lane (Blob → HF)"}
              </div>
              <div className="text-xs text-slate-600">{report.totalDataRows.toLocaleString("en-IN")} rows</div>
            </div>
            <div className="p-3 rounded-md bg-slate-50 border border-slate-200">
              <div className="text-[11px] font-bold uppercase text-slate-500">Company Match</div>
              <div className="text-base font-bold text-emerald-700 font-mono mt-0.5">
                {report.matchedCompanies.toLocaleString("en-IN")} matched
              </div>
              <div className="text-xs text-slate-600">{report.unmatchedCompanies} unmatched</div>
            </div>
            <div className="p-3 rounded-md bg-slate-50 border border-slate-200">
              <div className="text-[11px] font-bold uppercase text-slate-500">Price Hygiene</div>
              <div className="text-base font-bold text-amber-700 font-mono mt-0.5">
                {report.staleHighCount} stale 52WH
              </div>
              <div className="text-xs text-slate-600">{report.negMcapCount} invalid M-Cap</div>
            </div>
            <div className="p-3 rounded-md bg-slate-50 border border-slate-200">
              <div className="text-[11px] font-bold uppercase text-slate-500">Registry Learning</div>
              <div className="text-base font-bold text-sky-700 font-mono mt-0.5">
                +{report.proposedAliasesCount} aliases
              </div>
              <div className="text-xs text-slate-600">+{report.proposedMetricsCount} new metrics</div>
            </div>
          </div>

          {report.staleHighSamples.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 rounded-md p-3 text-xs text-amber-900">
              <strong>Stale 52W High Warnings (CMP &gt; 52W High):</strong> {report.staleHighSamples.join(" · ")}
            </div>
          )}

          {report.unmatchedSamples.length > 0 && (
            <div className="bg-slate-50 border border-slate-300 rounded-md p-3 text-xs text-slate-700">
              <strong>Sample Unmatched Companies:</strong> {report.unmatchedSamples.join(", ")}
            </div>
          )}

          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#0f2942]">
              Pre-Calculated Column Double-Check ({report.audits.length} derived column(s) found)
            </h2>
            {report.audits.length === 0 ? (
              <p className="text-xs text-slate-600">
                No overlapping pre-calculated derived columns detected alongside raw inputs.
              </p>
            ) : (
              report.audits.map((a) => (
                <div key={a.metricCode} className="border border-slate-200 rounded-md p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs">
                      <strong className="text-[#0f2942]">{a.metricLabel}</strong>{" "}
                      <code className="font-mono text-slate-500">({a.formulaDesc})</code> —{" "}
                      <span className={a.mismatchCount > 0 ? "text-amber-700 font-semibold" : "text-emerald-700 font-semibold"}>
                        {a.mismatchCount} / {a.comparedCount} differ &gt;1% (max Δ {a.maxDeltaPct}%)
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-xs font-semibold">
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="radio"
                          name={`audit-${a.metricCode}`}
                          checked={(auditChoices[a.metricCode] ?? a.choice) === "use_system"}
                          onChange={() =>
                            setAuditChoices((prev) => ({ ...prev, [a.metricCode]: "use_system" }))
                          }
                        />
                        Use System Calc
                      </label>
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="radio"
                          name={`audit-${a.metricCode}`}
                          checked={(auditChoices[a.metricCode] ?? a.choice) === "keep_uploaded"}
                          onChange={() =>
                            setAuditChoices((prev) => ({ ...prev, [a.metricCode]: "keep_uploaded" }))
                          }
                        />
                        Keep Uploaded
                      </label>
                    </div>
                  </div>

                  {a.samples.length > 0 && (
                    <table className="w-full text-xs border border-slate-200">
                      <thead className="bg-slate-100 text-slate-700">
                        <tr>
                          <th className="p-1.5 text-left">Sample Company</th>
                          <th className="p-1.5 text-right">Uploaded Value</th>
                          <th className="p-1.5 text-right">System Calculated</th>
                          <th className="p-1.5 text-right">Delta %</th>
                        </tr>
                      </thead>
                      <tbody>
                        {a.samples.map((s, idx) => (
                          <tr key={idx} className="border-t border-slate-200 font-mono">
                            <td className="p-1.5 font-sans">{s.companyName}</td>
                            <td className="p-1.5 text-right">{s.uploadedVal}</td>
                            <td className="p-1.5 text-right">{s.systemVal}</td>
                            <td className="p-1.5 text-right text-amber-800">{s.deltaPct}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="bg-sky-50 border border-sky-200 rounded-md p-3 text-xs text-sky-950">
            <strong>Phase 2 Dry-Run Ready:</strong> Live Turnstile verification, Neon dedup/quarantine commit, and Vercel Blob bulk staging wire into this final button in <strong>Phase 3</strong>.
          </div>

          <div className="flex justify-between pt-2">
            <button type="button" onClick={() => setStep(3)} className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-md">
              ← Back to Mapping
            </button>
            <button
              type="button"
              onClick={() => {
                setStep(1);
                setWbMeta(null);
                setPreview(null);
                setReport(null);
              }}
              className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Test Another Spreadsheet
            </button>
          </div>
        </div>
      )}
    </div>
  );
}