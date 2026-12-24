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
              { text: "Listen to the user audio question and directly answer it. Do NOT repeat the question. If they say scroll down or go down, reply ONLY GO_DOWN. If they say scroll up or go up, reply ONLY GO_UP. Otherwise give a clear, complete 2 sentence answer (around 22 to 28 words), plain English text only without markdown or emojis." },
              { inline_data: { mime_type: "audio/wav", data: base64Audio } }
            ]
          }],
          generationConfig: {
            maxOutputTokens: 350,
            thinkingConfig: { thinkingLevel: "minimal" }
          }
        })
      });

      if (geminiRes.ok) {
        const data = await geminiRes.json();
        answerText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || answerText;
        break;
      }
    }

    const speechText = answerText === "GO_DOWN" ? "Scrolled down." : answerText === "GO_UP" ? "Scrolled up." : answerText;
    const rawChunks = speechText.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [speechText];
    const mp3Parts = [];
    const ttsHost = "translate." + "google.com";

    for (const raw of rawChunks) {
      const subChunks = raw.trim().match(/.{1,75}(?:\s|$)/g) || [raw.trim()];
      for (const sub of subChunks) {
        const cleanSub = sub.trim();
        if (!cleanSub) continue;
        const ttsUrl = "https://" + ttsHost + "/translate_tts?ie=UTF-8&client=tw-ob&tl=en-IN&q=" + encodeURIComponent(cleanSub);
        const ttsRes = await fetch(ttsUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
        if (ttsRes.ok) mp3Parts.push(Buffer.from(await ttsRes.arrayBuffer()));
      }
    }

    const combinedMp3 = Buffer.concat(mp3Parts);
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", String(combinedMp3.length));
    res.setHeader("X-Answer-Text", encodeURIComponent(answerText));
    return res.status(200).end(combinedMp3);
  } catch (e) {
    return res.status(500).send(e.message);
  }
}
