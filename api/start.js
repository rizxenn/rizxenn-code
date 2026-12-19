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
    await redis("DEL", tokenKey);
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
    await redis("SET", "sess:" + sid, JSON.stringify(sess), "EX", 3600);

    const appId = process.env.MOONETIX_APP_ID;
    const salt = process.env.MOONETIX_LINK_SALT;
    if (!appId || !salt) return json(res, 500, { ok: false, message: "Moonetix is not configured on the server." });
    const hash = crypto.createHmac("sha256", salt).update(sid).digest("hex");
    const url = new URL("https://wall.moonetix.com/" + encodeURIComponent(appId));
    url.searchParams.set("user_id", sid);
    url.searchParams.set("hash", hash);
    url.searchParams.set("lang", "id");
    res.setHeader("Set-Cookie", `sid=${sid}; Path=/; Max-Age=${KEY_TTL + 3600}; HttpOnly; Secure; SameSite=Lax`);
    return json(res, 200, { ok: true, status: "redirect", url: url.toString() });
  } catch (e) {
    return json(res, 500, { ok: false, message: "A server error occurred" });
  }
}
