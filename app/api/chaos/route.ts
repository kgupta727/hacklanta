import { NextRequest, NextResponse } from "next/server";

import { callOpenAIJson, normalizeIrregularOdds } from "@/lib/houseEngine";

export const runtime = "nodejs";

type OddsShift = {
  success: number;
  failure: number;
  catastrophic: number;
  wildcard: number;
};

type ChaosPayload = {
  decision?: string;
  current_odds?: Partial<OddsShift>;
  timeline?: string;
  parlay_mode?: boolean;
  parlay_decision?: string;
  parlay_current_odds?: Partial<OddsShift>;
  brutal_mode?: boolean;
};

type ChaosResponsePayload = {
  reaction: string;
  odds_shift: OddsShift;
  parlay_odds_shift: OddsShift;
  continuation_beats: Array<{ month: string; event: string; mood: string }>;
};

function normalizeShift(input: Partial<OddsShift>, fallback: OddsShift): OddsShift {
  const normalized = normalizeIrregularOdds({
    success: Number(input.success ?? fallback.success),
    failure: Number(input.failure ?? fallback.failure),
    catastrophic: Number(input.catastrophic ?? fallback.catastrophic),
    wildcard: Number(input.wildcard ?? fallback.wildcard),
  });

  return {
    success: normalized.success,
    failure: normalized.failure,
    catastrophic: normalized.catastrophic,
    wildcard: normalized.wildcard,
  };
}

function hashToInt(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function readBrutalMode(raw: unknown): boolean {
  if (typeof raw === "boolean") {
    return raw;
  }

  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    return normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on";
  }

  if (typeof raw === "number") {
    return raw === 1;
  }

  return false;
}

function brutalChaosTag(seed: string, index: number): string {
  const tags = [
    "The house calls this the arrogance surcharge.",
    "This is where bad downside math gets audited in public.",
    "Your confidence remains expensive and under-hedged.",
    "The table respects execution, not heroic storytelling.",
    "Chaos is not your enemy here; your weak contingency planning is.",
    "This is reality collecting a debt your optimism signed.",
  ];

  return tags[hashToInt(`${seed}-${index}`) % tags.length] ?? tags[0];
}

function forceBrutalChaos(payload: ChaosResponsePayload, decision: string, variable: string): ChaosResponsePayload {
  const reaction = `CHAOS VARIABLE: ${variable}. House reaction: your plan just met its weakest seam. ${brutalChaosTag(decision, 77)}`;
  const continuation_beats = payload.continuation_beats.map((beat, index) => ({
    ...beat,
    event: `${beat.event} ${brutalChaosTag(decision + variable, index)}`,
  }));

  return {
    ...payload,
    reaction,
    continuation_beats,
  };
}

function applyChaos(base: OddsShift, seed: string): OddsShift {
  const h = hashToInt(seed);
  const swing = 15 + (h % 11);
  const direction = h % 2 === 0 ? 1 : -1;

  const success = base.success + swing * direction;
  const failure = base.failure - Math.floor(swing * 0.45) * direction;
  const catastrophic = base.catastrophic - Math.floor(swing * 0.4) * direction;
  const wildcard = base.wildcard + Math.floor(swing * 0.52);

  return normalizeShift(
    {
      success,
      failure,
      catastrophic,
      wildcard,
    },
    base,
  );
}

function fallbackVariable(seed: string): string {
  const options = [
    "a surprise regulatory policy update hits your exact category",
    "a key relationship turns from neutral to active resistance",
    "an unexpected mentor opens one high-leverage distribution channel",
    "a health disruption removes 30% of your execution bandwidth for a quarter",
    "a sudden market freeze blocks funding paths for six months",
    "an incumbent exits and leaves a temporary vacuum in your niche",
  ];

  return options[hashToInt(seed) % options.length];
}

export async function POST(request: NextRequest) {
  try {
    const payload = (await request.json()) as ChaosPayload;

    const decision = String(payload.decision ?? "").trim();
    if (!decision) {
      return NextResponse.json({ error: "decision is required" }, { status: 400 });
    }

    const base = normalizeShift(payload.current_odds ?? {}, {
      success: 29,
      failure: 42,
      catastrophic: 21,
      wildcard: 8,
    });

    const parlayBase = normalizeShift(payload.parlay_current_odds ?? {}, {
      success: 33,
      failure: 38,
      catastrophic: 21,
      wildcard: 8,
    });

    const brutalMode = readBrutalMode(payload.brutal_mode);

    const variable = fallbackVariable(decision + String(payload.timeline ?? ""));
    const localPrimary = applyChaos(base, `${decision}-primary`);
    const localParlay = applyChaos(parlayBase, `${decision}-parlay-${String(payload.parlay_decision ?? "")}`);

    let fallback: ChaosResponsePayload = {
      reaction: `CHAOS VARIABLE: ${variable}. The table just moved under your feet.`,
      odds_shift: localPrimary,
      parlay_odds_shift: localParlay,
      continuation_beats: [
        {
          month: "Immediate",
          event: `The surprise lands: ${variable}. Everyone scrambles for a narrative before they build a plan.`,
          mood: "turning",
        },
        {
          month: "Month 2",
          event: "Second-order effects begin compounding through cash, trust, and opportunity cost.",
          mood: "climax",
        },
        {
          month: "Month 5",
          event: "Your edge now depends on adaptation speed, not original confidence.",
          mood: "resolution",
        },
      ],
    };

    if (brutalMode) {
      fallback = forceBrutalChaos(fallback, decision, variable);
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(fallback);
    }

    const prompt = `Generate a single unexpected variable that would meaningfully affect this decision. It should be plausible but surprising - something the player did not think of. Then calculate new odds as if this variable just became true.

Chaos variables should be specific and varied: financial shocks, relationship changes, market events, health events, regulatory changes, unexpected opportunities.
Chaos odds shifts are more dramatic than normal scenario injections - swing 15-25 points, still irregular numbers, still sum to 100.

${brutalMode ? "Brutal mode ON: tone must be ruthless and darkly funny. Roast weak assumptions in reaction and continuation beats." : "Brutal mode OFF: keep voice sharp but measured."}
Do not use slurs, protected-class attacks, family-targeted abuse, or self-harm content.

Return JSON with keys: reaction, odds_shift, parlay_odds_shift, continuation_beats.

Decision: ${decision}
Current odds: ${JSON.stringify(base)}
Timeline: ${String(payload.timeline ?? "")}
Parlay mode: ${Boolean(payload.parlay_mode)}
Parlay decision: ${String(payload.parlay_decision ?? "")}
Parlay current odds: ${JSON.stringify(parlayBase)}`;

    try {
      const raw = await callOpenAIJson({
        apiKey,
        system: "You are The House chaos engine. Output JSON only.",
        user: prompt,
        temperature: brutalMode ? 0.9 : 0.7,
      });

      const parsed = JSON.parse(raw) as {
        reaction?: string;
        odds_shift?: Partial<OddsShift>;
        parlay_odds_shift?: Partial<OddsShift>;
        continuation_beats?: Array<{ month?: string; event?: string; mood?: string }>;
      };

      const beats = Array.isArray(parsed.continuation_beats)
        ? parsed.continuation_beats
            .map((beat) => ({
              month: String(beat.month ?? "Month ?"),
              event: String(beat.event ?? "The board keeps moving."),
              mood: String(beat.mood ?? "tense"),
            }))
            .slice(0, 3)
        : fallback.continuation_beats;

      let responsePayload: ChaosResponsePayload = {
        reaction:
          typeof parsed.reaction === "string" && parsed.reaction.trim()
            ? parsed.reaction
            : fallback.reaction,
        odds_shift: normalizeShift(parsed.odds_shift ?? {}, fallback.odds_shift),
        parlay_odds_shift: normalizeShift(parsed.parlay_odds_shift ?? {}, fallback.parlay_odds_shift),
        continuation_beats: beats,
      };

      if (brutalMode) {
        responsePayload = forceBrutalChaos(responsePayload, decision, variable);
      }

      return NextResponse.json(responsePayload);
    } catch {
      return NextResponse.json(fallback);
    }
  } catch {
    return NextResponse.json({ error: "chaos failed" }, { status: 500 });
  }
}
