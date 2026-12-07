// Refresh from Gmail: finds "thanks for applying" emails for applications sent outside the tracker.
//   GET  /api/inbox                  last refresh and whether Gmail is connected (signed in)
//   POST /api/inbox?action=refresh   scan Gmail now (signed in)
// New confirmations are added as Applied, dated by the email. A matching Saved application is
// moved to Applied. Each email is only ever used once, so deleted entries don't come back.
import { randomUUID } from "node:crypto";
import { missingSetup, redis, send, currentUser, cleanApplication } from "../lib/core.js";
import { gmailConfig, fetchConfirmations, readApplication, findMatch } from "../lib/inbox.js";

const APPS = "applications";
const META = "inbox:meta";
const SEEN = "inbox:seen";
const GAP = 60 * 1000;              // a scan that started this recently is still running
const FIRST_DAYS = 60;              // the first scan looks this far back
const OVERLAP = 2 * 86400000;       // Gmail searches by whole days, so look back a little further
const SEEN_DAYS = 120;

const parse = (v) => (typeof v === "string" ? JSON.parse(v) : v);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

async function scan(db) {
  const meta = parse(await db.get(META)) || {};
  if (meta.running && Date.now() - meta.running < GAP) return { status: 429, body: { error: "busy" } };
  await db.set(META, JSON.stringify({ ...meta, running: Date.now() }));

  try {
    const seenMap = parse(await db.get(SEEN)) || {};
    const since = meta.lastRun ? meta.lastRun - OVERLAP : Date.now() - FIRST_DAYS * 86400000;
    const emails = await fetchConfirmations(since, new Set(Object.keys(seenMap)));

    const all = (await db.hgetall(APPS)) || {};
    const apps = Object.entries(all).map(([id, v]) => ({ ...parse(v), id }));
    const writes = {};
    const added = [], updated = [];

    for (const mail of emails) {
      seenMap[mail.id] = mail.date;
      const found = readApplication(mail);
      if (!found) continue;
      const date = day(mail.date);
      const match = findMatch(apps, found);
      if (match) {
        if (match.status !== "saved") continue;
        const { id, ...rest } = match;
        const app = cleanApplication({
          ...rest,
          status: "applied",
          applied: rest.applied || date,
          history: [...(rest.history || []), { s: "applied", d: date }],
        });
        if (!app) continue;
        writes[id] = JSON.stringify(app);
        Object.assign(match, app);
        updated.push({ id, company: app.company, role: app.role });
        continue;
      }
      const id = randomUUID();
      const app = cleanApplication({
        company: found.company,
        role: found.role || "Role not stated in email",
        source: found.source,
        status: "applied",
        applied: date,
        history: [{ s: "applied", d: date }],
        notes: `Found in Gmail: "${mail.subject}" from ${mail.fromAddress}`,
        created: mail.date,
      });
      if (!app) continue;
      writes[id] = JSON.stringify(app);
      apps.push({ ...app, id });
      added.push({ id, company: app.company, role: app.role });
    }

    if (Object.keys(writes).length) await db.hset(APPS, writes);
    const cutoff = Date.now() - SEEN_DAYS * 86400000;
    for (const [k, t] of Object.entries(seenMap)) if (t < cutoff) delete seenMap[k];
    await db.set(SEEN, JSON.stringify(seenMap));

    const done = { lastRun: Date.now(), checked: emails.length, added: added.length, updated: updated.length };
    await db.set(META, JSON.stringify(done));
    return { status: 200, body: { ...done, items: { added, updated } } };
  } catch (err) {
    await db.set(META, JSON.stringify({ ...meta, running: 0 }));
    throw err;
  }
}

export default async function handler(req, res) {
  const missing = missingSetup();
  if (missing.length) return send(res, 503, { error: "setup", missing });

  try {
    if (!(await currentUser(req))) return send(res, 401, { error: "signed_out" });
    const db = redis();
    const { user, pass } = gmailConfig();
    const connected = !!(user && pass);

    if (req.method === "GET") {
      const meta = parse(await db.get(META)) || {};
      return send(res, 200, { connected, lastRun: meta.lastRun || 0 });
    }
    if (req.method !== "POST") return send(res, 405, { error: "method" });
    if (new URL(req.url, "http://x").searchParams.get("action") !== "refresh") return send(res, 404, { error: "unknown" });
    if (!connected) return send(res, 503, { error: "gmail_setup" });

    try {
      const r = await scan(db);
      return send(res, r.status, r.body);
    } catch (err) {
      const auth = err && (err.authenticationFailed || /auth|credentials|login/i.test(`${err.responseText || ""} ${err.message || ""}`));
      console.error("inbox scan error", err);
      return send(res, auth ? 502 : 500, { error: auth ? "gmail_auth" : "server" });
    }
  } catch (err) {
    console.error("inbox error", err);
    return send(res, 500, { error: "server" });
  }
}
