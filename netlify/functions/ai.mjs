// رمشة: وسيط بين الصفحة وواجهة الذكاء الاصطناعي المجانية.
// المفاتيح تُحفظ في متغيرات البيئة على Netlify ولا تظهر في الصفحة أبدًا.

const LIMIT = Number(process.env.RATE_LIMIT || 40); // طلبات لكل زائر
const WINDOW = 10 * 60 * 1000; // كل 10 دقائق
const buckets = new Map();

function limited(ip) {
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b || now > b.reset) { b = { n: 0, reset: now + WINDOW }; buckets.set(ip, b); }
  b.n++;
  if (buckets.size > 5000) buckets.clear();
  return b.n > LIMIT;
}

const out = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

async function gemini(model, prompt, image, json) {
  const parts = [{ text: prompt }];
  if (image) parts.unshift({ inline_data: { mime_type: image.type || "image/jpeg", data: image.data } });
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": process.env.GEMINI_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { temperature: 0.7, ...(json ? { responseMimeType: "application/json" } : {}) },
    }),
  });
  if (!r.ok) throw { status: r.status };
  const d = await r.json();
  const text = (d.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  if (!text) throw { status: 502 };
  return text;
}

async function groq(prompt, json) {
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer " + process.env.GROQ_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
      messages: [{ role: "user", content: prompt }],
      temperature: 0.7,
      ...(json ? { response_format: { type: "json_object" } } : {}),
    }),
  });
  if (!r.ok) throw { status: r.status };
  const d = await r.json();
  const text = d.choices?.[0]?.message?.content;
  if (!text) throw { status: 502 };
  return text;
}

export default async (req, context) => {
  if (req.method !== "POST") return out({ error: "method" }, 405);
  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "unknown";
  if (limited(ip)) return out({ error: "rate_limited" }, 429);

  let body;
  try { body = await req.json(); } catch { return out({ error: "bad_request" }, 400); }
  const prompt = String(body.prompt || "").slice(0, 8000);
  if (!prompt) return out({ error: "bad_request" }, 400);
  const image = body.image && typeof body.image.data === "string" && body.image.data.length < 4_000_000 ? body.image : null;
  const json = !!body.json;
  const errs = [];

  if (process.env.GEMINI_API_KEY) {
    const models = (process.env.GEMINI_MODELS || "gemini-2.5-flash,gemini-2.5-flash-lite").split(",");
    for (const m of models) {
      try { return out({ text: await gemini(m.trim(), prompt, image, json) }); }
      catch (e) { errs.push(e.status); }
    }
  }
  if (process.env.GROQ_API_KEY && !image) {
    try { return out({ text: await groq(prompt, json) }); }
    catch (e) { errs.push(e.status); }
  }
  const rl = errs.includes(429);
  return out({ error: rl ? "rate_limited" : "unavailable" }, rl ? 429 : 502);
};

export const config = { path: "/api/ai" };
