import { redis, KEY_TTL, cookies, json, genKey, getKeyRecord } from "./_lib.js";

export default async function handler(req, res) {
  try {
    const sid = cookies(req).sid;
    if (!sid || !/^[0-9a-f]{32}$/.test(sid)) return json(res, 200, { ok: false, message: "Sesi tidak ditemukan. Mulai dari halaman Get Key." });
    const raw = await redis("GET", "sess:" + sid);
    if (!raw) return json(res, 200, { ok: false, message: "Sesi kadaluarsa. Ulangi dari halaman Get Key." });
    const s = JSON.parse(raw);

    if (s.key) {
      const rec = await getKeyRecord(s.key);
      if (rec) return json(res, 200, { ok: true, key: s.key, expiresAt: rec.expiresAt });
      return json(res, 200, { ok: false, message: "Key sudah kadaluarsa. Silakan ambil key baru." });
    }
    if (!s.verified) return json(res, 200, { ok: false, message: "Kamu belum menyelesaikan link." });

    const key = genKey();
    const expiresAt = Date.now() + KEY_TTL * 1000;
    await redis("SET", "key:" + key, JSON.stringify({ createdAt: Date.now(), expiresAt }), "EX", KEY_TTL);
    s.key = key;
    await redis("SET", "sess:" + sid, JSON.stringify(s), "EX", KEY_TTL + 3600);
    return json(res, 200, { ok: true, key, expiresAt });
  } catch (e) {
    return json(res, 500, { ok: false, message: "Terjadi kesalahan pada server" });
  }
}
