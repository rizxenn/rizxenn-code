import crypto from "node:crypto";
import { redis, getKeyRecord } from "./_lib.js";

// Discord mengirim body mentah untuk verifikasi tanda tangan, jadi parser dimatikan.
export const config = { api: { bodyParser: false } };

const SPKI = Buffer.from("302a300506032b6570032100", "hex");
const RESET_LIMIT = Number(process.env.RESET_LIMIT ?? 2);
const ROLE_NAME = process.env.DISCORD_BUYER_ROLE_NAME || "USER PREMIUM";
const KEY_RE = /RIZ-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}/;

function verifySig(raw, sig, ts, pub) {
  try {
    const key = crypto.createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(pub, "hex")]), format: "der", type: "spki" });
    return crypto.verify(null, Buffer.from(ts + raw), key, Buffer.from(sig, "hex"));
  } catch {
    return false;
  }
}

async function readRaw(req) {
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
  let raw = Buffer.concat(chunks).toString("utf8");
  let fallback = false;
  if (!raw && req.body) {
    fallback = true;
    raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  }
  return { raw, fallback };
}

// ---------- helper balasan ----------
const msg = (content) => ({ type: 4, data: { content, flags: 64 } });
const embed = (e) => ({ type: 4, data: { embeds: [{ color: 0x8b5cf6, ...e }], flags: 64 } });
const modal = (id, title, fields) => ({
  type: 9,
  data: {
    custom_id: id,
    title,
    components: fields.map((f) => ({
      type: 1,
      components: [{ type: 4, custom_id: f.id, label: f.label, style: f.long ? 2 : 1, required: true, max_length: f.max || 100, placeholder: f.ph || "" }]
    }))
  }
});
const values = (i) => Object.fromEntries(i.data.components.flatMap((r) => r.components).map((c) => [c.custom_id, c.value]));

// ---------- helper data ----------
const isPremium = (rec) => rec.premium === true || rec.permanent === true;
const ttlOf = (rec) => (rec.permanent ? 0 : Math.max(1, Math.ceil((rec.expiresAt - Date.now()) / 1000)));
const setTtl = (k, v, ttl) => (ttl ? redis("SET", k, v, "EX", ttl) : redis("SET", k, v));

function fmt(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return (d ? d + "d " : "") + h + "h " + m + "m";
}

async function myKey(did) {
  const k = await redis("GET", "dc:" + did);
  if (!k) return null;
  const rec = await getKeyRecord(k);
  return rec ? { key: k, rec } : null;
}

const NOKEY = "You have no active key linked. Click **Redeem Key** and paste your key first (get one at /getkey).";

// ---------- aksi ----------
function panel(i) {
  const perms = BigInt(i.member?.permissions || "0");
  if (!(perms & 8n)) return msg("Only administrators can post the panel.");
  return {
    type: 4,
    data: {
      embeds: [{
        color: 0x8b5cf6,
        title: "RIZXENN Premium Panel",
        description:
          "**Redeem Key** to link your key to your Discord account.\n" +
          "**Get Script** to get your loadstring.\n" +
          "**Get Role** to get the **" + ROLE_NAME + "** role (premium keys).\n" +
          "**Reset UID** to move your key to another Roblox account.\n" +
          "**Get Stats** to check your key status.\n" +
          "**Game Status** to see which scripts are working.\n" +
          "**Report Issue** to send a report to staff.\n" +
          "**Go Premium+** to see premium info.\n" +
          "**Open Ticket** to talk to staff privately."
      }],
      components: [
        { type: 1, components: [
          { type: 2, style: 1, label: "Redeem Key", custom_id: "redeem", emoji: { name: "🎟️" } },
          { type: 2, style: 1, label: "Get Script", custom_id: "script", emoji: { name: "📜" } },
          { type: 2, style: 2, label: "Get Role", custom_id: "role", emoji: { name: "🏷️" } },
          { type: 2, style: 4, label: "Reset UID", custom_id: "reset", emoji: { name: "🔄" } },
          { type: 2, style: 3, label: "Get Key", custom_id: "getkey", emoji: { name: "🔑" } }
        ] },
        { type: 1, components: [
          { type: 2, style: 2, label: "Get Stats", custom_id: "stats", emoji: { name: "📊" } },
          { type: 2, style: 2, label: "Game Status", custom_id: "status", emoji: { name: "🎮" } },
          { type: 2, style: 2, label: "Report Issue", custom_id: "report", emoji: { name: "⚠️" } },
          { type: 2, style: 3, label: "Go Premium+", custom_id: "premium", emoji: { name: "💎" } },
          { type: 2, style: 1, label: "Open Ticket", custom_id: "ticket_open", emoji: { name: "🎫" } }
        ] }
      ]
    }
  };
}

async function redeem(did, text) {
  const key = (String(text || "").toUpperCase().replace(/O/g, "0").match(KEY_RE) || [])[0];
  if (!key) return msg("That does not look like a key. Format: `RIZ-XXXX-XXXX-XXXX-XXXX`.");
  const rec = await getKeyRecord(key);
  if (!rec) return msg("Invalid or expired key.");
  const owner = await redis("GET", "kdc:" + key);
  if (owner && owner !== did) return msg("This key is already linked to another Discord account.");
  const ttl = ttlOf(rec);
  const old = await redis("GET", "dc:" + did);
  if (old && old !== key) await redis("DEL", "kdc:" + old);
  await setTtl("kdc:" + key, did, ttl);
  await setTtl("dc:" + did, key, ttl);
  return msg("Key linked to your account ✅\nType: **" + (isPremium(rec) ? "Premium" : "Free") + "**. Use **Get Stats** to see details.");
}

async function stats(did) {
  const m = await myKey(did);
  if (!m) return msg(NOKEY);
  const uid = await redis("GET", "bind:" + m.key);
  const used = Number(await redis("GET", "rst:" + m.key)) || 0;
  return embed({
    title: "Your key",
    fields: [
      { name: "Key", value: "`" + m.key + "`" },
      { name: "Type", value: isPremium(m.rec) ? "Premium" : "Free", inline: true },
      { name: "Time left", value: m.rec.permanent ? "Permanent" : fmt(ttlOf(m.rec)), inline: true },
      { name: "Roblox UID", value: uid ? String(uid) : "Not used yet", inline: true },
      { name: "UID resets", value: used + " / " + RESET_LIMIT, inline: true }
    ]
  });
}

async function resetUid(did) {
  const m = await myKey(did);
  if (!m) return msg(NOKEY);
  const uid = await redis("GET", "bind:" + m.key);
  if (!uid) return msg("Your key is not linked to a Roblox account yet, nothing to reset.");
  const used = Number(await redis("GET", "rst:" + m.key)) || 0;
  if (used >= RESET_LIMIT) return msg("Reset limit reached (" + RESET_LIMIT + "). Please contact staff.");
  await redis("DEL", "bind:" + m.key);
  const ttl = ttlOf(m.rec);
  await redis("INCR", "rst:" + m.key);
  if (ttl) await redis("EXPIRE", "rst:" + m.key, ttl);
  return msg("UID reset ✅ Your key can now be used on another Roblox account.\nResets left: **" + (RESET_LIMIT - used - 1) + "**");
}

// Cari role berdasarkan nama (default "USER PREMIUM"); kalau belum ada, bot membuatnya.
async function resolveRole(guildId, tok) {
  if (process.env.DISCORD_BUYER_ROLE_ID) return process.env.DISCORD_BUYER_ROLE_ID;
  const H = { Authorization: "Bot " + tok };
  const r = await fetch(`https://discord.com/api/v10/guilds/${guildId}/roles`, { headers: H });
  if (!r.ok) return null;
  const roles = await r.json();
  const found = roles.find((x) => String(x.name).toLowerCase() === ROLE_NAME.toLowerCase());
  if (found) return found.id;
  const c = await fetch(`https://discord.com/api/v10/guilds/${guildId}/roles`, {
    method: "POST",
    headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify({ name: ROLE_NAME, color: 0x8b5cf6, hoist: true, mentionable: false })
  });
  return c.ok ? (await c.json()).id : null;
}

async function giveRole(i, did) {
  const m = await myKey(did);
  if (!m) return msg(NOKEY);
  if (!isPremium(m.rec)) return msg("The **" + ROLE_NAME + "** role is only for premium keys.");
  const tok = process.env.DISCORD_BOT_TOKEN;
  if (!tok || !i.guild_id) return msg("Role is not configured yet. Please contact staff.");
  const role = await resolveRole(i.guild_id, tok);
  if (!role) return msg("Could not find or create the **" + ROLE_NAME + "** role (bot needs Manage Roles). Contact staff.");
  const r = await fetch(`https://discord.com/api/v10/guilds/${i.guild_id}/members/${did}/roles/${role}`, {
    method: "PUT",
    headers: { Authorization: "Bot " + tok, "X-Audit-Log-Reason": "Premium key redeemed" }
  });
  return msg(r.ok ? "**" + ROLE_NAME + "** role granted ✅" : "Could not give the role (the bot's role must be above **" + ROLE_NAME + "**). Contact staff.");
}

async function getScript() {
  const flat = (await redis("HGETALL", "cfg:games")) || [];
  const games = [];
  for (let i = 0; i < flat.length; i += 2) {
    try {
      const g = JSON.parse(flat[i + 1]);
      if (g && g.id && g.name && g.raw) games.push(g);
    } catch {}
  }
  games.sort((a, b) => a.name.localeCompare(b.name));
  if (!games.length) return msg("No games are configured yet. Please contact staff.");

  const statusLabel = { working: "Working", update: "Updating", down: "Down" };
  const options = games.slice(0, 25).map((g) => ({
    label: String(g.name).slice(0, 100),
    value: String(g.id).slice(0, 100),
    description: (statusLabel[g.status] || "Working").slice(0, 100)
  }));

  return {
    type: 4,
    data: {
      content: "🎮 **Choose the game you want to get a script for:**",
      flags: 64,
      components: [{
        type: 1,
        components: [{
          type: 3,
          custom_id: "game_script_select",
          placeholder: "Select a game...",
          min_values: 1,
          max_values: 1,
          options
        }]
      }]
    }
  };
}

async function selectedGameScript(i) {
  const id = String(i.data.values?.[0] || "");
  if (!/^[a-z0-9_-]{1,32}$/.test(id)) return msg("Invalid game selection.");
  const raw = await redis("HGET", "cfg:games", id);
  if (!raw) return msg("This game is no longer available. Press **Get Script** again.");

  let game;
  try { game = JSON.parse(raw); } catch {}
  if (!game || !game.name || !game.raw) return msg("Game configuration is invalid. Please contact staff.");
  if (game.status === "update") return msg("**" + String(game.name).slice(0, 100) + "** is currently being updated. Please try again later.");
  if (game.status === "down") return msg("**" + String(game.name).slice(0, 100) + "** is currently unavailable.");

  let url;
  try { url = new URL(game.raw); } catch {}
  if (!url || url.protocol !== "https:" || url.username || url.password) {
    return msg("The script link for this game is invalid. Please contact staff.");
  }

  return msg("✅ **" + String(game.name).slice(0, 100) + " script**\n`loadstring(game:HttpGet(" + JSON.stringify(url.href) + "))()`");
}

async function gameStatus() {
  const flatGames = (await redis("HGETALL", "cfg:games")) || [];
  const icon = { working: "🟢", update: "🟡", down: "🔴" };
  let lines = [];
  for (let i = 0; i < flatGames.length; i += 2) {
    try {
      const g = JSON.parse(flatGames[i + 1]);
      if (g && g.name) lines.push((icon[g.status] || "🟢") + " " + g.name + (g.status && g.status !== "working" ? " (" + g.status + ")" : ""));
    } catch {}
  }
  if (!lines.length) {
    const ids = [];
    let cursor = "0";
    do {
      const r = await redis("SCAN", cursor, "MATCH", "script:*", "COUNT", 500);
      cursor = String(r[0]);
      for (const k of r[1]) ids.push(k.slice(7));
    } while (cursor !== "0");
    ids.sort();
    const flat = (await redis("HGETALL", "cfg:status")) || [];
    const st = {};
    for (let k = 0; k < flat.length; k += 2) st[flat[k]] = flat[k + 1];
    lines = ids.map((id) => (icon[st[id]] || "🟢") + " " + id + (st[id] && st[id] !== "working" ? " (" + st[id] + ")" : ""));
  }
  let description = lines.join("\n") || "No games yet.";
  if (description.length > 3800) description = description.slice(0, 3800) + "\n...";
  return embed({ title: "Game status", description, footer: { text: "🟢 working  🟡 updating  🔴 down" } });
}

async function sendReport(did, v) {
  const hook = process.env.DISCORD_REPORT_WEBHOOK;
  if (!hook) return msg("Reports are not configured yet. Please open a ticket.");
  const cut = (s, n) => String(s || "-").slice(0, n);
  const m = await myKey(did);
  await fetch(hook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      allowed_mentions: { parse: [] },
      embeds: [{
        title: "⚠️ New report", color: 0xfbbf24, timestamp: new Date().toISOString(),
        fields: [
          { name: "From", value: "<@" + did + ">", inline: true },
          { name: "Key type", value: m ? (isPremium(m.rec) ? "Premium" : "Free") : "No key", inline: true },
          { name: "Game / script", value: cut(v.game, 200) },
          { name: "Issue", value: cut(v.desc, 1000) }
        ]
      }]
    })
  });
  return msg("Report sent to staff ✅ Thank you!");
}

// ---------- Open Ticket ----------
const STAFF_ROLE_ID = process.env.DISCORD_STAFF_ROLE_ID || "";
const TICKET_CATEGORY_ID = process.env.DISCORD_TICKET_CATEGORY_ID || "";
const VIEW_SEND_HISTORY = String(1024 + 2048 + 65536);

async function discordApi(tok, method, path, body) {
  const r = await fetch("https://discord.com/api/v10" + path, {
    method,
    headers: { Authorization: "Bot " + tok, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await r.json(); } catch {}
  return { ok: r.ok, status: r.status, data };
}

async function openTicket(i, did) {
  const tok = process.env.DISCORD_BOT_TOKEN;
  if (!did || !i.guild_id) return msg("Tickets only work inside the server.");
  if (!tok) return msg("Tickets are not configured yet. Please contact staff.");

  const existing = await redis("GET", "ticket:" + did);
  if (existing) {
    const check = await discordApi(tok, "GET", "/channels/" + existing);
    if (check.ok) return msg("You already have an open ticket: <#" + existing + ">");
    await redis("DEL", "ticket:" + did);
    await redis("DEL", "ticket:chan:" + existing);
  }

  const username = String(i.member?.user?.username || "member").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 80) || "member";
  const overwrites = [
    { id: i.guild_id, type: 0, deny: "1024" },
    { id: did, type: 1, allow: VIEW_SEND_HISTORY }
  ];
  if (STAFF_ROLE_ID) overwrites.push({ id: STAFF_ROLE_ID, type: 0, allow: VIEW_SEND_HISTORY });

  const created = await discordApi(tok, "POST", "/guilds/" + i.guild_id + "/channels", {
    name: "ticket-" + username,
    type: 0,
    topic: "Support ticket for <@" + did + ">",
    parent_id: TICKET_CATEGORY_ID || undefined,
    permission_overwrites: overwrites
  });
  if (!created.ok || !created.data?.id) {
    return msg("Could not create your ticket (bot needs **Manage Channels**). Please contact staff.");
  }

  const channelId = created.data.id;
  await redis("SET", "ticket:" + did, channelId);
  await redis("SET", "ticket:chan:" + channelId, did);

  await discordApi(tok, "POST", "/channels/" + channelId + "/messages", {
    content: "<@" + did + ">" + (STAFF_ROLE_ID ? " <@&" + STAFF_ROLE_ID + ">" : "") +
      "\n🎫 **Support ticket opened.** Describe your issue here and staff will help you.\nPress **Close Ticket** when you are done.",
    allowed_mentions: { users: [did], roles: STAFF_ROLE_ID ? [STAFF_ROLE_ID] : [] },
    components: [{ type: 1, components: [
      { type: 2, style: 4, label: "Close Ticket", custom_id: "ticket_close", emoji: { name: "🔒" } }
    ] }]
  });

  return msg("🎫 Your ticket is open: <#" + channelId + ">");
}

function canCloseTicket(i, did, ownerId) {
  if (did && did === ownerId) return true;
  const perms = BigInt(i.member?.permissions || "0");
  if (perms & 8n) return true;
  if (STAFF_ROLE_ID && (i.member?.roles || []).includes(STAFF_ROLE_ID)) return true;
  return false;
}

async function closeTicket(i, did, confirmed) {
  const channelId = i.channel_id;
  const ownerId = channelId ? await redis("GET", "ticket:chan:" + channelId) : null;
  if (!ownerId) return msg("This channel is not a ticket.");
  if (!canCloseTicket(i, did, ownerId)) return msg("Only the ticket owner or staff can close this ticket.");

  if (!confirmed) {
    return {
      type: 4,
      data: {
        content: "⚠️ Close this ticket? The channel will be deleted.",
        flags: 64,
        components: [{ type: 1, components: [
          { type: 2, style: 4, label: "Yes, close ticket", custom_id: "ticket_close_confirm", emoji: { name: "🔒" } }
        ] }]
      }
    };
  }

  const tok = process.env.DISCORD_BOT_TOKEN;
  if (!tok) return msg("Tickets are not configured yet. Please contact staff.");
  await redis("DEL", "ticket:" + ownerId);
  await redis("DEL", "ticket:chan:" + channelId);
  const deleted = await discordApi(tok, "DELETE", "/channels/" + channelId);
  return msg(deleted.ok ? "Ticket closed ✅" : "Could not delete the channel (bot needs **Manage Channels**).");
}

async function route(i, req) {
  if (i.type === 1) return { type: 1 };
  const did = i.member?.user?.id || i.user?.id;

  if (i.type === 2) return i.data.name === "panel" ? panel(i) : msg("Unknown command.");

  if (i.type === 3) {
    switch (i.data.custom_id) {
      case "getkey": {
        if (!did) return msg("Could not identify your Discord account.");
        const token = crypto.randomBytes(16).toString("hex");
        await redis("SET", "getkey:token:" + token, JSON.stringify({ discordId: did, createdAt: Date.now() }), "EX", 1800);
        const base = String(process.env.PUBLIC_BASE_URL || "https://rizxenn-code-rizxenn.vercel.app").replace(/\/$/, "");
        return msg("Your personal Get Key link (valid for 30 minutes):\n" + base + "/getkey?t=" + token + "\n\nComplete the verification link to receive your key.");
      }
      case "redeem": return modal("m_redeem", "Redeem Key", [{ id: "key", label: "Your key", ph: "RIZ-XXXX-XXXX-XXXX-XXXX", max: 40 }]);
      case "script": return getScript();
      case "game_script_select": return selectedGameScript(i);
      case "role": return giveRole(i, did);
      case "reset": return resetUid(did);
      case "stats": return stats(did);
      case "status": return gameStatus();
      case "report": return modal("m_report", "Report Issue", [
        { id: "game", label: "Game / script", ph: "Which one is broken?", max: 100 },
        { id: "desc", label: "What happened?", long: true, max: 800 }
      ]);
      case "ticket_open": return openTicket(i, did);
      case "ticket_close": return closeTicket(i, did, false);
      case "ticket_close_confirm": return closeTicket(i, did, true);
      case "premium": return msg(process.env.PREMIUM_INFO || "**Premium** keys last longer and have no ads. Open a ticket in the support channel to buy.");
      default: return msg("Unknown button.");
    }
  }

  if (i.type === 5) {
    const v = values(i);
    if (i.data.custom_id === "m_redeem") return redeem(did, v.key);
    if (i.data.custom_id === "m_report") return sendReport(did, v);
  }
  return msg("Unsupported action.");
}

export default async function handler(req, res) {
  const pub = String(process.env.DISCORD_PUBLIC_KEY || "").trim();

  if (req.method !== "POST") {
    // diagnosa aman (hanya boolean/panjang, tanpa rahasia): /api/discord?debug=1
    if (req.method === "GET" && req.query?.debug === "1") {
      let last = null;
      try { last = JSON.parse(await redis("GET", "dbg:discord")); } catch {}
      return res.status(200).json({
        publicKeySet: !!pub,
        publicKeyLooksValid: /^[0-9a-fA-F]{64}$/.test(pub),
        publicKeyLength: pub.length,
        botTokenSet: !!process.env.DISCORD_BOT_TOKEN,
        appIdSet: !!process.env.DISCORD_APP_ID,
        lastRequest: last
      });
    }
    return res.status(405).send("Method not allowed");
  }

  const { raw, fallback } = await readRaw(req);
  const sig = String(req.headers["x-signature-ed25519"] || "");
  const ts = String(req.headers["x-signature-timestamp"] || "");
  const ok = verifySig(raw, sig, ts, pub);
  try {
    await redis("SET", "dbg:discord", JSON.stringify({ at: new Date().toISOString(), verified: ok, rawLength: raw.length, usedParsedBodyFallback: fallback, signatureLength: sig.length, timestampLength: ts.length, publicKeyLength: pub.length }), "EX", 3600);
  } catch {}
  if (!ok) return res.status(401).send("invalid request signature");

  let i;
  try { i = JSON.parse(raw); } catch { return res.status(400).send("bad request"); }
  try {
    return res.status(200).json(await route(i, req));
  } catch (e) {
    return res.status(200).json(msg("Something went wrong, please try again."));
  }
}
