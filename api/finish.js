import { redis, KEY_TTL, MIN_SECONDS, cookies, safeEqual } from "./_lib.js";

export default async function handler(req, res) {
  const go = (to) => { res.statusCode = 302; res.setHeader("Location", to); res.end(); };
  const fail = (m) => go("/claim?err=" + encodeURIComponent(m));
  try {
    const sid = cookies(req).sid;
    if (!sid || !/^[0-9a-f]{32}$/.test(sid)) return fail("Sesi tidak ditemukan. Mulai dari halaman Get Key.");
    const raw = await redis("GET", "sess:" + sid);
    if (!raw) return fail("Sesi kadaluarsa. Ulangi dari halaman Get Key.");
    const s = JSON.parse(raw);

    // Mode Anti-Bypass: wajib membawa token sekali pakai yang hanya ada di link tujuan LootLabs
    if (process.env.LOOTLABS_API_TOKEN) {
      const t = String(req.query?.t || "");
      if (!s.finishToken || !t || !safeEqual(t, s.finishToken)) {
        return fail("Verifikasi gagal. Selesaikan link LootLabs dari halaman Get Key.");
      }
    }

    const need = process.env.REQUIRED_REFERER;
    if (need && !String(req.headers.referer || "").includes(need)) {
      return fail("Verifikasi link gagal. Selesaikan semua langkah di link.");
    }
    if ((Date.now() - s.startedAt) / 1000 < MIN_SECONDS) {
      return fail("Terlalu cepat. Selesaikan langkah di link terlebih dulu.");
    }

    s.verified = true;
    s.finishToken = null; // token hanya berlaku sekali
    await redis("SET", "sess:" + sid, JSON.stringify(s), "EX", s.key ? KEY_TTL + 3600 : 3600);
    return go("/claim");
  } catch (e) {
    return fail("Terjadi kesalahan pada server");
  }
}
