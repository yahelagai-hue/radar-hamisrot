import { getStore } from "@netlify/blobs";
import type { Config } from "@netlify/functions";

// Tiny document store for "Radar HaMisrot".
// Each browser holds a random secret. Its public id is sha256(secret) (first 32 hex chars).
// Writes to "<coll>/<id>" and reads of "data/users/<id>/..." require the matching secret.
//
//   posts/<id>              public read, owner write  (recruiter posts)
//   replies/<id>            public read, owner write  (who answered whom)
//   recruiters/<id>         public read, owner write  (independent recruiters directory)
//   insights/<id>           write only (owner of the app reads it with ADMIN_KEY)
//   data/users/<id>/tracker private to the owner
//   lists/<listId>          shared job list: anyone who has the link (the random id) can read and write it

const PUBLIC = new Set(["posts", "replies", "recruiters"]);
const WRITE = new Set(["posts", "replies", "insights", "recruiters"]);
const MAX_BYTES = 200_000;
const ID = /^[a-f0-9]{32}$/;

async function idOf(secret: string | null) {
  if (!secret || secret.length < 32 || secret.length > 200) return null;
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return [...new Uint8Array(h)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function parse(path: string | null) {
  const p = (path || "").split("/");
  if (p.length === 2 && WRITE.has(p[0]) && ID.test(p[1])) return { kind: "doc", coll: p[0], id: p[1] } as const;
  if (p.length === 2 && p[0] === "lists" && ID.test(p[1])) return { kind: "list", id: p[1] } as const;
  if (p.length === 4 && p[0] === "data" && p[1] === "users" && ID.test(p[2]) && p[3] === "tracker") return { kind: "private", id: p[2] } as const;
  return null;
}

export default async (req: Request) => {
  const store = getStore({ name: "radar", consistency: "strong" });
  const url = new URL(req.url);
  const me = await idOf(req.headers.get("x-radar-secret"));

  // List a public collection: GET /api/db?coll=posts
  const coll = url.searchParams.get("coll");
  if (req.method === "GET" && coll) {
    const admin = Netlify.env.get("ADMIN_KEY");
    const isAdmin = !!admin && req.headers.get("x-admin-key") === admin;
    if (!PUBLIC.has(coll) && !(isAdmin && coll === "insights")) return Response.json({ error: "forbidden" }, { status: 403 });
    const { blobs } = await store.list({ prefix: coll + "/" });
    const docs = await Promise.all(
      blobs.slice(0, 500).map(async (b) => ({ id: b.key.slice(coll.length + 1), data: await store.get(b.key, { type: "json" }) })),
    );
    return Response.json({ docs: docs.filter((d) => d.data) }, { headers: { "cache-control": "no-store" } });
  }

  const path = url.searchParams.get("path");
  const t = parse(path);
  if (!t) return Response.json({ error: "bad_path" }, { status: 400 });
  const owner = me === t.id;

  if (req.method === "GET") {
    if (t.kind === "private" ? !owner : t.kind === "doc" && !PUBLIC.has(t.coll)) return Response.json({ error: "forbidden" }, { status: 403 });
    const data = await store.get(path!, { type: "json" });
    return Response.json({ exists: data !== null, data }, { headers: { "cache-control": "no-store" } });
  }

  if (req.method === "PUT" || req.method === "DELETE") {
    if (!owner && t.kind !== "list") return Response.json({ error: "forbidden" }, { status: 403 });
    if (t.kind === "list" && req.method === "DELETE") return Response.json({ error: "forbidden" }, { status: 403 });
    if (req.method === "DELETE") { await store.delete(path!); return Response.json({ ok: true }); }
    const raw = await req.text();
    if (raw.length > MAX_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
    let data: unknown;
    try { data = JSON.parse(raw); } catch { return Response.json({ error: "bad_json" }, { status: 400 }); }
    if (!data || typeof data !== "object" || Array.isArray(data)) return Response.json({ error: "bad_doc" }, { status: 400 });
    await store.setJSON(path!, data);
    return Response.json({ ok: true });
  }
  return new Response("Method not allowed", { status: 405 });
};

export const config: Config = {
  path: "/api/db",
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
