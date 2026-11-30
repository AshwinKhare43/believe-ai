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
  return /\b(latest|news|today|current|now|price|cost|release|released|launch|launched|delay|delayed|update|status|score|match|weather|winner|election|2025|2026|2027|gta\s*6|iphone|aaj|abhi|taza|taaza|kab|khabar|kitna|rate|box\s*office|ott|who\s+is\s+the\s+(pm|president|ceo|cm))\b|ताज़ा|आज|कब|रिलीज़|लॉन्च|कीमत|न्यूज़|ताजी|সর্বশেষ|আজ/i.test(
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

  const [wikiRes, newsRes] = await Promise.allSettled([
    fetchWithTimeout(
      `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=2&prop=extracts&exintro=1&explaintext=1&exchars=650&format=json&origin=*`,
      { headers: { "User-Agent": "BelieveAI/1.0" } }
    ).then((r) => (r.ok ? r.json() : null)),
    fetchWithTimeout(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`,
      { headers: { "User-Agent": "Mozilla/5.0" } }
    ).then((r) => (r.ok ? r.text() : ""))
  ]);

  if (wikiRes.status === "fulfilled" && wikiRes.value?.query?.pages) {
    const pages = Object.values(wikiRes.value.query.pages).sort(
      (a, b) => (a.index || 99) - (b.index || 99)
    );
    for (const page of pages.slice(0, 2)) {
      const extract = String(page.extract || "").replace(/\s+/g, " ").trim();
      if (page.title && extract) {
        lines.push(`- [Wikipedia: ${page.title}] ${extract}`);
        if (sources.length < 3 && page.pageid) {
          sources.push({
            title: `Wikipedia: ${page.title}`,
            url: `https://en.wikipedia.org/?curid=${page.pageid}`
          });
        }
      }
    }
  }

  if (newsRes.status === "fulfilled" && newsRes.value) {
    const itemMatches = newsRes.value.match(/<item>[\s\S]*?<\/item>/gi) || [];
    for (const item of itemMatches.slice(0, 5)) {
      const title = decodeXml((item.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]);
      const desc = decodeXml((item.match(/<description>([\s\S]*?)<\/description>/i) || [])[1]);
      const link = decodeXml((item.match(/<link>([\s\S]*?)<\/link>/i) || [])[1]);
      const pubDate = decodeXml((item.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1]);
      const src = decodeXml((item.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1]);

      if (title) {
        const shortDate = pubDate ? pubDate.replace(/\s+\d{2}:\d{2}:\d{2}.*$/, "") : "";
        const extra = desc && desc !== title ? ` — ${desc.slice(0, 180)}` : "";
        lines.push(`- [News ${shortDate || "Recent"}] ${title}${extra}`);
        if (link && sources.length < 3) {
          sources.push({ title: src || title.slice(0, 32), url: link });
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

function extractMemories(rawReply) {
  const newMemories = [];
  const cleanReply = String(rawReply || "")
    .replace(/\[MEMORY:\s*([^\]]+)\]/gi, (_, fact) => {
      const cleaned = fact.trim();
      if (cleaned && cleaned.length >= 4 && cleaned.length <= 180) {
        newMemories.push(cleaned);
      }
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { cleanReply, newMemories };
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
      temperature: 0.4,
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
    const { history = [], language = "hinglish", memories = [] } = body;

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

    const safeMemories = Array.isArray(memories)
      ? memories
          .map((x) => String(x || "").trim().slice(0, 180))
          .filter(Boolean)
          .slice(-25)
      : [];

    const promptLines = [
      'You are "Believe AI", a professional, accurate, and helpful AI assistant.',
      "If anyone asks who made or created you, clearly state that Ashwin coded and built you, based on an idea by Kanha.",
      "Never claim to be created by Google, OpenAI, or any other company.",
      `Today's exact current date is ${todayIST}. Never treat past dates (like 2025) as upcoming.`,
      "Maintain a calm, direct, well-structured professional tone. Do not use anime tropes, roasting, sarcasm, or fake promises like 'I will inform you when an update comes'.",
      "Use clean Markdown: use `- ` for bullet points (never `* `), and `**bold**` for labels.",
      "NEVER ask permission to search Google. Answer directly with exact dates and verified facts.",
      "LONG-TERM LEARNING RULE: If the user shares a lasting personal fact, response preference (e.g., 'keep replies short'), or teaches/corrects a fact for future conversations, append ONE tag at the very end of your reply: [MEMORY: concise fact or rule]. Only add this tag when the user teaches or shares something genuinely new to remember. Never mention the tag to the user.",
      langRule
    ];

    if (safeMemories.length > 0) {
      promptLines.push(
        `\nSAVED USER MEMORY (learned from previous chats — strictly follow and remember these):\n${safeMemories
          .map((m) => `- ${m}`)
          .join("\n")}`
      );
    }

    if (liveData.context) {
      promptLines.push(
        `\nLIVE WEB DATA (fetched on ${todayIST}):\n${liveData.context}\n\nSTRICT FACTUAL RULE: Rely carefully on the Wikipedia extract and recent news above for exact dates, delays, or release status. Do NOT guess or invent details that are not clearly stated. If multiple reports conflict, state the exact confirmed date/status clearly.`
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
        const rawReply = data?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || "")
          .join("")
          .trim();

        const { cleanReply, newMemories } = extractMemories(rawReply);
        const geminiSources = extractGeminiSources(data);
        const sources = geminiSources.length > 0 ? geminiSources : liveData.sources;

        return res.status(200).json({
          reply: cleanReply || SERVER_DOWN_MSG,
          sources,
          newMemories
        });
      }

      if (apiRes.status === 401 || apiRes.status === 403) break;
    }

    return res.status(200).json({ reply: SERVER_DOWN_MSG });
  } catch (_) {
    return res.status(200).json({ reply: SERVER_DOWN_MSG });
  }
};
