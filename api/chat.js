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

function needsLiveSearch(text) {
  return /\b(latest|news|today|current|now|price|cost|release|released|launch|launched|update|score|match|weather|winner|election|2025|2026|2027|gta\s*6|iphone|aaj|abhi|taza|taaza|kab|khabar|kitna|rate|box\s*office|ott|who\s+is\s+the\s+(pm|president|ceo|cm))\b|ताज़ा|आज|कब|रिलीज़|लॉन्च|कीमत|न्यूज़|ताजी|সর্বশেষ|আজ/i.test(
    text || ""
  );
}

function scoreGemini(id) {
  let s = 0;
  if (/gemini-2\.5-flash-lite/i.test(id)) s += 75;
  else if (/flash-lite/i.test(id)) s += 70;
  else if (/gemini-3.*flash/i.test(id)) s += 65;
  else if (/gemini-2\.5-flash/i.test(id)) s += 60;
  else if (/flash/i.test(id)) s += 50;
  else if (/pro/i.test(id)) s += 30;

  if (/exp|thinking/i.test(id)) s -= 15;
  if (/preview/i.test(id)) s -= 3;
  return s;
}

function scoreGemma(id) {
  if (/27b/i.test(id)) return 30;
  if (/12b/i.test(id)) return 20;
  if (/4b/i.test(id)) return 10;
  return 5;
}

async function getAvailableModels(apiKey) {
  if (cachedModels && cachedModels.length > 0) return cachedModels;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`
    );
    const data = await res.json();
    const blocked =
      /embedding|imagen|veo|tts|audio|image|robotics|computer-use|deep-research|aqa|vision|nano|learnlm|^gemini-1\.|^gemini-2\.0/i;

    const all = (data.models || [])
      .filter(
        (m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes("generateContent")
      )
      .map((m) => m.name.replace(/^models\//, ""))
      .filter((id) => !blocked.test(id));

    const geminis = all
      .filter((id) => /^gemini/i.test(id))
      .sort((a, b) => scoreGemini(b) - scoreGemini(a))
      .slice(0, 3);

    const gemmas = all
      .filter((id) => /^gemma-3/i.test(id))
      .sort((a, b) => scoreGemma(b) - scoreGemma(a))
      .slice(0, 2);

    const combined = [...geminis, ...gemmas];
    if (combined.length > 0) {
      cachedModels = combined;
      return cachedModels;
    }
  } catch (_) {}
  return ["gemini-2.5-flash-lite", "gemini-2.5-flash", "gemma-3-27b-it", "gemma-3-12b-it"];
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
      "Use Google Search when available for current events, release dates, news, prices, or live facts so your answer stays accurate.",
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

    const lastUserText =
      [...history].reverse().find((m) => m.role === "user")?.text || "";
    const wantSearch = needsLiveSearch(lastUserText);

    const models = await getAvailableModels(apiKey);
    let lastStatus = 503;
    let lastError = "Servers are currently busy. Please try again shortly.";

    for (const modelId of models) {
      const isGemini = /^gemini/i.test(modelId);
      const trySearch = isGemini && wantSearch;

      let { apiRes, data } = await callModel(
        apiKey,
        modelId,
        contents,
        systemPrompt,
        trySearch
      );

      // Agar search tool par quota (429) ya 400 aaye, toh turant bina search ke retry karo
      if (!apiRes.ok && trySearch && apiRes.status !== 401 && apiRes.status !== 403) {
        ({ apiRes, data } = await callModel(
          apiKey,
          modelId,
          contents,
          systemPrompt,
          false
        ));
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

    if (lastStatus === 429) {
      return res.status(429).json({
        error: "Free API limit thodi der ke liye full ho gayi hai. 1 minute baad dobara try karo."
      });
    }

    return res.status(lastStatus).json({ error: lastError });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Internal server error." });
  }
};
