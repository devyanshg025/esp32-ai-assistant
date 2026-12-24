import { EdgeTTS } from "edge-tts-universal";

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(200).send("OK");

  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const wavBuffer = Buffer.concat(chunks);
    const base64Audio = wavBuffer.toString("base64");

    // 1. Ask Gemini (with automatic fallback)
    const models = ["gemini-3.5-flash-lite", "gemini-3-flash-preview", "gemini-2.5-flash"];
    let answerText = "Sorry, I could not get an answer.";
    const gemHost = "generativelanguage." + "googleapis.com";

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
              { text: "Listen to the user audio question and directly answer it. Do NOT repeat the question. If they say scroll down or go down, reply ONLY GO_DOWN. If they say scroll up or go up, reply ONLY GO_UP. Otherwise give a clear, informative 3 sentence answer (around 35 to 45 words), plain English text only without markdown or emojis." },
              { inline_data: { mime_type: "audio/wav", data: base64Audio } }
            ]
          }],
          generationConfig: { maxOutputTokens: 250 }
        })
      });

      if (geminiRes.ok) {
        const data = await geminiRes.json();
        answerText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || answerText;
        break;
      }
    }

    // 2. Generate ONE single, smooth Indian-English Neural MP3 (~28KB total, zero chunking!)
    const speechText = answerText === "GO_DOWN" ? "Scrolled down." : answerText === "GO_UP" ? "Scrolled up." : answerText;
    const tts = new EdgeTTS(speechText, "en-IN-NeerjaNeural");
    const result = await tts.synthesize();
    const audioBuffer = Buffer.from(await result.audio.arrayBuffer());

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("X-Answer-Text", encodeURIComponent(answerText));
    return res.status(200).send(audioBuffer);
  } catch (e) {
    return res.status(500).send(e.message);
  }
}
