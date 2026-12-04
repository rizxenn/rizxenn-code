import { rateLimit, checkKey, redis } from "./_lib.js";

function deny(res, status, msg) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  return res.status(status).send(msg);
}

// Fallback: ambil script dari Gist (hasil generator)
async function fromGist(id) {
  const r = await fetch(`https://api.github.com/gists/${id}`, {
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    }
  });
  if (!r.ok) return null;
  const data = await r.json();
  const file = Object.values(data.files || {})[0];
  return file?.content || null;
}

export default async function handler(req, res) {
  try {
    if (!(await rateLimit(req, "raw", 20))) return deny(res, 429, "Terlalu banyak percobaan");

    const id = String(req.query.id || "main").toLowerCase();
    if (!/^[a-z0-9_-]{1,32}$/.test(id)) return deny(res, 404, "Not found");

    const c = await checkKey(req.query.key, req.query.uid);
    if (!c.ok) return deny(res, 403, c.message);

    // 1) script manual dari Redis (web admin), 2) fallback ke Gist (generator)
    let src = await redis("GET", "script:" + id);
    if (!src && /^[a-f0-9]{20,32}$/.test(id)) src = await fromGist(id);
    if (!src) return deny(res, 404, "Script tidak ditemukan");

    return deny(res, 200, src);
  } catch (e) {
    return deny(res, 500, "Server error: " + (e && e.message));
  }
}
