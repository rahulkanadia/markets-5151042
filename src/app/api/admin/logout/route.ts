import { NextResponse } from "next/server";
import { MOD_COOKIE_NAME } from "@/lib/auth";

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(MOD_COOKIE_NAME);
  return res;
}