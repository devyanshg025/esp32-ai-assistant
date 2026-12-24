import { MPEGDecoder } from "mpg123-decoder";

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

    // 1. Get complete 2-to-3 sentence answer from Gemini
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
              { text: "Listen to the user audio question and directly answer it. Do NOT repeat the question. If they say scroll down or go down, reply ONLY GO_DOWN. If they say scroll up or go up, reply ONLY GO_UP. Otherwise give a clear, informative 2 to 3 sentence answer (around 30 to 40 words), plain English text only without markdown or emojis." },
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

    // 2. Fetch sweet Indian-English human voice (en-IN) in <=65 char phrases & decode cleanly on Vercel!
    const speechText = answerText === "GO_DOWN" ? "Scrolled down." : answerText === "GO_UP" ? "Scrolled up." : answerText;
    const rawChunks = speechText.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [speechText];
    const ttsHost = "translate." + "google.com";

    const decoder = new MPEGDecoder();
    await decoder.ready;
    const pcmChunks = [];

    for (const raw of rawChunks) {
      const subChunks = raw.trim().match(/.{1,65}(?:\s|$)/g) || [raw.trim()];
      for (const sub of subChunks) {
        const cleanSub = sub.trim();
        if (!cleanSub) continue;
        const ttsUrl = "https://" + ttsHost + "/translate_tts?ie=UTF-8&client=tw-ob&tl=en-IN&q=" + encodeURIComponent(cleanSub);
        const ttsRes = await fetch(ttsUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
        if (ttsRes.ok) {
          const mp3Bytes = new Uint8Array(await ttsRes.arrayBuffer());
          const { channelData, sampleRate } = decoder.decode(mp3Bytes);
          if (channelData && channelData[0] && channelData[0].length > 0) {
            const floatMono = channelData[0];
            // Resample cleanly from MP3 sampleRate (24000Hz) -> 8000Hz 16-bit signed PCM!
            const step = sampleRate / 8000;
            const outCount = Math.floor(floatMono.length / step);
            const buf16 = Buffer.alloc(outCount * 2);
            for (let i = 0; i < outCount; i++) {
              const idx = Math.floor(i * step);
              const clamped = Math.max(-1, Math.min(1, floatMono[idx]));
              buf16.writeInt16LE(Math.round(clamped * 32767), i * 2);
            }
            pcmChunks.push(buf16);
          }
        }
      }
    }
    decoder.free();

    const fullPcm16 = Buffer.concat(pcmChunks);
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String(fullPcm16.length));
    res.setHeader("X-Answer-Text", encodeURIComponent(answerText));
    return res.status(200).send(fullPcm16);
  } catch (e) {
    return res.status(500).send(e.message);
  }
}
