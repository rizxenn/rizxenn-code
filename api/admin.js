import { redis, json, rateLimit, safeEqual, genKey, dayKey, PERM_EXP } from "./_lib.js";

const ID_RE = /^[a-z0-9_-]{1,32}$/;
const KEY_RE = /^RIZ(-[0-9A-F]{4}){4}$/;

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

// ---------- Penyimpanan loader publik dengan pemecahan (chunk) ----------
// Upstash membatasi ukuran satu request (~1 MB), jadi isi besar dipecah per 300.000 karakter.
const CHUNK = 300000;
const PUB_MAX = 3000000;

async function pubWrite(id, code) {
  const parts = [];
  let i = 0;
  while (i < code.length) {
    let end = Math.min(i + CHUNK, code.length);
    const c = code.charCodeAt(end - 1);
    if (end < code.length && c >= 0xd800 && c <= 0xdbff) end--; // jangan memotong pasangan surrogate
    parts.push(code.slice(i, end));
    i = end;
  }
  const oldN = Number(await redis("GET", "pubn:" + id)) || 1;
  await redis("SET", "pub:" + id, parts[0]);
  for (let k = 1; k < parts.length; k++) await redis("SET", `pubx:${id}:${k}`, parts[k]);
  for (let k = parts.length; k < oldN; k++) await redis("DEL", `pubx:${id}:${k}`);
  if (parts.length > 1) await redis("SET", "pubn:" + id, String(parts.length));
  else await redis("DEL", "pubn:" + id);
}

async function pubRead(id) {
  const first = await redis("GET", "pub:" + id);
  if (first == null) return null;
  const n = Number(await redis("GET", "pubn:" + id)) || 1;
  if (n <= 1) return first;
  const rest = await redis("MGET", ...Array.from({ length: n - 1 }, (_, k) => `pubx:${id}:${k + 1}`));
  return first + rest.map((x) => x || "").join("");
}

async function pubDelAll(id) {
  const n = Number(await redis("GET", "pubn:" + id)) || 1;
  const keys = ["pub:" + id, "pubn:" + id];
  for (let k = 1; k < n; k++) keys.push(`pubx:${id}:${k}`);
  await redis("DEL", ...keys);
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

      case "gamelist": {
        const flat = (await redis("HGETALL", "cfg:games")) || [];
        const games = [];
        for (let i = 0; i < flat.length; i += 2) {
          try {
            const g = JSON.parse(flat[i + 1]);
            if (g && g.id && g.name && g.raw) games.push(g);
          } catch {}
        }
        games.sort((a, c) => a.name.localeCompare(c.name));
        return json(res, 200, { ok: true, games });
      }

      case "gamesave": {
        const gameId = String(b.id || "").trim().toLowerCase();
        const name = String(b.name || "").trim().slice(0, 80);
        const raw = String(b.raw || "").trim();
        const status = String(b.status || "working");
        if (!ID_RE.test(gameId)) return json(res, 200, { ok: false, message: "ID game tidak valid (a-z, 0-9, _ -, maks 32)" });
        if (!name) return json(res, 200, { ok: false, message: "Nama game wajib diisi" });
        if (!["working", "update", "down"].includes(status)) return json(res, 200, { ok: false, message: "Status game tidak valid" });
        if (raw.length > 2000) return json(res, 200, { ok: false, message: "Link RAW terlalu panjang" });
        let parsed;
        try { parsed = new URL(raw); } catch {}
        if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) {
          return json(res, 200, { ok: false, message: "Link RAW harus berupa URL HTTPS yang valid" });
        }
        const game = { id: gameId, name, raw: parsed.href, status };
        await redis("HSET", "cfg:games", gameId, JSON.stringify(game));
        return json(res, 200, { ok: true });
      }

      case "gamedelete": {
        const gameId = String(b.id || "").trim().toLowerCase();
        if (!ID_RE.test(gameId)) return json(res, 200, { ok: false, message: "ID game tidak valid" });
        await redis("HDEL", "cfg:games", gameId);
        return json(res, 200, { ok: true });
      }

      case "list": {
        const flat = (await redis("HGETALL", "cfg:status")) || [];
        const status = {};
        for (let i = 0; i < flat.length; i += 2) status[flat[i]] = flat[i + 1];
        return json(res, 200, { ok: true, ids: await listScripts(), status });
      }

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

      case "keys": {
        const names = [];
        let cursor = "0";
        do {
          const r = await redis("SCAN", cursor, "MATCH", "key:*", "COUNT", 500);
          cursor = String(r[0]);
          names.push(...r[1]);
        } while (cursor !== "0" && names.length < 500);
        const list = names.slice(0, 500);
        let out = [];
        if (list.length) {
          const recs = await redis("MGET", ...list);
          const binds = await redis("MGET", ...list.map((k) => "bind:" + k.slice(4)));
          out = list.map((k, i) => {
            let r = {};
            try { r = JSON.parse(recs[i]) || {}; } catch {}
            return { key: k.slice(4), createdAt: r.createdAt || 0, expiresAt: r.expiresAt || 0, permanent: !!r.permanent, note: r.note || "", uid: binds[i] || null };
          }).sort((a, c) => c.createdAt - a.createdAt);
        }
        return json(res, 200, { ok: true, keys: out });
      }

      case "keywipe": {
        const keepPerm = !!b.keepPerm;
        let cursor = "0", deleted = 0, kept = 0;
        do {
          const r = await redis("SCAN", cursor, "MATCH", "key:*", "COUNT", 500);
          cursor = String(r[0]);
          let names = r[1];
          if (keepPerm && names.length) {
            const recs = await redis("MGET", ...names);
            names = names.filter((k, i) => {
              try { if (JSON.parse(recs[i]).permanent) { kept++; return false; } } catch {}
              return true;
            });
          }
          if (names.length) {
            await redis("DEL", ...names, ...names.map((k) => "bind:" + k.slice(4)));
            deleted += names.length;
          }
        } while (cursor !== "0");
        return json(res, 200, { ok: true, deleted, kept });
      }

      case "publist": {
        const ids = [];
        let cursor = "0";
        do {
          const r = await redis("SCAN", cursor, "MATCH", "pub:*", "COUNT", 500);
          cursor = String(r[0]);
          for (const k of r[1]) ids.push(k.slice(4));
        } while (cursor !== "0");
        return json(res, 200, { ok: true, ids: [...new Set(ids)].sort() });
      }

      case "pubget": {
        if (!ID_RE.test(id)) return json(res, 200, { ok: false, message: "Nama tidak valid" });
        const code = await pubRead(id);
        return json(res, 200, code == null ? { ok: false, message: "Tidak ditemukan" } : { ok: true, code });
      }

      case "pubsave": {
        if (!ID_RE.test(id)) return json(res, 200, { ok: false, message: "Nama tidak valid (a-z, 0-9, _ -, maks 32)" });
        const code = typeof b.code === "string" ? b.code : "";
        if (!code.trim()) return json(res, 200, { ok: false, message: "Isi kosong" });
        if (code.length > PUB_MAX) return json(res, 200, { ok: false, message: "Terlalu besar (maks sekitar 3 MB)" });
        await pubWrite(id, code);
        return json(res, 200, { ok: true });
      }

      case "pubdel": {
        if (!ID_RE.test(id)) return json(res, 200, { ok: false, message: "Nama tidak valid" });
        await pubDelAll(id);
        return json(res, 200, { ok: true });
      }

      case "scriptstatus": {
        const st = String(b.status || "");
        if (!ID_RE.test(id)) return json(res, 200, { ok: false, message: "ID tidak valid" });
        if (!["working", "update", "down"].includes(st)) return json(res, 200, { ok: false, message: "Status tidak valid" });
        await redis("HSET", "cfg:status", id, st);
        return json(res, 200, { ok: true });
      }

      case "dcregister": {
        const app = process.env.DISCORD_APP_ID, tok = process.env.DISCORD_BOT_TOKEN;
        if (!app || !tok) return json(res, 200, { ok: false, message: "DISCORD_APP_ID / DISCORD_BOT_TOKEN belum diisi di Vercel" });
        const r = await fetch(`https://discord.com/api/v10/applications/${app}/commands`, {
          method: "PUT",
          headers: { Authorization: "Bot " + tok, "Content-Type": "application/json" },
          body: JSON.stringify([{ name: "panel", description: "Post the RIZXENN premium panel in this channel", type: 1, default_member_permissions: "8", dm_permission: false }])
        });
        if (!r.ok) {
          let t = "";
          try { t = (await r.json()).message; } catch {}
          return json(res, 200, { ok: false, message: "Discord menolak: " + (t || r.status) });
        }
        return json(res, 200, { ok: true });
      }

      case "keydel": {
        const key = String(b.key || "").trim().toUpperCase();
        if (!KEY_RE.test(key)) return json(res, 200, { ok: false, message: "Format key tidak valid" });
        await redis("DEL", "key:" + key, "bind:" + key);
        return json(res, 200, { ok: true });
      }

      case "keyreset": {
        const key = String(b.key || "").trim().toUpperCase();
        if (!KEY_RE.test(key)) return json(res, 200, { ok: false, message: "Format key tidak valid" });
        await redis("DEL", "bind:" + key);
        return json(res, 200, { ok: true });
      }

      case "keycreate": {
        const days = Number(b.days);
        const count = Math.min(20, Math.max(1, parseInt(b.count, 10) || 1));
        if (!(days >= 0 && days <= 365)) return json(res, 200, { ok: false, message: "Durasi tidak valid" });
        const note = String(b.note || "").slice(0, 60);
        const perm = days === 0;
        const made = [];
        for (let i = 0; i < count; i++) {
          const key = genKey();
          const rec = { createdAt: Date.now(), expiresAt: perm ? PERM_EXP : Date.now() + days * 86400000, permanent: perm, premium: true, note };
          const args = ["SET", "key:" + key, JSON.stringify(rec)];
          if (!perm) args.push("EX", days * 86400);
          await redis(...args);
          made.push(key);
        }
        return json(res, 200, { ok: true, keys: made });
      }

      case "blist": {
        const flat = (await redis("HGETALL", "bl:uids")) || [];
        const list = [];
        for (let i = 0; i < flat.length; i += 2) list.push({ uid: flat[i], note: flat[i + 1] });
        return json(res, 200, { ok: true, list });
      }

      case "badd": {
        const uid = String(b.uid || "").trim();
        if (!/^\d{1,15}$/.test(uid)) return json(res, 200, { ok: false, message: "UID harus angka" });
        await redis("HSET", "bl:uids", uid, String(b.note || "-").slice(0, 60) || "-");
        return json(res, 200, { ok: true });
      }

      case "bdel": {
        const uid = String(b.uid || "").trim();
        if (!/^\d{1,15}$/.test(uid)) return json(res, 200, { ok: false, message: "UID tidak valid" });
        await redis("HDEL", "bl:uids", uid);
        return json(res, 200, { ok: true });
      }

      case "stats": {
        const days = [...Array(7)].map((_, i) => dayKey(6 - i));
        const kv = await redis("MGET", ...days.map((d) => "stat:key:" + d));
        const rv = await redis("MGET", ...days.map((d) => "stat:run:" + d));
        const flat = (await redis("HGETALL", "stat:scripts")) || [];
        const top = [];
        for (let i = 0; i < flat.length; i += 2) top.push({ id: flat[i], n: Number(flat[i + 1]) });
        top.sort((a, c) => c.n - a.n);
        return json(res, 200, {
          ok: true,
          days: days.map((d, i) => ({ d, keys: Number(kv[i] || 0), runs: Number(rv[i] || 0) })),
          top: top.slice(0, 10)
        });
      }

      case "logs": {
        const rows = (await redis("LRANGE", "log:events", 0, 149)) || [];
        const logs = rows.map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);
        return json(res, 200, { ok: true, logs });
      }

      case "logclear":
        await redis("DEL", "log:events");
        return json(res, 200, { ok: true });

      case "maintget": {
        const v = await redis("GET", "cfg:maint");
        return json(res, 200, { ok: true, on: !!v, msg: v && v !== "1" ? v : "" });
      }

      case "maintset": {
        if (b.on) await redis("SET", "cfg:maint", String(b.msg || "").trim().slice(0, 200) || "1");
        else await redis("DEL", "cfg:maint");
        return json(res, 200, { ok: true });
      }

      default:
        return json(res, 200, { ok: false, message: "Aksi tidak dikenal" });
    }
  } catch (e) {
    return json(res, 500, { ok: false, message: "Server error" });
  }
}
