import { NextRequest, NextResponse } from "next/server";
import {
  callOpenAIJson,
  decodeSignedAnalysisToken,
  normalizeOdds,
  type OddsShape,
} from "@/lib/houseEngine";

export const runtime = "nodejs";

type RecalculateBody = {
  analysisToken?: string;
  baselineOdds?: Partial<OddsShape>;
  modifiers?: {
    experience?: "amateur" | "competent" | "veteran";
    runway?: "0-6" | "6-12" | "12+";
    riskTolerance?: "low" | "medium" | "high";
    marketClimate?: number;
    supportNetwork?: number;
    scenario?: string;
  };
  chaos?: boolean;
};

function fallbackOdds(
  baseline: OddsShape,
  modifiers: NonNullable<RecalculateBody["modifiers"]> | undefined,
  chaos: boolean,
): OddsShape {
  let success = baseline.success;
  let failure = baseline.failure;
  let catastrophic = baseline.catastrophic;
  let wildcard = baseline.wildcard;

  if (modifiers) {
    if (modifiers.experience === "veteran") {
      success += 8;
      failure -= 4;
    }

    if (modifiers.experience === "amateur") {
      success -= 8;
      failure += 5;
      catastrophic += 3;
    }

    if (modifiers.runway === "12+") {
      success += 6;
      catastrophic -= 4;
    }

    if (modifiers.runway === "0-6") {
      success -= 6;
      catastrophic += 6;
    }

    if (modifiers.riskTolerance === "high") {
      wildcard += 4;
      catastrophic += 2;
    }

    if (modifiers.riskTolerance === "low") {
      catastrophic -= 3;
      failure += 2;
    }

    success += Math.round((modifiers.marketClimate ?? 0) * 2.5);
    success += Math.round((modifiers.supportNetwork ?? 0) * 2.0);
    failure -= Math.round((modifiers.supportNetwork ?? 0) * 1.5);
  }

  if (chaos) {
    success -= 3;
    failure += 1;
    catastrophic += 2;
    wildcard += 8;
  }

  return normalizeOdds({
    success,
    failure,
    catastrophic,
    wildcard,
    success_note: baseline.success_note,
    failure_note: baseline.failure_note,
    catastrophic_note: baseline.catastrophic_note,
    wildcard_note: chaos
      ? "Chaos cracked the table: a bizarre side outcome now carries real weight."
      : baseline.wildcard_note,
  });
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return NextResponse.json({ error: "Missing API key." }, { status: 500 });
  }

  let body: RecalculateBody;

  try {
    body = (await request.json()) as RecalculateBody;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  if (!body.analysisToken) {
    return NextResponse.json({ error: "Missing analysis token." }, { status: 400 });
  }

  const decoded = decodeSignedAnalysisToken(body.analysisToken, apiKey);

  if (!decoded) {
    return NextResponse.json({ error: "Invalid analysis token." }, { status: 400 });
  }

  const baseline = normalizeOdds(body.baselineOdds ?? {});
  const chaos = Boolean(body.chaos);

  const recalcPrompt = `You are the quant desk behind The House.
Given a baseline decision analysis and modifiers, output recalculated odds only.
Return JSON only:
{
  "odds_shift": {
    "success": 0,
    "failure": 0,
    "catastrophic": 0,
    "wildcard": 0,
    "success_note": "",
    "failure_note": "",
    "catastrophic_note": "",
    "wildcard_note": ""
  }
}
Rules:
- The four outcomes are mutually exclusive and must sum to 100.
- Generate irregular numbers, avoid easy multiples of 5 unless statistically justified.
- Keep notes short and specific.
- If chaos=true, increase wildcard pressure with a vivid wildcard_note.`;

  const userPayload = {
    decision: decoded.decision,
    category: decoded.analysis.category,
    bookkeeper: decoded.analysis,
    baseline,
    modifiers: body.modifiers ?? {},
    chaos,
  };

  try {
    const raw = await callOpenAIJson({
      apiKey,
      system: recalcPrompt,
      user: JSON.stringify(userPayload),
      temperature: 0.2,
    });

    const parsed = JSON.parse(raw) as { odds?: Partial<OddsShape>; odds_shift?: Partial<OddsShape> };
    const odds = normalizeOdds(parsed.odds_shift ?? parsed.odds ?? baseline);

    return NextResponse.json({ odds });
  } catch {
    const odds = fallbackOdds(baseline, body.modifiers, chaos);
    return NextResponse.json({ odds });
  }
}
