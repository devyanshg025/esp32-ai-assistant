export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(200).send("OK");

  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const wavBuffer = Buffer.concat(chunks);
    const base64Audio = wavBuffer.toString("base64");

    const gemHost = "generativelanguage." + "googleapis.com";
    const models = ["gemini-2.5-flash-lite", "gemini-2.5-flash"];
    let answerText = "Sorry, I could not get an answer.";

    // 1. Get complete 2-to-3 sentence answer (thinkingBudget: 0 prevents mid-sentence token cutoffs!)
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
          generationConfig: { maxOutputTokens: 500, thinkingConfig: { thinkingBudget: 0 } }
        })
      });

      if (geminiRes.ok) {
        const data = await geminiRes.json();
        answerText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || answerText;
        break;
      }
    }

    // 2. Synthesize natural human voice (Aoede) -> downsample 24kHz to crisp 8kHz mono WAV (~50KB total)
    const speechText = answerText === "GO_DOWN" ? "Scrolled down." : answerText === "GO_UP" ? "Scrolled up." : answerText;
    const ttsUrl = "https://" + gemHost + "/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=" + process.env.GEMINI_API_KEY;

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

    if (!ttsRes.ok) throw new Error("TTS failed: " + ttsRes.status);

    const ttsData = await ttsRes.json();
    const pcmBase64 = ttsData?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!pcmBase64) throw new Error("No audio data");

    // Downsample 24kHz -> 8kHz (every 3rd sample = 1/3rd the size, fits 100% in ESP32 RAM!)
    const pcm24k = Buffer.from(pcmBase64, "base64");
    const numSamples8k = Math.floor(pcm24k.length / 6);
    const pcm8k = Buffer.alloc(numSamples8k * 2);
    for (let i = 0; i < numSamples8k; i++) {
      pcm8k.writeInt16LE(pcm24k.readInt16LE(i * 6), i * 2);
    }

    const wavHeader = Buffer.alloc(44);
    wavHeader.write("RIFF", 0);
    wavHeader.writeUInt32LE(36 + pcm8k.length, 4);
    wavHeader.write("WAVEfmt ", 8);
    wavHeader.writeUInt32LE(16, 16);
    wavHeader.writeUInt16LE(1, 20);
    wavHeader.writeUInt16LE(1, 22);
    wavHeader.writeUInt32LE(8000, 24);
    wavHeader.writeUInt32LE(16000, 28);
    wavHeader.writeUInt16LE(2, 32);
    wavHeader.writeUInt16LE(16, 34);
    wavHeader.write("data", 36);
    wavHeader.writeUInt32LE(pcm8k.length, 40);

    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("X-Answer-Text", encodeURIComponent(answerText));
    return res.status(200).send(Buffer.concat([wavHeader, pcm8k]));
  } catch (e) {
    return res.status(500).send(e.message);
  }
}
