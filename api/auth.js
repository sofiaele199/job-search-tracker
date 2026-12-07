// Sign-in by email code.
//   POST /api/auth?action=request  {email}        sends a 6-digit code
//   POST /api/auth?action=verify   {email, code}  signs in and sets the session cookie
//   POST /api/auth?action=logout                  signs out
//   GET  /api/auth?action=me                      who is signed in
import {
  config, missingSetup, redis, send, readBody, sha, sameHex, newCode,
  sendCodeEmail, startSession, endSession, currentUser,
} from "../lib/core.js";

const CODE_TTL = 600;       // code lasts 10 minutes
const MAX_TRIES = 5;        // wrong guesses allowed per code
const MAX_SENDS = 5;        // codes per 15 minutes

export default async function handler(req, res) {
  const missing = missingSetup();
  if (missing.length) return send(res, 503, { error: "setup", missing });

  const action = new URL(req.url, "http://x").searchParams.get("action");
  const db = redis();

  try {
    if (action === "me" && req.method === "GET") {
      const email = await currentUser(req);
      return email ? send(res, 200, { email }) : send(res, 401, { error: "signed_out" });
    }

    if (req.method !== "POST") return send(res, 405, { error: "method" });
    const body = readBody(req);
    const email = String(body.email || "").trim().toLowerCase();

    if (action === "request") {
      if (!email || email.length > 200) return send(res, 400, { error: "email" });
      const sends = await db.incr("otp:sends");
      if (sends === 1) await db.expire("otp:sends", 900);
      if (sends > MAX_SENDS) return send(res, 429, { error: "too_many" });
      // Only the allowed address ever gets a code. Others get the same answer, so the page reveals nothing.
      if (email === config().allowedEmail) {
        const code = newCode();
        await db.set("otp:code", `h:${sha(`${email}:${code}`)}`, { ex: CODE_TTL });
        await db.del("otp:tries");
        try {
          await sendCodeEmail(email, code);
        } catch (err) {
          console.error("email send failed", err);
          return send(res, 502, { error: "email_failed" });
        }
      }
      return send(res, 200, { ok: true });
    }

    if (action === "verify") {
      const code = String(body.code || "").replace(/\D/g, "");
      if (!email || code.length !== 6) return send(res, 400, { error: "code" });
      const stored = await db.get("otp:code");
      if (!stored) return send(res, 400, { error: "expired" });
      const tries = await db.incr("otp:tries");
      if (tries === 1) await db.expire("otp:tries", CODE_TTL);
      if (tries > MAX_TRIES) {
        await db.del("otp:code");
        return send(res, 429, { error: "too_many" });
      }
      if (email !== config().allowedEmail || !sameHex(String(stored).slice(2), sha(`${email}:${code}`))) {
        return send(res, 400, { error: "wrong" });
      }
      await db.del("otp:code");
      await db.del("otp:tries");
      await startSession(res, email);
      return send(res, 200, { email });
    }

    if (action === "logout") {
      await endSession(req, res);
      return send(res, 200, { ok: true });
    }

    return send(res, 404, { error: "unknown" });
  } catch (err) {
    console.error("auth error", err);
    return send(res, 500, { error: "server" });
  }
}
