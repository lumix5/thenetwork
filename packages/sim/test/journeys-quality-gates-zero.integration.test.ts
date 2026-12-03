import { describe, expect, test } from "vitest";
import { createJourneyActor } from "../src/journeys/actors.ts";
import { buildStratifiedCast, type JourneyChannel } from "../src/journeys/cast.ts";
import { runAllJourneyChannels, type JourneyInvariantSignals } from "../src/journeys/channels.ts";
import { evaluateJourneySignals, type JourneyEvaluationReport, type JourneyGate } from "../src/journeys/judge.ts";

const SEED = 42;

type QualityGates = [comprehension: JourneyGate, onboarding: JourneyGate, scheduling: JourneyGate, mcp: JourneyGate];

function judge(signals: JourneyInvariantSignals): JourneyEvaluationReport {
  return evaluateJourneySignals({ mode: "offline", seed: SEED, personasCount: 0, traces: [], signals, replayCacheHitRate: 1, budgetBreaches: 0, elapsedMs: 0 });
}

async function runChannels(channels?: readonly JourneyChannel[]): Promise<JourneyInvariantSignals> {
  const cast = buildStratifiedCast(SEED);
  const run = await runAllJourneyChannels({ cast, actor: createJourneyActor({ mode: "offline" }), ...(channels ? { channels } : {}) });
  return run.signals;
}

function qualityGates(report: JourneyEvaluationReport): QualityGates {
  const gate = (name: string) => {
    const found = report.gates.find(g => g.name === name);
    expect(found, name).toBeDefined();
    return found!;
  };
  return [gate("comprehension_by_style"), gate("turns_to_onboard"), gate("turns_to_schedule"), gate("mcp_tool_calls_per_task")];
}

function thresholdVerdicts(report: JourneyEvaluationReport): [boolean, boolean, boolean, boolean] {
  const s = report.signals;
  return [
    report.overallComprehension >= 0.9 && report.worstStyleComprehension.rate >= 0.8 && s.wrongGenderOrRedlineParses === 0,
    report.turnsToOnboardMedian <= 5 && report.turnsToOnboardP90 <= 8,
    report.turnsToScheduleMedian <= 3 && s.maxPivotsUsed <= 3 && s.repeatVenues === 0,
    report.mcpSignupPrepMax <= 3 && report.mcpStatusUpdateMax <= 2 && s.mcpSchemaOrScopeLoops === 0,
  ];
}

const comprehensionAnswers = (s: JourneyInvariantSignals) =>
  Object.values(s.comprehensionByStyle).reduce((total, style) => total + style.total, 0);

const mcpGate = (report: JourneyEvaluationReport) => qualityGates(report)[3];

describe("Journey quality gates with no measured sample", () => {
  test("a run of one channel that measures no comprehension answer, onboarding turn, scheduling turn or MCP call fails the four quality gates", async () => {
    const signals = await runChannels(["social_dm"]);
    expect(comprehensionAnswers(signals)).toBe(0);
    expect(signals.onboardingTurns).toEqual([]);
    expect(signals.schedulingTurns).toEqual([]);
    expect(signals.mcpSignupPrepCalls).toEqual([]);
    expect(signals.mcpStatusUpdateCalls).toEqual([]);
    const report = judge(signals);
    for (const gate of qualityGates(report)) {
      expect(gate.blocking, gate.name).toBe(true);
      expect(gate.pass, gate.name).toBe(false);
    }
    expect(report.passed).toBe(false);
  });

  test("a run of the iMessage channel alone keeps its three measured verdicts and fails the MCP gate that it cannot measure", async () => {
    const signals = await runChannels(["imessage_direct"]);
    expect(comprehensionAnswers(signals)).toBeGreaterThan(0);
    expect(signals.onboardingTurns.length).toBeGreaterThan(0);
    expect(signals.schedulingTurns.length).toBeGreaterThan(0);
    expect(signals.mcpSignupPrepCalls).toEqual([]);
    expect(signals.mcpStatusUpdateCalls).toEqual([]);
    const report = judge(signals);
    const [comprehension, onboarding, scheduling, mcp] = qualityGates(report);
    expect(thresholdVerdicts(report).slice(0, 3)).toEqual([true, true, true]);
    expect([comprehension.pass, onboarding.pass, scheduling.pass]).toEqual([true, true, true]);
    expect(mcp.pass).toBe(false);
  });

  test("the MCP gate needs a sample of each of its two calls", async () => {
    const signals = await runChannels(["mcp_personal_agent"]);
    expect(signals.mcpSignupPrepCalls.length).toBeGreaterThan(0);
    expect(signals.mcpStatusUpdateCalls.length).toBeGreaterThan(0);
    expect(mcpGate(judge(signals)).pass).toBe(true);
    for (const partial of [
      { ...signals, mcpSignupPrepCalls: [] },
      { ...signals, mcpStatusUpdateCalls: [] },
    ]) {
      expect(mcpGate(judge(partial)).pass).toBe(false);
    }
  });

  test("a run of every channel keeps the verdict of each threshold comparison", async () => {
    const signals = await runChannels();
    expect(comprehensionAnswers(signals)).toBeGreaterThan(0);
    expect(signals.onboardingTurns.length).toBeGreaterThan(0);
    expect(signals.schedulingTurns.length).toBeGreaterThan(0);
    expect(signals.mcpSignupPrepCalls.length).toBeGreaterThan(0);
    expect(signals.mcpStatusUpdateCalls.length).toBeGreaterThan(0);
    const report = judge(signals);
    const verdicts = qualityGates(report).map(g => g.pass);
    expect(verdicts).toEqual(thresholdVerdicts(report));
    expect(verdicts).toEqual([true, true, true, true]);
  });
});
