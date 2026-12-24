import type { ContradictionWarning, ProviderName } from "./types.js";

const KEYBOARD_MASH_SUBSTRING_RE =
  /(?:asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|wert|erty|rtyu|tyui|yuio|uiop|zxcv|xcvb|cvbn|vbnm)/i;

function isGibberishToken(token: string): boolean {
  const letters = token.replace(/[^a-z]/gi, "");
  if (letters.length < 4) return false;
  if (/[bcdfghjklmnpqrstvwxz]{5,}/i.test(letters)) return true;
  if (letters.length >= 8 && !/[aeiouy]/i.test(letters)) return true;
  if (letters.length >= 10) {
    const vowels = (letters.match(/[aeiouy]/gi) ?? []).length;
    if (vowels / letters.length < 0.22) return true;
  }
  if (KEYBOARD_MASH_SUBSTRING_RE.test(letters)) return true;
  return false;
}

const COMMON_VOWELLESS_ACRONYMS = new Set([
  "sql", "css", "cli", "mcp", "npm", "sdk", "jwt", "xml", "yml", "pdf",
  "svg", "png", "jpg", "dom", "ssh", "tls", "ssl", "dns", "tcp", "udp",
  "cpu", "gpu", "llm", "mvc", "tdd", "bdd"
]);

export function detectInputQuality(draft: string): ContradictionWarning[] {
  const trimmed = draft.trim();
  if (!trimmed) return [];

  // Skip gibberish checks for URLs, file paths, or code snippets.
  if (/https?:\/\//i.test(trimmed) || /[/\\]/.test(trimmed) || /[{}();=]/.test(trimmed)) {
    return [];
  }

  const warning: ContradictionWarning = {
    code: "UNCLEAR_INPUT",
    message: "Input looks garbled or unclear — rephrase your prompt before improving.",
    spans: [trimmed.slice(0, 40)]
  };

  const lettersOnly = trimmed.replace(/[^a-z]/gi, "");
  if (lettersOnly.length < 3) {
    return [warning];
  }

  if (new Set(lettersOnly.toLowerCase()).size < 2) {
    return [warning];
  }

  if (/(.)\1{4,}/.test(trimmed)) {
    return [warning];
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (
    tokens.length === 1 &&
    lettersOnly.length === 3 &&
    !/[aeiouy]/i.test(lettersOnly) &&
    !COMMON_VOWELLESS_ACRONYMS.has(lettersOnly.toLowerCase())
  ) {
    return [warning];
  }

  if (tokens.length <= 6) {
    const candidateTokens = tokens.filter((t) => t.replace(/[^a-z]/gi, "").length >= 4);
    if (candidateTokens.length > 0) {
      const mashCount = candidateTokens.filter(isGibberishToken).length;
      if (mashCount >= 1 && mashCount / candidateTokens.length >= 0.5) {
        return [warning];
      }
    }
  }

  return [];
}

export function detectContradictions(draft: string, notes?: string): ContradictionWarning[] {
  const combined = `${draft}\n${notes ?? ""}`;
  const warnings: ContradictionWarning[] = [...detectInputQuality(draft)];

  const usesSlides = /\b(?:from|using|based on)\s+(?:my|the|these|attached)\s+slides?\b|\battached\s+slides?\b/i.test(
    combined
  );
  const noSlides = /\b(?:no|without|don'?t have|do not have|missing)\s+(?:any\s+)?slides?\b/i.test(combined);
  if (usesSlides && noSlides) {
    warnings.push({
      code: "SLIDES_CONFLICT",
      message: "Prompt references slides to use, but also states no slides are attached.",
      spans: ["using slides", "no slides"]
    });
  }

  const paced = /\b(?:topic by topic|one topic at a time|step by step|wait for (?:me|my|next))\b/i.test(combined);
  const allAtOnce = /\b(?:all at once|everything in one (?:reply|message|go)|dump everything|single summary of all)\b/i.test(
    combined
  );
  if (paced && allAtOnce) {
    warnings.push({
      code: "PACING_CONFLICT",
      message: "Prompt asks for topic-by-topic pacing and everything all at once.",
      spans: ["topic by topic", "all at once"]
    });
  }

  const minimalDiff = /\b(?:minimal diff|small change|do not refactor|don'?t refactor|leave unrelated)\b/i.test(
    combined
  );
  const fullRewrite = /\b(?:rewrite (?:everything|the whole|all files)|full rewrite|refactor the entire)\b/i.test(
    combined
  );
  if (minimalDiff && fullRewrite) {
    warnings.push({
      code: "SCOPE_CONFLICT",
      message: "Prompt asks for both a minimal/non-refactoring change and a full rewrite.",
      spans: ["minimal diff", "rewrite everything"]
    });
  }

  const noDeps = /\b(?:no (?:new )?dependencies|zero dependencies|don'?t install|do not install)\b/i.test(combined);
  const installDeps = /\b(?:install\s+(?:a\s+)?(?:package|library|dependency|npm\s+install|pip\s+install)|add\s+\w+\s+dependency)\b/i.test(
    combined
  );
  if (noDeps && installDeps) {
    warnings.push({
      code: "DEPENDENCY_CONFLICT",
      message: "Prompt forbids new dependencies while also asking to install a package.",
      spans: ["no dependencies", "install package"]
    });
  }

  const brief = /\b(?:keep it brief|short answer|briefly|concise|1-2 sentences|tl;?dr|one-liner)\b/i.test(
    combined
  );
  const exhaustive =
    /\b(?:comprehensive|exhaustive|in full detail|cover everything in depth|as detailed as possible|long detailed)\b/i.test(
      combined
    );
  if (brief && exhaustive) {
    warnings.push({
      code: "LENGTH_CONFLICT",
      message: "Prompt asks to keep it brief/concise and also exhaustive/in full detail.",
      spans: ["brief", "in full detail"]
    });
  }

  const codeOnly = /\b(?:code only|only code|no explanations?|without explanations?)\b/i.test(combined);
  const explain = /\b(?:explain step by step|explain in detail|walk me through|detailed explanation)\b/i.test(
    combined
  );
  if (codeOnly && explain) {
    warnings.push({
      code: "FORMAT_CONFLICT",
      message: "Prompt asks for code only/no explanation and also a detailed explanation.",
      spans: ["code only", "explain in detail"]
    });
  }

  const beginnerLevel =
    /\b(?:like i'?m (?:5|five|dumb|stupid|slow|a (?:kid|child|beginner|newbie|idiot|toddler))|eli5|for (?:beginners|dummies|kids|a child)|beginner[- ]friendly|dumb it down|very simple terms|simple terms)\b/i.test(
      combined
    );
  const expertLevel =
    /\b(?:like i'?m (?:smart|intelligent|a genius|an? expert|a (?:phd|senior|professor))|expert[- ]level|advanced[- ]level|for (?:experts|seniors|phds|advanced users)|graduate[- ]level|deep(?:ly)? (?:technical|detailed)|extreme details?|in (?:extreme|full|exhaustive|granular) detail|low[- ]level (?:internals|details)|runtime (?:internals|maths?)|math(?:s|ematical)? (?:proofs?|details?|formalism|internals))\b/i.test(
      combined
    );
  if (beginnerLevel && expertLevel) {
    warnings.push({
      code: "AUDIENCE_CONFLICT",
      message: "Prompt asks for both beginner/simple and expert/advanced level explanations.",
      spans: ["beginner/simple", "expert/advanced"]
    });
  }

  return warnings;
}

export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

// Rough per-1M token list-price estimates (USD) for observability only
const PRICING_PER_MILLION: Record<ProviderName, { input: number; output: number } | null> = {
  openai: { input: 0.4, output: 1.6 },
  gemini: { input: 0.15, output: 0.6 },
  anthropic: { input: 0.8, output: 4.0 },
  local: null
};

export function estimateCostUsd(
  provider: ProviderName,
  inputTokens: number,
  outputTokens: number
): number | undefined {
  const rates = PRICING_PER_MILLION[provider];
  if (!rates) return 0;
  const cost = (inputTokens * rates.input + outputTokens * rates.output) / 1_000_000;
  return Number(cost.toFixed(6));
}

export interface DiffLine {
  type: "same" | "add" | "remove";
  line: string;
}

export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");

  const m = a.length;
  const n = b.length;
  // Cap DP table size to stay fast on very large prompts
  if (m * n > 20000) {
    return [
      ...a.map((line) => ({ type: "remove" as const, line })),
      ...b.map((line) => ({ type: "add" as const, line }))
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const diff: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      diff.push({ type: "same", line: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diff.push({ type: "remove", line: a[i] });
      i += 1;
    } else {
      diff.push({ type: "add", line: b[j] });
      j += 1;
    }
  }
  while (i < m) {
    diff.push({ type: "remove", line: a[i] });
    i += 1;
  }
  while (j < n) {
    diff.push({ type: "add", line: b[j] });
    j += 1;
  }
  return diff;
}
