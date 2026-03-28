import { NextRequest, NextResponse } from "next/server";

import { callOpenAIJson, normalizeIrregularOdds } from "@/lib/houseEngine";

export const runtime = "nodejs";

type TimelineKey = "SUCCESS" | "FAILURE" | "CATASTROPHIC" | "WILDCARD";

type Beat = {
  month: string;
  event: string;
  mood: "hopeful" | "tense" | "turning" | "climax" | "resolution" | string;
};

type OddsShift = {
  success: number;
  failure: number;
  catastrophic: number;
  wildcard: number;
};

type ScenarioPayload = {
  reaction: string;
  odds_shift: OddsShift;
  parlay_odds_shift: OddsShift;
  continuation_beats: Beat[];
};

function hashToInt(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function readBrutalMode(bookkeeperData: Record<string, unknown> | undefined): boolean {
  const raw = bookkeeperData?.brutal_mode;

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

function brutalScenarioTag(seed: string, index: number): string {
  const tags = [
    "The house calls this the ego tax phase.",
    "You are now paying interest on early overconfidence.",
    "This is where weak risk planning sends the bill.",
    "The table rewards execution, not dramatic self-belief.",
    "A pretty plan without shock absorbers always gets exposed here.",
    "This branch punishes fantasy and invoices reality.",
  ];

  return tags[hashToInt(`${seed}-${index}`) % tags.length] ?? tags[0];
}

function forceBrutalScenario(payload: ScenarioPayload, decision: string, scenario: string): ScenarioPayload {
  const reaction = `House reaction: ${scenario} just exposed your weakest assumption. ${brutalScenarioTag(decision, 91)}`;
  const continuation_beats = payload.continuation_beats.map((beat, index) => ({
    ...beat,
    event: `${beat.event} ${brutalScenarioTag(decision + scenario, index)}`,
  }));

  return {
    ...payload,
    reaction,
    continuation_beats,
  };
}

function safeTimeline(raw: unknown): TimelineKey {
  const value = String(raw ?? "SUCCESS").toUpperCase();
  if (value === "FAILURE" || value === "CATASTROPHIC" || value === "WILDCARD") {
    return value;
  }
  return "SUCCESS";
}

function safeBeats(input: unknown): Beat[] {
  if (!Array.isArray(input)) {
    return [];
  }

  return input
    .map((item) => {
      const source = item as Partial<Beat>;
      if (!source || typeof source.month !== "string" || typeof source.event !== "string") {
        return null;
      }

      return {
        month: source.month.trim() || "Month ?",
        event: source.event.trim() || "The branch gets darker.",
        mood: typeof source.mood === "string" && source.mood.trim() ? source.mood : "tense",
      };
    })
    .filter((item): item is Beat => Boolean(item))
    .slice(0, 3);
}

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

function localShift(
  timeline: TimelineKey,
  scenario: string,
  current: OddsShift,
  bias = 0,
): OddsShift {
  const h = hashToInt(`${scenario}-${bias}`);
  const severity = 11 + (h % 9);
  const positive = /(windfall|grant|offer|promotion|funded|hired|support|mentor)/i.test(scenario);

  let success = current.success;
  let failure = current.failure;
  let catastrophic = current.catastrophic;
  let wildcard = current.wildcard;

  if (positive) {
    success += 7 + (h % 7);
    failure -= 4 + (h % 4);
    catastrophic -= 2 + (h % 3);
    wildcard += 1;
  } else {
    success -= severity;
    failure += Math.floor(severity * 0.58);
    catastrophic += Math.floor(severity * 0.34);
    wildcard += 2;
  }

  if (timeline === "SUCCESS") {
    success += 2;
  }

  if (timeline === "CATASTROPHIC") {
    catastrophic += 4;
    success -= 2;
  }

  return normalizeShift(
    {
      success,
      failure,
      catastrophic,
      wildcard,
    },
    current,
  );
}

function fallbackBeats(scenario: string): Beat[] {
  return [
    {
      month: "Week 1",
      event: `The variable hits immediately: ${scenario}. Everyone pretends it is manageable for 48 hours.`,
      mood: "turning",
    },
    {
      month: "Month 2",
      event: "Second-order effects show up in cash, focus, and trust. The branch diverges hard.",
      mood: "climax",
    },
    {
      month: "Month 5",
      event: "You adapt or you bleed. The updated board is now honest about the path.",
      mood: "resolution",
    },
  ];
}

export async function POST(request: NextRequest) {
  try {
    const payload = (await request.json()) as {
      decision?: string;
      timeline?: TimelineKey;
      scenario?: string;
      beat_index?: number;
      bookkeeper_data?: Record<string, unknown>;
      parlay_mode?: boolean;
      parlay_bet?: string;
      current_odds?: Partial<OddsShift>;
      parlay_current_odds?: Partial<OddsShift>;
    };

    const decision = String(payload?.decision ?? "").trim();
    const scenario = String(payload?.scenario ?? "").trim();

    if (!decision || !scenario) {
      return NextResponse.json({ error: "decision and scenario are required" }, { status: 400 });
    }

    const timeline = safeTimeline(payload.timeline);
    const brutalMode = readBrutalMode(payload.bookkeeper_data);

    const fallbackBase: OddsShift = normalizeShift(
      payload.current_odds ?? {},
      {
        success: 29,
        failure: 41,
        catastrophic: 21,
        wildcard: 9,
      },
    );

    const fallbackParlayBase: OddsShift = normalizeShift(
      payload.parlay_current_odds ?? {},
      {
        success: 33,
        failure: 37,
        catastrophic: 22,
        wildcard: 8,
      },
    );

    const localPrimaryShift = localShift(timeline, scenario, fallbackBase, 0);
    const localParlayShift = localShift(timeline, scenario, fallbackParlayBase, 97);

    let fallback: ScenarioPayload = {
      reaction: `New variable on the table: ${scenario}. The branch just bent in real time.`,
      odds_shift: localPrimaryShift,
      parlay_odds_shift: localParlayShift,
      continuation_beats: fallbackBeats(scenario),
    };

    if (brutalMode) {
      fallback = forceBrutalScenario(fallback, decision, scenario);
    }

    const apiKey = process.env.OPENAI_API_KEY;

    if (!apiKey) {
      return NextResponse.json(fallback);
    }

    const prompt = `The House is mid-simulation. A new variable has entered: ${scenario}. Recalculate the odds and generate 3 continuation beats from this branch point. The scenario should meaningfully shift the trajectory. Be specific.

Odds calibration: same irregular number rules apply.
The shift should be dramatic enough to feel real but not absurd. A cofounder quitting should drop success by 11-19 points. An unexpected windfall should raise it by 7-13 points. Never round to 5s.

${brutalMode ? "Brutal mode ON: tone must be ruthless and darkly funny. Roast bad assumptions in the reaction and each continuation beat." : "Brutal mode OFF: tone should remain sharp but measured."}
Do not use slurs, protected-class attacks, family-targeted abuse, or self-harm content.

In parlay mode, calculate two independent odds_shift objects - one per bet. Same scenario, different impacts on different decisions.

Return JSON:
{
  "reaction": "One dealer line, present tense, in character",
  "odds_shift": { "success": 28, "failure": 47, "catastrophic": 19, "wildcard": 6 },
  "parlay_odds_shift": { "success": 34, "failure": 39, "catastrophic": 21, "wildcard": 6 },
  "continuation_beats": [
    { "month": "...", "event": "...", "mood": "..." },
    { "month": "...", "event": "...", "mood": "..." },
    { "month": "...", "event": "...", "mood": "..." }
  ]
}

Decision: ${decision}
Timeline: ${timeline}
Beat index: ${Number(payload?.beat_index ?? 0)}
Bookkeeper data: ${JSON.stringify(payload?.bookkeeper_data ?? {}).slice(0, 1000)}
Parlay mode: ${Boolean(payload?.parlay_mode)}
Parlay bet: ${String(payload?.parlay_bet ?? "")}`;

    try {
      const raw = await callOpenAIJson({
        apiKey,
        system: "You are The House scenario branch engine. Output JSON only.",
        user: prompt,
        temperature: brutalMode ? 0.85 : 0.55,
      });

      const parsed = JSON.parse(raw) as {
        reaction?: string;
        odds_shift?: Partial<OddsShift>;
        parlay_odds_shift?: Partial<OddsShift>;
        continuation_beats?: unknown;
      };

      const continuation = safeBeats(parsed.continuation_beats);

      let responsePayload: ScenarioPayload = {
        reaction:
          typeof parsed.reaction === "string" && parsed.reaction.trim()
            ? parsed.reaction
            : fallback.reaction,
        odds_shift: normalizeShift(parsed.odds_shift ?? {}, fallback.odds_shift),
        parlay_odds_shift: normalizeShift(parsed.parlay_odds_shift ?? {}, fallback.parlay_odds_shift),
        continuation_beats: continuation.length > 0 ? continuation : fallback.continuation_beats,
      };

      if (brutalMode) {
        responsePayload = forceBrutalScenario(responsePayload, decision, scenario);
      }

      return NextResponse.json(responsePayload);
    } catch {
      return NextResponse.json(fallback);
    }
  } catch {
    return NextResponse.json({ error: "inject scenario failed" }, { status: 500 });
  }
}
