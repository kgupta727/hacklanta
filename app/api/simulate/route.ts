import { NextRequest, NextResponse } from "next/server";

import {
  callOpenAIJson,
  decodeSignedAnalysisToken,
  normalizeIrregularOdds,
  type BookkeeperAnalysis,
} from "@/lib/houseEngine";

export const runtime = "nodejs";

type TimelineKey = "SUCCESS" | "FAILURE" | "CATASTROPHIC" | "WILDCARD";

type SimBeat = {
  month: string;
  event: string;
  mood: "hopeful" | "tense" | "turning" | "climax" | "resolution" | string;
};

type SimPayload = {
  timeline: TimelineKey;
  beats: SimBeat[];
  final_line: string;
  odds_shift: {
    success: number;
    failure: number;
    catastrophic: number;
    wildcard: number;
  };
};

const ALLOWED_TIMELINES = new Set<TimelineKey>([
  "SUCCESS",
  "FAILURE",
  "CATASTROPHIC",
  "WILDCARD",
]);

const FALLBACKS: Record<TimelineKey, SimPayload> = {
  SUCCESS: {
    timeline: "SUCCESS",
    beats: [
      {
        month: "Week 3",
        event: "The first public attempt lands shaky, but you avoid the panic pivot and keep execution tight.",
        mood: "hopeful",
      },
      {
        month: "Month 2",
        event: "A small signal of traction appears; not viral, just enough proof to buy one more month.",
        mood: "tense",
      },
      {
        month: "Month 5",
        event: "A credible operator joins and plugs the exact hole that was about to kill momentum.",
        mood: "turning",
      },
      {
        month: "Month 9",
        event: "The model finally behaves like a business instead of a bet, and decision quality compounds.",
        mood: "climax",
      },
      {
        month: "Month 15",
        event: "You are still one bad quarter from pain, but no longer one week from collapse.",
        mood: "resolution",
      },
    ],
    final_line: "The house pays, not for hype, but for disciplined survival.",
    odds_shift: {
      success: 31,
      failure: 43,
      catastrophic: 17,
      wildcard: 9,
    },
  },
  FAILURE: {
    timeline: "FAILURE",
    beats: [
      {
        month: "Week 3",
        event: "The first warning signs are obvious, but you call them noise and double down.",
        mood: "hopeful",
      },
      {
        month: "Month 2",
        event: "Execution drifts. Fixes are discussed in detail and shipped too late.",
        mood: "tense",
      },
      {
        month: "Month 5",
        event: "The runway gets thin enough that every decision becomes defensive and expensive.",
        mood: "turning",
      },
      {
        month: "Month 9",
        event: "The plan still sounds brilliant on paper while the operating reality has already moved on.",
        mood: "climax",
      },
      {
        month: "Month 15",
        event: "You exit with scar tissue and clearer priors. The table keeps the pot.",
        mood: "resolution",
      },
    ],
    final_line: "Not a blowup, a bleed. Still a loss.",
    odds_shift: {
      success: 23,
      failure: 49,
      catastrophic: 21,
      wildcard: 7,
    },
  },
  CATASTROPHIC: {
    timeline: "CATASTROPHIC",
    beats: [
      {
        month: "Week 2",
        event: "You commit hard before validating the fragile assumption that should have gone first.",
        mood: "tense",
      },
      {
        month: "Month 2",
        event: "One external shock lands, and your entire buffer evaporates in a single week.",
        mood: "turning",
      },
      {
        month: "Month 5",
        event: "Emergency decisions multiply losses faster than the original error ever could.",
        mood: "climax",
      },
      {
        month: "Month 9",
        event: "Relationships, capital, and credibility unwind together; recovery turns long and ugly.",
        mood: "climax",
      },
      {
        month: "Month 15",
        event: "Rebuild starts from identity and trust, not spreadsheets.",
        mood: "resolution",
      },
    ],
    final_line: "The crash was cumulative, and perfectly preventable in hindsight.",
    odds_shift: {
      success: 17,
      failure: 36,
      catastrophic: 41,
      wildcard: 6,
    },
  },
  WILDCARD: {
    timeline: "WILDCARD",
    beats: [
      {
        month: "Week 3",
        event: "The board looks ordinary until a sideways opportunity notices you first.",
        mood: "hopeful",
      },
      {
        month: "Month 2",
        event: "A strange partnership appears with real upside and volatile terms.",
        mood: "turning",
      },
      {
        month: "Month 5",
        event: "Timing luck breaks your way, then immediately demands composure you may not have.",
        mood: "tense",
      },
      {
        month: "Month 9",
        event: "You get pulled into an outcome lane that was never in your original plan.",
        mood: "climax",
      },
      {
        month: "Month 15",
        event: "Result lands off-script: unstable upside, but materially better than median.",
        mood: "resolution",
      },
    ],
    final_line: "The weird branch paid because you adapted faster than your assumptions.",
    odds_shift: {
      success: 29,
      failure: 39,
      catastrophic: 18,
      wildcard: 14,
    },
  },
};

function sanitizeTimeline(raw: unknown): TimelineKey {
  const key = String(raw ?? "").toUpperCase() as TimelineKey;

  if (ALLOWED_TIMELINES.has(key)) {
    return key;
  }

  return "SUCCESS";
}

function safeBeats(input: unknown): SimBeat[] {
  if (!Array.isArray(input)) {
    return [];
  }

  return input
    .map((item) => {
      const source = item as Partial<SimBeat>;
      if (!source || typeof source.month !== "string" || typeof source.event !== "string") {
        return null;
      }

      return {
        month: source.month.trim() || "Month ?",
        event: source.event.trim() || "The table turns in silence.",
        mood: typeof source.mood === "string" && source.mood.trim() ? source.mood : "tense",
      };
    })
    .filter((item): item is SimBeat => Boolean(item))
    .slice(0, 5);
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

function hashToIndex(input: string, mod: number): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }

  return mod > 0 ? hash % mod : 0;
}

function pickBrutalBeatTag(decision: string, index: number): string {
  const tags = [
    "The house clocks the overconfidence and widens the edge without blinking.",
    "Execution debt is compounding and your margin for error is already mortgaged.",
    "This is where bravado gets invoiced and discipline does all the heavy lifting.",
    "The table respects details; your plan is still trying to look cool.",
    "Luck can visit, but weak mechanics collect monthly penalties.",
    "This is not a dramatic collapse, just a painfully predictable bleed.",
  ];

  return tags[hashToIndex(`${decision}-${index}`, tags.length)] ?? tags[0];
}

function forceBrutalSimulation(
  payload: SimPayload,
  decision: string,
): SimPayload {
  const beats = payload.beats.map((beat, index) => ({
    ...beat,
    event: `${beat.event} ${pickBrutalBeatTag(decision, index)}`,
  }));

  const finalLine = `House close: ${payload.final_line} Confidence is cheap. Clean execution is what survives.`;
  const harsherClose = `House close: ${payload.final_line} Confidence is cheap, consequences are not, and the house always cashes sloppy play.`;

  return {
    ...payload,
    beats,
    final_line: harsherClose,
  };
}

function buildPrompt(
  decision: string,
  timeline: TimelineKey,
  analysis: { variables?: string[]; bookkeeper?: BookkeeperAnalysis } | null,
  bookkeeperData: Record<string, unknown>,
  brutalMode: boolean,
  parlayBet?: string,
): string {
  const variablesLine = analysis?.variables?.length
    ? `Core variables: ${analysis.variables.slice(0, 6).join(" | ")}.`
    : "Core variables unavailable.";

  const bookkeeperLine = analysis?.bookkeeper
    ? `Bookkeeper snapshot: ${JSON.stringify(analysis.bookkeeper).slice(0, 900)}`
    : "Bookkeeper snapshot unavailable.";

  const bk = JSON.stringify(bookkeeperData ?? {}).slice(0, 800);

  return [
    "You are The House dealer. A player has chosen to see their timeline future.",
    "Generate exactly 5 beats showing how this future unfolds.",
    "Be viscerally specific to their actual decision, not generic.",
    "Each beat is a real scene, not a summary.",
    brutalMode
      ? "Brutal mode is ON: use a ruthless, darkly funny dealer voice and roast bad assumptions in each beat."
      : "Brutal mode is OFF: keep voice sharp but measured.",
    "Do not use slurs, protected-class attacks, family-targeted abuse, or self-harm content.",
    "Odds calibration rules:",
    "- Use irregular numbers that sum to exactly 100",
    "- Base rates matter: most startups fail, most relocations succeed with enough runway, most ex rekindlings fail",
    "- Adjust from base rates based on specific details mentioned",
    "- Never use multiples of 5 unless actuarially accurate",
    "- The odds_shift for this timeline should reflect what actually happens in this path",
    "Return only valid JSON with keys: timeline, beats, final_line, odds_shift",
    "beats items must contain month, event, mood",
    "odds_shift must contain success, failure, catastrophic, wildcard",
    "No markdown.",
    `Decision: ${decision}`,
    `Timeline branch requested: ${timeline}`,
    variablesLine,
    bookkeeperLine,
    `Bookkeeper data (possibly sparse): ${bk}`,
    `Parlay context bet: ${parlayBet ?? "none"}`,
  ].join("\n");
}

function safeOddsShift(input: unknown, fallback: SimPayload["odds_shift"]): SimPayload["odds_shift"] {
  const source = (input ?? {}) as Partial<SimPayload["odds_shift"]>;
  const normalized = normalizeIrregularOdds({
    success: Number(source.success ?? fallback.success),
    failure: Number(source.failure ?? fallback.failure),
    catastrophic: Number(source.catastrophic ?? fallback.catastrophic),
    wildcard: Number(source.wildcard ?? fallback.wildcard),
  });

  return {
    success: normalized.success,
    failure: normalized.failure,
    catastrophic: normalized.catastrophic,
    wildcard: normalized.wildcard,
  };
}

export async function POST(request: NextRequest) {
  try {
    const payload = (await request.json()) as {
      decision?: string;
      timeline?: string;
      analysisToken?: string;
      bookkeeper_data?: Record<string, unknown>;
      parlay_bet?: string;
    };

    const decision = String(payload?.decision ?? "").trim();
    if (!decision) {
      return NextResponse.json({ error: "decision is required" }, { status: 400 });
    }

    const timeline = sanitizeTimeline(payload.timeline);
    const brutalMode = readBrutalMode(payload.bookkeeper_data);
    let analysis: {
      variables?: string[];
      bookkeeper?: BookkeeperAnalysis;
    } | null = null;
    if (typeof payload.analysisToken === "string" && payload.analysisToken) {
      const apiKey = process.env.OPENAI_API_KEY;
      if (apiKey) {
        const decoded = decodeSignedAnalysisToken(payload.analysisToken, apiKey);
        if (decoded) {
          analysis = {
            bookkeeper: decoded.analysis,
          };
        }
      }
    }

    const fallback = FALLBACKS[timeline];

    const apiKey = process.env.OPENAI_API_KEY;
    let result: SimPayload = {
      timeline,
      beats: fallback.beats,
      final_line: fallback.final_line,
      odds_shift: fallback.odds_shift,
    };

    if (apiKey) {
      try {
        const raw = await callOpenAIJson({
          apiKey,
          system: "You are The House dealer simulation engine. Output JSON only.",
          user: buildPrompt(
            decision,
            timeline,
            analysis,
            payload.bookkeeper_data ?? {},
            brutalMode,
            payload.parlay_bet,
          ),
          temperature: brutalMode ? 0.9 : 0.75,
        });

        const parsed = JSON.parse(raw) as Partial<SimPayload>;

        result = {
          timeline,
          beats: safeBeats(parsed?.beats),
          final_line:
            typeof parsed?.final_line === "string" && parsed.final_line.trim()
              ? parsed.final_line
              : fallback.final_line,
          odds_shift: safeOddsShift(parsed?.odds_shift, fallback.odds_shift),
        };

        if (result.beats.length === 0) {
          result.beats = fallback.beats;
        }
      } catch {
        result = {
          timeline,
          beats: fallback.beats,
          final_line: fallback.final_line,
          odds_shift: fallback.odds_shift,
        };
      }
    }

    if (brutalMode) {
      result = forceBrutalSimulation(result, decision);
    }

    return NextResponse.json({
      timeline: result.timeline,
      beats: result.beats,
      final_line: result.final_line,
      odds_shift: result.odds_shift,
    });
  } catch {
    return NextResponse.json({ error: "simulation failed" }, { status: 500 });
  }
}
