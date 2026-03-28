import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

type Mood = "hopeful" | "tense" | "turning" | "climax" | "resolution" | string;

const MOOD_GRADIENTS: Record<string, string> = {
  hopeful: "linear-gradient(180deg, #0b1f12 0%, #0f3a24 55%, #060a06 100%)",
  tense: "linear-gradient(180deg, #1a1a0f 0%, #3a3118 55%, #060a06 100%)",
  turning: "linear-gradient(180deg, #1b1211 0%, #472824 55%, #060a06 100%)",
  climax: "linear-gradient(180deg, #200f0f 0%, #4b1717 55%, #060a06 100%)",
  resolution: "linear-gradient(180deg, #161616 0%, #3b3224 55%, #060a06 100%)",
};

const MOOD_SVG_COLORS: Record<string, { from: string; to: string; accent: string }> = {
  hopeful: { from: "#0f311f", to: "#0a1310", accent: "#3ddc84" },
  tense: { from: "#3c3117", to: "#11100c", accent: "#e4be52" },
  turning: { from: "#4c2725", to: "#140f0f", accent: "#ff8b7c" },
  climax: { from: "#5a1b1b", to: "#150b0b", accent: "#ff5a5a" },
  resolution: { from: "#453822", to: "#12100d", accent: "#f0d58a" },
};

function fallbackGradient(mood: Mood): string {
  return MOOD_GRADIENTS[String(mood).toLowerCase()] ??
    "linear-gradient(180deg, #111111 0%, #1f1f1f 55%, #060a06 100%)";
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wordWrap(input: string, width: number): string[] {
  const words = input.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";

  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= width) {
      line = candidate;
    } else {
      if (line) {
        lines.push(line);
      }
      line = word;
    }
  }

  if (line) {
    lines.push(line);
  }

  return lines;
}

function makeFallbackImageData(params: {
  mood: Mood;
  timeline: string;
  beatText: string;
}): string {
  const moodKey = String(params.mood).toLowerCase();
  const palette = MOOD_SVG_COLORS[moodKey] ?? {
    from: "#242424",
    to: "#0f0f0f",
    accent: "#d0b56a",
  };

  const title = escapeXml(params.timeline || "SIMULATION");
  const safeText = escapeXml(params.beatText || "The table turns. The next beat is loading.");
  const textLines = wordWrap(safeText, 54).slice(0, 4);

  const lineNodes = textLines
    .map((line, index) => `<text x="76" y="${360 + index * 40}" font-size="28" fill="#f2ece0" font-family="Georgia, Times New Roman, serif">${line}</text>`)
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${palette.from}"/>
      <stop offset="100%" stop-color="${palette.to}"/>
    </linearGradient>
    <pattern id="grid" width="26" height="26" patternUnits="userSpaceOnUse">
      <path d="M26 0H0V26" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
    </pattern>
  </defs>
  <rect width="1280" height="720" fill="url(#bg)"/>
  <rect width="1280" height="720" fill="url(#grid)"/>
  <rect x="64" y="72" width="1152" height="2" fill="${palette.accent}" opacity="0.75"/>
  <text x="76" y="56" font-size="22" letter-spacing="3" fill="${palette.accent}" font-family="Consolas, Courier New, monospace">THE HOUSE :: ${title}</text>
  <rect x="72" y="154" width="6" height="226" fill="${palette.accent}"/>
  ${lineNodes}
  <circle cx="1120" cy="128" r="44" fill="${palette.accent}" opacity="0.22"/>
  <circle cx="1120" cy="128" r="18" fill="${palette.accent}" opacity="0.45"/>
</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const GEMINI_IMAGE_MODELS = [
  "gemini-2.0-flash-preview-image-generation",
  "gemini-2.0-flash-exp-image-generation",
];

const GEMINI_TIMEOUT_MS = 18000;
const OPENAI_TIMEOUT_MS = 22000;
const IMAGE_BUDGET_MS = 24000;

type GeminiGenerateResponse = {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        inlineData?: {
          data?: string;
          mimeType?: string;
        };
      }>;
    };
  }>;
};

function extractGeminiInlineImage(response: GeminiGenerateResponse): { data: string; mimeType: string } | null {
  const candidates = response.candidates ?? [];

  for (const candidate of candidates) {
    const parts = candidate.content?.parts ?? [];

    for (const part of parts) {
      const data = part.inlineData?.data;
      if (data) {
        return {
          data,
          mimeType: part.inlineData?.mimeType || "image/png",
        };
      }
    }
  }

  return null;
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function generateWithGemini(params: {
  apiKey: string;
  prompt: string;
}): Promise<{ imageData: string; mimeType: string } | null> {
  const modelTasks = GEMINI_IMAGE_MODELS.map(async (model) => {
    const response = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${params.apiKey}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: params.prompt }] }],
          generationConfig: {
            responseModalities: ["IMAGE", "TEXT"],
          },
        }),
      },
      GEMINI_TIMEOUT_MS,
    );

    if (!response.ok) {
      throw new Error("GEMINI_MODEL_FAILED");
    }

    const json = (await response.json()) as GeminiGenerateResponse;
    const image = extractGeminiInlineImage(json);

    if (!image) {
      throw new Error("GEMINI_NO_IMAGE");
    }

    return {
      imageData: image.data,
      mimeType: image.mimeType,
    };
  });

  try {
    return await Promise.any(modelTasks);
  } catch {
    return null;
  }
}

async function generateWithOpenAI(params: {
  apiKey: string;
  prompt: string;
}): Promise<string | null> {
  try {
    const response = await fetchWithTimeout("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-image-1",
        prompt: params.prompt,
        size: "1024x1024",
        quality: "medium",
        output_format: "png",
        n: 1,
      }),
    }, OPENAI_TIMEOUT_MS);

    if (!response.ok) {
      return null;
    }

    const json = (await response.json()) as {
      data?: Array<{
        b64_json?: string;
      }>;
    };

    const base64 = json.data?.[0]?.b64_json;
    return base64 && base64.trim() ? base64 : null;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  try {
    const payload = (await request.json()) as {
      beat_text?: string;
      mood?: Mood;
      timeline?: string;
      decision?: string;
    };

    const beatText = String(payload?.beat_text ?? "").trim();
    const mood = String(payload?.mood ?? "tense");
    const timeline = String(payload?.timeline ?? "");
    const decision = String(payload?.decision ?? "");

    const gradient = fallbackGradient(mood);
    const geminiApiKey = process.env.GEMINI_API_KEY;
    const openaiApiKey = process.env.OPENAI_API_KEY;

    if (!beatText) {
      return NextResponse.json({
        image_data: makeFallbackImageData({
          mood,
          timeline,
          beatText: "The table turns. The next beat is loading.",
        }),
        fallback_gradient: gradient,
      });
    }

    const prompt = `Cinematic noir atmospheric photograph: ${beatText}. Mood: ${mood}. Color palette dominated by deep casino greens and warm gold highlights. Dramatic chiaroscuro lighting. No people. No text. No faces. Environmental storytelling only. Deep shadows. 8mm film grain texture. Anamorphic lens flare. Hyperrealistic. Wide establishing shot composition. Timeline: ${timeline}. Decision context: ${decision}.`;

    const providerTasks: Array<Promise<{ image_data: string }>> = [];

    if (geminiApiKey) {
      providerTasks.push(
        (async () => {
          const geminiImage = await generateWithGemini({
            apiKey: geminiApiKey,
            prompt,
          });

          if (!geminiImage) {
            throw new Error("GEMINI_FAILED");
          }

          return {
            image_data: `data:${geminiImage.mimeType};base64,${geminiImage.imageData}`,
          };
        })(),
      );
    }

    if (openaiApiKey) {
      providerTasks.push(
        (async () => {
          const openaiBase64 = await generateWithOpenAI({
            apiKey: openaiApiKey,
            prompt,
          });

          if (!openaiBase64) {
            throw new Error("OPENAI_FAILED");
          }

          return {
            image_data: `data:image/png;base64,${openaiBase64}`,
          };
        })(),
      );
    }

    if (providerTasks.length > 0) {
      const budgetTimeout = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("IMAGE_BUDGET_TIMEOUT")), IMAGE_BUDGET_MS);
      });

      try {
        const fastest = await Promise.race([Promise.any(providerTasks), budgetTimeout]);
        return NextResponse.json({
          image_data: fastest.image_data,
          fallback_gradient: gradient,
        });
      } catch {
        // fall through to gradient-only response
      }
    }

    return NextResponse.json({
      image_data: makeFallbackImageData({
        mood,
        timeline,
        beatText,
      }),
      fallback_gradient: gradient,
    });
  } catch {
    return NextResponse.json({
      image_data: makeFallbackImageData({
        mood: "tense",
        timeline: "SIMULATION",
        beatText: "The image engine stalled. The table is showing fallback visuals.",
      }),
      fallback_gradient: fallbackGradient("tense"),
    });
  }
}
