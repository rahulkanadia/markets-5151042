import {
  pgTable,
  serial,
  integer,
  text,
  doublePrecision,
  date,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

// 1. Master Company Registry
export const companies = pgTable(
  "companies",
  {
    id: serial("id").primaryKey(),
    canonicalKey: text("canonical_key").notNull().unique(), // e.g. BSE:500325 or NSE:CDSL
    isin: text("isin").unique(),
    bseCode: integer("bse_code").unique(),
    nseSymbol: text("nse_symbol").unique(),
    name: text("name").notNull(),
    sector: text("sector").notNull(),
    industry: text("industry").notNull(),
    fyEndMonth: integer("fy_end_month").notNull().default(3), // 3 = Indian Apr-Mar FY
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_companies_sector").on(t.sector),
    index("idx_companies_industry").on(t.industry),
  ]
);

// 2. Canonical Metric Dictionary
export const metricDefinitions = pgTable("metric_definitions", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(), // e.g. cmp, high_52w, eps, sales, pivot_m
  label: text("label").notNull(),
  category: text("category").notNull(), // 'technical' | 'financial' | 'derived' | 'meta'
  baseUnit: text("base_unit").notNull(), // 'INR' | 'INR_CR' | 'PCT' | 'RATIO' | 'DATE' | 'TEXT'
  direction: text("direction").notNull().default("neutral"), // 'lower' | 'higher' | 'neutral'
  formulaExpr: text("formula_expr"), // optional system check formula
  status: text("status").notNull().default("approved"), // 'approved' | 'pending'
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 3. Learned Header Alias Registry (Exact normalized match; learns on the go)
export const headerAliases = pgTable(
  "header_aliases",
  {
    id: serial("id").primaryKey(),
    rawHeaderNorm: text("raw_header_norm").notNull().unique(), // lowercase, collapsed spaces, no \n
    metricId: integer("metric_id")
      .notNull()
      .references(() => metricDefinitions.id, { onDelete: "cascade" }),
    detectedUnit: text("detected_unit"), // e.g. INR_CR, INR_LAKH, PCT
    status: text("status").notNull().default("pending"), // 'approved' | 'pending'
    hitCount: integer("hit_count").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_aliases_status").on(t.status)]
);

// 4. Upload Batches (Audit trail for fast-lane & R2/Blob bulk-lane uploads)
export const uploadBatches = pgTable("upload_batches", {
  id: serial("id").primaryKey(),
  filename: text("filename").notNull(),
  lane: text("lane").notNull().default("fast"), // 'seed' | 'fast' | 'bulk'
  submitterLabel: text("submitter_label"),
  asOfDate: date("as_of_date"),
  scope: text("scope").notNull().default("na"), // 'consolidated' | 'standalone' | 'na'
  rowCount: integer("row_count").notNull().default(0),
  insertedCount: integer("inserted_count").notNull().default(0),
  quarantinedCount: integer("quarantined_count").notNull().default(0),
  stagingBlobUrl: text("staging_blob_url"), // Vercel Blob URL for >50k bulk uploads
  status: text("status").notNull().default("committed"), // 'committed' | 'partial_quarantine' | 'staged' | 'merged' | 'rejected'
  statsJson: jsonb("stats_json"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 5. Daily / As-Of Technical & Valuation Snapshots
export const marketSnapshots = pgTable(
  "market_snapshots",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    asOfDate: date("as_of_date").notNull(),
    marketCapCr: doublePrecision("market_cap_cr"),
    cmp: doublePrecision("cmp"),
    high52wDate: date("high_52w_date"),
    high52wPrice: doublePrecision("high_52w_price"),
    low52wDate: date("low_52w_date"),
    low52wPrice: doublePrecision("low_52w_price"),
    faceValue: doublePrecision("face_value"),
    r1: doublePrecision("r1"),
    pivot: doublePrecision("pivot"),
    s1: doublePrecision("s1"),
    s2: doublePrecision("s2"),
    r2: doublePrecision("r2"),
    extraMetrics: jsonb("extra_metrics"), // flexible bag for any user-added technical columns
    batchId: integer("batch_id").references(() => uploadBatches.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uq_snapshot_company_date").on(t.companyId, t.asOfDate),
    index("idx_snapshot_date").on(t.asOfDate),
  ]
);

// 6. Normalized Financial Time Series (Keyed by calendar period_end_date + scope)
export const financialFacts = pgTable(
  "financial_facts",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    periodEndDate: date("period_end_date").notNull(),
    periodType: text("period_type").notNull(), // 'Q' | 'FY' | 'TTM'
    scope: text("scope").notNull().default("consolidated"), // 'consolidated' | 'standalone'
    metricId: integer("metric_id")
      .notNull()
      .references(() => metricDefinitions.id, { onDelete: "cascade" }),
    value: doublePrecision("value").notNull(),
    provenance: text("provenance").notNull().default("uploaded"), // 'uploaded' | 'computed'
    batchId: integer("batch_id").references(() => uploadBatches.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uq_fin_fact").on(t.companyId, t.periodEndDate, t.periodType, t.scope, t.metricId),
    index("idx_fin_metric_period").on(t.metricId, t.periodEndDate),
  ]
);

// 7. Quarantine Queue (Parks duplicate collisions for Moderator review)
export const quarantineQueue = pgTable(
  "quarantine_queue",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batch_id")
      .notNull()
      .references(() => uploadBatches.id, { onDelete: "cascade" }),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    targetTable: text("target_table").notNull(), // 'market_snapshots' | 'financial_facts'
    metricCode: text("metric_code").notNull(),
    conflictKeyJson: jsonb("conflict_key_json").notNull(),
    existingVal: doublePrecision("existing_val"),
    incomingVal: doublePrecision("incoming_val"),
    deltaPct: doublePrecision("delta_pct"),
    status: text("status").notNull().default("pending"), // 'pending' | 'approved' | 'rejected'
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_quarantine_batch_status").on(t.batchId, t.status)]
);

// 8. Anonymous Activity Log (Ephemeral tab_session_id, zero PII)
export const usageEvents = pgTable(
  "usage_events",
  {
    id: serial("id").primaryKey(),
    tabSessionId: text("tab_session_id").notNull(),
    eventType: text("event_type").notNull(), // 'formula_eval' | 'screener_run' | 'breadth_config' | 'export_action' | 'mapping_friction'
    patternHash: text("pattern_hash"),
    payloadJson: jsonb("payload_json").notNull(),
    resultCount: integer("result_count"),
    deviceClass: text("device_class").notNull().default("desktop"), // 'desktop' | 'tablet' | 'mobile'
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_usage_type_time").on(t.eventType, t.createdAt)]
);

// 9. Distilled Learning Library (Deduplicated formulas, screens, and breadth configs)
export const learningPatterns = pgTable("learning_patterns", {
  patternHash: text("pattern_hash").primaryKey(),
  patternType: text("pattern_type").notNull(), // 'formula' | 'screener' | 'breadth_config'
  canonicalSpecJson: jsonb("canonical_spec_json").notNull(),
  useCount: integer("use_count").notNull().default(1),
  exportCount: integer("export_count").notNull().default(0),
  avgResultCount: doublePrecision("avg_result_count"),
  promotedPresetName: text("promoted_preset_name"), // Non-null once moderator promotes to public preset
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
});