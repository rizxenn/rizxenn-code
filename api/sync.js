import { redis, json, rateLimit } from "./_lib.js";

// Sinkron + backup terenkripsi RizxennClone (HP <-> Windows).
// Klien mengenkripsi data dengan password pengguna (AES-GCM) sebelum dikirim;
// server hanya menyimpan blob terkunci, tidak pernah melihat isi / cookie / password.
// Kunci penyimpanan = hash kode pasangan dari klien (hex 64).
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return json(res, 405, { ok: false, message: "Method not allowed" });
  try {
    if (!(await rateLimit(req, "sync", 60))) return json(res, 429, { ok: false, message: "Terlalu sering, tunggu sebentar" });
    const action = String(req.body?.action || "");
    const codeHash = String(req.body?.codeHash || "");
    if (!/^[0-9a-f]{64}$/.test(codeHash)) return json(res, 400, { ok: false, message: "Kode pasangan tidak valid" });
    const key = "sync:" + codeHash;
    if (action === "pull") {
      const raw = await redis("GET", key);
      if (!raw) return json(res, 200, { ok: true, found: false });
      const rec = JSON.parse(raw);
      return json(res, 200, { ok: true, found: true, blob: rec.blob, updatedAt: rec.updatedAt });
    }
    if (action === "push") {
      const blob = req.body?.blob;
      const updatedAt = Number(req.body?.updatedAt || 0);
      if (!blob || typeof blob !== "object" || !blob.salt || !blob.iv || !blob.data)
        return json(res, 400, { ok: false, message: "Data backup tidak valid" });
      const text = JSON.stringify({ blob, updatedAt });
      if (text.length > 2_000_000) return json(res, 413, { ok: false, message: "Data backup terlalu besar" });
      const oldRaw = await redis("GET", key);
      if (oldRaw) {
        const old = JSON.parse(oldRaw);
        if (Number(old.updatedAt || 0) > updatedAt)
          return json(res, 409, { ok: false, message: "Ada data lebih baru di server, tarik dulu", updatedAt: old.updatedAt });
      }
      await redis("SET", key, text);
      return json(res, 200, { ok: true, updatedAt });
    }
    return json(res, 400, { ok: false, message: "Aksi tidak dikenal" });
  } catch (e) {
    return json(res, 500, { ok: false, message: "Server sinkron bermasalah" });
  }
}
