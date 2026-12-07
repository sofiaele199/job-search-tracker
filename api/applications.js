// Your saved applications. Every call requires the signed-in session.
//   GET    /api/applications          all applications
//   PUT    /api/applications  {id,…}  create or replace one
//   DELETE /api/applications?id=…     delete one
import { missingSetup, redis, send, readBody, currentUser, cleanApplication, validId } from "../lib/core.js";

const KEY = "applications";
const MAX_ITEMS = 2000;

export default async function handler(req, res) {
  const missing = missingSetup();
  if (missing.length) return send(res, 503, { error: "setup", missing });

  try {
    if (!(await currentUser(req))) return send(res, 401, { error: "signed_out" });
    const db = redis();

    if (req.method === "GET") {
      const all = (await db.hgetall(KEY)) || {};
      const items = Object.entries(all).map(([id, v]) => ({ ...(typeof v === "string" ? JSON.parse(v) : v), id }));
      items.sort((a, b) => (b.updated || 0) - (a.updated || 0));
      return send(res, 200, { items });
    }

    if (req.method === "PUT") {
      const body = readBody(req);
      if (!validId(body.id)) return send(res, 400, { error: "id" });
      const app = cleanApplication(body);
      if (!app) return send(res, 400, { error: "company_and_role_required" });
      const exists = await db.hexists(KEY, body.id);
      if (!exists && (await db.hlen(KEY)) >= MAX_ITEMS) return send(res, 400, { error: "full" });
      await db.hset(KEY, { [body.id]: JSON.stringify(app) });
      return send(res, 200, { item: { ...app, id: body.id } });
    }

    if (req.method === "DELETE") {
      const id = new URL(req.url, "http://x").searchParams.get("id");
      if (!validId(id)) return send(res, 400, { error: "id" });
      await db.hdel(KEY, id);
      return send(res, 200, { ok: true });
    }

    return send(res, 405, { error: "method" });
  } catch (err) {
    console.error("applications error", err);
    return send(res, 500, { error: "server" });
  }
}
