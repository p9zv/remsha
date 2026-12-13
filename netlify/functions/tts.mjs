// رمشة: تحويل النص إلى صوت طبيعي عبر Gemini TTS (نفس مفتاح GEMINI_API_KEY)
const LIMIT = Number(process.env.TTS_LIMIT || 30); // طلبات صوت لكل زائر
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

async function speech(text, voice) {
  const model = process.env.GEMINI_TTS_MODEL || "gemini-3.1-flash-tts-preview";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": process.env.GEMINI_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    }),
  });
  if (!r.ok) throw { status: r.status, msg: (await r.text()).slice(0, 300) };
  const d = await r.json();
  const parts = d.candidates?.[0]?.content?.parts || [];
  const p = parts.find((x) => x.inlineData || x.inline_data);
  const data = (p?.inlineData || p?.inline_data)?.data;
  if (!data) throw { status: 502, msg: "no audio" };
  return data;
}

export default async (req, context) => {
  if (req.method !== "POST") {
    // فحص: افتح /api/tts?test=1 في المتصفح
    if (new URL(req.url).searchParams.get("test")) {
      try { const a = await speech("Hello", "Kore"); return out({ ok: true, bytes: a.length }); }
      catch (e) { return out({ ok: false, status: e.status, msg: e.msg }, 500); }
    }
    return out({ error: "method", keySet: !!process.env.GEMINI_API_KEY }, 405);
  }
  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "unknown";
  if (limited(ip)) return out({ error: "rate_limited" }, 429);

  let body;
  try { body = await req.json(); } catch { return out({ error: "bad_request" }, 400); }
  const text = String(body.text || "").slice(0, 500);
  const voice = /^[A-Za-z]{3,20}$/.test(body.voice || "") ? body.voice : "Kore";
  if (!text.trim()) return out({ error: "bad_request" }, 400);

  try { return out({ audio: await speech(text, voice), rate: 24000 }); }
  catch (e) { return out({ error: e.status === 429 ? "rate_limited" : "unavailable", status: e.status }, e.status === 429 ? 429 : 502); }
};

export const config = { path: "/api/tts" };
