import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, marketSnapshots } from "@/db/schema";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const db = getDb();
  const [counts] = await db
    .select({
      companies: sql<number>`count(distinct ${companies.id})::int`,
      sectors: sql<number>`count(distinct ${companies.sector})::int`,
      industries: sql<number>`count(distinct ${companies.industry})::int`,
    })
    .from(companies);

  const [snap] = await db
    .select({
      rows: sql<number>`count(*)::int`,
      latestDate: sql<string>`max(${marketSnapshots.asOfDate})::text`,
    })
    .from(marketSnapshots);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#0f2942]">Phase 1 Foundation Online</h1>
        <p className="text-sm text-slate-600">
          Connected to Neon Postgres 17 · Domain target: <code className="font-mono">markets.5151042.xyz</code>
        </p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white rounded-lg p-4 border border-slate-200 shadow-xs">
          <div className="text-xs font-semibold uppercase text-slate-500">Companies</div>
          <div className="text-2xl font-bold font-mono text-[#0f2942] mt-1">{counts.companies.toLocaleString("en-IN")}</div>
        </div>
        <div className="bg-white rounded-lg p-4 border border-slate-200 shadow-xs">
          <div className="text-xs font-semibold uppercase text-slate-500">Sectors / Industries</div>
          <div className="text-2xl font-bold font-mono text-[#0f2942] mt-1">{counts.sectors} / {counts.industries}</div>
        </div>
        <div className="bg-white rounded-lg p-4 border border-slate-200 shadow-xs">
          <div className="text-xs font-semibold uppercase text-slate-500">Snapshot Rows</div>
          <div className="text-2xl font-bold font-mono text-[#0f2942] mt-1">{snap.rows.toLocaleString("en-IN")}</div>
        </div>
        <div className="bg-white rounded-lg p-4 border border-slate-200 shadow-xs">
          <div className="text-xs font-semibold uppercase text-slate-500">Latest Date</div>
          <div className="text-2xl font-bold font-mono text-[#0f2942] mt-1">{snap.latestDate ?? "Not seeded"}</div>
        </div>
      </div>
    </div>
  );
}