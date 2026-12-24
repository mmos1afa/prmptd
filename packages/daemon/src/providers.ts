import {
  PRMPTD_API_VERSION,
  detectContradictions,
  estimateTokens,
  isProviderName,
  type ContradictionWarning,
  type ProviderName,
  type RewriteRequest,
  type RewriteResponse,
  type SuggestedEdit,
  type TargetProfile
} from "@prmptd/shared";
import crypto from "node:crypto";
import type { DaemonConfig } from "./env.js";
import { classifyIntent, type IntentClassification, type PromptPair } from "./profiles.js";

export interface LocalFallbackOptions {
  requestId?: string;
  latencyMs?: number;
  fallbackReason?: string;
  redactionsApplied?: number;
  warnings?: ContradictionWarning[];
  classification?: IntentClassification;
}

export function providerApiKey(
  config: DaemonConfig,
  provider: Exclude<ProviderName, "local">
): string | undefined {
  if (provider === "openai") return config.openaiApiKey;
  if (provider === "gemini") return config.geminiApiKey;
  return config.anthropicApiKey;
}

export function modelForProvider(
  config: DaemonConfig,
  provider: Exclude<ProviderName, "local">,
  requestedModel?: string
): string {
  if (requestedModel) return requestedModel;
  if (provider === "openai") return config.openaiModel;
  if (provider === "gemini") return config.geminiModel;
  return config.anthropicModel;
}

export interface RequestOverrides {
  provider?: ProviderName;
  apiKey?: string;
  model?: string;
}

export interface ResolvedProvider {
  provider: ProviderName;
  apiKey?: string;
  model: string;
}

export function resolveProvider(
  config: DaemonConfig,
  req: RewriteRequest,
  overrides: RequestOverrides = {}
): ResolvedProvider {
  const requestedRaw = overrides.provider ?? req.provider;
  const envPref = isProviderName(config.providerPref) ? config.providerPref : undefined;
  const desired = requestedRaw ?? envPref;

  const keyFor = (p: Exclude<ProviderName, "local">): string | undefined => {
    if (overrides.apiKey && desired === p) return overrides.apiKey;
    if (p === "openai") return config.openaiApiKey;
    if (p === "gemini") return config.geminiApiKey;
    return config.anthropicApiKey;
  };

  const modelFor = (p: Exclude<ProviderName, "local">): string => {
    if (overrides.model) return overrides.model;
    if (req.model) return req.model;
    if (p === "openai") return config.openaiModel;
    if (p === "gemini") return config.geminiModel;
    return config.anthropicModel;
  };

  if (desired === "local") {
    return { provider: "local", model: "prmptd-heuristic-v1" };
  }

  if (desired) {
    const apiKey = keyFor(desired) ?? overrides.apiKey;
    if (apiKey) {
      return { provider: desired, apiKey, model: modelFor(desired) };
    }
    return { provider: "local", model: "prmptd-heuristic-v1" };
  }

  // Auto selection based on available keys
  if (overrides.apiKey) {
    return { provider: "openai", apiKey: overrides.apiKey, model: modelFor("openai") };
  }
  for (const candidate of ["openai", "gemini", "anthropic"] as const) {
    const key = keyFor(candidate);
    if (key) {
      return { provider: candidate, apiKey: key, model: modelFor(candidate) };
    }
  }

  return { provider: "local", model: "prmptd-heuristic-v1" };
}

export async function callOpenAI(
  config: DaemonConfig,
  apiKey: string,
  model: string,
  prompts: PromptPair,
  timeoutMs = 30000
): Promise<string> {
  const res = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: prompts.system },
        { role: "user", content: prompts.user }
      ]
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`OpenAI API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("OpenAI API returned an empty response.");
  return content;
}

export async function callGemini(
  apiKey: string,
  model: string,
  prompts: PromptPair,
  timeoutMs = 30000
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: prompts.system }] },
      contents: [{ role: "user", parts: [{ text: prompts.user }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json"
      }
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const content = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!content) throw new Error("Gemini API returned an empty response.");
  return content;
}

export async function callAnthropic(
  apiKey: string,
  model: string,
  prompts: PromptPair,
  timeoutMs = 30000
): Promise<string> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model,
      max_tokens: 2048,
      temperature: 0.2,
      system: prompts.system,
      messages: [{ role: "user", content: prompts.user }]
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const content = data.content?.find((part) => part.type === "text")?.text;
  if (!content) throw new Error("Anthropic API returned an empty response.");
  return content;
}

const DURABLE_RULE_PATTERNS = [
  /\balways\b/i,
  /\bnever\b/i,
  /\bfrom now on\b/i,
  /\bevery (?:pr|pull request|commit|time|file)\b/i,
  /\bconvention\b/i,
  /\bstyle guide\b/i,
  /\bin this repo\b/i,
  /\bgoing forward\b/i,
  /\bpermanently\b/i
];

function detectDurableRuleSentences(draft: string): string[] {
  const sentences = draft
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences.filter((sentence) => DURABLE_RULE_PATTERNS.some((re) => re.test(sentence)));
}

function selectVerificationCommands(scripts?: Record<string, string>): string[] {
  if (!scripts) return [];
  const preferred = ["typecheck", "lint", "test", "build", "check"];
  const picked: string[] = [];
  for (const name of preferred) {
    if (scripts[name]) {
      picked.push(`npm run ${name} (${scripts[name]})`);
    }
  }
  if (picked.length === 0) {
    for (const [name, cmd] of Object.entries(scripts).slice(0, 3)) {
      picked.push(`npm run ${name} (${cmd})`);
    }
  }
  return picked;
}

function instructionFileForTarget(target: TargetProfile): {
  file: string;
  editTarget: SuggestedEdit["target"];
} | null {
  if (target === "copilot") {
    return { file: ".github/copilot-instructions.md", editTarget: "copilot_instructions" };
  }
  if (target === "claude") {
    return { file: "CLAUDE.md", editTarget: "claude_md" };
  }
  if (target === "codex" || target === "antigravity") {
    return { file: "AGENTS.md", editTarget: "agents_md" };
  }
  return null;
}

const FILLER_PREFIX_RE =
  /^(?:hey+|hi+|hello|please|pls|plz|can you please|could you please|would you please|can you|could you|help me|help(?=\s+(?:my|our|the|this|for)\b)|i really need(?: you to| help)?|i desperately need(?: you to| help)?|need you to|just)\b[\s,:-]*/i;

const URGENCY_FILLER_RE =
  /\b(?:asap|urgently|urgent|right now|immediately|super fast|real quick|really quickly|very quickly|pls|plz|please|omg|literally|honestly|actually)\b/gi;

const HIGH_STAKES_CRAMMING_PATTERNS: RegExp[] = [
  /\b(?:(?:and|so|but|because)\s+)?(?:my\s+)?(?:[a-z0-9+#-]+\s+){0,3}(?:quiz|exam|midterm|final|test)\s+is\s+(?:tmrw|tomorrow|tonight|today|soon|in\s+\d+\s*(?:hrs?|hours?|days?))\b/gi,
  /\b(?:(?:and|so|but|because)\s+)?i\s+(?:(?:literally|really|honestly|actually)\s+)?(?:haven'?t|have not|didn'?t|did not)\s+studied(?:\s+anything|\s+at all|\s+yet)?\b/gi,
  /\b(?:(?:and|so|but|because)\s+)?i\s+(?:(?:literally|really|honestly|actually)\s+)?(?:don'?t|do not)\s+know\s+anything(?:\s+yet)?\b/gi,
  /\b(?:(?:and|so|but|because)\s+)?(?:it'?s\s+|this\s+(?:exam|quiz|test|course|assignment)\s+is\s+)?worth\s+(?:(?:like|about|around)\s+)?(?:(?:\d{1,3}%)(?:\s+of\s+(?:my|the)\s+(?:grade|course|final))?|(?:a\s+lot|alot|so\s+many|tons?)\s+of\s+(?:marks|points|my\s+grade))\b/gi,
  /\b(?:(?:and|so|but|because)\s+)?(?:i\s+)?(?:must|need to|have to|gotta)\s+get\s+(?:full\s+marks|100%|an?\s+a\+?|perfect(?:\s+score|\s+marks)?)\b/gi,
  /\b(?:(?:and|so|but|because)\s+)?(?:please\s+)?get\s+me\s+ready(?:\s+for\s+(?:it|this|the\s+(?:exam|quiz|test)))?\b/gi,
  /\b(?:(?:and|so|but|because)\s+)?(?:i'?m\s+|i\s+am\s+)?(?:so\s+|really\s+)?(?:cooked|screwed|panicking|stressed|super\s+behind)\b/gi
];

const LOW_SIGNAL_NOTE_RE =
  /^(?:this is (?:very |really |super )?(?:important|urgent)|(?:very |really |super )?(?:important|urgent)|asap|high priority|please help(?: me)?|help me|pls|please|thanks?|thank you)$/i;

const INTERACTIVE_TUTOR_RE =
  /\b(?:topic by topic|one topic at a time|step by step tutor|wait for (?:me|my|next)|wait until i (?:say|reply|confirm|am ready)|don't move on|do not move on|check (?:my )?understanding|teach me|tutor(?:ing)?|walk me through|quiz me|study for)\b/i;

const STUDY_CONTEXT_RE =
  /\b(?:exam|quiz|midterm|final|course|lecture|slides?|tutorials?|study(?:ing)?|syllabus|tutor(?:ing)?|teach me|topic by topic)\b/i;

const COURSE_LEVEL_RE =
  /\b(?:intro(?:ductory)?|undergrad(?:uate)?|grad(?:uate)?|high school|beginner|intermediate|advanced|101|university|college|ap\s+\w+|ph\.?d)\b/i;

const QUIZ_FORMAT_RE =
  /\b(?:multiple[- ]choice|mcq|short[- ]answer|essay|coding|problem[- ]solving|proofs?|open[- ]book|oral|flashcards?|true\/false|fill[- ]in[- ]the[- ]blank)\b/i;

const ATTACHMENTS_RE =
  /\b(?:attached|uploaded|pasted|below|here are|no slides|without slides|no notes|using the pdf|attached pdf)\b/i;

function normalizeSentenceKey(sentence: string): string {
  return sentence
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasHighStakesCramming(text: string): boolean {
  return HIGH_STAKES_CRAMMING_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

export function sanitizeContextNote(notes?: string): string | undefined {
  if (!notes) return undefined;
  const cleaned = notes
    .replace(/^\s*-+\s*/gm, "")
    .replace(/\s+/g, " ")
    .replace(/[!?.]+$/g, "")
    .trim();
  if (!cleaned || /^-+$/.test(cleaned)) return undefined;
  if (LOW_SIGNAL_NOTE_RE.test(cleaned)) return undefined;
  return notes.replace(/\s+/g, " ").trim();
}

function joinPromptLines(lines: Array<string | null | undefined>): string {
  const cleaned: string[] = [];
  for (const line of lines) {
    if (line === null || line === undefined) continue;
    if (/^\s*-+\s*$/.test(line)) continue;
    if (line.trim() === "") {
      if (cleaned.length > 0 && cleaned[cleaned.length - 1] !== "") {
        cleaned.push("");
      }
      continue;
    }
    cleaned.push(line);
  }
  return cleaned
    .join("\n")
    .replace(/(?:\r?\n\s*-+\s*)+$/g, "")
    .trim();
}

function cleanupConnectorsAndPunctuation(input: string): string {
  let text = input;
  let prev = "";
  while (text !== prev) {
    prev = text;
    text = text
      .replace(/\s+([,.;:!?])/g, "$1")
      .replace(/([,;:!?])(?:\s*[,;:!?])+/g, "$1")
      .replace(/\b(?:and|so|but|because)\s*([,.;:!?])/gi, "$1")
      .replace(/,\s*(?:and|so|but|because)\s*(?=[,.;:!?]|$)/gi, "")
      .replace(/^(?:[\s,.;:!?-]+|(?:and|so|but|because)\b[\s,;-]*)+/i, "")
      .replace(/(?:[\s,;:-]+|\b(?:and|so|but|because)\s*)+$/i, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }
  return text;
}

function cleanSingleSegment(raw: string): string {
  let text = raw.replace(/\s+/g, " ").trim();
  if (!text) return "";

  text = text.replace(/!{2,}/g, ".").replace(/\?{2,}/g, "?");

  // Strip standalone urgency filler words first so adverbs don't interrupt cramming clauses
  text = text.replace(URGENCY_FILLER_RE, " ");

  // Strip repeated conversational/urgency filler prefixes (including leading "help my ...")
  let prev = "";
  while (text && text !== prev) {
    prev = text;
    text = text.replace(FILLER_PREFIX_RE, "").trim();
  }

  // Strip high-stakes cramming/panic clauses
  for (const re of HIGH_STAKES_CRAMMING_PATTERNS) {
    re.lastIndex = 0;
    text = text.replace(re, " ");
  }

  // Strip filler prefixes again if removing a leading cramming clause exposed one
  prev = "";
  while (text && text !== prev) {
    prev = text;
    text = text.replace(FILLER_PREFIX_RE, "").trim();
  }

  // Collapse repeated consecutive words ("help help" -> "help", "topic topic" -> "topic")
  text = text.replace(/\b([a-z0-9]+)(?:\s+\1\b)+/gi, "$1");

  return cleanupConnectorsAndPunctuation(text);
}

export function cleanDraftGoal(draft: string): string {
  const normalized = draft.replace(/\s+/g, " ").trim();
  if (!normalized) return "";

  const rawSegments = normalized
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const kept: string[] = [];

  for (const rawSeg of rawSegments) {
    // Split on comma/semicolon clauses when a segment contains cramming filler
    const subParts = hasHighStakesCramming(rawSeg)
      ? rawSeg.split(/\s*(?:;|,\s*(?=(?:and|so|but)\b|\b(?:i|it'?s|this|please|get|my)\b))\s*/i)
      : [rawSeg];

    for (const part of subParts) {
      const cleaned = cleanSingleSegment(part);
      if (!cleaned) continue;

      const key = normalizeSentenceKey(cleaned);
      if (!key || seen.has(key)) continue;

      // Skip near-duplicate shorter segments fully contained in an already kept sentence
      const isSubDuplicate = Array.from(seen).some(
        (existing) => existing.length > key.length && existing.includes(key) && key.split(" ").length >= 3
      );
      if (isSubDuplicate) continue;

      seen.add(key);
      kept.push(cleaned);
    }
  }

  if (kept.length === 0) {
    return cleanupConnectorsAndPunctuation(cleanSingleSegment(normalized)) || normalized;
  }

  const joined = kept
    .map((seg) => {
      const cleaned = cleanupConnectorsAndPunctuation(seg);
      if (!cleaned) return "";
      const capitalized = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
      return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
    })
    .filter(Boolean)
    .join(" ");

  return cleanupConnectorsAndPunctuation(joined);
}

function extractTutorSubject(text: string): string | undefined {
  const cleanedInput = text.replace(URGENCY_FILLER_RE, " ").replace(/\s{2,}/g, " ").trim();
  const examMatch = cleanedInput.match(
    /\bmy\s+([a-z][a-z0-9+#-]*(?:\s+[a-z][a-z0-9+#-]*){0,2})\s+(?:quiz|exam|midterm|final|test)\b/i
  );
  if (examMatch?.[1]) {
    return cleanupConnectorsAndPunctuation(examMatch[1]);
  }
  const studyMatch = cleanedInput.match(
    /\b(?:study(?:ing)?|quiz me on|prepare for)\s+(?:for\s+)?(?:my\s+|the\s+)?([a-z][a-z0-9+#-]*(?:\s+[a-z][a-z0-9+#-]*){0,2}?)(?=\s+(?:topic by topic|from|using|with|wait|and|tmrw|tomorrow|tonight|today|soon|quiz|exam|midterm|final|test)\b|[.,;!?]|$)/i
  );
  if (studyMatch?.[1]) {
    return cleanupConnectorsAndPunctuation(studyMatch[1]);
  }
  return undefined;
}

function composeTightenedGoal(draft: string, cleanedGoal: string): string {
  const isTutor = isInteractiveTutorPrompt(draft);
  const personaMatch = draft.match(
    /\bact as\s+(?:a|an)\s+(university professor|college professor|professor|tutor|teacher)\b/i
  );
  const persona = personaMatch?.[1]?.toLowerCase() ?? (/\bprofessor\b/i.test(draft) ? "university professor" : undefined);

  const materials: string[] = [];
  if (/\bslides?\b/i.test(draft)) materials.push("slides");
  if (/\btutorials?\b/i.test(draft)) materials.push("tutorials");
  if (/\blecture notes?\b/i.test(draft)) materials.push("lecture notes");
  if (/\bsyllabus\b/i.test(draft)) materials.push("syllabus");

  const hasTopicByTopic = /\btopic by topic|one topic at a time\b/i.test(draft);
  const hasNextGate = /\bwait for (?:me|my|next)|"next"|\bnext\b/i.test(draft);
  const subject = extractTutorSubject(draft);

  const signalCount =
    (persona ? 1 : 0) +
    (materials.length > 0 ? 1 : 0) +
    (hasTopicByTopic ? 1 : 0) +
    (hasNextGate ? 1 : 0);

  if ((isTutor || persona) && signalCount >= 2) {
    const opener = persona ? `Act as a ${persona} and teach me` : "Teach me";
    const topicPhrase = subject
      ? hasTopicByTopic
        ? subject
        : `${subject} topics`
      : "the material";
    let sentence = `${opener} ${topicPhrase}`;
    if (hasTopicByTopic) {
      sentence += " topic by topic";
    }
    if (materials.length > 0) {
      const joinedMaterials =
        materials.length === 1
          ? materials[0]
          : `${materials.slice(0, -1).join(", ")} and ${materials[materials.length - 1]}`;
      sentence += ` using my ${joinedMaterials}`;
    }
    if (hasNextGate) {
      sentence += ', waiting for "next" before moving on';
    }
    return `${sentence}.`;
  }

  return cleanedGoal;
}

export function isInteractiveTutorPrompt(draft: string): boolean {
  return INTERACTIVE_TUTOR_RE.test(draft);
}

function addUniqueQuestion(list: string[], question: string): void {
  if (!list.includes(question)) {
    list.push(question);
  }
}

const SIMPLE_CLICHE_MAP: Array<[RegExp, string]> = [
  [/\bit is important to note that\s+/gi, ""],
  [/\bit'?s worth noting that\s+/gi, ""],
  [/\bplease note that\s+/gi, ""],
  [/\bin order to\b/gi, "to"],
  [/\bdelve into\b/gi, "dig into"],
  [/\bdelving into\b/gi, "digging into"],
  [/\bcomprehensive\b/gi, "thorough"],
  [/\butilizing\b/gi, "using"],
  [/\butilize\b/gi, "use"],
  [/\bleveraging\b/gi, "using"],
  [/\bleverage\b/gi, "use"],
  [/\bfacilitate\b/gi, "help with"],
  [/\bprior to\b/gi, "before"],
  [/\bsubsequently\b/gi, "then"],
  [/\bcommence\b/gi, "start"],
  [/\bbefore proceeding\b/gi, "first"],
  [/\bfurthermore,\s*/gi, ""],
  [/\badditionally,\s*/gi, "Also, "],
  [/\bin conclusion,\s*/gi, ""],
  [/\bdo not invent unstated requirements\b/gi, "don't invent requirements I didn't ask for"]
];

const CHAT_HUMANIZE_LINES: Array<[RegExp, string]> = [
  [
    /^- Adapt explanation depth to the stated audience and level\.$/,
    "- Match the explanation depth to my level."
  ],
  [
    /^- Use the audience and level implied in the goal above\.$/,
    "- Match the depth to the audience mentioned above."
  ],
  [
    /^- State any assumptions explicitly before proceeding; do not invent unstated requirements\.$/,
    "- Call out any assumptions up front, and don't invent requirements I didn't give you."
  ],
  [
    /^- Cover one topic at a time; do not dump all topics at once\.$/,
    "- Go one topic at a time—don't dump everything in one reply."
  ],
  [
    /^- After each topic, give a short recap and 1–2 quick check-for-understanding questions\.$/,
    "- Wrap up each topic with a brief recap and 1–2 quick check-for-understanding questions."
  ],
  [
    /^- Wait for my confirmation \(e\.g\., "next"\) before moving to the next topic\.$/,
    '- Wait until I reply "next" before moving on.'
  ],
  [
    /^- Prioritize high-yield concepts, worked examples, and common exam traps\.$/,
    "- Focus on high-yield concepts, worked examples, and common exam traps."
  ],
  [
    /^- Direct answer or primary deliverable first\.$/,
    "- Lead with the direct answer."
  ],
  [
    /^- Key reasoning, trade-offs, or caveats as short bullet points\.$/,
    "- Follow with the key reasoning, trade-offs, and caveats in short bullets."
  ],
  [
    /^- Ask up to 3 brief clarifying questions if critical details are missing\.$/,
    "- If something important is missing, ask up to 3 quick clarifying questions first."
  ]
];

const AGENT_HUMANIZE_LINES: Array<[RegExp, string]> = [
  [
    /^- Do not edit unrelated files or perform opportunistic refactors\.$/,
    "- Leave unrelated files alone and skip opportunistic refactors."
  ],
  [
    /^- Do not invent unrequested dependencies, schemas, or fallback behavior\.$/,
    "- Don't add unrequested dependencies, schemas, or fallback behavior."
  ],
  [
    /^- Ask before changing public contracts or adding durable repo rules \(put those in `AGENTS\.md`\)\.$/,
    "- Check with me before changing public contracts; durable repo rules belong in `AGENTS.md`."
  ],
  [
    /^- Keep changes strictly within the declared file scope\.$/,
    "- Stay inside the listed file scope."
  ],
  [
    /^- Report the exact verification commands executed and their results\.$/,
    "- Share the exact verification commands you ran and their results."
  ],
  [
    /^- Modify only the targeted symbol\(s\) and directly related tests\/types\.$/,
    "- Touch only the targeted symbol(s) and their directly related tests/types."
  ],
  [
    /^- Do not refactor unrelated code or rename public APIs unless requested\.$/,
    "- Skip unrelated refactors and keep existing public API names unless I asked to change them."
  ],
  [
    /^- Keep the diff minimal and match existing repository patterns\.$/,
    "- Keep the diff small and follow the repo's existing patterns."
  ],
  [
    /^- Flag any repo-wide rule separately for `\.github\/copilot-instructions\.md`\.$/,
    "- Call out any repo-wide rule separately so it can go in `.github/copilot-instructions.md`."
  ]
];

export function humanizePromptText(text: string, target: TargetProfile): string {
  const protectedTokens: string[] = [];
  const stash = (match: string): string => {
    const token = `__PRMPTD_CODE_${protectedTokens.length}__`;
    protectedTokens.push(match);
    return token;
  };

  // Protect fenced code blocks and inline code spans so paths/commands stay exact
  let working = text.replace(/```[\s\S]*?```/g, stash).replace(/`[^`\r\n]+`/g, stash);

  const lineRules =
    target === "web" || target === "gemini" ? CHAT_HUMANIZE_LINES : AGENT_HUMANIZE_LINES;

  const lines = working.split(/\r?\n/).map((line) => {
    let next = line;
    for (const [pattern, replacement] of lineRules) {
      if (pattern.test(next)) {
        next = next.replace(pattern, replacement);
      }
    }

    // Preserve markdown headings, blank lines, and bullet prefixes while softening prose
    if (/^\s*#{1,6}\s/.test(next) || /^\s*$/.test(next)) {
      return next;
    }

    const bulletMatch = next.match(/^(\s*-\s+)(.+)$/);
    const prefix = bulletMatch ? bulletMatch[1] : "";
    let body = bulletMatch ? bulletMatch[2] : next;

    for (const [pattern, replacement] of SIMPLE_CLICHE_MAP) {
      pattern.lastIndex = 0;
      body = body.replace(pattern, replacement);
    }

    body = cleanupConnectorsAndPunctuation(body);
    if (!body) return "";
    // Capitalize start only if it isn't a stashed token or quoted phrase
    if (/^[a-z]/.test(body)) {
      body = body.charAt(0).toUpperCase() + body.slice(1);
    }
    return `${prefix}${body}`;
  });

  working = joinPromptLines(lines);

  // Restore protected code spans verbatim
  working = working.replace(/__PRMPTD_CODE_(\d+)__/g, (_m, idx) => protectedTokens[Number(idx)] ?? "");

  return joinPromptLines(working.split(/\r?\n/));
}

export function isDraftAlreadyClear(draft: string, warningsCount: number): boolean {
  if (warningsCount > 0) return false;
  const trimmed = draft.trim();
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  if (words < 12) return false;
  if (hasHighStakesCramming(trimmed)) return false;
  if (/\b(?:pls|plz|asap|urgently|omg|tmrw)\b/i.test(trimmed)) return false;
  if (detectDurableRuleSentences(trimmed).length > 0) return false;
  const headingCount = (trimmed.match(/^##\s+\S+/gm) ?? []).length;
  return headingCount >= 2;
}

export function runLocalFallback(
  req: RewriteRequest,
  options: LocalFallbackOptions = {}
): RewriteResponse {
  const startedAt = Date.now();
  const ctx = req.context;
  const classification = options.classification ?? classifyIntent(req);
  const resolvedTarget = classification.resolvedTarget;
  const draft = req.draft.trim();
  const warnings = options.warnings ?? detectContradictions(req.draft, req.context?.notes);

  if (!req.force && !req.humanize && isDraftAlreadyClear(draft, warnings.length)) {
    const inputTokens = estimateTokens(draft);
    return {
      rewrittenPrompt: draft,
      clarifyingQuestions: [],
      suggestedEdits: [],
      meta: {
        apiVersion: PRMPTD_API_VERSION,
        requestId: options.requestId ?? crypto.randomUUID(),
        target: resolvedTarget,
        intent: classification.intent,
        framing: classification.framing,
        autoRouted: classification.autoRouted,
        provider: "local",
        model: "prmptd-heuristic-v1",
        latencyMs: options.latencyMs ?? Date.now() - startedAt,
        fallbackUsed: true,
        ...(options.fallbackReason ? { fallbackReason: options.fallbackReason } : {}),
        humanized: false,
        noOp: true,
        cacheHit: false,
        redactionsApplied: options.redactionsApplied ?? 0,
        tokenEstimate: {
          inputTokens,
          outputTokens: inputTokens,
          estimatedCostUsd: 0
        }
      }
    };
  }
  const contextNote = sanitizeContextNote(ctx?.notes);
  const cleanedGoal = cleanDraftGoal(draft);
  const tightenedGoal = composeTightenedGoal(draft, cleanedGoal);
  const combinedText = `${draft} ${ctx?.notes ?? ""}`.trim();
  const interactiveTutor =
    classification.intent === "tutor" || isInteractiveTutorPrompt(combinedText);
  const crammingMode = hasHighStakesCramming(combinedText);
  const durableRules = detectDurableRuleSentences(draft);
  const instructionTarget = instructionFileForTarget(resolvedTarget);
  const verificationCmds = selectVerificationCommands(ctx?.packageScripts);

  const clarifyingQuestions: string[] = [];
  const suggestedEdits: SuggestedEdit[] = [];
  let instructionPatchNote: string | undefined;

  if (durableRules.length > 0) {
    const dest = instructionTarget?.file ?? "AGENTS.md / .github/copilot-instructions.md";
    const ruleSummary = durableRules.join(" ");
    instructionPatchNote = `Detected a durable/recurring rule ("${ruleSummary.slice(0, 140)}${
      ruleSummary.length > 140 ? "..." : ""
    }"). Move permanent rules into ${dest} instead of repeating them in one-off prompts.`;

    if (instructionTarget) {
      suggestedEdits.push({
        target: instructionTarget.editTarget,
        title: `Move durable rule to ${instructionTarget.file}`,
        rationale: "Keeps one-off prompts concise while enforcing the rule across future sessions.",
        after: `- ${ruleSummary}`
      });
    }
  }

  let rewrittenPrompt = "";

  if (
    resolvedTarget === "web" ||
    resolvedTarget === "gemini" ||
    (resolvedTarget === "claude" && classification.framing === "web")
  ) {
    const hasAudience = /\b(audience|reader|beginner|senior|executive|developer|user|team|student)\b/i.test(
      combinedText
    );
    const hasFormat = /\b(bullet|table|markdown|json|checklist|step[- ]by[- ]step|summary|outline)\b/i.test(
      combinedText
    );
    const isStudyPrompt = interactiveTutor || STUDY_CONTEXT_RE.test(combinedText);

    if (isStudyPrompt) {
      if (!COURSE_LEVEL_RE.test(combinedText)) {
        addUniqueQuestion(
          clarifyingQuestions,
          "What is the course level and your current familiarity with the material?"
        );
      }
      if (!QUIZ_FORMAT_RE.test(combinedText)) {
        addUniqueQuestion(
          clarifyingQuestions,
          "What quiz or exam format should practice questions match (e.g., MCQ, short answer, worked problems)?"
        );
      }
      if (!ATTACHMENTS_RE.test(combinedText)) {
        addUniqueQuestion(
          clarifyingQuestions,
          "Are lecture slides, tutorials, or a syllabus attached, or should I cover standard topics?"
        );
      }
    } else if (!hasAudience) {
      addUniqueQuestion(
        clarifyingQuestions,
        "Who is the intended audience and what prior context do they already have?"
      );
    }

    if (!interactiveTutor && !hasFormat) {
      addUniqueQuestion(
        clarifyingQuestions,
        "What output format do you prefer (concise bullets, table, prose, or code)?"
      );
    }
    if (!isStudyPrompt && draft.split(/\s+/).length < 10) {
      addUniqueQuestion(
        clarifyingQuestions,
        "Are there key constraints, examples, or length limits that must be respected?"
      );
    }

    const header =
      resolvedTarget === "gemini"
        ? "## Goal (Gemini)"
        : resolvedTarget === "claude"
          ? "## Goal (Claude)"
          : "## Goal";
    const outputStructureLines = interactiveTutor
      ? [
          "- Cover one topic at a time; do not dump all topics at once.",
          "- After each topic, give a short recap and 1–2 quick check-for-understanding questions.",
          '- Wait for my confirmation (e.g., "next") before moving to the next topic.'
        ]
      : [
          "- Direct answer or primary deliverable first.",
          "- Key reasoning, trade-offs, or caveats as short bullet points.",
          hasFormat
            ? "- Follow the requested format from the goal."
            : "- Ask up to 3 brief clarifying questions if critical details are missing."
        ];

    if (crammingMode) {
      outputStructureLines.push(
        "- Prioritize high-yield concepts, worked examples, and common exam traps."
      );
    }

    rewrittenPrompt = joinPromptLines([
      header,
      tightenedGoal,
      "",
      "## Audience & Assumptions",
      hasAudience
        ? "- Use the audience and level implied in the goal above."
        : "- Adapt explanation depth to the stated audience and level.",
      "- State any assumptions explicitly before proceeding; do not invent unstated requirements.",
      contextNote ? `- Extra context: ${contextNote}` : null,
      "",
      "## Output Structure",
      ...outputStructureLines
    ]);

    if (tightenedGoal !== draft) {
      suggestedEdits.push({
        target: "draft",
        title: "Tighten goal phrasing",
        rationale: "Removes filler urgency and duplicate wording while keeping the core request.",
        before: draft,
        after: tightenedGoal
      });
    } else if (!hasAudience && !isStudyPrompt) {
      suggestedEdits.push({
        target: "draft",
        title: "Specify audience and depth",
        rationale: "Prevents generic responses by anchoring tone and detail level.",
        before: draft,
        after: `Audience: senior TypeScript engineers.\n${draft}`
      });
    }
  } else if (resolvedTarget === "copilot") {
    const scopeItems: string[] = [];
    if (ctx?.activeFile) {
      scopeItems.push(`- Active file: \`${ctx.activeFile}\`${ctx.languageId ? ` (${ctx.languageId})` : ""}`);
    }
    if (ctx?.modifiedFiles?.length) {
      scopeItems.push(`- Related modified files: ${ctx.modifiedFiles.slice(0, 6).map((f) => `\`${f}\``).join(", ")}`);
    }
    if (scopeItems.length === 0) {
      scopeItems.push("- Target file/symbol: [specify exact file and function/class name]");
      addUniqueQuestion(clarifyingQuestions, "Which specific file path and symbol should Copilot stay scoped to?");
    }
    if (!ctx?.selection) {
      addUniqueQuestion(
        clarifyingQuestions,
        "Is there a specific code selection or behavior that must stay unchanged?"
      );
    }

    rewrittenPrompt = joinPromptLines([
      "## Task",
      cleanedGoal,
      "",
      "## Scope (Strict)",
      ...scopeItems,
      "- Modify only the targeted symbol(s) and directly related tests/types.",
      "- Do not refactor unrelated code or rename public APIs unless requested.",
      ctx?.gitBranch ? `- Branch: \`${ctx.gitBranch}\`` : null,
      contextNote ? `- Notes: ${contextNote}` : null,
      "",
      "## Constraints",
      "- Keep the diff minimal and match existing repository patterns.",
      "- Flag any repo-wide rule separately for `.github/copilot-instructions.md`."
    ]);

    if (verificationCmds.length > 0) {
      suggestedEdits.push({
        target: "prompt_section",
        title: "Add quick verification command",
        rationale: "Helps Copilot validate the minimal change against existing project scripts.",
        after: `## Verification\n- Run: ${verificationCmds[0]}`
      });
    }
  } else {
    // codex / antigravity / claude
    const scopeFiles: string[] = [];
    if (ctx?.activeFile) scopeFiles.push(ctx.activeFile);
    if (ctx?.modifiedFiles?.length) {
      for (const file of ctx.modifiedFiles) {
        if (!scopeFiles.includes(file)) scopeFiles.push(file);
      }
    }
    if (ctx?.workspaceFiles?.length) {
      const stopWords = new Set(["the", "and", "for", "with", "that", "this", "from", "fix", "add", "update", "bug", "error", "code", "file"]);
      const keywords = (draft.toLowerCase().match(/[a-z0-9_.-]{3,}/g) ?? []).filter(
        (w) => !stopWords.has(w)
      );
      const ranked = ctx.workspaceFiles
        .map((rel) => {
          const lower = rel.toLowerCase();
          const base = lower.split("/").pop() ?? lower;
          let score = 0;
          for (const kw of keywords) {
            if (base.includes(kw)) score += 3;
            else if (lower.includes(kw)) score += 1;
          }
          return { rel, score };
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
      const topScore = ranked[0]?.score ?? 0;
      const matched = (
        topScore >= 4
          ? ranked.filter((item) => item.score >= topScore)
          : topScore >= 3
            ? ranked.filter((item) => item.score >= 3)
            : ranked
      ).slice(0, 5);
      for (const item of matched) {
        if (!scopeFiles.includes(item.rel)) scopeFiles.push(item.rel);
      }
    }
    if (scopeFiles.length === 0 && ctx?.relevantFiles?.length) {
      for (const rf of ctx.relevantFiles.slice(0, 6)) {
        if (!scopeFiles.includes(rf.path)) scopeFiles.push(rf.path);
      }
    }

    if (scopeFiles.length === 0) {
      addUniqueQuestion(clarifyingQuestions, "Which exact files or directories are in scope for edits?");
    }
    if (verificationCmds.length === 0) {
      addUniqueQuestion(clarifyingQuestions, "What exact build, test, or lint command should verify completion?");
    }
    if (!/\b(non-goal|do not|don't|out of scope|avoid)\b/i.test(draft)) {
      addUniqueQuestion(clarifyingQuestions, "Are there explicit non-goals or files that must not be touched?");
    }

    const label =
      resolvedTarget === "codex"
        ? "Codex"
        : resolvedTarget === "claude"
          ? "Claude"
          : "Antigravity";
    const ruleFile = resolvedTarget === "claude" ? "CLAUDE.md" : "AGENTS.md";
    rewrittenPrompt = joinPromptLines([
      `## Task (${label})`,
      cleanedGoal,
      "",
      "## File Scope",
      ...(scopeFiles.length > 0
        ? scopeFiles.slice(0, 12).map((f) => `- \`${f}\``)
        : []),
      ctx?.gitBranch ? `- Active branch: \`${ctx.gitBranch}\`` : null,
      ...(scopeFiles.length === 0 && !ctx?.gitBranch
        ? ["- Limit edits to the files directly referenced in the task."]
        : []),
      "",
      "## Non-Goals",
      "- Do not edit unrelated files or perform opportunistic refactors.",
      "- Do not invent unrequested dependencies, schemas, or fallback behavior.",
      `- Ask before changing public contracts or adding durable repo rules (put those in \`${ruleFile}\`).`,
      "",
      "## Verification",
      ...(verificationCmds.length > 0
        ? verificationCmds.map((cmd) => `- \`${cmd}\``)
        : ["- Report the exact build/test/typecheck command you run after making changes."]),
      "",
      "## Completion Criteria",
      "- Keep changes strictly within the declared file scope.",
      "- Report the exact verification commands executed and their results.",
      contextNote ? `- Context note: ${contextNote}` : null
    ]);

    if (verificationCmds.length === 0) {
      suggestedEdits.push({
        target: "prompt_section",
        title: "Pin exact verification commands",
        rationale: "Agent runs are safer and easier to review with explicit test/typecheck commands.",
        after: "## Verification\n- `npm run typecheck`\n- `npm test`"
      });
    }
    if (scopeFiles.length === 0) {
      suggestedEdits.push({
        target: "draft",
        title: "Add explicit file scope to draft",
        rationale: "Prevents the agent from wandering across unrelated packages or files.",
        before: draft,
        after: `${draft}\n\nScope: [path/to/file.ts]`
      });
    }
  }

  if (req.humanize) {
    rewrittenPrompt = humanizePromptText(rewrittenPrompt, resolvedTarget);
  }

  // Ensure any locked spans appear verbatim in the final output
  if (req.lockedSpans?.length) {
    const missing = req.lockedSpans.filter((span) => !rewrittenPrompt.includes(span));
    if (missing.length > 0) {
      rewrittenPrompt = joinPromptLines([
        rewrittenPrompt,
        "",
        "## Locked Requirements",
        ...missing.map((span) => `- ${span}`)
      ]);
    }
  }

  const inputTokens = estimateTokens(req.draft);
  const outputTokens = estimateTokens(rewrittenPrompt);

  return {
    rewrittenPrompt,
    clarifyingQuestions: clarifyingQuestions.slice(0, 5),
    ...(instructionPatchNote ? { instructionPatchNote } : {}),
    suggestedEdits: suggestedEdits.slice(0, 5),
    ...(warnings.length > 0 ? { warnings } : {}),
    meta: {
      apiVersion: PRMPTD_API_VERSION,
      requestId: options.requestId ?? crypto.randomUUID(),
      target: resolvedTarget,
      intent: classification.intent,
      framing: classification.framing,
      autoRouted: classification.autoRouted,
      provider: "local",
      model: "prmptd-heuristic-v1",
      latencyMs: options.latencyMs ?? Date.now() - startedAt,
      fallbackUsed: true,
      ...(options.fallbackReason ? { fallbackReason: options.fallbackReason } : {}),
      humanized: Boolean(req.humanize),
      noOp: false,
      cacheHit: false,
      redactionsApplied: options.redactionsApplied ?? 0,
      tokenEstimate: {
        inputTokens,
        outputTokens,
        estimatedCostUsd: 0
      }
    }
  };
}
