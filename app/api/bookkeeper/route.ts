import { NextRequest, NextResponse } from "next/server";

import { runBookkeeper } from "@/lib/houseEngine";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return NextResponse.json({ error: "Missing API key." }, { status: 500 });
  }

  let decision = "";

  try {
    const body = (await request.json()) as { decision?: string };
    decision = String(body?.decision ?? "").trim();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  if (!decision) {
    return NextResponse.json({ error: "decision is required" }, { status: 400 });
  }

  try {
    const analysis = await runBookkeeper(apiKey, decision);
    return NextResponse.json({ analysis });
  } catch (error) {
    return NextResponse.json(
      {
        error: "bookkeeper failed",
        details: String(error),
      },
      { status: 502 },
    );
  }
}
