export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
      return res.status(500).json({ error: "GitHub token is not configured" });
    }

    const { code, filename } = req.body || {};
    if (!code || typeof code !== "string") {
      return res.status(400).json({ error: "Lua code must not be empty" });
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
      return res.status(response.status).json({ error: data.message || "Failed to create Gist" });
    }

    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const rawUrl = `https://${host}/r/${data.id}`;

    return res.status(200).json({
      success: true,
      gistUrl: data.html_url,
      rawUrl,
      // the player fills in script_key with their own key before running
      loadstring: `script_key="ENTER_YOUR_KEY"\nloadstring(game:HttpGet("${rawUrl}?key="..script_key.."&uid="..game:GetService("Players").LocalPlayer.UserId))()`
    });
  } catch (error) {
    return res.status(500).json({ error: "A server error occurred" });
  }
}
