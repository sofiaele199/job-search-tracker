// Discover: job matches to review.
//   GET  /api/discover                        leads, watchlist and last run (signed in)
//   GET  /api/discover?cron=1                 daily refresh, called by Vercel Cron
//   POST /api/discover?action=refresh         refresh now (signed in)
//   POST /api/discover?action=status {id, status, appId}   approve, pass or restore a lead
//   POST /api/discover?action=watch  {watch:[{ats,slug,name}]}  companies to watch
import { missingSetup, redis, send, readBody, currentUser } from "../lib/core.js";
import { findJobs, DEFAULT_WATCHLIST, LOCATION } from "../lib/discover.js";

const LEADS = "leads";
const META = "discover:meta";
const WATCH = "discover:watch";
const CRON_GAP = 3 * 3600 * 1000;     // automatic runs at most every 3 hours
const MANUAL_GAP = 10 * 60 * 1000;    // "Find new jobs" at most every 10 minutes
const KEEP_DAYS = 45;

const parse = (v) => (typeof v === "string" ? JSON.parse(v) : v);

async function watchlist(db) {
  const w = await db.get(WATCH);
  const list = w ? parse(w) : DEFAULT_WATCHLIST;
  return Array.isArray(list) ? list : DEFAULT_WATCHLIST;
}

async function allLeads(db) {
  const all = (await db.hgetall(LEADS)) || {};
  return Object.entries(all).map(([id, v]) => ({ ...parse(v), id }));
}

async function run(db, gap) {
  const meta = parse(await db.get(META)) || {};
  if (meta.lastRun && Date.now() - meta.lastRun < gap) return { skipped: true, meta };
  meta.lastRun = Date.now();
  await db.set(META, JSON.stringify(meta));

  const { leads, report } = await findJobs(await watchlist(db));
  const existing = new Map((await allLeads(db)).map((l) => [l.id, l]));
  const now = Date.now();
  const writes = {};
  let added = 0;
  for (const lead of leads) {
    const prev = existing.get(lead.id);
    if (!prev) added++;
    writes[lead.id] = JSON.stringify({
      ...lead,
      status: prev?.status || "new",
      appId: prev?.appId || "",
      found: prev?.found || now,
      seen: now,
    });
  }
  if (Object.keys(writes).length) await db.hset(LEADS, writes);
  // Tidy up. Unreviewed matches that a working source no longer lists (closed, or no longer a fit)
  // are removed; passed ones go after a while. Approved ones always stay.
  const fresh = new Set(leads.map((l) => l.id));
  const okFeeds = new Set(Object.entries(report).filter(([, v]) => !v.error).map(([k]) => k));
  for (const l of existing.values()) {
    if (l.status === "approved" || fresh.has(l.id)) continue;
    const gone = l.status === "new" && (!l.feed || okFeeds.has(l.feed));
    if (gone || now - (l.seen || l.found || 0) > KEEP_DAYS * 86400000) await db.hdel(LEADS, l.id);
  }
  const done = { lastRun: now, added, report };
  await db.set(META, JSON.stringify(done));
  return { skipped: false, meta: done };
}

export default async function handler(req, res) {
  const missing = missingSetup();
  if (missing.length) return send(res, 503, { error: "setup", missing });
  const q = new URL(req.url, "http://x").searchParams;
  const db = redis();

  try {
    if (req.method === "GET" && q.get("cron")) {
      const r = await run(db, CRON_GAP);
      return send(res, 200, { ok: true, skipped: r.skipped });
    }

    if (!(await currentUser(req))) return send(res, 401, { error: "signed_out" });

    if (req.method === "GET") {
      const [leads, watch, meta] = await Promise.all([allLeads(db), watchlist(db), db.get(META)]);
      leads.sort((a, b) => b.score - a.score || b.posted - a.posted);
      return send(res, 200, { leads, watch, meta: parse(meta) || {}, location: LOCATION });
    }
    if (req.method !== "POST") return send(res, 405, { error: "method" });
    const action = q.get("action");
    const body = readBody(req);

    if (action === "refresh") {
      const r = await run(db, MANUAL_GAP);
      return send(res, r.skipped ? 429 : 200, r);
    }

    if (action === "status") {
      if (typeof body.id !== "string" || !/^[a-f0-9]{20}$/.test(body.id)) return send(res, 400, { error: "id" });
      if (!["new", "approved", "passed"].includes(body.status)) return send(res, 400, { error: "status" });
      const cur = await db.hgetall(LEADS).then((all) => all && all[body.id]);
      if (!cur) return send(res, 404, { error: "not_found" });
      const lead = { ...parse(cur), status: body.status, reviewed: Date.now() };
      if (typeof body.appId === "string" && /^[A-Za-z0-9-]{1,64}$/.test(body.appId)) lead.appId = body.appId;
      await db.hset(LEADS, { [body.id]: JSON.stringify(lead) });
      return send(res, 200, { lead: { ...lead, id: body.id } });
    }

    if (action === "watch") {
      const list = (Array.isArray(body.watch) ? body.watch : [])
        .filter((w) => w && ["greenhouse", "lever", "ashby"].includes(w.ats) && /^[A-Za-z0-9._-]{1,80}$/.test(w.slug || ""))
        .slice(0, 40)
        .map((w) => ({ ats: w.ats, slug: w.slug, name: String(w.name || w.slug).trim().slice(0, 80) }));
      await db.set(WATCH, JSON.stringify(list));
      return send(res, 200, { watch: list });
    }

    return send(res, 404, { error: "unknown" });
  } catch (err) {
    console.error("discover error", err);
    return send(res, 500, { error: "server" });
  }
}
