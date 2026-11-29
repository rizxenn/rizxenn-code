function obfuscateLuaUtf8(source) {
  // Simple byte-string concealment, not strong encryption.
  const bytes = Array.from(new TextEncoder().encode(source));
  if (!bytes.length) return source;
  const parts = [];
  for (let i = 0; i < bytes.length; i += 80) {
    parts.push("string.char(" + bytes.slice(i, i + 80).join(",") + ")");
  }
  return "local s = " + parts.join(" .. ") +
    "\nlocal f = loadstring or load\nif not f then error('loadstring/load is unavailable') end\nf(s)()";
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }

  try {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
      return res.status(503).json({
        error: "GitHub belum dikonfigurasi. Tambahkan GITHUB_TOKEN di Vercel Project Settings > Environment Variables."
      });
    }

    const body = req.body || {};
    const code = body.code;
    const filename = body.filename;
    if (typeof code !== "string" || !code.trim()) {
      return res.status(400).json({ error: "Script Lua tidak boleh kosong." });
    }
    if (code.length > 500000) {
      return res.status(413).json({ error: "Script terlalu besar. Maksimal 500 KB." });
    }

    const safeName = String(filename || "script.lua")
      .replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "script.lua";

    const response = await fetch("https://api.github.com/gists", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "Loadstring-Generator"
      },
      body: JSON.stringify({
        description: "Created with Loadstring Generator",
        public: false,
        files: { [safeName]: { content: obfuscateLuaUtf8(code) } }
      })
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({
        error: data.message || "GitHub menolak pembuatan Gist. Periksa token dan izinnya."
      });
    }

    const file = data.files && data.files[safeName];
    if (!file || !file.raw_url) {
      return res.status(502).json({ error: "GitHub tidak mengembalikan Raw URL." });
    }

    return res.status(200).json({
      gistUrl: data.html_url,
      rawUrl: file.raw_url,
      loadstring: `loadstring(game:HttpGet("${file.raw_url}"))()`
    });
  } catch (error) {
    return res.status(500).json({ error: "Server gagal memproses permintaan." });
  }
};
