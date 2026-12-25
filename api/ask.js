
import { MPEGDecoder } from "mpg123-decoder";

export const maxDuration = 60;
export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).send("Method not allowed");
  }

  try {
    // Receive WAV audio from ESP32
    const chunks = [];

    for await (const chunk of req) {
      chunks.push(chunk);
    }

    const wavBuffer = Buffer.concat(chunks);

    console.log("Received WAV:", wavBuffer.length, "bytes");

    if (wavBuffer.length <= 44) {
      throw new Error("Received audio is empty");
    }

    const base64Audio = wavBuffer.toString("base64");

    // Ask Gemini
    const models = [
      "gemini-2.5-flash",
      "gemini-3-flash-preview"
    ];

    let answerText = "";

    for (const model of models) {
      const apiUrl =
        "https://generativelanguage.googleapis.com/v1beta/models/" +
        model +
        ":generateContent?key=" +
        process.env.GEMINI_API_KEY;

      const geminiRes = await fetch(apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          contents: [{
            parts: [
              {
                text:
                  "Listen to the user's audio question and answer " +
                  "in 2 clear, complete sentences, under 135 characters. " +
                  "Do not repeat the question. Plain English only."
              },
              {
                inline_data: {
                  mime_type: "audio/wav",
                  data: base64Audio
                }
              }
            ]
          }],
          generationConfig: {
            maxOutputTokens: 100,
            thinkingConfig: {
              thinkingBudget: 0
            }
          }
        })
      });

      if (geminiRes.ok) {
        const data = await geminiRes.json();

        answerText =
          data?.candidates?.[0]?.content?.parts
            ?.map(p => p.text || "")
            .join(" ")
            .trim() || "";

        if (answerText) break;
      } else {
        console.error(
          "Gemini error:",
          model,
          geminiRes.status,
          await geminiRes.text()
        );
      }
    }

    if (!answerText) {
      throw new Error("Gemini did not generate an answer");
    }

    console.log("Gemini answer:", answerText);

    // Google TTS
    const ttsUrl =
      "https://translate.google.com/translate_tts?" +
      "ie=UTF-8&client=tw-ob&tl=en-IN&q=" +
      encodeURIComponent(answerText.slice(0, 155));

    const ttsRes = await fetch(ttsUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0"
      }
    });

    if (!ttsRes.ok) {
      throw new Error("Google TTS failed: " + ttsRes.status);
    }

    const mp3Bytes = new Uint8Array(
      await ttsRes.arrayBuffer()
    );

    console.log("MP3 received:", mp3Bytes.length, "bytes");

    if (mp3Bytes.length < 100) {
      throw new Error("Google TTS returned empty audio");
    }

    // Decode MP3 into PCM
    const decoder = new MPEGDecoder();

    await decoder.ready;

    const decoded = decoder.decode(mp3Bytes);

    decoder.free();

    const channelData = decoded.channelData;
    const sampleRate = decoded.sampleRate;

    if (
      !channelData ||
      !channelData[0] ||
      channelData[0].length === 0
    ) {
      throw new Error("MP3 decoding produced no PCM samples");
    }

    const left = channelData[0];
    const right = channelData[1] || left;

    // Convert stereo MP3 to mono PCM at 8000 Hz
    const targetRate = 8000;
    const outSamples = Math.floor(
      left.length * targetRate / sampleRate
    );

    const pcm16Buf = Buffer.alloc(outSamples * 2);

    for (let i = 0; i < outSamples; i++) {
      const pos = i * sampleRate / targetRate;
      const idx = Math.floor(pos);
      const fraction = pos - idx;

      const next = Math.min(idx + 1, left.length - 1);

      const l =
        left[idx] * (1 - fraction) +
        left[next] * fraction;

      const r =
        right[idx] * (1 - fraction) +
        right[next] * fraction;

      const mono = (l + r) / 2;

      const sample = Math.max(
        -32768,
        Math.min(32767, Math.round(mono * 30000))
      );

      pcm16Buf.writeInt16LE(sample, i * 2);
    }

    console.log(
      "PCM generated:",
      pcm16Buf.length,
      "bytes",
      "Duration:",
      (outSamples / targetRate).toFixed(2),
      "seconds"
    );

    if (pcm16Buf.length < 100) {
      throw new Error("Generated PCM audio is too small");
    }

    // Send PCM to ESP32
    res.setHeader(
      "Content-Type",
      "application/octet-stream"
    );

    res.setHeader(
      "Content-Length",
      String(pcm16Buf.length)
    );

    res.setHeader(
      "X-Answer-Text",
      encodeURIComponent(answerText)
    );

    return res.status(200).end(pcm16Buf);

  } catch (e) {
    console.error("SERVER ERROR:", e);

    return res.status(500).send(e.message);
  }
}
