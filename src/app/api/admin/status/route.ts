import { NextResponse } from "next/server";
import { isModeratorAuthenticated } from "@/lib/auth";

export async function GET() {
  const authed = await isModeratorAuthenticated();
  if (!authed) return NextResponse.json({ authenticated: false }, { status: 401 });
  return NextResponse.json({ authenticated: true });
}