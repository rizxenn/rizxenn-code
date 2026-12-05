import { rateLimit, checkKey, redis, bump, logEvent } from "./_lib.js";

function deny(res, status, msg) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  return res.status(status).send(msg);
}

export default async function handler(req, res) {
  try {
    if (!(await rateLimit(req, "raw", 20))) return deny(res, 429, "Too many attempts");

    const maint = await redis("GET", "cfg:maint");
    if (maint) {
      return deny(res, 503, maint === "1" ? "Scripts are disabled for maintenance. Please try again later." : maint);
    }

    const id = String(req.query.id || "main").toLowerCase();
    if (!/^[a-z0-9_-]{1,32}$/.test(id)) return deny(res, 404, "Not found");

    const c = await checkKey(req.query.key, req.query.uid);
    if (!c.ok) return deny(res, 403, c.message);

    const src = await redis("GET", "script:" + id);
    if (!src) return deny(res, 404, "Script not found");

    // statistik + log (tidak menghambat pengiriman script)
    try {
      await bump("run");
      await redis("HINCRBY", "stat:scripts", id, 1);
      await logEvent("use", {
        key: String(req.query.key || "").trim().toUpperCase(),
        uid: String(req.query.uid || "").trim(),
        script: id
      });
    } catch {}

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.status(200).send(src);
  } catch (e) {
    return deny(res, 500, "Server error");
  }
}
