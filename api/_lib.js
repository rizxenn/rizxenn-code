import crypto from "node:crypto";

export async function redis(...cmd) {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) throw new Error("Database belum dikonfigurasi");
  const r = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd)
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error);
  return d.result;
}

export const KEY_TTL = Math.round(Number(process.env.KEY_TTL_HOURS ?? 24) * 3600);
export const MIN_SECONDS = Number(process.env.MIN_SECONDS ?? 20);

export function genKey() {
  const h = crypto.randomBytes(8).toString("hex").toUpperCase();
  return `RIZ-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}-${h.slice(12)}`;
}

export function cookies(req) {
  const o = {};
  String(req.headers.cookie || "").split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) o[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  });
  return o;
}

export function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function clientIp(req) {
  return String(req.headers["x-vercel-forwarded-for"] || req.headers["x-real-ip"] || req.socket?.remoteAddress || "").split(",")[0].trim();
}

export function json(res, status, body) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json(body);
}

export async function rateLimit(req, name, max) {
  const k = `rl:${name}:${clientIp(req)}:${Math.floor(Date.now() / 60000)}`;
  const n = await redis("INCR", k);
  if (n === 1) await redis("EXPIRE", k, 120);
  return n <= max;
}

export async function getKeyRecord(key) {
  const v = await redis("GET", "key:" + key);
  if (!v) return null;
  try {
    const r = JSON.parse(v);
    return Date.now() < r.expiresAt ? r : null;
  } catch {
    return null;
  }
}

export async function checkKey(rawKey, rawUid) {
  const key = String(rawKey || "").trim().toUpperCase();
  const uid = String(rawUid || "").trim();
  if (!/^RIZ(-[0-9A-F]{4}){4}$/.test(key) || !/^\d{1,15}$/.test(uid)) {
    return { ok: false, message: "Format key tidak valid" };
  }
  const rec = await getKeyRecord(key);
  if (!rec) return { ok: false, message: "Key tidak valid atau sudah kadaluarsa" };

  const remaining = Math.max(1, Math.ceil((rec.expiresAt - Date.now()) / 1000));
  const set = await redis("SET", "bind:" + key, uid, "NX", "EX", remaining);
  const owner = set === "OK" ? uid : await redis("GET", "bind:" + key);
  if (String(owner) !== uid) return { ok: false, message: "Key ini sudah dipakai pengguna lain" };
  return { ok: true, message: "Key valid", remaining };
}
