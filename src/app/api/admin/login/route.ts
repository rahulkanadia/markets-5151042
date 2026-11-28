import { NextResponse } from "next/server";
import { verifyModeratorPassword, createModeratorToken, MOD_COOKIE_NAME } from "@/lib/auth";

export async function POST(req: Request) {
  const { password } = (await req.json().catch(() => ({}))) as { password?: string };
  if (!password || !verifyModeratorPassword(password)) {
    return NextResponse.json({ ok: false, error: "Invalid credentials" }, { status: 401 });
  }

  const token = await createModeratorToken();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(MOD_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
  return res;
}