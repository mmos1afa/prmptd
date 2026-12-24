export interface RedactionResult {
  text: string;
  count: number;
  categories: string[];
}

interface RedactionRule {
  category: string;
  pattern: RegExp;
  replace: string | ((match: string, ...args: string[]) => string);
}

const REDACTION_RULES: readonly RedactionRule[] = [
  {
    category: "private_key",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: "[REDACTED_PRIVATE_KEY]"
  },
  {
    category: "openai_key",
    pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g,
    replace: "[REDACTED_API_KEY]"
  },
  {
    category: "google_key",
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replace: "[REDACTED_GOOGLE_KEY]"
  },
  {
    category: "github_token",
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    replace: "[REDACTED_GITHUB_TOKEN]"
  },
  {
    category: "aws_access_key",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: "[REDACTED_AWS_KEY]"
  },
  {
    category: "slack_token",
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{12,}\b/g,
    replace: "[REDACTED_SLACK_TOKEN]"
  },
  {
    category: "bearer_token",
    pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi,
    replace: "$1[REDACTED_TOKEN]"
  },
  {
    category: "basic_auth",
    pattern: /\b(Basic\s+)[A-Za-z0-9+/]{12,}={0,2}/gi,
    replace: "$1[REDACTED_BASIC_AUTH]"
  },
  {
    category: "credentialed_url",
    pattern: /(https?:\/\/)[^:\s/@]+:[^@\s/]+@/gi,
    replace: "$1[REDACTED_CREDENTIALS]@"
  },
  {
    category: "internal_url",
    pattern:
      /https?:\/\/(?:[a-z0-9-]+\.)*(?:internal|corp|local|intranet|lan)(?::\d+)?(?:\/[^\s"'<>)]*)?/gi,
    replace: "[REDACTED_INTERNAL_URL]"
  },
  {
    category: "private_ip_url",
    pattern:
      /https?:\/\/(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?(?:\/[^\s"'<>)]*)?/gi,
    replace: "[REDACTED_INTERNAL_URL]"
  },
  {
    category: "inline_secret",
    pattern: /\b(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*["']?([^\s"',;}]{6,})["']?/gi,
    replace: (_m, key: string) => `${key}=[REDACTED]`
  },
  {
    category: "email",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replace: "[REDACTED_EMAIL]"
  },
  {
    category: "ssn",
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
    replace: "[REDACTED_SSN]"
  }
];

export function redactSecrets(input: string): RedactionResult {
  if (!input) {
    return { text: input, count: 0, categories: [] };
  }

  let text = input;
  let count = 0;
  const categories = new Set<string>();

  for (const rule of REDACTION_RULES) {
    rule.pattern.lastIndex = 0;
    const updated = text.replace(rule.pattern, (...args: unknown[]) => {
      count += 1;
      categories.add(rule.category);
      if (typeof rule.replace === "function") {
        return rule.replace(String(args[0]), ...args.slice(1).map(String));
      }
      return rule.replace
        .replace("$1", typeof args[1] === "string" ? args[1] : "");
    });
    text = updated;
  }

  return {
    text,
    count,
    categories: Array.from(categories)
  };
}

export function redactObject<T>(value: T): { value: T; count: number; categories: string[] } {
  let count = 0;
  const categories = new Set<string>();
  const seen = new WeakSet<object>();

  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      const res = redactSecrets(node);
      count += res.count;
      for (const cat of res.categories) categories.add(cat);
      return res.text;
    }
    if (!node || typeof node !== "object") {
      return node;
    }
    if (seen.has(node)) {
      return "[CIRCULAR]";
    }
    seen.add(node);

    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (/^(?:api[_-]?key|auth[_-]?token|authorization|x-prmptd-api-key|x-prmptd-token|password|secret)$/i.test(k) && typeof v === "string" && v.trim()) {
        count += 1;
        categories.add("sensitive_header_or_key");
        out[k] = "[REDACTED]";
      } else {
        out[k] = walk(v);
      }
    }
    return out;
  };

  return {
    value: walk(value) as T,
    count,
    categories: Array.from(categories)
  };
}
