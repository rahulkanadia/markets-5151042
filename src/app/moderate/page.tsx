"use client";

import { useEffect, useState } from "react";

export default function ModeratePage() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    fetch("/api/admin/status")
      .then((r) => setAuthed(r.ok))
      .catch(() => setAuthed(false));
  }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    const res = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (res.ok) {
      setPassword("");
      setAuthed(true);
    } else {
      setErr("Invalid moderator password.");
    }
  }

  async function handleLogout() {
    await fetch("/api/admin/logout", { method: "POST" });
    setAuthed(false);
  }

  if (authed === null) return <p className="text-sm text-slate-500">Checking moderator session…</p>;

  if (!authed) {
    return (
      <div className="max-w-sm mx-auto mt-12 bg-white p-6 rounded-lg border border-slate-200 shadow-xs">
        <h1 className="text-lg font-bold text-[#0f2942] mb-4">Moderator Sign In</h1>
        <form onSubmit={handleLogin} className="space-y-3">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Moderator password"
            className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
            required
          />
          {err && <p className="text-xs text-red-700">{err}</p>}
          <button type="submit" className="w-full py-2 bg-[#0f2942] text-white rounded-md text-sm font-semibold hover:bg-[#1e3a5f]">
            Sign In
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="bg-white p-6 rounded-lg border border-slate-200 shadow-xs flex items-center justify-between">
      <div>
        <h1 className="text-lg font-bold text-[#0f2942]">Moderator Console Active</h1>
        <p className="text-sm text-slate-600">Quarantine Queue, Alias Registry &amp; Learning Library tabs wire up in Phase 3.</p>
      </div>
      <button onClick={handleLogout} className="px-3 py-1.5 text-sm font-semibold border border-slate-300 rounded-md hover:bg-slate-50">
        Sign Out
      </button>
    </div>
  );
}