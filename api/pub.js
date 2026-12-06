import { redis, rateLimit } from "./_lib.js";

// Hosting publik untuk loader (mirip Pastebin). JANGAN taruh script asli di sini.
export default async function handler(req, res) {
  try {
    if (!(await rateLimit(req, "pub", 120))) return res.status(429).send("Too many requests");

    const id = String(req.query.id || "").toLowerCase();
    if (!/^[a-z0-9_-]{1,32}$/.test(id)) return res.status(404).send("Not found");

    const src = await redis("GET", "pub:" + id);
    if (!src) return res.status(404).send("Not found");

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=300");
    return res.status(200).send(src);
  } catch (e) {
    return res.status(500).send("Server error");
  }
}
