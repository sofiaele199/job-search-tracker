// Shared helpers for the API functions: storage, sessions, email and responses.
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { Redis } from "@upstash/redis";

const SESSION_DAYS = 30;
export const COOKIE = "js_session";

// ---------- configuration ----------
export function config() {
  const env = process.env;
  return {
    allowedEmail: (env.ALLOWED_EMAIL || "").trim().toLowerCase(),
    resendKey: (env.RESEND_API_KEY || "").trim().replace(/^["']|["']$/g, ""),
    emailFrom: (env.EMAIL_FROM || "").trim() || "Job Search <onboarding@resend.dev>",
    redisUrl: env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || "",
    redisToken: env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || "",
  };
}

export function missingSetup() {
  const c = config();
  const missing = [];
  if (!c.redisUrl || !c.redisToken) missing.push("storage");
  if (!c.allowedEmail) missing.push("ALLOWED_EMAIL");
  if (!c.resendKey) missing.push("RESEND_API_KEY");
  return missing;
}

// ---------- storage ----------
// Every key gets this prefix, so the tracker can share a database with other apps
// without ever touching their data.
const PREFIX = "jobsearch:";
const METHODS = ["get", "set", "del", "incr", "expire", "hgetall", "hset", "hdel", "hexists", "hlen"];
let client = null;
export function redis() {
  if (!client) {
    const base = globalThis.__jsTestRedis // local tests only
      || new Redis({ url: config().redisUrl, token: config().redisToken });
    client = Object.fromEntries(METHODS.map((m) => [m, (key, ...rest) => base[m](PREFIX + key, ...rest)]));
  }
  return client;
}

// ---------- small utilities ----------
export const sha = (s) => createHash("sha256").update(String(s)).digest("hex");

export function sameHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export const newCode = () => String(randomInt(0, 1000000)).padStart(6, "0");
export const newToken = () => randomBytes(32).toString("base64url");

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body ?? {}));
}

export function readBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === "string") {
    try { return JSON.parse(b); } catch { return {}; }
  }
  return typeof b === "object" ? b : {};
}

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// ---------- sessions ----------
export async function startSession(res, email) {
  const token = newToken();
  await redis().set(`sess:${sha(token)}`, email, { ex: SESSION_DAYS * 86400 });
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`
  );
}

export async function endSession(req, res) {
  const token = cookies(req)[COOKIE];
  if (token) await redis().del(`sess:${sha(token)}`);
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
}

// Returns the signed-in email, or null.
export async function currentUser(req) {
  const token = cookies(req)[COOKIE];
  if (!token || token.length > 100) return null;
  const email = await redis().get(`sess:${sha(token)}`);
  const allowed = config().allowedEmail;
  return email && email === allowed ? email : null;
}

// ---------- email ----------
export async function sendCodeEmail(to, code) {
  if (globalThis.__jsTestMail) return globalThis.__jsTestMail(to, code); // local tests only
  const c = config();
  const html = `<div style="font-family:Helvetica,Arial,sans-serif;color:#141414;max-width:420px">
    <p style="font-size:15px;margin:0 0 16px">Your sign-in code for Job Search:</p>
    <p style="font-size:34px;letter-spacing:6px;font-weight:600;margin:0 0 16px">${code}</p>
    <p style="font-size:13px;color:#6a6a66;margin:0">It expires in 10 minutes. If you didn't ask for it, you can ignore this email.</p></div>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${c.resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: c.emailFrom,
      to: [to],
      subject: `${code} is your Job Search code`,
      html,
      text: `Your sign-in code for Job Search: ${code}\nIt expires in 10 minutes.`,
    }),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => "");
    throw new Error(`Resend ${r.status}: ${detail.slice(0, 300)}`);
  }
}

// ---------- application records ----------
export const STATUSES = ["saved", "applied", "screening", "interviewing", "offer", "rejected", "noreply", "withdrawn"];
const TEXT_FIELDS = {
  company: 120, role: 140, location: 100, workType: 20, source: 40, salary: 60,
  contact: 100, email: 140, nextStep: 120, link: 500, notes: 4000,
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const validId = (id) => typeof id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(id);

// Keeps only known fields, trimmed and capped, so the database never holds junk.
export function cleanApplication(input) {
  const a = {};
  for (const [k, max] of Object.entries(TEXT_FIELDS)) {
    a[k] = typeof input[k] === "string" ? input[k].trim().slice(0, max) : "";
  }
  if (!a.company || !a.role) return null;
  a.status = STATUSES.includes(input.status) ? input.status : "applied";
  a.applied = DATE.test(input.applied || "") ? input.applied : "";
  a.nextDate = DATE.test(input.nextDate || "") ? input.nextDate : "";
  a.history = (Array.isArray(input.history) ? input.history : [])
    .filter((h) => h && STATUSES.includes(h.s) && DATE.test(h.d || ""))
    .slice(-100)
    .map((h) => ({ s: h.s, d: h.d }));
  a.archived = input.archived === true;
  a.created = Number.isFinite(input.created) ? input.created : Date.now();
  a.updated = Date.now();
  return a;
}
