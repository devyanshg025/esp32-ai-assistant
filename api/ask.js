export const config = { api: { bodyParser: false } };

async function getNeuralTTS(text) {
  // Uses Microsoft Edge's warm Indian-English Neural voice (en-IN-NeerjaNeural) -> 1 single unbroken MP3 (~30KB)!
  const ssml = `<speak version='1.0' xmlns='http://w3.org' xml:lang='en-IN'><voice name='en-IN-NeerjaNeural'><prosody rate='-4%' pitch='+0Hz'>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</prosody></voice></speak>`;
  const ttsEndpoint = "https://bing.com";
  const res = await fetch(ttsEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    },
    body: ssml
  });
  if (res.ok) return Buffer.from(await res.arrayBuffer());
  return null;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(200).send("OK");

  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const wavBuffer = Buffer.concat(chunks);
    const base64Audio = wavBuffer.toString("base64");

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

    const speechText = answerText === "GO_DOWN" ? "Scrolled down." : answerText === "GO_UP" ? "Scrolled up." : answerText;
    let finalMp3 = await getNeuralTTS(speechText);

    // Fallback to single clean TTS if neural endpoint is busy
    if (!finalMp3 || finalMp3.length < 200) {
      const ttsHost = "translate." + "google.com";
      const ttsUrl = "https://" + ttsHost + "/translate_tts?ie=UTF-8&client=tw-ob&tl=en-IN&q=" + encodeURIComponent(speechText.slice(0, 180));
      const fallbackRes = await fetch(ttsUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
      if (fallbackRes.ok) finalMp3 = Buffer.from(await fallbackRes.arrayBuffer());
    }

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("X-Answer-Text", encodeURIComponent(answerText));
    return res.status(200).send(finalMp3 || Buffer.alloc(0));
  } catch (e) {
    return res.status(500).send(e.message);
  }
}
