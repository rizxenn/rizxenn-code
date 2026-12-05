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
export const PERM_EXP = 4102444800000; // year 2100 = permanent key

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

// ---------- Statistik & log (best effort, tidak boleh merusak alur utama) ----------
export function dayKey(daysAgo = 0) {
  return new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
}

export async function bump(kind) {
  try {
    const k = `stat:${kind}:${dayKey()}`;
    await redis("INCR", k);
    await redis("EXPIRE", k, 3456000);
  } catch {}
}

export async function logEvent(type, data) {
  try {
    await redis("LPUSH", "log:events", JSON.stringify({ t: Date.now(), type, ...data }));
    await redis("LTRIM", "log:events", 0, 299);
  } catch {}
}

export async function checkKey(rawKey, rawUid) {
  const key = String(rawKey || "").trim().toUpperCase();
  const uid = String(rawUid || "").trim();
  if (!/^RIZ(-[0-9A-F]{4}){4}$/.test(key) || !/^\d{1,15}$/.test(uid)) {
    return { ok: false, message: "Invalid key format" };
  }

  if ((await redis("HEXISTS", "bl:uids", uid)) === 1) {
    await logEvent("blocked", { key, uid });
    return { ok: false, message: "This account has been blocked" };
  }

  const rec = await getKeyRecord(key);
  if (!rec) {
    await logEvent("invalid", { key, uid });
    return { ok: false, message: "Invalid or expired key" };
  }

  const perm = !!rec.permanent;
  const remaining = Math.max(1, Math.ceil((rec.expiresAt - Date.now()) / 1000));
  const args = ["SET", "bind:" + key, uid, "NX"];
  if (!perm) args.push("EX", remaining);
  const set = await redis(...args);
  const owner = set === "OK" ? uid : await redis("GET", "bind:" + key);
  if (String(owner) !== uid) {
    await logEvent("taken", { key, uid });
    return { ok: false, message: "This key is already used by another account" };
  }
  return { ok: true, message: "Key valid", remaining };
}
