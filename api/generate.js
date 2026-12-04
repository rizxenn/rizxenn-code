export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
      return res.status(500).json({ error: "GitHub token belum dikonfigurasi" });
    }

    const { code, filename } = req.body || {};
    if (!code || typeof code !== "string") {
      return res.status(400).json({ error: "Kode Lua tidak boleh kosong" });
    }

    const safeName = String(filename || "script.lua")
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .slice(0, 100);

    const response = await fetch("https://api.github.com/gists", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28"
      },
      body: JSON.stringify({
        description: "Generated Lua Script",
        public: false,
        files: { [safeName]: { content: code } }
      })
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.message || "Gagal membuat Gist" });
    }

    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const rawUrl = `https://${host}/r/${data.id}`;

    return res.status(200).json({
      success: true,
      gistUrl: data.html_url,
      rawUrl,
      // pemain isi script_key dengan key miliknya sebelum menjalankan
      loadstring: `script_key="ISI_KEY_KAMU"\nloadstring(game:HttpGet("${rawUrl}?key="..script_key.."&uid="..game:GetService("Players").LocalPlayer.UserId))()`
    });
  } catch (error) {
    return res.status(500).json({ error: "Terjadi kesalahan pada server" });
  }
}
