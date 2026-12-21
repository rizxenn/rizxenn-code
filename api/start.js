import crypto from "node:crypto";
import { redis, KEY_TTL, cookies, json, getKeyRecord } from "./_lib.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { ok: false, message: "Method not allowed" });
  try {
    const token = String(req.body?.token || "");
    if (!/^[0-9a-f]{32}$/.test(token)) return json(res, 400, { ok: false, message: "Open Get Key from the RIZXENN Discord panel." });

    const tokenKey = "getkey:token:" + token;
    const tokenRaw = await redis("GET", tokenKey);
    if (!tokenRaw) return json(res, 400, { ok: false, message: "This Get Key link has expired. Request a new one from Discord." });
    const identity = JSON.parse(tokenRaw);

    const old = cookies(req).sid;
    if (old && /^[0-9a-f]{32}$/.test(old)) {
      const raw = await redis("GET", "sess:" + old);
      if (raw) {
        const s = JSON.parse(raw);
        if (s.key) {
          const rec = await getKeyRecord(s.key);
          if (rec) return json(res, 200, { ok: true, status: "has_key", key: s.key, expiresAt: rec.expiresAt });
        }
      }
    }

    const sid = crypto.randomBytes(16).toString("hex");
    const sess = { startedAt: Date.now(), verified: false, key: null, discordId: String(identity.discordId || ""), finishToken: null };
    // LootLabs: member melewati link LootLabs, lalu sampai di /api/finish
    // dengan token sekali pakai yang terikat sesi ini.
    const llLink = process.env.LOOTLABS_LINK;
    const llToken = process.env.LOOTLABS_API_TOKEN;
    if (!llLink || !llToken) {
      return json(res, 503, { ok: false, message: "Get Key is not configured yet. Please try again later." });
    }
    const t = crypto.randomBytes(16).toString("hex");
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    let url;
    try {
      const r = await fetch("https://creators.lootlabs.gg/api/public/url_encryptor", {
        method: "POST",
        headers: { Authorization: `Bearer ${llToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ destination_url: `https://${host}/api/finish?t=${t}`, api_token: llToken })
      });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d || d.type === "error" || typeof d.message !== "string") {
        return json(res, 502, { ok: false, message: "Failed to set up the LootLabs link, please try again" });
      }
      url = llLink + (llLink.includes("?") ? "&" : "?") + "data=" + d.message;
    } catch {
      return json(res, 502, { ok: false, message: "Failed to set up the LootLabs link, please try again" });
    }
    // Token Get Key baru dihapus setelah link LootLabs berhasil dibuat,
    // supaya kegagalan API tidak menghanguskan link member.
    await redis("DEL", tokenKey);
    sess.finishToken = t;

    await redis("SET", "sess:" + sid, JSON.stringify(sess), "EX", 3600);
    res.setHeader("Set-Cookie", `sid=${sid}; Path=/; Max-Age=${KEY_TTL + 3600}; HttpOnly; Secure; SameSite=Lax`);
    return json(res, 200, { ok: true, status: "redirect", url });
  } catch (e) {
    return json(res, 500, { ok: false, message: "A server error occurred" });
  }
}
