"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";

type OutcomeKey = "success" | "failure" | "catastrophic" | "wildcard";
type TimelineKey = "SUCCESS" | "FAILURE" | "CATASTROPHIC" | "WILDCARD";
type DealerPersona = "standard" | "slick" | "old" | "mean";
type SlotKey = "single" | "a" | "b";

type OddsShape = {
  success: number;
  failure: number;
  catastrophic: number;
  wildcard: number;
};

type BetPayload = {
  decision: string;
  odds: OddsShape;
  verdict: string;
  accepted: boolean;
  processing_line: string;
  table_remark: string;
  dealer_persona: DealerPersona;
  analysisToken: string;
  sessionId: string;
};

type SimulationBeat = {
  month: string;
  event: string;
  mood: string;
};

type SimulationResponse = {
  timeline: TimelineKey;
  beats: SimulationBeat[];
  final_line: string;
  odds_shift: OddsShape;
};

type ScenarioResponse = {
  reaction: string;
  odds_shift: OddsShape;
  parlay_odds_shift: OddsShape;
  continuation_beats: SimulationBeat[];
};

type BeatImagePayload = {
  image_data?: string | null;
  fallback_gradient?: string;
};

type SimulationState = {
  timeline: TimelineKey | null;
  beats: SimulationBeat[];
  activeIndex: number;
  finalLine: string;
  showFinalLine: boolean;
  askForAnother: boolean;
  imageData: string | null;
  fallbackGradient: string;
  imageOpacity: number;
  imageLoading: boolean;
  reactionLine: string;
  reactionVisible: boolean;
};

type DealerMemory = {
  sessionId: string;
  betCount: number;
  riskyBets: number;
  archetypes: string[];
  persona?: DealerPersona;
};

const OUTCOME_ORDER: OutcomeKey[] = ["success", "failure", "catastrophic", "wildcard"];
const TIMELINES: TimelineKey[] = ["SUCCESS", "FAILURE", "CATASTROPHIC", "WILDCARD"];

const LABELS: Record<OutcomeKey, string> = {
  success: "SUCCESS",
  failure: "FAILURE",
  catastrophic: "CATASTROPHIC",
  wildcard: "WILDCARD",
};

const COLORS: Record<OutcomeKey, string> = {
  success: "#00ff88",
  failure: "#ff6b6b",
  catastrophic: "#ff3333",
  wildcard: "#c9a84c",
};

const MEMORY_KEY = "the-house-memory-v2";

const ZERO_ODDS: OddsShape = {
  success: 0,
  failure: 0,
  catastrophic: 0,
  wildcard: 0,
};

const FIRST_IMAGE_WARMUP_MS = 7000;
const PER_BEAT_IMAGE_WAIT_MS = 2200;

function makeInitialSimState(): SimulationState {
  return {
    timeline: null,
    beats: [],
    activeIndex: -1,
    finalLine: "",
    showFinalLine: false,
    askForAnother: false,
    imageData: null,
    fallbackGradient: "linear-gradient(180deg, #101010 0%, #060a06 100%)",
    imageOpacity: 0.3,
    imageLoading: false,
    reactionLine: "",
    reactionVisible: false,
  };
}

function randomSessionId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }

  return `session-${Math.random().toString(36).slice(2, 10)}`;
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function normalizeOdds(odds: Partial<OddsShape> | undefined): OddsShape {
  const source = {
    success: Number(odds?.success ?? 0),
    failure: Number(odds?.failure ?? 0),
    catastrophic: Number(odds?.catastrophic ?? 0),
    wildcard: Number(odds?.wildcard ?? 0),
  };

  const base = [source.success, source.failure, source.catastrophic, source.wildcard].map((item) =>
    Number.isFinite(item) ? Math.max(0, item) : 0,
  );

  const sum = base.reduce((acc, item) => acc + item, 0);
  const safe = sum > 0 ? base : [29, 43, 19, 9];
  const safeSum = safe.reduce((acc, item) => acc + item, 0);
  const scaled = safe.map((item) => (item / safeSum) * 100);
  const floored = scaled.map((item) => Math.floor(item));
  let diff = 100 - floored.reduce((acc, item) => acc + item, 0);

  const ranked = scaled
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder);

  let index = 0;
  while (diff > 0) {
    floored[ranked[index % ranked.length].index] += 1;
    index += 1;
    diff -= 1;
  }

  return {
    success: floored[0],
    failure: floored[1],
    catastrophic: floored[2],
    wildcard: floored[3],
  };
}

function parseEnvelope(raw: string): string {
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");

  if (first >= 0 && last > first) {
    return raw.slice(first, last + 1);
  }

  return raw;
}

function extractPartialString(raw: string, key: string): string | null {
  const keyPattern = `"${key}"`;
  const keyIndex = raw.indexOf(keyPattern);

  if (keyIndex === -1) {
    return null;
  }

  const colon = raw.indexOf(":", keyIndex + keyPattern.length);
  const start = raw.indexOf('"', colon + 1);

  if (colon === -1 || start === -1) {
    return null;
  }

  let escaped = false;
  let out = "";

  for (let i = start + 1; i < raw.length; i += 1) {
    const char = raw[i];

    if (escaped) {
      if (char === "n") {
        out += "\n";
      } else if (char === "t") {
        out += "\t";
      } else {
        out += char;
      }
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (char === '"') {
      return out;
    }

    out += char;
  }

  return null;
}

function parseBetPayload(raw: string): Omit<BetPayload, "analysisToken" | "sessionId" | "decision"> {
  const parsed = JSON.parse(parseEnvelope(raw)) as {
    odds?: Partial<OddsShape>;
    verdict?: string;
    accepted?: boolean;
    processing_line?: string;
    table_remark?: string;
    dealer_persona?: DealerPersona;
  };

  return {
    odds: normalizeOdds(parsed.odds),
    verdict: typeof parsed.verdict === "string" ? parsed.verdict : "The table is still reading this hand.",
    accepted: Boolean(parsed.accepted),
    processing_line:
      typeof parsed.processing_line === "string" ? parsed.processing_line : "The dealer checks the books...",
    table_remark: typeof parsed.table_remark === "string" ? parsed.table_remark : "The house has seen this move.",
    dealer_persona:
      parsed.dealer_persona === "slick" ||
      parsed.dealer_persona === "old" ||
      parsed.dealer_persona === "mean" ||
      parsed.dealer_persona === "standard"
        ? parsed.dealer_persona
        : "standard",
  };
}

function hashToIndex(input: string, mod: number): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }

  return mod > 0 ? hash % mod : 0;
}

function pickBrutalLine(decision: string): string {
  const lines = [
    "House note: this reads like panic in a designer jacket.",
    "House note: your confidence is loud, your risk plan is missing.",
    "House note: this is not strategy, this is stress with a PowerPoint.",
    "House note: overconfidence is doing all the talking and none of the math.",
    "House note: the table loves this kind of bravado because it usually pays us.",
    "House note: this hand is adrenaline-heavy and planning-light.",
  ];

  return lines[hashToIndex(decision, lines.length)] ?? lines[0];
}

function pickBrutalProcessingLine(decision: string): string {
  const lines = [
    "Counting chips around your weak assumptions...",
    "Marking every place this plan can break under pressure...",
    "Running actuarial math on your confidence stunt...",
    "Pricing the downside you pretended was optional...",
    "Checking whether this is a plan or a cinematic meltdown...",
    "Verifying how fast this goes from bold to expensive...",
  ];

  return lines[hashToIndex(`${decision}-processing`, lines.length)] ?? lines[0];
}

function brutalRiskLabel(odds: OddsShape): string {
  const downside = odds.failure + odds.catastrophic;

  if (odds.catastrophic >= 35) {
    return "catastrophic-heavy hand";
  }

  if (downside >= 75) {
    return "house-favored collapse setup";
  }

  if (odds.success >= 55) {
    return "high-upside but execution-fragile hand";
  }

  if (odds.wildcard >= 14) {
    return "chaos-loaded variance trap";
  }

  return "thin-margin gamble";
}

function forceBrutalTone(
  payload: Omit<BetPayload, "analysisToken" | "sessionId" | "decision">,
  decision: string,
): Omit<BetPayload, "analysisToken" | "sessionId" | "decision"> {
  const downside = payload.odds.failure + payload.odds.catastrophic;
  const riskLabel = brutalRiskLabel(payload.odds);
  const brutalLine = pickBrutalLine(decision);

  const nextVerdict = [
    `Board reads ${payload.odds.success}% success vs ${downside}% downside and ${payload.odds.wildcard}% chaos: ${riskLabel}.`,
    brutalLine,
    payload.accepted
      ? "BET ACCEPTED. You can play it, but if discipline slips for even a month the house collects fast."
      : "SUCKER BET. This is a donation disguised as confidence.",
  ].join(" ");

  const nextProcessing = pickBrutalProcessingLine(decision);

  const nextRemark = [
    `Table remark: ${riskLabel}.`,
    "The house smiles when a plan has ego but no shock absorber.",
  ].join(" ");

  return {
    ...payload,
    dealer_persona: "mean",
    verdict: nextVerdict,
    processing_line: nextProcessing,
    table_remark: nextRemark,
  };
}

function DealerAvatar({ processing }: { processing: boolean }) {
  return (
    <div className={`dealer-figure ${processing ? "processing" : ""}`} aria-hidden="true">
      <div className="dealer-head" />
      <div className="dealer-hair" />
      <div className="dealer-shirt" />
      <div className="dealer-vest" />
      <div className="dealer-bow" />
      <div className="dealer-arm left" />
      <div className="dealer-arm right" />
    </div>
  );
}

function OddsBoard({
  title,
  odds,
  compact = false,
}: {
  title?: string;
  odds: OddsShape;
  compact?: boolean;
}) {
  return (
    <div className={`odds-board ${compact ? "compact" : ""}`}>
      {title ? <p className="odds-board-title">{title}</p> : null}
      {OUTCOME_ORDER.map((key) => (
        <div key={key} className="metric-block">
          <div className="metric-label">{LABELS[key]}</div>
          <div className={`metric-number ${key}`}>{Math.round(odds[key])}%</div>
          <div className="metric-bar-track">
            <div
              className={`metric-bar-fill ${key}`}
              style={{
                width: `${Math.max(0, Math.min(100, odds[key]))}%`,
                backgroundColor: COLORS[key],
                boxShadow: `0 0 18px ${COLORS[key]}66`,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function TimelinePills({
  value,
  onChange,
  compact,
}: {
  value: TimelineKey | null;
  onChange: (timeline: TimelineKey) => void;
  compact?: boolean;
}) {
  return (
    <div className={`timeline-row ${compact ? "compact" : ""}`}>
      {TIMELINES.map((timeline) => (
        <button
          key={timeline}
          type="button"
          onClick={() => onChange(timeline)}
          className={`timeline-pill ${value === timeline ? "active" : ""}`}
          style={{
            borderColor: COLORS[timeline.toLowerCase() as OutcomeKey] ?? "#c9a84c",
            backgroundColor:
              value === timeline ? `${(COLORS[timeline.toLowerCase() as OutcomeKey] ?? "#c9a84c")}22` : "transparent",
            color: value === timeline ? "#f0ece0" : COLORS[timeline.toLowerCase() as OutcomeKey] ?? "#c9a84c",
          }}
        >
          {timeline}
        </button>
      ))}
    </div>
  );
}

function moodBorder(mood: string): string {
  const map: Record<string, string> = {
    hopeful: "#00ff88",
    tense: "#c9a84c",
    turning: "#ff6b6b",
    climax: "#ff3333",
    resolution: "#f0ece0",
  };

  return map[mood] ?? "#c9a84c";
}

function combinedParlayVerdict(a: BetPayload, b: BetPayload): string {
  const scoreA = a.odds.success - a.odds.catastrophic * 0.7 - a.odds.failure * 0.3;
  const scoreB = b.odds.success - b.odds.catastrophic * 0.7 - b.odds.failure * 0.3;

  if (scoreA >= scoreB) {
    return `Bet A carries the cleaner edge tonight. Bet B still plays, but A is the anchor hand.`;
  }

  return `Bet B owns the stronger line. Bet A can run, but B is the hand that pays cleaner.`;
}

function mostProbableTimeline(odds: OddsShape): TimelineKey {
  const byTimeline: Array<{ timeline: TimelineKey; value: number }> = [
    { timeline: "SUCCESS", value: odds.success },
    { timeline: "FAILURE", value: odds.failure },
    { timeline: "CATASTROPHIC", value: odds.catastrophic },
    { timeline: "WILDCARD", value: odds.wildcard },
  ];

  byTimeline.sort((a, b) => b.value - a.value);
  return byTimeline[0]?.timeline ?? "SUCCESS";
}

export default function Home() {
  const [mode, setMode] = useState<"single" | "parlay">("single");
  const [brutalMode, setBrutalMode] = useState(false);

  const [singleDecisionInput, setSingleDecisionInput] = useState("");
  const [singleDecision, setSingleDecision] = useState("");
  const [singleProcessing, setSingleProcessing] = useState(false);
  const [singleProcessingLine, setSingleProcessingLine] = useState("The table is open. Name the hand.");
  const [singleStatusLine, setSingleStatusLine] = useState("");
  const [singleResult, setSingleResult] = useState<BetPayload | null>(null);
  const [singleDisplayOdds, setSingleDisplayOdds] = useState<OddsShape>(ZERO_ODDS);
  const [singleScenarioInput, setSingleScenarioInput] = useState("");
  const [singleSim, setSingleSim] = useState<SimulationState>(makeInitialSimState());

  const [parlayDecisionAInput, setParlayDecisionAInput] = useState("");
  const [parlayDecisionBInput, setParlayDecisionBInput] = useState("");
  const [parlayLoading, setParlayLoading] = useState(false);
  const [parlayMessage, setParlayMessage] = useState("");
  const [parlayBetA, setParlayBetA] = useState<BetPayload | null>(null);
  const [parlayBetB, setParlayBetB] = useState<BetPayload | null>(null);
  const [parlayDisplayA, setParlayDisplayA] = useState<OddsShape>(ZERO_ODDS);
  const [parlayDisplayB, setParlayDisplayB] = useState<OddsShape>(ZERO_ODDS);
  const [parlayCombinedLine, setParlayCombinedLine] = useState("");
  const [parlayScenarioInput, setParlayScenarioInput] = useState("");
  const [parlaySimA, setParlaySimA] = useState<SimulationState>(makeInitialSimState());
  const [parlaySimB, setParlaySimB] = useState<SimulationState>(makeInitialSimState());

  const [dealerMemory, setDealerMemory] = useState<DealerMemory>({
    sessionId: randomSessionId(),
    betCount: 0,
    riskyBets: 0,
    archetypes: [],
    persona: "standard",
  });

  const audioContextRef = useRef<AudioContext | null>(null);
  const animationRefs = useRef<Record<SlotKey, number | null>>({ single: null, a: null, b: null });
  const displayRefs = useRef<Record<SlotKey, OddsShape>>({
    single: ZERO_ODDS,
    a: ZERO_ODDS,
    b: ZERO_ODDS,
  });
  const simRunRefs = useRef<Record<SlotKey, number>>({ single: 0, a: 0, b: 0 });
  const imageTaskRefs = useRef<Record<SlotKey, Array<Promise<BeatImagePayload>>>>({
    single: [],
    a: [],
    b: [],
  });
  const simStateRefs = useRef<Record<SlotKey, SimulationState>>({
    single: makeInitialSimState(),
    a: makeInitialSimState(),
    b: makeInitialSimState(),
  });

  useEffect(() => {
    try {
      const raw = localStorage.getItem(MEMORY_KEY);
      if (!raw) {
        return;
      }

      const parsed = JSON.parse(raw) as Partial<DealerMemory>;
      setDealerMemory((prev) => ({
        sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : prev.sessionId,
        betCount: Number(parsed.betCount ?? prev.betCount),
        riskyBets: Number(parsed.riskyBets ?? prev.riskyBets),
        archetypes: Array.isArray(parsed.archetypes)
          ? parsed.archetypes.map(String).slice(0, 12)
          : prev.archetypes,
        persona:
          parsed.persona === "standard" ||
          parsed.persona === "slick" ||
          parsed.persona === "old" ||
          parsed.persona === "mean"
            ? parsed.persona
            : prev.persona,
      }));
    } catch {
      // ignore broken memory payload
    }
  }, []);

  useEffect(() => {
    localStorage.setItem(MEMORY_KEY, JSON.stringify(dealerMemory));
  }, [dealerMemory]);

  useEffect(() => {
    displayRefs.current.single = singleDisplayOdds;
  }, [singleDisplayOdds]);

  useEffect(() => {
    displayRefs.current.a = parlayDisplayA;
  }, [parlayDisplayA]);

  useEffect(() => {
    displayRefs.current.b = parlayDisplayB;
  }, [parlayDisplayB]);

  useEffect(() => {
    simStateRefs.current.single = singleSim;
  }, [singleSim]);

  useEffect(() => {
    simStateRefs.current.a = parlaySimA;
  }, [parlaySimA]);

  useEffect(() => {
    simStateRefs.current.b = parlaySimB;
  }, [parlaySimB]);

  const getAudioContext = () => {
    if (typeof window === "undefined") {
      return null;
    }

    if (!audioContextRef.current) {
      const Ctor = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) {
        return null;
      }

      audioContextRef.current = new Ctor();
    }

    return audioContextRef.current;
  };

  const playCardFlip = () => {
    const ctx = getAudioContext();
    if (!ctx) {
      return;
    }

    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.08), ctx.sampleRate);
    const data = buf.getChannelData(0);

    for (let i = 0; i < data.length; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / 800);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start();
  };

  const playChipSlide = () => {
    const ctx = getAudioContext();
    if (!ctx) {
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(180, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(80, ctx.currentTime + 0.3);
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  };

  const playOddsShift = () => {
    const ctx = getAudioContext();
    if (!ctx) {
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(440, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(220, ctx.currentTime + 0.4);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  };

  const setSimulationBySlot = (slot: SlotKey, updater: (prev: SimulationState) => SimulationState) => {
    if (slot === "single") {
      setSingleSim((prev) => updater(prev));
      return;
    }

    if (slot === "a") {
      setParlaySimA((prev) => updater(prev));
      return;
    }

    setParlaySimB((prev) => updater(prev));
  };

  const animateOdds = (slot: SlotKey, targetRaw: Partial<OddsShape>) => {
    const target = normalizeOdds(targetRaw);
    const current = displayRefs.current[slot];

    if (animationRefs.current[slot]) {
      cancelAnimationFrame(animationRefs.current[slot] as number);
    }

    playOddsShift();

    const start = performance.now();
    const duration = 800;

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = easeInOutQuad(t);

      const next: OddsShape = {
        success: current.success + (target.success - current.success) * eased,
        failure: current.failure + (target.failure - current.failure) * eased,
        catastrophic: current.catastrophic + (target.catastrophic - current.catastrophic) * eased,
        wildcard: current.wildcard + (target.wildcard - current.wildcard) * eased,
      };

      displayRefs.current[slot] = next;

      if (slot === "single") {
        setSingleDisplayOdds(next);
      } else if (slot === "a") {
        setParlayDisplayA(next);
      } else {
        setParlayDisplayB(next);
      }

      if (t < 1) {
        animationRefs.current[slot] = requestAnimationFrame(tick);
      }
    };

    animationRefs.current[slot] = requestAnimationFrame(tick);
  };

  const runBetDecision = async (
    decision: string,
    onPartial?: (partialLine: string) => void,
  ): Promise<BetPayload> => {
    const response = await fetch("/api/bet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decision,
        memory: dealerMemory,
        brutal_mode: brutalMode,
      }),
    });

    if (!response.ok || !response.body) {
      throw new Error("BET_FAILED");
    }

    const analysisToken = response.headers.get("x-analysis-token") ?? "";
    const sessionId = response.headers.get("x-session-id") ?? dealerMemory.sessionId;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    let fullText = "";

    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      fullText += decoder.decode(value, { stream: true });
      const partial = extractPartialString(fullText, "processing_line");
      if (partial && onPartial) {
        onPartial(partial);
      }
    }

    const parsedRaw = parseBetPayload(fullText);
    const parsed = brutalMode ? forceBrutalTone(parsedRaw, decision) : parsedRaw;

    return {
      decision,
      ...parsed,
      analysisToken,
      sessionId,
    };
  };

  const fetchBeatImage = async (
    beat: SimulationBeat,
    decision: string,
    timeline: TimelineKey,
  ): Promise<BeatImagePayload> => {
    try {
      const response = await fetch("/api/generate-image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          beat_text: beat.event,
          mood: beat.mood,
          timeline,
          decision,
        }),
      });

      if (!response.ok) {
        return { image_data: null };
      }

      return (await response.json()) as BeatImagePayload;
    } catch {
      return { image_data: null };
    }
  };

  const applyBeatImageIfActive = (
    slot: SlotKey,
    runId: number,
    beatIndex: number,
    payload: BeatImagePayload,
  ) => {
    setSimulationBySlot(slot, (prev) => {
      if (simRunRefs.current[slot] !== runId || prev.activeIndex !== beatIndex) {
        return prev;
      }

      return {
        ...prev,
        imageOpacity: 0,
        imageLoading: false,
        imageData: payload.image_data ?? null,
        fallbackGradient: payload.fallback_gradient ?? prev.fallbackGradient,
      };
    });

    window.setTimeout(() => {
      setSimulationBySlot(slot, (prev) => {
        if (simRunRefs.current[slot] !== runId || prev.activeIndex !== beatIndex) {
          return prev;
        }

        return {
          ...prev,
          imageOpacity: 1,
        };
      });
    }, 90);
  };

  const runSimulationSequence = async (
    slot: SlotKey,
    timeline: TimelineKey,
    beats: SimulationBeat[],
    finalLine: string,
    decision: string,
  ) => {
    simRunRefs.current[slot] += 1;
    const runId = simRunRefs.current[slot];
    const imageTasks = beats.map((beat) => fetchBeatImage(beat, decision, timeline));
    imageTaskRefs.current[slot] = imageTasks;

    setSimulationBySlot(slot, (prev) => ({
      ...prev,
      timeline,
      beats,
      activeIndex: -1,
      finalLine,
      showFinalLine: false,
      askForAnother: false,
      imageLoading: true,
      imageOpacity: 0.35,
    }));

    if (beats.length === 0) {
      setSimulationBySlot(slot, (prev) => ({
        ...prev,
        showFinalLine: true,
        askForAnother: true,
        imageLoading: false,
      }));
      return;
    }

    let firstWarmup: BeatImagePayload | null = null;
    try {
      firstWarmup = await Promise.race([
        imageTasks[0],
        delay(FIRST_IMAGE_WARMUP_MS).then(() => null),
      ]);
    } catch {
      firstWarmup = null;
    }

    if (simRunRefs.current[slot] !== runId) {
      return;
    }

    if (firstWarmup && firstWarmup.image_data) {
      setSimulationBySlot(slot, (prev) => ({
        ...prev,
        imageData: firstWarmup.image_data ?? null,
        fallbackGradient: firstWarmup.fallback_gradient ?? prev.fallbackGradient,
        activeIndex: 0,
        imageLoading: false,
        imageOpacity: 1,
      }));
    } else {
      setSimulationBySlot(slot, (prev) => ({
        ...prev,
        activeIndex: 0,
        imageLoading: true,
        imageOpacity: 0.35,
      }));

      const firstTask = imageTasks[0];
      if (firstTask) {
        void firstTask.then((resolved) => {
          applyBeatImageIfActive(slot, runId, 0, resolved);
        });
      }
    }
  };

  const loadBeatImageWithRunGuard = async (slot: SlotKey, runId: number, beatIndex: number) => {
    const beatTask = imageTaskRefs.current[slot][beatIndex];
    if (!beatTask) {
      setSimulationBySlot(slot, (prev) => {
        if (simRunRefs.current[slot] !== runId || prev.activeIndex !== beatIndex) {
          return prev;
        }

        return {
          ...prev,
          imageLoading: false,
        };
      });
      return;
    }

    let earlyImage: BeatImagePayload | null = null;
    try {
      earlyImage = await Promise.race([
        beatTask,
        delay(PER_BEAT_IMAGE_WAIT_MS).then(() => null),
      ]);
    } catch {
      earlyImage = null;
    }

    if (simRunRefs.current[slot] !== runId) {
      return;
    }

    if (earlyImage) {
      applyBeatImageIfActive(slot, runId, beatIndex, earlyImage);
    } else {
      void beatTask.then((resolved) => {
        applyBeatImageIfActive(slot, runId, beatIndex, resolved);
      });
    }
  };

  const advanceSimulationBeat = (slot: SlotKey) => {
    const current = simStateRefs.current[slot];
    const runId = simRunRefs.current[slot];

    if (!current.timeline || current.beats.length === 0 || runId === 0) {
      return;
    }

    const nextIndex = current.activeIndex + 1;

    if (nextIndex >= current.beats.length) {
      setSimulationBySlot(slot, (prev) => {
        if (simRunRefs.current[slot] !== runId) {
          return prev;
        }

        return {
          ...prev,
          showFinalLine: true,
          askForAnother: true,
          imageLoading: false,
        };
      });
      return;
    }

    setSimulationBySlot(slot, (prev) => {
      if (simRunRefs.current[slot] !== runId) {
        return prev;
      }

      return {
        ...prev,
        activeIndex: nextIndex,
        showFinalLine: false,
        askForAnother: false,
        imageLoading: true,
        imageOpacity: 0.35,
      };
    });

    void loadBeatImageWithRunGuard(slot, runId, nextIndex);
  };

  const triggerSingleSimulation = async (timeline: TimelineKey, sourceResult?: BetPayload) => {
    const activeResult = sourceResult ?? singleResult;

    if (!activeResult) {
      return;
    }

    playCardFlip();

    try {
      const response = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: activeResult.decision,
          timeline,
          analysisToken: activeResult.analysisToken,
          bookkeeper_data: { brutal_mode: brutalMode },
        }),
      });

      if (!response.ok) {
        throw new Error("SIM_FAIL");
      }

      const payload = (await response.json()) as SimulationResponse;
      void runSimulationSequence("single", timeline, payload.beats, payload.final_line, activeResult.decision);
    } catch {
      setSingleStatusLine("The future reel jammed. Spin it again.");
    }
  };

  const triggerParlaySimulation = async (
    slot: "a" | "b",
    timeline: TimelineKey,
    sourceOverride?: BetPayload,
    otherOverride?: BetPayload,
  ) => {
    const source = sourceOverride ?? (slot === "a" ? parlayBetA : parlayBetB);
    const other = otherOverride ?? (slot === "a" ? parlayBetB : parlayBetA);

    if (!source) {
      return;
    }

    playCardFlip();

    try {
      const response = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: source.decision,
          timeline,
          analysisToken: source.analysisToken,
          parlay_bet: other?.decision ?? "",
          bookkeeper_data: { brutal_mode: brutalMode },
        }),
      });

      if (!response.ok) {
        throw new Error("PARLAY_SIM_FAIL");
      }

      const payload = (await response.json()) as SimulationResponse;
      void runSimulationSequence(slot, timeline, payload.beats, payload.final_line, source.decision);
    } catch {
      setParlayMessage("One side of the split simulation stalled. Try again.");
    }
  };

  const showReactionLine = (slot: SlotKey, line: string) => {
    setSimulationBySlot(slot, (prev) => ({
      ...prev,
      reactionLine: line,
      reactionVisible: true,
    }));

    window.setTimeout(() => {
      setSimulationBySlot(slot, (prev) => ({ ...prev, reactionVisible: false }));
    }, 2500);
  };

  const handleSingleScenario = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!singleResult || !singleSim.timeline) {
      return;
    }

    const scenario = singleScenarioInput.trim();
    if (!scenario) {
      return;
    }

    try {
      const response = await fetch("/api/inject-scenario", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: singleResult.decision,
          timeline: singleSim.timeline,
          scenario,
          beat_index: Math.max(singleSim.activeIndex, 0),
          bookkeeper_data: { brutal_mode: brutalMode },
        }),
      });

      if (!response.ok) {
        throw new Error("SCENARIO_FAIL");
      }

      const payload = (await response.json()) as ScenarioResponse;
      showReactionLine("single", payload.reaction);
      void runSimulationSequence(
        "single",
        singleSim.timeline,
        payload.continuation_beats,
        singleSim.finalLine || payload.reaction,
        singleResult.decision,
      );
      setSingleScenarioInput("");
    } catch {
      setSingleStatusLine("The scenario card slipped off the table. Try again.");
    }
  };

  const handleSingleChaos = async () => {
    if (!singleResult || !singleSim.timeline) {
      return;
    }

    try {
      const response = await fetch("/api/chaos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: singleResult.decision,
          timeline: singleSim.timeline,
          current_odds: displayRefs.current.single,
          brutal_mode: brutalMode,
        }),
      });

      if (!response.ok) {
        throw new Error("CHAOS_FAIL");
      }

      const payload = (await response.json()) as ScenarioResponse;
      animateOdds("single", payload.odds_shift);
      showReactionLine("single", payload.reaction);
      void runSimulationSequence(
        "single",
        singleSim.timeline,
        payload.continuation_beats,
        singleSim.finalLine || payload.reaction,
        singleResult.decision,
      );
    } catch {
      setSingleStatusLine("Chaos refused the table. Hit it again.");
    }
  };

  const handleParlayScenario = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!parlayBetA || !parlayBetB || !parlaySimA.timeline || !parlaySimB.timeline) {
      return;
    }

    const scenario = parlayScenarioInput.trim();
    if (!scenario) {
      return;
    }

    try {
      const response = await fetch("/api/inject-scenario", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: parlayBetA.decision,
          parlay_bet: parlayBetB.decision,
          timeline: parlaySimA.timeline,
          scenario,
          parlay_mode: true,
          current_odds: displayRefs.current.a,
          parlay_current_odds: displayRefs.current.b,
          bookkeeper_data: { brutal_mode: brutalMode },
        }),
      });

      if (!response.ok) {
        throw new Error("PARLAY_SCENARIO_FAIL");
      }

      const payload = (await response.json()) as ScenarioResponse;
      showReactionLine("a", payload.reaction);
      showReactionLine("b", payload.reaction);

      void runSimulationSequence(
        "a",
        parlaySimA.timeline,
        payload.continuation_beats,
        parlaySimA.finalLine || payload.reaction,
        parlayBetA.decision,
      );

      void runSimulationSequence(
        "b",
        parlaySimB.timeline,
        payload.continuation_beats,
        parlaySimB.finalLine || payload.reaction,
        parlayBetB.decision,
      );

      setParlayScenarioInput("");
    } catch {
      setParlayMessage("The split scenario injection missed. Try again.");
    }
  };

  const handleParlayChaos = async () => {
    if (!parlayBetA || !parlayBetB || !parlaySimA.timeline || !parlaySimB.timeline) {
      return;
    }

    try {
      const response = await fetch("/api/chaos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: parlayBetA.decision,
          parlay_decision: parlayBetB.decision,
          timeline: parlaySimA.timeline,
          parlay_mode: true,
          current_odds: displayRefs.current.a,
          parlay_current_odds: displayRefs.current.b,
          brutal_mode: brutalMode,
        }),
      });

      if (!response.ok) {
        throw new Error("PARLAY_CHAOS_FAIL");
      }

      const payload = (await response.json()) as ScenarioResponse;
      animateOdds("a", payload.odds_shift);
      animateOdds("b", payload.parlay_odds_shift);
      showReactionLine("a", payload.reaction);
      showReactionLine("b", payload.reaction);

      void runSimulationSequence(
        "a",
        parlaySimA.timeline,
        payload.continuation_beats,
        parlaySimA.finalLine || payload.reaction,
        parlayBetA.decision,
      );

      void runSimulationSequence(
        "b",
        parlaySimB.timeline,
        payload.continuation_beats,
        parlaySimB.finalLine || payload.reaction,
        parlayBetB.decision,
      );
    } catch {
      setParlayMessage("Chaos didn't land across both bets. Hit it again.");
    }
  };

  const handleSingleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const decision = singleDecisionInput.trim();
    if (decision.length < 10) {
      setSingleStatusLine("Give the house a real hand, not a one-liner.");
      return;
    }

    setSingleStatusLine("");
    setSingleProcessing(true);
    setSingleProcessingLine("Opening the books...");
    setSingleSim(makeInitialSimState());

    try {
      const result = await runBetDecision(decision, (line) => {
        setSingleProcessingLine(brutalMode ? pickBrutalProcessingLine(decision) : line);
      });

      setSingleResult(result);
      setSingleDecision(decision);
      animateOdds("single", result.odds);
      playCardFlip();
      playChipSlide();
      setSingleProcessingLine(result.processing_line || "The house has dealt the verdict.");

      setDealerMemory((prev) => ({
        ...prev,
        sessionId: result.sessionId || prev.sessionId,
        betCount: prev.betCount + 1,
        riskyBets: prev.riskyBets + (result.odds.catastrophic >= 25 ? 1 : 0),
        persona: result.dealer_persona,
      }));

      const autoTimeline = mostProbableTimeline(result.odds);
      setSingleStatusLine(`Auto-running ${autoTimeline} simulation. Want another path after this one?`);
      void triggerSingleSimulation(autoTimeline, result);
    } catch {
      setSingleStatusLine("The dealer dropped the deck. Run it again.");
    } finally {
      setSingleProcessing(false);
    }
  };

  const handleParlaySubmit = async () => {
    const decisionA = parlayDecisionAInput.trim();
    const decisionB = parlayDecisionBInput.trim();

    if (decisionA.length < 10 || decisionB.length < 10) {
      setParlayMessage("Both bets need detail before the split table opens.");
      return;
    }

    setParlayMessage("");
    setParlayLoading(true);
    setParlaySimA(makeInitialSimState());
    setParlaySimB(makeInitialSimState());

    try {
      const [betA, betB] = await Promise.all([
        runBetDecision(decisionA),
        runBetDecision(decisionB),
      ]);

      setParlayBetA(betA);
      setParlayBetB(betB);
      animateOdds("a", betA.odds);
      animateOdds("b", betB.odds);
      playCardFlip();
      playChipSlide();
      setParlayCombinedLine(combinedParlayVerdict(betA, betB));

      setDealerMemory((prev) => ({
        ...prev,
        sessionId: betA.sessionId || betB.sessionId || prev.sessionId,
        betCount: prev.betCount + 2,
        riskyBets:
          prev.riskyBets +
          (betA.odds.catastrophic >= 25 ? 1 : 0) +
          (betB.odds.catastrophic >= 25 ? 1 : 0),
        persona: betA.dealer_persona,
      }));

      const autoTimelineA = mostProbableTimeline(betA.odds);
      const autoTimelineB = mostProbableTimeline(betB.odds);

      setParlayMessage(`Auto-running most probable timelines: A=${autoTimelineA}, B=${autoTimelineB}.`);
      void triggerParlaySimulation("a", autoTimelineA, betA, betB);
      void triggerParlaySimulation("b", autoTimelineB, betB, betA);
    } catch {
      setParlayMessage("One of the hands failed to deal. Run both again.");
    } finally {
      setParlayLoading(false);
    }
  };

  const modeClass = useMemo(() => (mode === "single" ? "layout-single" : "layout-parlay"), [mode]);

  const singleActiveBeat =
    singleSim.activeIndex >= 0 && singleSim.activeIndex < singleSim.beats.length
      ? singleSim.beats[singleSim.activeIndex]
      : null;

  const parlayActiveBeatA =
    parlaySimA.activeIndex >= 0 && parlaySimA.activeIndex < parlaySimA.beats.length
      ? parlaySimA.beats[parlaySimA.activeIndex]
      : null;

  const parlayActiveBeatB =
    parlaySimB.activeIndex >= 0 && parlaySimB.activeIndex < parlaySimB.beats.length
      ? parlaySimB.beats[parlaySimB.activeIndex]
      : null;

  const advanceLabel = (sim: SimulationState): string =>
    sim.activeIndex >= sim.beats.length - 1 ? "Reveal Ending" : "Tap For Next Beat";

  const toggleBrutalMode = (next: boolean) => {
    setBrutalMode(next);

    if (next) {
      setSingleStatusLine("Brutal mode armed. The dealer is done being polite.");
      setParlayMessage((prev) => prev || "Brutal mode armed for both hands.");
      return;
    }

    setSingleStatusLine("");
    setParlayMessage((prev) =>
      prev === "Brutal mode armed for both hands." ? "" : prev,
    );
  };

  return (
    <main className="house-root">
      <section className={modeClass}>
        {mode === "single" ? (
          <aside className="command-left">
            <div className="brand-block">
              <h1>THE HOUSE</h1>
              <div className="brand-rule" />
            </div>

            <form onSubmit={handleSingleSubmit} className="input-block">
              <textarea
                rows={3}
                value={singleDecisionInput}
                onChange={(event) => setSingleDecisionInput(event.target.value)}
                placeholder="Place your bet..."
              />
              <button className="all-in" type="submit" disabled={singleProcessing}>
                {singleProcessing ? "Dealing..." : "All In"}
              </button>
              <button
                type="button"
                className="parlay-link"
                onClick={() => {
                  setMode("parlay");
                  setParlayMessage("");
                }}
              >
                Compare two bets (Parlay)
              </button>
            </form>

            <OddsBoard odds={singleDisplayOdds} />

            <form className="scenario-block" onSubmit={handleSingleScenario}>
              <label htmlFor="single-scenario">What if...</label>
              <input
                id="single-scenario"
                value={singleScenarioInput}
                onChange={(event) => setSingleScenarioInput(event.target.value)}
                placeholder="introduce a variable"
              />
              <button type="button" className="chaos-btn" onClick={handleSingleChaos}>
                CHAOS
              </button>
            </form>

            <div className="bottom-toggle">
              <label>
                <span>Brutal Mode</span>
                <input
                  type="checkbox"
                  checked={brutalMode}
                  onChange={(event) => toggleBrutalMode(event.target.checked)}
                />
                <span className={`toggle-track ${brutalMode ? "on" : ""}`}>
                  <span className="toggle-thumb" />
                </span>
                <span className={`brutal-state-chip ${brutalMode ? "on" : "off"}`}>
                  {brutalMode ? "ON" : "OFF"}
                </span>
              </label>
            </div>
          </aside>
        ) : (
          <aside className="parlay-side left">
            <div className="side-title">BET A ODDS</div>
            <OddsBoard title="Bet A" odds={parlayDisplayA} compact />
          </aside>
        )}

        {mode === "single" ? (
          <section className="simulation-right">
            {!singleResult ? (
              <div className="theater-idle">
                <DealerAvatar processing={singleProcessing} />
                <p className="processing-line">{singleProcessing ? singleProcessingLine : "The table is open."}</p>
                <p className="processing-subline">{singleStatusLine || "Place a hand and watch the board move."}</p>
                <div className="poker-arc" />
              </div>
            ) : (
              <div className="theater-sim">
                <div className="top-strip">
                  <p className="verdict-text">{singleResult.verdict}</p>
                  <p className="verdict-tag">{singleResult.accepted ? "BET ACCEPTED" : "SUCKER BET"}</p>
                  {brutalMode ? <p className="brutal-banner">BRUTAL MODE ACTIVE</p> : null}
                </div>

                <TimelinePills value={singleSim.timeline} onChange={(timeline) => void triggerSingleSimulation(timeline)} />

                <div className="sim-area">
                  <div className={`reaction-banner ${singleSim.reactionVisible ? "show" : ""}`}>{singleSim.reactionLine}</div>

                  <div className="sim-image-wrap">
                    <div
                      className={`sim-image-layer ${singleSim.imageLoading ? "loading" : ""}`}
                      style={{
                        opacity: singleSim.imageOpacity,
                        backgroundImage: singleSim.imageData
                          ? `linear-gradient(transparent 58%, #060a06 100%), url(${singleSim.imageData})`
                          : singleSim.fallbackGradient,
                      }}
                    />
                  </div>

                  <div className="beat-foreground">
                    {singleActiveBeat ? (
                      <article className="beat-card" style={{ borderLeftColor: moodBorder(singleActiveBeat.mood) }}>
                        <p className="beat-month">{singleActiveBeat.month}</p>
                        <p className="beat-event">{singleActiveBeat.event}</p>
                      </article>
                    ) : (
                      <p className="idle-sim-hint">Pick a timeline to run the future.</p>
                    )}

                    {singleSim.showFinalLine ? <p className="final-line">{singleSim.finalLine}</p> : null}
                    {singleSim.askForAnother ? (
                      <p className="idle-sim-hint">Want to see another simulation? Pick any other timeline above.</p>
                    ) : null}
                    {singleSim.timeline && !singleSim.showFinalLine ? (
                      <button
                        type="button"
                        className="sim-advance-btn"
                        onClick={() => advanceSimulationBeat("single")}
                      >
                        {advanceLabel(singleSim)}
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            )}
          </section>
        ) : (
          <section className="parlay-center">
            <div className="parlay-input-strip">
              <div className="parlay-input-grid">
                <div>
                  <label htmlFor="parlay-a">Bet A</label>
                  <textarea
                    id="parlay-a"
                    rows={3}
                    value={parlayDecisionAInput}
                    onChange={(event) => setParlayDecisionAInput(event.target.value)}
                    placeholder="Dropping out of college to build a startup"
                  />
                </div>
                <div>
                  <label htmlFor="parlay-b">Bet B</label>
                  <textarea
                    id="parlay-b"
                    rows={3}
                    value={parlayDecisionBInput}
                    onChange={(event) => setParlayDecisionBInput(event.target.value)}
                    placeholder="Move to Berlin with 4 months savings"
                  />
                </div>
              </div>

              <div className="parlay-buttons">
                <button type="button" className="all-in" onClick={() => void handleParlaySubmit()} disabled={parlayLoading}>
                  {parlayLoading ? "Running..." : "All In A"}
                </button>
                <button type="button" className="all-in" onClick={() => void handleParlaySubmit()} disabled={parlayLoading}>
                  {parlayLoading ? "Running..." : "All In B"}
                </button>
              </div>

              <div className="parlay-links">
                <button type="button" className="parlay-link" onClick={() => setMode("single")}>
                  Back to single bet
                </button>
                <label className="tiny-toggle">
                  <span>Brutal Mode</span>
                  <input
                    type="checkbox"
                    checked={brutalMode}
                    onChange={(event) => toggleBrutalMode(event.target.checked)}
                  />
                  <span className={`toggle-track ${brutalMode ? "on" : ""}`}>
                    <span className="toggle-thumb" />
                  </span>
                  <span className={`brutal-state-chip ${brutalMode ? "on" : "off"}`}>
                    {brutalMode ? "ON" : "OFF"}
                  </span>
                </label>
              </div>

              {parlayCombinedLine ? <p className="parlay-combined-line">{parlayCombinedLine}</p> : null}
              {parlayMessage ? <p className="parlay-message">{parlayMessage}</p> : null}

              <form className="parlay-scenario" onSubmit={handleParlayScenario}>
                <input
                  value={parlayScenarioInput}
                  onChange={(event) => setParlayScenarioInput(event.target.value)}
                  placeholder="Inject scenario across both bets"
                />
                <button type="submit">Inject</button>
                <button type="button" className="chaos-btn" onClick={handleParlayChaos}>
                  CHAOS
                </button>
              </form>
            </div>

            <div className="split-theater">
              <div className="split-half">
                <TimelinePills
                  compact
                  value={parlaySimA.timeline}
                  onChange={(timeline) => void triggerParlaySimulation("a", timeline)}
                />
                <div className="sim-area">
                  <div className={`reaction-banner ${parlaySimA.reactionVisible ? "show" : ""}`}>{parlaySimA.reactionLine}</div>
                  <div className="sim-image-wrap">
                    <div
                      className={`sim-image-layer ${parlaySimA.imageLoading ? "loading" : ""}`}
                      style={{
                        opacity: parlaySimA.imageOpacity,
                        backgroundImage: parlaySimA.imageData
                          ? `linear-gradient(transparent 58%, #060a06 100%), url(${parlaySimA.imageData})`
                          : parlaySimA.fallbackGradient,
                      }}
                    />
                  </div>
                  <div className="beat-foreground compact">
                    {parlayActiveBeatA ? (
                      <article className="beat-card" style={{ borderLeftColor: moodBorder(parlayActiveBeatA.mood) }}>
                        <p className="beat-month">{parlayActiveBeatA.month}</p>
                        <p className="beat-event">{parlayActiveBeatA.event}</p>
                      </article>
                    ) : (
                      <p className="idle-sim-hint">Bet A simulation idle.</p>
                    )}
                    {parlaySimA.showFinalLine ? <p className="final-line">{parlaySimA.finalLine}</p> : null}
                    {parlaySimA.askForAnother ? (
                      <p className="idle-sim-hint">Want another A simulation? Choose a new timeline above.</p>
                    ) : null}
                    {parlaySimA.timeline && !parlaySimA.showFinalLine ? (
                      <button
                        type="button"
                        className="sim-advance-btn compact"
                        onClick={() => advanceSimulationBeat("a")}
                      >
                        {advanceLabel(parlaySimA)}
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="split-divider" />

              <div className="split-half">
                <TimelinePills
                  compact
                  value={parlaySimB.timeline}
                  onChange={(timeline) => void triggerParlaySimulation("b", timeline)}
                />
                <div className="sim-area">
                  <div className={`reaction-banner ${parlaySimB.reactionVisible ? "show" : ""}`}>{parlaySimB.reactionLine}</div>
                  <div className="sim-image-wrap">
                    <div
                      className={`sim-image-layer ${parlaySimB.imageLoading ? "loading" : ""}`}
                      style={{
                        opacity: parlaySimB.imageOpacity,
                        backgroundImage: parlaySimB.imageData
                          ? `linear-gradient(transparent 58%, #060a06 100%), url(${parlaySimB.imageData})`
                          : parlaySimB.fallbackGradient,
                      }}
                    />
                  </div>
                  <div className="beat-foreground compact">
                    {parlayActiveBeatB ? (
                      <article className="beat-card" style={{ borderLeftColor: moodBorder(parlayActiveBeatB.mood) }}>
                        <p className="beat-month">{parlayActiveBeatB.month}</p>
                        <p className="beat-event">{parlayActiveBeatB.event}</p>
                      </article>
                    ) : (
                      <p className="idle-sim-hint">Bet B simulation idle.</p>
                    )}
                    {parlaySimB.showFinalLine ? <p className="final-line">{parlaySimB.finalLine}</p> : null}
                    {parlaySimB.askForAnother ? (
                      <p className="idle-sim-hint">Want another B simulation? Choose a new timeline above.</p>
                    ) : null}
                    {parlaySimB.timeline && !parlaySimB.showFinalLine ? (
                      <button
                        type="button"
                        className="sim-advance-btn compact"
                        onClick={() => advanceSimulationBeat("b")}
                      >
                        {advanceLabel(parlaySimB)}
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {mode === "parlay" ? (
          <aside className="parlay-side right">
            <div className="side-title">BET B ODDS</div>
            <OddsBoard title="Bet B" odds={parlayDisplayB} compact />
          </aside>
        ) : null}
      </section>
    </main>
  );
}
