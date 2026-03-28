import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  buildDealerUserMessage,
  createSignedAnalysisToken,
  getDealerSystemPrompt,
  resolveDealerPersona,
  runBookkeeper,
  type DealerMemoryInput,
} from "@/lib/houseEngine";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return NextResponse.json({ error: "Missing API key." }, { status: 500 });
  }

  let decision = "";
  let memory: DealerMemoryInput | undefined;
  let brutalMode = false;

  try {
    const body = await request.json();
    decision = typeof body?.decision === "string" ? body.decision.trim() : "";
    memory = (body?.memory ?? undefined) as DealerMemoryInput | undefined;
    brutalMode = Boolean(body?.brutal_mode);
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  if (!decision) {
    return NextResponse.json({ error: "Missing decision." }, { status: 400 });
  }

  let bookkeeper;

  try {
    bookkeeper = await runBookkeeper(apiKey, decision);
  } catch (error) {
    return NextResponse.json(
      { error: "Bookkeeper stage failed.", details: String(error) },
      { status: 502 },
    );
  }

  const sessionId = memory?.sessionId ?? randomUUID();
  const persona = brutalMode ? "mean" : resolveDealerPersona(memory);
  const analysisToken = createSignedAnalysisToken(bookkeeper, decision, apiKey, sessionId);
  const dealerUserMessage = buildDealerUserMessage({
    decision,
    bookkeeper,
    memory,
    persona,
    brutalMode,
  });

  const upstreamResponse = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "gpt-4o",
      stream: true,
      temperature: brutalMode ? 0.75 : 0.25,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: getDealerSystemPrompt(brutalMode) },
        { role: "user", content: dealerUserMessage },
      ],
    }),
  });

  if (!upstreamResponse.ok || !upstreamResponse.body) {
    const errorText = await upstreamResponse.text();
    return NextResponse.json(
      { error: "OpenAI request failed.", details: errorText },
      { status: 502 },
    );
  }

  const reader = upstreamResponse.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let buffer = "";

      const flushLine = (line: string) => {
        const trimmed = line.trim();

        if (!trimmed.startsWith("data:")) {
          return false;
        }

        const payload = trimmed.slice(5).trim();

        if (payload === "[DONE]") {
          controller.close();
          return true;
        }

        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };

          const content = parsed.choices?.[0]?.delta?.content;

          if (content) {
            controller.enqueue(encoder.encode(content));
          }
        } catch {
          return false;
        }

        return false;
      };

      try {
        while (true) {
          const { done, value } = await reader.read();

          if (done) {
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (flushLine(line)) {
              return;
            }
          }
        }

        if (buffer) {
          flushLine(buffer);
        }

        controller.close();
      } catch {
        controller.error(new Error("Streaming pipeline failed."));
      } finally {
        reader.releaseLock();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "x-analysis-token": analysisToken,
      "x-archetype-guess": bookkeeper.archetype_guess,
      "x-dealer-persona": persona,
      "x-brutal-mode": brutalMode ? "1" : "0",
      "x-session-id": sessionId,
    },
  });
}
