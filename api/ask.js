export const maxDuration = 60;
export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(200).send("OK");

  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const wavBuffer = Buffer.concat(chunks);
    const base64Audio = wavBuffer.toString("base64");

    const gemHost = "generativelanguage." + "googleapis.com";
    const models = ["gemini-3.5-flash-lite", "gemini-3-flash-preview", "gemini-2.5-flash"];
    let answerText = "Sorry, I could not get an answer.";

    // 1. Get complete 2-sentence answer
    for (const model of models) {
      const apiUrl = "https://" + gemHost + "/v1beta/models/" + model + ":generateContent?key=" + process.env.GEMINI_API_KEY;
      const geminiRes = await fetch(apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: "Listen to the user audio question and directly answer it. Do NOT repeat the question. If they say scroll down or go down, reply ONLY GO_DOWN. If they say scroll up or go up, reply ONLY GO_UP. Otherwise give a clear, informative 2 sentence answer (around 28 to 35 words), plain English text only without markdown or emojis." },
              { inline_data: { mime_type: "audio/wav", data: base64Audio } }
            ]
          }],
          generationConfig: { maxOutputTokens: 350, thinkingConfig: { thinkingLevel: "minimal" } }
        })
      });

      if (geminiRes.ok) {
        const data = await geminiRes.json();
        answerText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || answerText;
        break;
      }
    }

    // 2. Synthesize clear human voice (Aoede) with automatic retry so 500 never happens
    const speechText = answerText === "GO_DOWN" ? "Scrolled down." : answerText === "GO_UP" ? "Scrolled up." : answerText;
    const ttsUrl = "https://" + gemHost + "/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=" + process.env.GEMINI_API_KEY;
    let pcmBase64 = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      const ttsRes = await fetch(ttsUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: "Read aloud clearly and naturally: " + speechText }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Aoede" } } }
          }
        })
      });

      if (ttsRes.ok) {
        const ttsData = await ttsRes.json();
        pcmBase64 = ttsData?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data || null;
        if (pcmBase64) break;
      }
    }

    let pcm16bit = Buffer.alloc(0);
    if (pcmBase64) {
      const pcm24k = Buffer.from(pcmBase64, "base64");
      const numSamples8k = Math.max(0, Math.floor((pcm24k.length - 6) / 6));
      pcm16bit = Buffer.alloc(numSamples8k * 2);

      for (let i = 0; i < numSamples8k; i++) {
        const idx = i * 6;
        const s0 = pcm24k.readInt16LE(idx);
        const s1 = pcm24k.readInt16LE(idx + 2);
        const s2 = pcm24k.readInt16LE(idx + 4);
        const filtered = Math.round((s0 + 2 * s1 + s2) / 4);
        pcm16bit.writeInt16LE(Math.max(-32767, Math.min(32767, filtered)), i * 2);
      }
    }

    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String(pcm16bit.length));
    res.setHeader("X-Answer-Text", encodeURIComponent(answerText));
    return res.status(200).send(pcm16bit);
  } catch (e) {
    return res.status(500).send(e.message);
  }
}
