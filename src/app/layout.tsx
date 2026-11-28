import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Markets Breadth Lab — markets.5151042.xyz",
  description: "BSE Sector & Industry Breadth, Financial & Technical Analytics",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-100 text-slate-900 antialiased">
        <header className="bg-[#0f2942] text-white border-b border-white/10">
          <div className="max-w-7xl mx-auto px-4 h-14 flex items-center justify-between gap-4">
            <Link href="/" className="font-bold tracking-tight text-base">
              Markets Breadth Lab
            </Link>
            <nav className="flex items-center gap-4 text-sm font-medium text-slate-200">
              <Link href="/" className="hover:text-white">Breadth</Link>
              <Link href="/screener" className="hover:text-white">Screener</Link>
              <Link href="/upload" className="hover:text-white">Upload</Link>
              <Link href="/help" className="hover:text-white">Help</Link>
              <Link href="/moderate" className="text-amber-300 hover:text-amber-200">Moderate</Link>
            </nav>
          </div>
        </header>
        <main className="max-w-7xl mx-auto px-4 py-6">{children}</main>
      </body>
    </html>
  );
}