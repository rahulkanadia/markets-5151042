import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { companies, marketSnapshots, headerAliases, quarantineQueue } from "@/db/schema";

export const revalidate = 60;

export async function GET() {
  try {
    const db = getDb();
    const [[comp], [snap], [alias], [quar]] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int`, sectors: sql<number>`count(distinct ${companies.sector})::int`, industries: sql<number>`count(distinct ${companies.industry})::int` }).from(companies),
      db.select({ count: sql<number>`count(*)::int`, latestDate: sql<string>`max(${marketSnapshots.asOfDate})::text` }).from(marketSnapshots),
      db.select({ count: sql<number>`count(*)::int` }).from(headerAliases),
      db.select({ count: sql<number>`count(*)::int` }).from(quarantineQueue),
    ]);

    return NextResponse.json({
      ok: true,
      companies: comp.count,
      sectors: comp.sectors,
      industries: comp.industries,
      snapshots: snap.count,
      latestDate: snap.latestDate,
      aliases: alias.count,
      quarantined: quar.count,
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}