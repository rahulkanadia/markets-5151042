const HF_BASE = "https://huggingface.co/datasets/rahulkanadia/markets-5151042/resolve/main";
const ALLOWED_ORIGINS = new Set(["https://markets.5151042.xyz", "http://localhost:3000"]);

export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    const corsOrigin = ALLOWED_ORIGINS.has(origin) ? origin : "https://markets.5151042.xyz";

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": corsOrigin,
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "Range",
        },
      });
    }

    const url = new URL(request.url);
    const cleanPath = url.pathname.replace(/^\/+/, "");
    if (!cleanPath || cleanPath.includes("..")) {
      return new Response("Not found", { status: 404 });
    }

    const upstreamHeaders = new Headers();
    const range = request.headers.get("Range");
    if (range) upstreamHeaders.set("Range", range);

    const upstream = await fetch(`${HF_BASE}/${cleanPath}`, {
      method: request.method,
      headers: upstreamHeaders,
      redirect: "follow",
    });

    const respHeaders = new Headers(upstream.headers);
    respHeaders.set("Access-Control-Allow-Origin", corsOrigin);
    respHeaders.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
    respHeaders.set("Cache-Control", "public, max-age=3600");

    return new Response(upstream.body, {
      status: upstream.status,
      headers: respHeaders,
    });
  },
};