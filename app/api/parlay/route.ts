import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  buildDealerUserMessage,
  callOpenAIJson,
  getDealerSystemPrompt,
  parseDealerJson,
  resolveDealerPersona,
  runBookkeeper,
  type DealerMemoryInput,
  type DealerResponse,
  type OddsShape,
} from "@/lib/houseEngine";

export const runtime = "nodejs";

type ParlayBody = {
  betA?: string;
  betB?: string;
  memory?: DealerMemoryInput;
};

type ComparisonPayload = {
  better_bet: "betA" | "betB";
  risk_delta: string;
  variance_gap: string;
  shared_failure_modes: string[];
  shared_wildcards: string[];
  dealer_line: string;
};

function scoreOdds(odds: OddsShape): number {
  return odds.success - odds.failure * 0.55 - odds.catastrophic * 0.95 + odds.wildcard * 0.2;
}

function uniqueIntersection(a: string[], b: string[]): string[] {
  const bSet = new Set(b.map((item) => item.toLowerCase()));
  const output: string[] = [];

  for (const item of a) {
    if (bSet.has(item.toLowerCase())) {
      output.push(item);
    }
  }

  return Array.from(new Set(output)).slice(0, 4);
}

function buildComparison(
  betAOutput: DealerResponse,
  betBOutput: DealerResponse,
  betARisks: string[],
  betBRisks: string[],
  betAWild: string[],
  betBWild: string[],
): ComparisonPayload {
  const scoreA = scoreOdds(betAOutput.odds);
  const scoreB = scoreOdds(betBOutput.odds);
  const better = scoreA >= scoreB ? "betA" : "betB";

  const riskDiff = Math.abs(betAOutput.odds.catastrophic - betBOutput.odds.catastrophic);
  const varianceDiff = Math.abs(betAOutput.odds.wildcard - betBOutput.odds.wildcard);

  const sharedFailureModes = uniqueIntersection(betARisks, betBRisks);
  const sharedWildcards = uniqueIntersection(betAWild, betBWild);

  const dealerLine =
    better === "betA"
      ? `Bet A pays cleaner tonight. It prints ${betAOutput.odds.success}% success against ${betBOutput.odds.success}% on Bet B, and the catastrophic spread favors A by ${riskDiff} points. If you insist on a parlay brain, anchor on A and hedge B's variance.`
      : `Bet B owns this table. It carries ${betBOutput.odds.success}% success while Bet A lags at ${betAOutput.odds.success}%, and the catastrophic spread gives B a ${riskDiff}-point edge. If you're stacking chips, B is the leg that keeps the lights on.`;

  return {
    better_bet: better,
    risk_delta: `${riskDiff} point catastrophic-risk difference`,
    variance_gap: `${varianceDiff} point wildcard variance gap`,
    shared_failure_modes:
      sharedFailureModes.length > 0
        ? sharedFailureModes
        : ["Both bets punish weak execution and thin emotional runway."],
    shared_wildcards:
      sharedWildcards.length > 0
        ? sharedWildcards
        : ["Both bets can be flipped by one unpredictable relationship or market signal."],
    dealer_line: dealerLine,
  };
}

async function runDecisionPass(params: {
  apiKey: string;
  decision: string;
  memory?: DealerMemoryInput;
}): Promise<{ output: DealerResponse; risks: string[]; wildcards: string[]; archetype: string }> {
  const bookkeeper = await runBookkeeper(params.apiKey, params.decision);
  const persona = resolveDealerPersona(params.memory);

  const rawDealer = await callOpenAIJson({
    apiKey: params.apiKey,
    system: getDealerSystemPrompt(),
    user: buildDealerUserMessage({
      decision: params.decision,
      bookkeeper,
      memory: params.memory,
      persona,
    }),
    temperature: 0.25,
  });

  const output = parseDealerJson(rawDealer, persona);

  return {
    output,
    risks: bookkeeper.risk_factors,
    wildcards: bookkeeper.hidden_variables,
    archetype: bookkeeper.archetype_guess,
  };
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return NextResponse.json({ error: "Missing API key." }, { status: 500 });
  }

  let body: ParlayBody;

  try {
    body = (await request.json()) as ParlayBody;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const betA = typeof body.betA === "string" ? body.betA.trim() : "";
  const betB = typeof body.betB === "string" ? body.betB.trim() : "";

  if (betA.length < 10 || betB.length < 10) {
    return NextResponse.json(
      { error: "Both bets must be present and at least 10 characters." },
      { status: 400 },
    );
  }

  try {
    const [betAPass, betBPass] = await Promise.all([
      runDecisionPass({ apiKey, decision: betA, memory: body.memory }),
      runDecisionPass({ apiKey, decision: betB, memory: body.memory }),
    ]);

    const comparison = buildComparison(
      betAPass.output,
      betBPass.output,
      betAPass.risks,
      betBPass.risks,
      betAPass.wildcards,
      betBPass.wildcards,
    );

    return NextResponse.json({
      sessionId: body.memory?.sessionId ?? randomUUID(),
      betA: {
        decision: betA,
        ...betAPass.output,
        archetype_guess: betAPass.archetype,
      },
      betB: {
        decision: betB,
        ...betBPass.output,
        archetype_guess: betBPass.archetype,
      },
      comparison,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: "Parlay pipeline failed.",
        details: String(error),
      },
      { status: 502 },
    );
  }
}
