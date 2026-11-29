export default async function handler(req, res) {
  const id = String(req.query.id || "");
  if (!/^[0-9a-f]{20,40}$/i.test(id)) {
    return res.status(400).send("-- invalid id");
  }
  const r = await fetch(`https://api.github.com/gists/${id}`, {
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    }
  });
  if (!r.ok) return res.status(404).send("-- not found");
  const g = await r.json();
  const f = Object.values(g.files)[0];
  let content = f.content;
  if (f.truncated) content = await (await fetch(f.raw_url)).text();
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "s-maxage=60");
  return res.status(200).send(content);
}
