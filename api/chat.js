const LANGUAGE_RULES = {
  hinglish:
    "Reply in clean, natural, professional Hinglish (Hindi written in Latin/English script mixed naturally with English). Avoid slang or casual jokes.",
  english:
    "Reply in clear, natural, professional English.",
  hindi:
    "हमेशा साफ, सहज और प्रोफेशनल हिन्दी (देवनागरी लिपि) में जवाब दें।",
  marathi:
    "नेहमी स्वच्छ, नैसर्गिक आणि प्रोफेशनल मराठी भाषेत (देवनागरी लिपीत) उत्तर द्या.",
  bengali:
    "সবসময় পরিষ্কার, স্বাভাবিক এবং প্রফেশনাল বাংলা ভাষায় উত্তর দিন।"
};

let cachedModels = null;

function scoreModel(id) {
  let s = 0;
  if (/gemini-2\.5-flash(?!-lite)/i.test(id)) s += 70;
  else if (/gemini-3.*flash/i.test(id)) s += 65;
  else if (/flash-lite/i.test(id)) s += 55;
  else if (/flash/i.test(id)) s += 50;
  else if (/pro/i.test(id)) s += 35;
  else if (/gemma-3/i.test(id)) s += 20;

  if (/exp|thinking/i.test(id)) s -= 15;
  if (/preview/i.test(id)) s -= 4;
  return s;
}

async function getAvailableModels(apiKey) {
  if (cachedModels && cachedModels.length > 0) return cachedModels;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`
    );
    const data = await res.json();
    const blocked =
      /embedding|imagen|veo|tts|audio|image|robotics|computer-use|deep-research|aqa|vision|nano|learnlm|^gemini-1\./i;

    const list = (data.models || [])
      .filter(
        (m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes("generateContent")
      )
      .map((m) => m.name.replace(/^models\//, ""))
      .filter((id) => !blocked.test(id))
      .sort((a, b) => scoreModel(b) - scoreModel(a));

    if (list.length > 0) {
      cachedModels = list.slice(0, 5);
      return cachedModels;
    }
  } catch (_) {}
  return ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemma-3-27b-it"];
}

function extractSources(data) {
  const chunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const seen = new Set();
  const sources = [];
  for (const ch of chunks) {
    const uri = ch?.web?.uri;
    const title = ch?.web?.title;
    if (uri && title && !seen.has(uri)) {
      seen.add(uri);
      sources.push({ title, url: uri });
      if (sources.length >= 3) break;
    }
  }
  return sources;
}

async function callModel(apiKey, modelId, contents, systemPrompt, useSearch) {
  const isGemma = /^gemma/i.test(modelId);
  const reqContents = isGemma
    ? contents.map((c, i) =>
        i === 0
          ? { role: c.role, parts: [{ text: `${systemPrompt}\n\nUser:` }, ...c.parts] }
          : c
      )
    : contents;

  const reqBody = {
    contents: reqContents,
    generationConfig: {
      temperature: 0.5,
      maxOutputTokens: 1200
    }
  };

  if (!isGemma) {
    reqBody.system_instruction = { parts: [{ text: systemPrompt }] };
    if (useSearch) {
      reqBody.tools = [{ google_search: {} }];
    }
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const apiRes = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(reqBody)
  });

  const data = await apiRes.json().catch(() => ({}));
  return { apiRes, data };
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Only POST requests are allowed." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY missing in Vercel." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const { history = [], language = "hinglish" } = body;

    const todayIST = new Date().toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric"
    });

    const langRule = LANGUAGE_RULES[language] || LANGUAGE_RULES.hinglish;

    const systemPrompt = [
      'You are "Believe AI", a professional, intelligent, and helpful AI assistant.',
      "If anyone asks who made or created you, clearly and politely state that Ashwin coded and built you, based on an idea by Kanha.",
      "Never claim to be created by Google, OpenAI, or any other company.",
      `Today's exact current date is ${todayIST}. Always treat this as the present day. Never refer to past dates (such as 2025) as the future.`,
      "Use Google Search whenever a question involves current events, release dates (games, movies, gadgets), news, prices, or live facts so your answer is accurate and up to date.",
      "Maintain a calm, respectful, clear, and well-structured professional tone. Do not use anime tropes, roasting, sarcasm, or unnecessary emojis.",
      langRule
    ].join("\n");

    const contents = [];
    for (const item of history.slice(-20)) {
      const role = item.role === "model" ? "model" : "user";
      const text = String(item.text || "").trim();
      const parts = [];

      if (item.image && item.image.data) {
        parts.push({
          inline_data: {
            mime_type: item.image.mimeType || "image/jpeg",
            data: item.image.data
          }
        });
      }
      if (text) parts.push({ text });
      if (parts.length === 0) continue;
      if (contents.length === 0 && role !== "user") continue;

      if (contents.length > 0 && contents[contents.length - 1].role === role) {
        contents[contents.length - 1].parts.push(...parts);
      } else {
        contents.push({ role, parts });
      }
    }

    if (contents.length === 0) {
      return res.status(400).json({ error: "No valid user message found." });
    }

    const hasImage = contents.some((c) => c.parts.some((p) => p.inline_data));
    let models = await getAvailableModels(apiKey);
    if (hasImage) {
      const visionFirst = models.filter((m) => /^gemini/i.test(m));
      const others = models.filter((m) => !/^gemini/i.test(m));
      models = [...visionFirst, ...others];
    }

    let lastStatus = 503;
    let lastError = "Servers are currently busy. Please try again shortly.";

    for (const modelId of models) {
      const isGemini = /^gemini/i.test(modelId);

      // Try Gemini with live Google Search first
      let { apiRes, data } = await callModel(apiKey, modelId, contents, systemPrompt, isGemini);

      // If search tool is unsupported on this model, retry cleanly without tool
      if (!apiRes.ok && isGemini && apiRes.status === 400) {
        ({ apiRes, data } = await callModel(apiKey, modelId, contents, systemPrompt, false));
      }

      if (apiRes.ok) {
        const reply = data?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || "")
          .join("")
          .trim();
        const sources = extractSources(data);
        return res.status(200).json({
          reply: reply || "I could not generate a response. Please try again.",
          sources
        });
      }

      lastStatus = apiRes.status;
      lastError = data?.error?.message || lastError;
      if (apiRes.status === 401 || apiRes.status === 403) break;
    }

    return res.status(lastStatus).json({ error: lastError });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Internal server error." });
  }
};
