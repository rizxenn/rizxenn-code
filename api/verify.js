import { redis, json, rateLimit, getKeyRecord } from "./_lib.js";

export default async function handler(req, res) {
  try {
    const key = String(req.query.key || "").trim().toUpperCase();
    const uid = String(req.query.uid || "").trim();
    if (!/^RIZ(-[0-9A-F]{4}){4}$/.test(key) || !/^\d{1,15}$/.test(uid)) {
      return json(res, 200, { ok: false, message: "Invalid key format" });
    }
    if (!(await rateLimit(req, "verify", 30))) {
      return json(res, 200, { ok: false, message: "Too many attempts, please wait a moment" });
    }
    const rec = await getKeyRecord(key);
    if (!rec) return json(res, 200, { ok: false, message: "Key is invalid or has expired" });

    const remaining = Math.max(1, Math.ceil((rec.expiresAt - Date.now()) / 1000));
    const set = await redis("SET", "bind:" + key, uid, "NX", "EX", remaining);
    const owner = set === "OK" ? uid : await redis("GET", "bind:" + key);
    if (String(owner) !== uid) return json(res, 200, { ok: false, message: "This key is already being used by another user" });

    return json(res, 200, { ok: true, message: "Key is valid", remaining });
  } catch (e) {
    return json(res, 200, { ok: false, message: "Server error, please try again" });
  }
}
