import { redis, json, rateLimit, safeEqual } from "./_lib.js";

const ID_RE = /^[a-z0-9_-]{1,32}$/;

async function listScripts() {
  const ids = [];
  let cursor = "0";
  do {
    const r = await redis("SCAN", cursor, "MATCH", "script:*", "COUNT", 500);
    cursor = String(r[0]);
    for (const k of r[1]) ids.push(k.slice(7));
  } while (cursor !== "0");
  return [...new Set(ids)].sort();
}

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { ok: false, message: "Method not allowed" });
  try {
    if (!(await rateLimit(req, "admin", 60))) return json(res, 429, { ok: false, message: "Terlalu banyak percobaan" });

    const pass = process.env.ADMIN_PASSWORD;
    if (!pass) return json(res, 500, { ok: false, message: "ADMIN_PASSWORD belum diisi di Vercel" });
    if (!safeEqual(req.headers["x-admin-pass"] || "", pass)) return json(res, 401, { ok: false, message: "Password salah" });

    const b = req.body || {};
    const id = String(b.id || "").toLowerCase();

    switch (b.action) {
      case "ping":
        return json(res, 200, { ok: true });

      case "list":
        return json(res, 200, { ok: true, ids: await listScripts() });

      case "get": {
        if (!ID_RE.test(id)) return json(res, 200, { ok: false, message: "ID tidak valid" });
        const code = await redis("GET", "script:" + id);
        return json(res, 200, code == null ? { ok: false, message: "Tidak ditemukan" } : { ok: true, code });
      }

      case "save": {
        if (!ID_RE.test(id)) return json(res, 200, { ok: false, message: "ID tidak valid (a-z, 0-9, _ -, maks 32)" });
        const code = typeof b.code === "string" ? b.code : "";
        if (!code.trim()) return json(res, 200, { ok: false, message: "Isi script kosong" });
        if (code.length > 3000000) return json(res, 200, { ok: false, message: "Script terlalu besar" });
        await redis("SET", "script:" + id, code);
        return json(res, 200, { ok: true });
      }

      case "delete": {
        if (!ID_RE.test(id)) return json(res, 200, { ok: false, message: "ID tidak valid" });
        await redis("DEL", "script:" + id);
        return json(res, 200, { ok: true });
      }

      case "maplist": {
        const flat = (await redis("HGETALL", "map:places")) || [];
        const map = [];
        for (let i = 0; i < flat.length; i += 2) map.push({ pid: flat[i], id: flat[i + 1] });
        return json(res, 200, { ok: true, map });
      }

      case "mapset": {
        const pid = String(b.pid || "").trim();
        if (!/^\d{1,15}$/.test(pid)) return json(res, 200, { ok: false, message: "PlaceId harus angka" });
        if (!ID_RE.test(id)) return json(res, 200, { ok: false, message: "ID script tidak valid" });
        if (!(await redis("EXISTS", "script:" + id))) return json(res, 200, { ok: false, message: "Script '" + id + "' belum di-upload" });
        await redis("HSET", "map:places", pid, id);
        return json(res, 200, { ok: true });
      }

      case "mapdel": {
        const pid = String(b.pid || "").trim();
        if (!/^\d{1,15}$/.test(pid)) return json(res, 200, { ok: false, message: "PlaceId tidak valid" });
        await redis("HDEL", "map:places", pid);
        return json(res, 200, { ok: true });
      }

      default:
        return json(res, 200, { ok: false, message: "Aksi tidak dikenal" });
    }
  } catch (e) {
    return json(res, 500, { ok: false, message: "Server error" });
  }
}
