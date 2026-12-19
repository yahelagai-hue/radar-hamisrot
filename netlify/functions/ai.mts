import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "@netlify/functions";

// AI for "Radar HaMisrot". Credentials come from the Netlify AI Gateway
// (ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL are injected at runtime).
const MODEL = "claude-opus-5-5";
const MAX_CHARS = 60_000;

const SYSTEM = `אתה המנוע של "רדאר המשרות", אפליקציה שעוזרת למשתחררים מצה"ל ולבעלי ניסיון למצוא עבודה בישראל.
ענה תמיד בעברית, אלא אם התבקשת אחרת. אל תמציא משרות, אנשים, מספרים או קישורים: כל משרה, שם או קישור צריכים להגיע ממקור אמיתי.
כשאתה מזכיר רישיונות, הסמכות או תפקידים של המועמד, השתמש בשם המדויק שמופיע בקורות החיים שלו. אל תשדרג ואל תמציא שמות של רישיונות.`;
const JSON_RULE = "\nהחזר JSON תקין בלבד, בלי טקסט לפניו או אחריו ובלי ```.";

type Msg = { role: "user" | "assistant"; content: string };
const EFFORTS = ["low", "medium", "high"] as const;
type Effort = (typeof EFFORTS)[number];

function clean(raw: unknown): Msg[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > 30) return null;
  let total = 0;
  const out: Msg[] = [];
  for (const m of raw) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string") return null;
    total += m.content.length;
    out.push({ role: m.role, content: m.content });
  }
  if (total > MAX_CHARS || out[0].role !== "user" || out[out.length - 1].role !== "user") return null;
  return out;
}

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!Netlify.env.get("ANTHROPIC_BASE_URL") && !Netlify.env.get("ANTHROPIC_API_KEY"))
    return Response.json({ error: "ai_unavailable" }, { status: 503 });

  let body: any;
  try { body = await req.json(); } catch { return Response.json({ error: "bad_json" }, { status: 400 }); }
  const messages = clean(body?.messages);
  if (!messages) return Response.json({ error: "bad_messages" }, { status: 400 });
  const effort: Effort = EFFORTS.includes(body?.effort) ? body.effort : body?.webSearch ? "medium" : "low";

  const client = new Anthropic();
  const tools: Anthropic.Messages.ToolUnion[] | undefined = body?.webSearch
    ? [{ type: "web_search_20260318", name: "web_search", max_uses: 6, user_location: { type: "approximate", country: "IL" } }]
    : undefined;

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (o: unknown) => ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n"));
      const convo: Anthropic.Messages.MessageParam[] = [...messages];
      const sources: { url: string; title: string }[] = [];
      let text = "";
      try {
        // Server tools can pause a long turn: continue it up to 3 times.
        for (let round = 0; round < 4; round++) {
          const s = client.messages.stream({
            model: MODEL,
            max_tokens: 16000,
            system: SYSTEM + (body?.json ? JSON_RULE : ""),
            messages: convo,
            output_config: { effort },
            ...(tools ? { tools } : {}),
          });
          s.on("text", (d) => { text += d; send({ t: "d", x: d }); });
          const msg = await s.finalMessage();
          for (const b of msg.content) {
            if (b.type === "web_search_tool_result" && Array.isArray(b.content))
              for (const r of b.content) if (r.type === "web_search_result" && r.url?.startsWith("https://")) sources.push({ url: r.url, title: r.title });
          }
          if (msg.stop_reason === "refusal") { send({ t: "e", code: "refusal" }); ctrl.close(); return; }
          if (msg.stop_reason !== "pause_turn") break;
          convo.push({ role: "assistant", content: msg.content });
        }
        const seen = new Set<string>();
        send({ t: "end", text, sources: sources.filter((x) => !seen.has(x.url) && seen.add(x.url)).slice(0, 8) });
      } catch (e) {
        const code = e instanceof Anthropic.RateLimitError ? "rate_limited" : e instanceof Anthropic.APIError ? "api_error" : "error";
        console.error("ai error", code, e instanceof Error ? e.message : e);
        send({ t: "e", code });
      }
      ctrl.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
};

export const config: Config = {
  path: "/api/ai",
  method: "POST",
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
