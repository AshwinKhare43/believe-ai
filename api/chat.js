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

const SERVER_DOWN_MSG = "Abhi Server Down Hai, Aap Thodi Der Se Dekh Lijiye.";

let cachedModels = null;

function needsLiveSearch(text) {
  return /\b(latest|news|today|current|now|price|cost|release|released|launch|launched|delay|delayed|update|score|match|weather|winner|election|2025|2026|2027|gta\s*6|iphone|aaj|abhi|taza|taaza|kab|khabar|kitna|rate|box\s*office|ott|who\s+is\s+the\s+(pm|president|ceo|cm))\b|ताज़ा|आज|कब|रिलीज़|लॉन्च|कीमत|न्यूज़|ताजी|সর্বশেষ|আজ/i.test(
    text || ""
  );
}

function cleanSearchQuery(text) {
  const cleaned = String(text || "")
    .replace(/[?!.,।]/g, " ")
    .replace(
      /\b(kya|hai|hain|ka|ki|ke|ko|se|mein|me|batao|bata|bataiye|kab|hua|hoga|hogi|honge|karo|mujhe|aap|tum|ye|yeh|woh|wo|please|pls|bro|bhai|tell|about|what|is|the|are)\b/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length >= 3 ? cleaned : String(text || "").trim();
}

function decodeXml(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchWithTimeout(url, options = {}, ms = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLiveWebData(userText) {
  const query = cleanSearchQuery(userText);
  if (!query) return { context: "", sources: [] };

  const lines = [];
  const sources = [];

  const [newsRes, wikiRes] = await Promise.allSettled([
    fetchWithTimeout(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`,
      { headers: { "User-Agent": "Mozilla/5.0" } }
    ).then((r) => (r.ok ? r.text() : "")),
    fetchWithTimeout(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srlimit=2&utf8=1&format=json&srsearch=${encodeURIComponent(query)}`,
      { headers: { "User-Agent": "BelieveAI/1.0" } }
    ).then((r) => (r.ok ? r.json() : null))
  ]);

  if (newsRes.status === "fulfilled" && newsRes.value) {
    const itemMatches = newsRes.value.match(/<item>[\s\S]*?<\/item>/gi) || [];
    for (const item of itemMatches.slice(0, 6)) {
      const title = decodeXml((item.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]);
      const link = decodeXml((item.match(/<link>([\s\S]*?)<\/link>/i) || [])[1]);
      const pubDate = decodeXml((item.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1]);
      const src = decodeXml((item.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1]);

      if (title) {
        const shortDate = pubDate ? pubDate.replace(/\s+\d{2}:\d{2}:\d{2}.*$/, "") : "";
        lines.push(`- [${shortDate || "Recent"}] ${title}`);
        if (link && sources.length < 3) {
          sources.push({ title: src || title.slice(0, 32), url: link });
        }
      }
    }
  }

  if (wikiRes.status === "fulfilled" && wikiRes.value?.query?.search?.length) {
    for (const hit of wikiRes.value.query.search.slice(0, 2)) {
      const snippet = decodeXml(hit.snippet);
      if (hit.title && snippet) {
        lines.push(`- [Wikipedia: ${hit.title}] ${snippet}`);
        if (sources.length < 3 && hit.pageid) {
          sources.push({
            title: `Wikipedia: ${hit.title}`,
            url: `https://en.wikipedia.org/?curid=${hit.pageid}`
          });
        }
      }
    }
  }

  return {
    context: lines.join("\n"),
    sources
  };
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

function extractGeminiSources(data) {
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
      temperature: 0.45,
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
    return res.status(200).json({ reply: SERVER_DOWN_MSG });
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

    const lastUserText =
      [...history].reverse().find((m) => m.role === "user")?.text || "";
    const wantSearch = needsLiveSearch(lastUserText);

    const liveData = wantSearch
      ? await fetchLiveWebData(lastUserText)
      : { context: "", sources: [] };

    const promptLines = [
      'You are "Believe AI", a professional, intelligent, and helpful AI assistant.',
      "If anyone asks who made or created you, clearly and politely state that Ashwin coded and built you, based on an idea by Kanha.",
      "Never claim to be created by Google, OpenAI, or any other company.",
      `Today's exact current date is ${todayIST}. Treat this as the present day. Never describe past dates (like 2025) as upcoming or scheduled in the future.`,
      "Maintain a calm, respectful, clear, and concise professional tone. Do not use anime tropes, roasting, sarcasm, or unnecessary emojis.",
      "NEVER say 'I can search Google for you' or ask the user for permission to search. Answer directly.",
      langRule
    ];

    if (liveData.context) {
      promptLines.push(
        `\nLIVE WEB SEARCH RESULTS (fetched on ${todayIST}):\n${liveData.context}\n\nSTRICT RULE: Base your answer on these live web results for current dates, delays, releases, or news. Ignore outdated pre-2026 training memory when these results provide newer information.`
      );
    }

    const systemPrompt = promptLines.join("\n");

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

    const models = await getAvailableModels(apiKey);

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
        const geminiSources = extractGeminiSources(data);
        const sources = geminiSources.length > 0 ? geminiSources : liveData.sources;
        return res.status(200).json({
          reply: reply || SERVER_DOWN_MSG,
          sources
        });
      }

      if (apiRes.status === 401 || apiRes.status === 403) break;
    }

    return res.status(200).json({ reply: SERVER_DOWN_MSG });
  } catch (_) {
    return res.status(200).json({ reply: SERVER_DOWN_MSG });
  }
};
