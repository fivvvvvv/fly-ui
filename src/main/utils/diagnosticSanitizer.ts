const SECRET_REGEX_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, replacement: '[REDACTED]' },
  { pattern: /\bsk-[A-Za-z0-9_-]{10,}\b/g, replacement: '[REDACTED]' },
  { pattern: /\bAIza[0-9A-Za-z_-]{12,}\b/g, replacement: '[REDACTED]' },
  { pattern: /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: '$1 [REDACTED]' },
  {
    pattern:
      /((?:x-api-key|x-goog-api-key|api[_-]?key|authorization|access[_-]?token|secret)\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{6,}/gi,
    replacement: '$1[REDACTED]',
  },
  {
    pattern: /([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"'<>]+/gi,
    replacement: '$1[REDACTED]',
  },
]

export function sanitizeDiagnosticText(
  raw: string | undefined | null,
  secrets?: Array<string | null | undefined>,
  maxLen = 600,
): string {
  if (!raw) return ''
  let out = String(raw)
  if (secrets) {
    for (const secret of secrets) {
      if (typeof secret === 'string' && secret.trim().length >= 4) {
        out = out.split(secret).join('[REDACTED]')
      }
    }
  }
  for (const { pattern, replacement } of SECRET_REGEX_PATTERNS) {
    out = out.replace(pattern, replacement)
  }
  const trimmed = out.trim()
  if (maxLen > 0 && trimmed.length > maxLen) {
    return `${trimmed.slice(0, maxLen)}…`
  }
  return trimmed
}
