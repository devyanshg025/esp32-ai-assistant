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
    const models = ["gemini-2.5-flash", "gemini-3.5-flash-lite", "gemini-3-flash-preview"];
    let answerText = "Sorry, I could not get an answer.";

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
              { text: "Listen to the user audio question and directly answer it in 2 clear, complete sentences (under 135 characters total). Do NOT repeat the question. Plain English text only without markdown or emojis." },
              { inline_data: { mime_type: "audio/wav", data: base64Audio } }
            ]
          }],
          generationConfig: {
            maxOutputTokens: 1000,
            thinkingConfig: { thinkingBudget: 0 }
          }
        })
      });

      if (geminiRes.ok) {
        const data = await geminiRes.json();
        answerText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || answerText;
        break;
      }
    }

    const ttsHost = "translate." + "google.com";
    const ttsUrl = "https://" + ttsHost + "/translate_tts?ie=UTF-8&client=tw-ob&tl=en-IN&q=" + encodeURIComponent(answerText.slice(0, 155));
    const ttsRes = await fetch(ttsUrl, { headers: { "User-Agent": "Mozilla/5.0" } });

    let pcm16Buf = Buffer.alloc(0);
    if (ttsRes.ok) {
      const mp3Bytes = new Uint8Array(await ttsRes.arrayBuffer());
      const decoder = new MPEGDecoder();
      await decoder.ready;
      const { channelData, sampleRate } = decoder.decode(mp3Bytes);
      decoder.free();

      if (channelData && channelData[0] && channelData[0].length > 0) {
        const floatMono = channelData[0];
        const targetRate = 8000;
        const step = sampleRate / targetRate;
        const outSamples = Math.floor((floatMono.length - 3) / step);
        pcm16Buf = Buffer.alloc(outSamples * 2);

        for (let i = 0; i < outSamples; i++) {
          const idx = Math.floor(i * step);
          const avg = (floatMono[idx] + floatMono[idx + 1] + floatMono[idx + 2]) / 3;
          const s16 = Math.max(-32767, Math.min(32767, Math.round(avg * 30000)));
          pcm16Buf.writeInt16LE(s16, i * 2);
        }
      }
    }

    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String(pcm16Buf.length));
    res.setHeader("X-Answer-Text", encodeURIComponent(answerText));
    return res.status(200).end(pcm16Buf);
  } catch (e) {
    return res.status(500).send(e.message);
  }
}
