const LIMIT = Number(process.env.RATE_LIMIT || 40);
const WINDOW = 10 * 60 * 1000;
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

const modelList = () =>
  (process.env.GEMINI_MODELS || "gemini-3.5-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite")
    .split(",").map((s) => s.trim()).filter(Boolean);

async function gemini(model, prompt, image, json) {
  const parts = [{ text: prompt }];
  if (image) parts.unshift({ inline_data: { mime_type: image.type || "image/jpeg", data: image.data } });
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": process.env.GEMINI_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: json ? { responseMimeType: "application/json" } : {},
    }),
  });
  if (!r.ok) throw { status: r.status, msg: (await r.text()).slice(0, 300) };
  const d = await r.json();
  const text = (d.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  if (!text) throw { status: 502, msg: "empty response" };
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
  if (req.method !== "POST") {
    if (new URL(req.url).searchParams.get("test")) {
      const res = [];
      for (const m of modelList()) {
        try { await gemini(m, "Say hi", null, false); res.push({ model: m, ok: true }); }
        catch (e) { res.push({ model: m, status: e.status, msg: e.msg }); }
      }
      return out({ keySet: !!process.env.GEMINI_API_KEY, models: modelList(), res });
    }
    return out({ error: "method", keySet: !!process.env.GEMINI_API_KEY }, 405);
  }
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
    for (const m of modelList()) {
      try { return out({ text: await gemini(m, prompt, image, json) }); }
      catch (e) { errs.push(e.status); }
    }
  }
  if (process.env.GROQ_API_KEY && !image) {
    try { return out({ text: await groq(prompt, json) }); }
    catch (e) { errs.push(e.status); }
  }
  const rl = errs.includes(429);
  return out({ error: rl ? "rate_limited" : "unavailable", codes: errs }, rl ? 429 : 502);
};

export const config = { path: "/api/ai" };
