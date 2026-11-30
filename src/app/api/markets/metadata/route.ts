import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, metricDefinitions, headerAliases } from "@/db/schema";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = getDb();
    const [metrics, aliases, companyList] = await Promise.all([
      db
        .select({
          id: metricDefinitions.id,
          code: metricDefinitions.code,
          label: metricDefinitions.label,
          category: metricDefinitions.category,
          baseUnit: metricDefinitions.baseUnit,
          direction: metricDefinitions.direction,
          formulaExpr: metricDefinitions.formulaExpr,
        })
        .from(metricDefinitions)
        .where(eq(metricDefinitions.status, "approved")),
      db
        .select({
          rawHeaderNorm: headerAliases.rawHeaderNorm,
          metricId: headerAliases.metricId,
          detectedUnit: headerAliases.detectedUnit,
        })
        .from(headerAliases)
        .where(eq(headerAliases.status, "approved")),
      db
        .select({
          id: companies.id,
          canonicalKey: companies.canonicalKey,
          bseCode: companies.bseCode,
          nseSymbol: companies.nseSymbol,
          isin: companies.isin,
          name: companies.name,
          sector: companies.sector,
          industry: companies.industry,
        })
        .from(companies),
    ]);

    return NextResponse.json(
      { ok: true, metrics, aliases, companies: companyList },
      {
        headers: {
          "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
        },
      }
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: (err as Error).message },
      { status: 500 }
    );
  }
}