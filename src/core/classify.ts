import type { RouteKind } from "./types.js";

export interface PromptFileLike {
  uri?: unknown;
  name?: unknown;
  description?: unknown;
  [key: string]: unknown;
}

export interface AnalyzePromptOptions {
  files?: readonly PromptFileLike[];
  /** Cumulative input tokens reported for the session (heuristic only). */
  sessionInputTokens?: number;
  /** Set by the subagent tool hook, e.g. "explore" or "general". */
  subagentAgent?: string;
  /** Reserved output tokens for this request. */
  outputReserve?: number;
}

export interface PromptAnalysis {
  kind: RouteKind;
  /** Prompt with the OpenCode subagent preamble removed. */
  taskText: string;
  isSubagent: boolean;
  estimatedTokens: number;
  sessionInputTokens: number;
  /** Input modalities required by attachments, e.g. ["image"]. */
  requiredInputModalities: string[];
  signals: {
    code: boolean;
    reasoning: boolean;
    writing: boolean;
    quick: boolean;
    image: boolean;
    multiPart: boolean;
  };
  summary: string;
  outputReserve?: number;
}

export const SUBAGENT_PREFIX = /^You are a subagent spawned by another session\.\s*/i;

export function extractSubagentTask(text: string): { isSubagent: boolean; taskText: string } {
  const match = SUBAGENT_PREFIX.exec(text);
  if (!match) return { isSubagent: false, taskText: text.trim() };
  return { isSubagent: true, taskText: text.slice(match[0].length).trim() };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Good enough for routing and budget guards; mixed code/prose averages ~4 chars/token.
  return Math.ceil(text.length / 4);
}

const CODE_FENCE = /```|`[^`\n]{2,}`/;
const FILE_EXT =
  /(?:^|[\s"'`(])(?:[\w.-]+[\\/])*[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|jsonc|py|rb|go|rs|java|kt|kts|cs|cpp|cc|cxx|c|h|hpp|swift|php|sql|html|css|scss|sass|less|vue|svelte|astro|sh|bash|zsh|ps1|psm1|bat|cmd|yml|yaml|toml|xml|tf|lua|dart|scala|ex|exs|erl|hs|ml|r|jl|zig|nim|v|asm|lock|gradle|properties|ini|env)(?:$|[\s"'`),:;\]])/i;
const CODE_STRONG =
  /\b(code|coding|bug|debug|exception|stack trace|compile|compiler|refactor|implement|implementation|function|class|method|typescript|javascript|python|rust|golang|java|c\+\+|c#|sql|html|css|react|vue|svelte|node(?:\.js)?|api|regex|regexp|lint|types|interface|enum|import|module|script|shell|powershell|bash|git|commit|merge|rebase|pull request|docker|kubernetes|npm|pnpm|yarn|pip|cargo|maven|gradle|unit test|integration test|database|schema|query|endpoint|server|frontend|backend|cli|repository|repo|sdk|library|package|dependency|dependencies|algorithm|data structure|compiler error|segfault|stack overflow|build fail|test fail)\b/i;
const CODE_FIX =
  /\b(fix|debug|resolve|troubleshoot|diagnose|trace|patch)\b.{0,50}\b(bug|error|exception|crash|failure|failing|test|build|compile|code|script|function|type|issue|warning)\b/i;
const REASONING =
  /\b(prove|proof|theorem|lemma|derive|derivation|equation|math|mathemati\w*|calculate|calculation|optimization|optimisation|optimize|complexity|architecture|design|trade-?offs?|analy[sz]e|analysis|compare|evaluate|evaluation|plan|planning|strategy|root cause|investigate|investigation|research|deep dive|step[- ]by[- ]step|reasoning|logic puzzle|why does|why is|why would|what if|estimate|probability|statistics?|deduce|infer|hypothesis|benchmark)\b/i;
const WRITING =
  /\b(write|draft|rewrite|rephrase|summari[sz]e|summary|email|letter|essay|blog|article|documentation|docs|readme|translate|translation|polish|grammar|proofread|copywriting|creative|story|poem|outline|tone|headline|caption|tweet|social post|response|reply|announcement|press release)\b/i;
const GREETING =
  /^(hi|hello|hey|yo|howdy|thanks|thank you|thx|ok|okay|yes|no|yep|nope|ping|good (morning|afternoon|evening|night)|what'?s up)\b[\s!.,?]*$/i;
/** Short questions still deserve a capable model, even though they are short. */
const NOT_QUICK =
  /\b(explain|describe|how (?:do|does|did|to|can|should)|difference between|what (?:is|are|was|were)|why|when|where|which|who|list|compare|design|create|build|generate|make|write|draft|plan|analy[sz]e)\b/i;

/** Read-only exploration of a repo/codebase: favors fast, long-context models. */
const EXPLORE_LEAD =
  /^\s*(?:explore|look around|survey|scan|inspect|search|find|locate|list|map(?: out)?|walk through|summari[sz]e the (?:repo|repository|codebase|project|structure)|review the (?:repo|repository|codebase|project|structure))\b/i;

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?)(?:$|[?#])/i;
const PDF_EXT = /\.pdf(?:$|[?#])/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|ogg|flac|aac|opus|webm)(?:$|[?#])/i;
const VIDEO_EXT = /\.(mp4|mov|mkv|avi|m4v|mpeg|mpg)(?:$|[?#])/i;

/** Detects multi-part requests: multiple bullet points, numbered items, or distinct sections. */
function isMultiPart(text: string): boolean {
  if (!text) return false;
  // Count bullet points (-, *, +) or numbered items (1., 2., etc.)
  const bulletLines = text.match(/^[ \t]*[-*+][ \t]+/gm);
  const numberedLines = text.match(/^[ \t]*\d+[.)][ \t]+/gm);
  const bulletCount = (bulletLines?.length ?? 0) + (numberedLines?.length ?? 0);
  // Multiple distinct items (5+) indicate a multi-part request
  if (bulletCount >= 5) return true;
  // Also detect multiple distinct sections with headers
  const headers = text.match(/^#+\s+/gm);
  if ((headers?.length ?? 0) >= 3) return true;
  return false;
}

export function modalityForFile(file: PromptFileLike): string | undefined {
  const uri = typeof file.uri === "string" ? file.uri.trim() : "";
  const name = typeof file.name === "string" ? file.name.trim() : "";
  const head = uri.slice(0, 64).toLowerCase();
  if (head.startsWith("data:")) {
    if (head.startsWith("data:image/")) return "image";
    if (head.startsWith("data:application/pdf")) return "pdf";
    if (head.startsWith("data:audio/")) return "audio";
    if (head.startsWith("data:video/")) return "video";
    return undefined;
  }
  const hay = `${name} ${uri.split(/[?#]/)[0] ?? ""}`.trim().toLowerCase();
  if (IMAGE_EXT.test(hay)) return "image";
  if (PDF_EXT.test(hay)) return "pdf";
  if (AUDIO_EXT.test(hay) && !hay.includes("youtube")) return "audio";
  if (VIDEO_EXT.test(hay)) return "video";
  return undefined;
}

function requiredModalities(files: readonly PromptFileLike[] | undefined): string[] {
  const found = new Set<string>();
  for (const file of files ?? []) {
    if (!file || typeof file !== "object") continue;
    const modality = modalityForFile(file);
    if (modality) found.add(modality);
  }
  return [...found];
}

/** Agent names that say more about the task than the prompt text does. */
function kindForAgent(agent: string): RouteKind | undefined {
  const normalized = agent.trim().toLowerCase();
  if (normalized === "explore" || normalized === "explorer") return "explore";
  if (normalized === "plan" || normalized === "planner") return "reasoning";
  return undefined;
}

export function analyzePrompt(text: string, options: AnalyzePromptOptions = {}): PromptAnalysis {
  const { isSubagent, taskText } = extractSubagentTask(text ?? "");
  const trimmed = taskText.trim();
  const files = options.files ?? [];
  const modalities = requiredModalities(files);
  const imageAttachment = modalities.includes("image") || modalities.includes("video");
  const sessionInputTokens = Math.max(0, Math.floor(options.sessionInputTokens ?? 0));
  const estimatedTokens = estimateTokens(trimmed) + files.length * 120;

  const codeFix = trimmed.length > 0 && CODE_FIX.test(trimmed);
  const fileReference = trimmed.length > 0 && (FILE_EXT.test(trimmed) || CODE_FENCE.test(trimmed));
  const code = trimmed.length > 0 && (fileReference || CODE_STRONG.test(trimmed) || codeFix);
  const exploreTask = trimmed.length > 0 && EXPLORE_LEAD.test(trimmed) && !fileReference && !codeFix;
  const reasoning = trimmed.length > 0 && REASONING.test(trimmed);
  const writing = trimmed.length > 0 && WRITING.test(trimmed);
  const quick =
    trimmed.length > 0 &&
    !code &&
    !reasoning &&
    !exploreTask &&
    !NOT_QUICK.test(trimmed) &&
    (GREETING.test(trimmed) || trimmed.length <= 80 || (trimmed.length <= 160 && !writing));

  const agent = (options.subagentAgent ?? "").trim().toLowerCase();
  const agentKind = agent ? kindForAgent(agent) : undefined;

  const multiPart = isMultiPart(trimmed);

  let kind: RouteKind;
  if (agentKind === "explore") {
    kind = "explore";
  } else if (agentKind === "reasoning") {
    kind = "reasoning";
  } else if (imageAttachment) {
    kind = "vision";
  } else if (exploreTask) {
    kind = "explore";
  } else if (code) {
    kind = "coding";
  } else if (reasoning) {
    kind = "reasoning";
  } else if (writing) {
    kind = "writing";
  } else if (quick) {
    kind = "quick";
  } else {
    kind = "general";
  }

  const reasons: string[] = [];
  if (agent) reasons.push(`agent=${agent}`);
  if (isSubagent) reasons.push("subagent");
  if (exploreTask) reasons.push("explore");
  if (code) reasons.push("code");
  if (reasoning) reasons.push("reasoning");
  if (writing) reasons.push("writing");
  if (quick) reasons.push("quick");
  if (multiPart) reasons.push("multiPart");
  if (modalities.length) reasons.push(`needs:${modalities.join("+")}`);
  if (sessionInputTokens > 100_000) reasons.push(`session~${Math.round(sessionInputTokens / 1000)}k`);

  return {
    kind,
    taskText: trimmed,
    isSubagent,
    estimatedTokens,
    sessionInputTokens,
    requiredInputModalities: modalities,
    signals: { code, reasoning, writing, quick, image: imageAttachment, multiPart },
    summary: `${kind} (~${estimatedTokens} tok${reasons.length ? `, ${reasons.join(", ")}` : ""})`,
    outputReserve: options.outputReserve,
  };
}

/**
 * Choose an agent profile for a task based on its goal text (and whether it has a
 * project context). Explicit caller choices always win; this is only the fallback
 * used when no agent is specified. Pure decision logic lives here (core) so both
 * the daemon and plugin can reuse it.
 * 
 * Multi-part requests (5+ bullet points or numbered items) route to orchestrator
 * when there's a project context, or general otherwise - they need decomposition
 * into subtasks rather than direct coding, even if they contain code-related terms.
 */
export function selectAgent(goal: string, hasProject = false): string {
  const analysis = analyzePrompt(goal ?? "");
  // Multi-part requests with many items should use orchestrator/general to decompose work
  if (analysis.signals.multiPart) {
    return hasProject ? "orchestrator" : "general";
  }
  switch (analysis.kind) {
    case "quick":
      return "quick";
    case "coding":
      return "coder";
    case "explore":
      return hasProject ? "explorer" : "general";
    case "reasoning":
    case "writing":
    case "vision":
      return hasProject ? "orchestrator" : "general";
    default:
      return hasProject ? "orchestrator" : "general";
  }
}

/** Alias kept for callers that prefer a task-oriented name. */
export const agentForTask = selectAgent;
/** Alias kept for callers that prefer a choice-oriented name. */
export const chooseAgent = selectAgent;
/** Alias kept for callers that prefer a default-oriented name. */
export const defaultAgentForTask = selectAgent;

/** Lowercased, whitespace-collapsed text used to match a subagent tool call with its child prompt. */
export function normalizeTaskText(text: string): string {
  return extractSubagentTask(text ?? "")
    .taskText.replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
