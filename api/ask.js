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

    // 1. Get complete 2-sentence answer (~28 to 35 words)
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

    // 2. Synthesize sweet, expressive human voice (Aoede) -> 8kHz 16-bit anti-aliased PCM (~95KB for 6 full seconds!)
    const speechText = answerText === "GO_DOWN" ? "Scrolled down." : answerText === "GO_UP" ? "Scrolled up." : answerText;
    const ttsUrl = "https://" + gemHost + "/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=" + process.env.GEMINI_API_KEY;

    const ttsRes = await fetch(ttsUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": process.env.GEMINI_API_KEY
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: "Speak warmly, sweetly, and naturally like a helpful mobile assistant: " + speechText }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Aoede" } } }
        }
      })
    });

    if (!ttsRes.ok) throw new Error("TTS failed: " + ttsRes.status);

    const ttsData = await ttsRes.json();
    const pcmBase64 = ttsData?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!pcmBase64) throw new Error("No audio data");

    // 5-tap Gaussian anti-aliased filter (24kHz 16-bit -> 8kHz 16-bit signed) -> studio-clean voice!
    const pcm24k = Buffer.from(pcmBase64, "base64");
    const numSamples8k = Math.floor(pcm24k.length / 6);
    const pcm16bit = Buffer.alloc(numSamples8k * 2);

    for (let i = 0; i < numSamples8k; i++) {
      const idx = i * 6;
      const sm1 = idx >= 2 ? pcm24k.readInt16LE(idx - 2) : pcm24k.readInt16LE(idx);
      const s0  = pcm24k.readInt16LE(idx);
      const s1  = pcm24k.readInt16LE(idx + 2);
      const s2  = pcm24k.readInt16LE(idx + 4);
      const s3  = (idx + 6 < pcm24k.length) ? pcm24k.readInt16LE(idx + 6) : s2;
      const filtered = Math.round((sm1 + 2 * s0 + 3 * s1 + 2 * s2 + s3) / 9);
      pcm16bit.writeInt16LE(Math.max(-32767, Math.min(32767, filtered)), i * 2);
    }

    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String(pcm16bit.length));
    res.setHeader("X-Answer-Text", encodeURIComponent(answerText));
    return res.status(200).send(pcm16bit);
  } catch (e) {
    return res.status(500).send(e.message);
  }
}
