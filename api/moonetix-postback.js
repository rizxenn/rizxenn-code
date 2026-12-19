import crypto from "node:crypto";
import { redis, KEY_TTL, genKey, bump, logEvent } from "./_lib.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).send("Method not allowed");
  try {
    const tx = String(req.query?.transaction_id || "");
    const userId = String(req.query?.user_id || "");
    const reward = String(req.query?.reward || "");
    const status = String(req.query?.status || "");
    const given = String(req.query?.hash || "");
    const secret = process.env.MOONETIX_POSTBACK_KEY;
    if (!secret || !/^[A-Za-z0-9._@:+-]{1,100}$/.test(userId) || !tx || tx.length > 200 || !/^(1|2)$/.test(status) || !/^[0-9]+(?:\.[0-9]+)?$/.test(reward)) {
      return res.status(400).send("Invalid postback");
    }
    const expected = crypto.createHmac("sha256", secret).update(`${tx}:${userId}:${reward}:${status}`).digest("hex");
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(403).send("Invalid signature");

    const sessionRaw = await redis("GET", "sess:" + userId);
    if (!sessionRaw) return res.status(200).send("Session expired; ignored");
    const session = JSON.parse(sessionRaw);
    const txKey = "moon:tx:" + tx;

    if (status === "2") {
      const prior = await redis("GET", txKey);
      if (prior === "1") {
        await redis("SET", txKey, "2", "EX", 60 * 60 * 24 * 90);
        if (session.key) {
          await redis("DEL", "key:" + session.key, "bind:" + session.key);
          session.key = null;
          session.verified = false;
          await redis("SET", "sess:" + userId, JSON.stringify(session), "EX", 3600);
        }
        await logEvent("moonetix_reversed", { transactionId: tx });
      } else if (!prior) {
        await redis("SET", txKey, "2", "EX", 60 * 60 * 24 * 90);
      }
      return res.status(200).send("OK");
    }

    const claimed = await redis("SET", txKey, "1", "NX", "EX", 60 * 60 * 24 * 90);
    if (claimed !== "OK") return res.status(200).send("Duplicate or already reversed");
    if (!session.key) {
      const key = genKey();
      const expiresAt = Date.now() + KEY_TTL * 1000;
      await redis("SET", "key:" + key, JSON.stringify({ createdAt: Date.now(), expiresAt }), "EX", KEY_TTL);
      session.key = key;
      session.verified = true;
      session.moonetixTransaction = tx;
      await redis("SET", "sess:" + userId, JSON.stringify(session), "EX", KEY_TTL + 3600);
      await bump("key");
      await logEvent("moonetix_key_issued", { transactionId: tx });
    }
    return res.status(200).send("OK");
  } catch (e) {
    return res.status(500).send("Server error");
  }
}
