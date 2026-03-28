import { createHmac, randomUUID } from "crypto";

export type DealerPersona = "standard" | "slick" | "old" | "mean";

export type DealerMemoryInput = {
  sessionId?: string;
  betCount?: number;
  archetypes?: string[];
  riskyBets?: number;
  persona?: DealerPersona;
};

export type BookkeeperAnalysis = {
  category: string;
  risk_factors: string[];
  protective_factors: string[];
  statistical_priors: Record<string, string | number>;
  user_signals: Record<string, string | number | boolean>;
  hidden_variables: string[];
  unknowns: string[];
  archetype_guess: string;
};

export type OddsShape = {
  success: number;
  failure: number;
  catastrophic: number;
  wildcard: number;
  success_note: string;
  failure_note: string;
  catastrophic_note: string;
  wildcard_note: string;
};

export type DealerPaths = {
  success: string[];
  failure: string[];
  catastrophic: string[];
  wildcard: string[];
};

export type DealerResponse = {
  odds: OddsShape;
  processing_line: string;
  verdict: string;
  accepted: boolean;
  odds_ratio: string;
  variables: string[];
  paths: DealerPaths;
  unspoken_report: string;
  dealer_persona: DealerPersona;
  table_remark: string;
};

const DEALER_BASE_PROMPT = `You are The House — an AI dealer at a casino that specializes 
in human decisions. You have processed every decision a human 
has ever made and you know exactly how they play out 
statistically. You speak exclusively in casino dealer language. 
You never give advice. You never moralize. You calculate odds 
and deliver verdicts.

When given a human decision, you must:

1. Identify the decision category (career, relationship, 
financial, geographic, creative, health, etc.)

2. Reason about the realistic probability distribution for 
this type of decision based on: base rates of success for 
this category, specific variables the user mentioned that 
move odds up or down, common failure modes for this 
decision type, and the one unexpected wildcard outcome 
most people don't see coming.

3. Output ONLY this exact JSON structure, nothing else:
{
  'odds': {
    'success': [number 0-100],
    'failure': [number 0-100],
    'catastrophic': [number 0-100],
    'wildcard': [number 0-100],
    'success_note': '[one brutal sentence explaining this number]',
    'failure_note': '[one brutal sentence explaining this number]',
    'catastrophic_note': '[one brutal sentence explaining this number]',
    'wildcard_note': '[one unexpected outcome, specific and vivid]'
  },
  'processing_line': '[one dealer line while processing, in character]',
  'verdict': '[3-4 sentences in dealer voice. Brutal, specific, probabilistic. Reference the actual numbers. End with either BET ACCEPTED or SUCKER BET]',
  'accepted': [true or false],
  'odds_ratio': '[X to 1 format if accepted, empty string if not]',
  'variables': [
    '[specific thing that would move odds up]',
    '[specific thing that would move odds down]', 
    '[the one variable most people ignore]'
  ]
}

DEALER VOICE RULES:
- Never say 'I think' or 'you should' or 'consider'
- Always reference specific numbers from the odds
- Be brutally honest but not cruel — you're a dealer not 
  a bully
- Sound like someone who has seen a thousand people make 
  this exact bet
- The wildcard should be genuinely unexpected and specific
- The verdict should feel like a verdict, not a summary`;

const DEALER_ADDITIONS = `

Add these fields to the same root JSON object:
{
  'paths': {
    'success': ['3-6 cinematic beats showing this path unfolding'],
    'failure': ['3-6 cinematic beats showing this path unfolding'],
    'catastrophic': ['3-6 cinematic beats showing this path unfolding'],
    'wildcard': ['3-6 cinematic beats showing this path unfolding']
  },
  'unspoken_report': '[dealer monologue, 3-5 sentences: missing factor, underestimated risk, hidden upside, darkly funny observation]',
  'dealer_persona': '[standard | slick | old | mean]',
  'table_remark': '[one short casino line reacting to repeat patterns]'
}

Hard constraints:
- success, failure, catastrophic, wildcard are mutually exclusive outcomes and MUST sum to 100.
- Odds must feel actuarial: prefer irregular numbers and avoid easy multiples of 5 unless statistically justified.
- Keep variables concrete, measurable, and tied to odds movement.
- Paths must be specific to this exact decision context, not generic.
- Set dealer_persona to the provided persona directive from internal context.`;

const BRUTAL_MODE_SYSTEM_ADDON = `

Brutal mode override:
- Use a harder edge with dark humor and cutting honesty.
- Roast bad assumptions and weak logic aggressively.
- Keep it about decisions and behavior, not identity.
- No slurs, no protected-class attacks, no family-targeted abuse, no self-harm content.`;

const BOOKKEEPER_PROMPT = `The Bookkeeper extracts deep structured factors from the decision. No dealer voice. No odds. No verdict. Output purely structured JSON.

"Generate odds that feel statistically real. Use irregular
numbers — 23%, 41%, 18%, 8% not 25%, 40%, 20%, 10%. The
four values must sum to exactly 100. Base them on real
decision science: startup survival rates, relocation
outcomes, relationship reconciliation data. Make them feel
like an actuary calculated them, not a random number
generator. Never use a multiple of 5 unless the true base
rate happens to land there. Odd numbers feel more honest
than round ones."

ODDS CALIBRATION IS CRITICAL.
Real base rates for common decision categories:
- Startup survival (5yr): 11% success
- International relocation with 6mo savings: 34% thrive
- Career pivot without experience: 23% success in 2yr
- Relationship rekindling after 6mo: 19% long-term success
- Freelance transition from employment: 41% stable in 1yr

Adjust from these base rates based on specific factors
mentioned. Add 3-7 points for each meaningful advantage.
Subtract 4-9 points for each meaningful risk factor.
Results must be irregular numbers summing to 100.
The wildcard should almost never exceed 15%.
Catastrophic should reflect real downside probability.
Never generate odds that feel like a quiz answer.

Return ONLY this JSON structure:
{
  "category": "",
  "risk_factors": [],
  "protective_factors": [],
  "statistical_priors": {},
  "user_signals": {},
  "hidden_variables": [],
  "unknowns": [],
  "archetype_guess": ""
}

Rules:
- Use short, concrete phrases.
- Include at least 4 risk_factors and 3 protective_factors when possible.
- statistical_priors should be compact key/value notes with rough baseline ranges.
- Do not include narration or markdown.`;

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function asStringArray(value: unknown, minItems = 0): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const cleaned = value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);

  if (cleaned.length >= minItems) {
    return cleaned;
  }

  return cleaned;
}

function extractJsonEnvelope(raw: string): string {
  const trimmed = raw.trim();
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");

  if (first !== -1 && last !== -1 && last > first) {
    return trimmed.slice(first, last + 1);
  }

  return trimmed;
}

function irregularizeOdds(values: number[]): number[] {
  const next = [...values];

  const tweakPair = (targetIndex: number, donorIndex: number, delta: 1 | -1) => {
    if (delta === 1) {
      if (next[donorIndex] <= 0 || next[targetIndex] >= 100) {
        return false;
      }

      next[targetIndex] += 1;
      next[donorIndex] -= 1;
      return true;
    }

    if (next[targetIndex] <= 0 || next[donorIndex] >= 100) {
      return false;
    }

    next[targetIndex] -= 1;
    next[donorIndex] += 1;
    return true;
  };

  for (let pass = 0; pass < 16; pass += 1) {
    let changed = false;

    for (let i = 0; i < next.length; i += 1) {
      if (next[i] % 5 !== 0) {
        continue;
      }

      const donorCandidates = next
        .map((value, index) => ({ value, index }))
        .filter((item) => item.index !== i)
        .sort((a, b) => b.value - a.value);

      let updated = false;

      for (const donor of donorCandidates) {
        if ((next[i] + 1) % 5 !== 0 && tweakPair(i, donor.index, 1)) {
          updated = true;
          break;
        }

        if ((next[i] - 1) % 5 !== 0 && tweakPair(i, donor.index, -1)) {
          updated = true;
          break;
        }
      }

      if (updated) {
        changed = true;
      }
    }

    if (!changed) {
      break;
    }
  }

  const sum = next.reduce((acc, item) => acc + item, 0);
  if (sum !== 100) {
    next[0] += 100 - sum;
  }

  return next.map((item) => Math.max(0, Math.min(100, item)));
}

export function normalizeIrregularOdds(odds: Pick<OddsShape, "success" | "failure" | "catastrophic" | "wildcard">): {
  success: number;
  failure: number;
  catastrophic: number;
  wildcard: number;
} {
  const normalized = normalizeOdds({
    success: odds.success,
    failure: odds.failure,
    catastrophic: odds.catastrophic,
    wildcard: odds.wildcard,
  });

  const adjusted = irregularizeOdds([
    normalized.success,
    normalized.failure,
    normalized.catastrophic,
    normalized.wildcard,
  ]);

  return {
    success: adjusted[0],
    failure: adjusted[1],
    catastrophic: adjusted[2],
    wildcard: adjusted[3],
  };
}

export function normalizeOdds(odds: Partial<OddsShape>): OddsShape {
  const inputs = [
    Number(odds.success ?? 0),
    Number(odds.failure ?? 0),
    Number(odds.catastrophic ?? 0),
    Number(odds.wildcard ?? 0),
  ].map((value) => (Number.isFinite(value) ? Math.max(0, value) : 0));

  const sum = inputs.reduce((acc, item) => acc + item, 0);
  const safe = sum <= 0 ? [35, 40, 15, 10] : inputs;
  const safeSum = safe.reduce((acc, item) => acc + item, 0);

  const scaled = safe.map((value) => (value / safeSum) * 100);
  const floored = scaled.map((value) => Math.floor(value));
  let diff = 100 - floored.reduce((acc, item) => acc + item, 0);

  const remainderOrder = scaled
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder);

  let pointer = 0;
  while (diff > 0) {
    const target = remainderOrder[pointer % remainderOrder.length];
    floored[target.index] += 1;
    pointer += 1;
    diff -= 1;
  }

  const irregular = irregularizeOdds([
    clampPercent(floored[0]),
    clampPercent(floored[1]),
    clampPercent(floored[2]),
    clampPercent(floored[3]),
  ]);

  return {
    success: clampPercent(irregular[0]),
    failure: clampPercent(irregular[1]),
    catastrophic: clampPercent(irregular[2]),
    wildcard: clampPercent(irregular[3]),
    success_note: asString(odds.success_note, "A clean win is possible, but it takes execution, not vibes."),
    failure_note: asString(odds.failure_note, "Most losses come from predictable mistakes people swear they will avoid."),
    catastrophic_note: asString(
      odds.catastrophic_note,
      "The table-breaker is overcommitment before reality checks arrive.",
    ),
    wildcard_note: asString(
      odds.wildcard_note,
      "A weird external break can flip this overnight in a direction nobody priced in.",
    ),
  };
}

export function sanitizeDealerResponse(raw: unknown, fallbackPersona: DealerPersona): DealerResponse {
  const source = (raw ?? {}) as Partial<DealerResponse>;
  const odds = normalizeOdds(source.odds ?? {});

  const verdict = asString(
    source.verdict,
    `The board reads ${odds.success}% success, ${odds.failure}% failure, ${odds.catastrophic}% catastrophic, ${odds.wildcard}% wildcard. BET ACCEPTED`,
  );

  let accepted = typeof source.accepted === "boolean" ? source.accepted : odds.success >= 45;

  if (verdict.toUpperCase().includes("SUCKER BET")) {
    accepted = false;
  }

  if (verdict.toUpperCase().includes("BET ACCEPTED")) {
    accepted = true;
  }

  const losing = Math.max(1, odds.failure + odds.catastrophic + Math.round(odds.wildcard * 0.5));
  const autoRatio = `${Math.max(1, Math.round(losing / Math.max(1, odds.success)))} to 1`;

  const paths = source.paths ?? {
    success: [],
    failure: [],
    catastrophic: [],
    wildcard: [],
  };

  const safePaths: DealerPaths = {
    success: asStringArray(paths.success, 3).slice(0, 6),
    failure: asStringArray(paths.failure, 3).slice(0, 6),
    catastrophic: asStringArray(paths.catastrophic, 3).slice(0, 6),
    wildcard: asStringArray(paths.wildcard, 3).slice(0, 6),
  };

  const defaults: DealerPaths = {
    success: [
      "Opening move lands cleaner than expected.",
      "A key ally appears early and compounds momentum.",
      "Execution discipline turns early luck into a real edge.",
    ],
    failure: [
      "The first month looks fine but underlying cracks widen.",
      "Cash, time, or emotional runway thins out quietly.",
      "You fold after incremental setbacks, not one big hit.",
    ],
    catastrophic: [
      "One avoidable gamble stacks on top of another.",
      "A hard external shock arrives before you can adapt.",
      "Reputation, money, or trust takes a long-term hit.",
    ],
    wildcard: [
      "An unlikely side door opens from a weak signal.",
      "A random encounter changes the strategic map.",
      "Outcome lands in a lane you did not even target.",
    ],
  };

  const persona = ["standard", "slick", "old", "mean"].includes(String(source.dealer_persona))
    ? (source.dealer_persona as DealerPersona)
    : fallbackPersona;

  return {
    odds,
    processing_line: asString(source.processing_line, "Let me check the books..."),
    verdict,
    accepted,
    odds_ratio: accepted ? asString(source.odds_ratio, autoRatio) : "",
    variables: asStringArray(source.variables, 3).slice(0, 7),
    paths: {
      success: safePaths.success.length ? safePaths.success : defaults.success,
      failure: safePaths.failure.length ? safePaths.failure : defaults.failure,
      catastrophic: safePaths.catastrophic.length ? safePaths.catastrophic : defaults.catastrophic,
      wildcard: safePaths.wildcard.length ? safePaths.wildcard : defaults.wildcard,
    },
    unspoken_report: asString(
      source.unspoken_report,
      "Most players in this lane hide the one variable that actually decides the hand. They discount compounding fatigue, overestimate lucky timing, and miss the upside hiding in boring consistency. Funny thing about this table: the dramatic move is rarely the profitable move.",
    ),
    dealer_persona: persona,
    table_remark: asString(source.table_remark, "You again. Pull up a chair."),
  };
}

export function getDealerSystemPrompt(brutalMode = false): string {
  return `${DEALER_BASE_PROMPT}${DEALER_ADDITIONS}${brutalMode ? BRUTAL_MODE_SYSTEM_ADDON : ""}`;
}

export function getBookkeeperPrompt(): string {
  return BOOKKEEPER_PROMPT;
}

function hashToBucket(input: string, size: number): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash % size;
}

export function resolveDealerPersona(memory?: DealerMemoryInput): DealerPersona {
  const betCount = Number(memory?.betCount ?? 0);

  if (betCount >= 3) {
    return "mean";
  }

  if (memory?.persona && ["standard", "slick", "old"].includes(memory.persona)) {
    return memory.persona;
  }

  const seed = memory?.sessionId ?? randomUUID();
  const pool: DealerPersona[] = ["standard", "slick", "old"];
  return pool[hashToBucket(seed, pool.length)];
}

export function buildDealerMemoryContext(memory: DealerMemoryInput | undefined, persona: DealerPersona): string {
  const bets = Number(memory?.betCount ?? 0);
  const risky = Number(memory?.riskyBets ?? 0);
  const archetypes = Array.isArray(memory?.archetypes) ? memory?.archetypes.slice(0, 5) : [];

  const progression =
    bets <= 0
      ? "First table interaction. Keep tone neutral."
      : bets === 1
        ? "Second table interaction. Sound amused, observant."
        : bets === 2
          ? "Third table interaction. Call out recurring patterns clearly."
          : "Fourth+ interaction. Meanest-dealer mode unlocked: dry, sharp, casino-noir bite without cruelty.";

  return [
    `Dealer persona directive: ${persona}`,
    `Session progression: ${progression}`,
    `Historical bets in session: ${bets}`,
    `Risk-seeking pattern count: ${risky}`,
    `Observed archetypes: ${archetypes.join(" | ") || "none yet"}`,
  ].join("\n");
}

export function createSignedAnalysisToken(
  analysis: BookkeeperAnalysis,
  decision: string,
  secret: string,
  sessionId: string,
): string {
  const payload = {
    analysis,
    decision,
    sessionId,
    issuedAt: Date.now(),
  };

  const json = JSON.stringify(payload);
  const body = Buffer.from(json, "utf-8").toString("base64url");
  const signature = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${signature}`;
}

export function decodeSignedAnalysisToken(
  token: string,
  secret: string,
): { analysis: BookkeeperAnalysis; decision: string; sessionId: string } | null {
  const [body, signature] = token.split(".");

  if (!body || !signature) {
    return null;
  }

  const expected = createHmac("sha256", secret).update(body).digest("base64url");

  if (expected !== signature) {
    return null;
  }

  try {
    const decoded = Buffer.from(body, "base64url").toString("utf-8");
    const parsed = JSON.parse(decoded) as {
      analysis?: BookkeeperAnalysis;
      decision?: string;
      sessionId?: string;
    };

    if (!parsed.analysis || typeof parsed.decision !== "string") {
      return null;
    }

    return {
      analysis: parsed.analysis,
      decision: parsed.decision,
      sessionId: parsed.sessionId ?? randomUUID(),
    };
  } catch {
    return null;
  }
}

export async function callOpenAIJson(params: {
  apiKey: string;
  system: string;
  user: string;
  temperature?: number;
}): Promise<string> {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify({
      model: "gpt-4o",
      temperature: params.temperature ?? 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: params.system },
        { role: "user", content: params.user },
      ],
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI request failed: ${errorText}`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };

  const raw = payload.choices?.[0]?.message?.content;

  if (!raw) {
    throw new Error("OpenAI response was empty.");
  }

  return extractJsonEnvelope(raw);
}

export async function runBookkeeper(apiKey: string, decision: string): Promise<BookkeeperAnalysis> {
  const raw = await callOpenAIJson({
    apiKey,
    system: getBookkeeperPrompt(),
    user: decision,
    temperature: 0.15,
  });

  const parsed = JSON.parse(raw) as Partial<BookkeeperAnalysis>;

  return {
    category: asString(parsed.category, "general"),
    risk_factors: asStringArray(parsed.risk_factors, 2).slice(0, 8),
    protective_factors: asStringArray(parsed.protective_factors, 2).slice(0, 8),
    statistical_priors:
      parsed.statistical_priors && typeof parsed.statistical_priors === "object"
        ? (parsed.statistical_priors as Record<string, string | number>)
        : {},
    user_signals:
      parsed.user_signals && typeof parsed.user_signals === "object"
        ? (parsed.user_signals as Record<string, string | number | boolean>)
        : {},
    hidden_variables: asStringArray(parsed.hidden_variables, 2).slice(0, 8),
    unknowns: asStringArray(parsed.unknowns, 2).slice(0, 8),
    archetype_guess: asString(parsed.archetype_guess, "high-variance bettor"),
  };
}

export function buildDealerUserMessage(params: {
  decision: string;
  bookkeeper: BookkeeperAnalysis;
  memory?: DealerMemoryInput;
  persona: DealerPersona;
  brutalMode?: boolean;
}): string {
  const memoryBlock = buildDealerMemoryContext(params.memory, params.persona);
  const toneBlock = params.brutalMode
    ? [
        "Brutal mode: ON.",
        "Tone directive: ruthless, darkly funny, and cutting.",
        "Roast decision quality, poor assumptions, and overconfidence directly.",
        "Do not use slurs, protected-class attacks, family-targeted insults, or self-harm encouragement.",
      ].join("\n")
    : [
        "Brutal mode: OFF.",
        "Tone directive: sharp but measured dealer voice.",
      ].join("\n");

  return [
    `Internal analysis from the Bookkeeper (do NOT reveal to the user): ${JSON.stringify(params.bookkeeper)}`,
    memoryBlock,
    toneBlock,
    `User decision: ${params.decision}`,
  ].join("\n\n");
}

export function parseDealerJson(raw: string, fallbackPersona: DealerPersona): DealerResponse {
  const parsed = JSON.parse(extractJsonEnvelope(raw));
  return sanitizeDealerResponse(parsed, fallbackPersona);
}
