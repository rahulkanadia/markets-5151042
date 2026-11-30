import type * as XLSX from "xlsx";
import {
  loadWorkbookFromBytes,
  extractSheetGrid,
  runDryRunAudit,
  type ColumnMapping,
  type CompanyRef,
  type MetricDef,
} from "../lib/sheet-parser";

type WorkerRequest =
  | { id: number; type: "LOAD"; filename: string; buffer: ArrayBuffer }
  | {
      id: number;
      type: "EXTRACT";
      sheetName: string;
      headerStartRow: number;
      headerRowSpan: number;
      excludeSubtotals: boolean;
      fillDownCols: number[];
    }
  | {
      id: number;
      type: "AUDIT";
      mappings: ColumnMapping[];
      metrics: MetricDef[];
      companies: CompanyRef[];
      existingChoices: Record<string, "use_system" | "keep_uploaded">;
    };

let cachedWb: XLSX.WorkBook | null = null;
let cachedGrid: ReturnType<typeof extractSheetGrid> | null = null;

const ctx = globalThis as unknown as { onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null; postMessage: (msg: unknown) => void };

ctx.onmessage = (evt: MessageEvent<WorkerRequest>) => {
  const msg = evt.data;
  try {
    if (msg.type === "LOAD") {
      const { wb, meta } = loadWorkbookFromBytes(msg.filename, msg.buffer);
      cachedWb = wb;
      cachedGrid = null;
      ctx.postMessage({ id: msg.id, ok: true, payload: meta });
      return;
    }

    if (msg.type === "EXTRACT") {
      if (!cachedWb) throw new Error("No workbook loaded.");
      const grid = extractSheetGrid(cachedWb, msg.sheetName, {
        headerStartRow: msg.headerStartRow,
        headerRowSpan: msg.headerRowSpan,
        excludeSubtotals: msg.excludeSubtotals,
        fillDownCols: msg.fillDownCols,
      });
      cachedGrid = grid;
      // Send lightweight metadata + 8 sample rows back to UI (keeps full rows inside worker RAM)
      ctx.postMessage({
        id: msg.id,
        ok: true,
        payload: {
          sheetName: grid.sheetName,
          headers: grid.headers,
          rawHeaderNorms: grid.rawHeaderNorms,
          totalRawRows: grid.totalRawRows,
          dataRowCount: grid.rows.length,
          excludedSubtotalCount: grid.excludedSubtotalCount,
          sampleRows: grid.sampleRows,
        },
      });
      return;
    }

    if (msg.type === "AUDIT") {
      if (!cachedGrid) throw new Error("No extracted sheet available.");
      const report = runDryRunAudit(
        cachedGrid,
        msg.mappings,
        msg.metrics,
        msg.companies,
        msg.existingChoices
      );
      ctx.postMessage({ id: msg.id, ok: true, payload: report });
    }
  } catch (err) {
    ctx.postMessage({ id: msg.id, ok: false, error: (err as Error).message });
  }
};