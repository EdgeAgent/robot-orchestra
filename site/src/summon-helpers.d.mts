// Types for summon-helpers.mjs (plain-JS module).
export declare const MAX_SUMMON_WINDOWS: number;
export declare const APPROVAL_WINDOW_MS: number;

export type SummonAgentState = "WORKING" | "BLOCKED" | "DONE" | "IDLE";

export declare function screenAgentState(status: string): SummonAgentState;
export declare function headStateForAgentState(
  agentState: string,
): "working" | "thinking" | "happy" | "sleeping";

export interface SummonScreen {
  id: string;
  job?: string;
  status?: string;
  liveViewUrl?: string;
  lastLog?: string;
}
export interface SummonBoardItem {
  agentId: string;
  brief?: string;
  status?: string;
  agentState?: string;
  summary?: string;
  error?: { message?: string } | null;
}
export interface SummonBoard {
  planId: string;
  state?: string;
  items: SummonBoardItem[];
}
export interface SummonWindow {
  key: string;
  kind: "screen" | "run";
  agentId: string;
  title: string;
  status: string;
  agentState: SummonAgentState;
  liveViewUrl: string | null;
  detail: string;
  signature: string;
  frontCenter: boolean;
}
export declare function computeSummonWindows(input: {
  screens?: SummonScreen[];
  boards?: SummonBoard[];
  dismissed?: Record<string, string>;
  lastSummon?: { agentId: string; at: number } | null;
  now?: number;
}): { windows: SummonWindow[]; overflow: number };

export declare function approvalMsRemaining(
  approval: { expiresAt?: number | null },
  now?: number,
): number;

export interface NormalizedApproval {
  key: string;
  kind: "plan" | "voice-intent";
  id: string | null;
  title: string;
  detail: string;
  job: string;
  expiresAt: number | null;
}
export declare function normalizeApproval(source: unknown): NormalizedApproval | null;
