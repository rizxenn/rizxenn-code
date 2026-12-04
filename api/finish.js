import { redis, KEY_TTL, MIN_SECONDS, cookies, safeEqual } from "./_lib.js";

export default async function handler(req, res) {
  const go = (to) => { res.statusCode = 302; res.setHeader("Location", to); res.end(); };
  const fail = (m) => go("/claim?err=" + encodeURIComponent(m));
  try {
    const sid = cookies(req).sid;
    if (!sid || !/^[0-9a-f]{32}$/.test(sid)) return fail("Session not found. Start from the Get Key page.");
    const raw = await redis("GET", "sess:" + sid);
    if (!raw) return fail("Session expired. Please start again from the Get Key page.");
    const s = JSON.parse(raw);

    // Anti-bypass mode: requires a one-time token that only exists in the LootLabs destination link
    if (process.env.LOOTLABS_API_TOKEN) {
      const t = String(req.query?.t || "");
      if (!s.finishToken || !t || !safeEqual(t, s.finishToken)) {
        return fail("Verification failed. Complete the LootLabs link from the Get Key page.");
      }
    }

    const need = process.env.REQUIRED_REFERER;
    if (need && !String(req.headers.referer || "").includes(need)) {
      return fail("Link verification failed. Complete all steps in the link.");
    }
    if ((Date.now() - s.startedAt) / 1000 < MIN_SECONDS) {
      return fail("Too fast. Please complete the steps in the link first.");
    }

    s.verified = true;
    s.finishToken = null; // token is single-use
    await redis("SET", "sess:" + sid, JSON.stringify(s), "EX", s.key ? KEY_TTL + 3600 : 3600);
    return go("/claim");
  } catch (e) {
    return fail("A server error occurred");
  }
}
