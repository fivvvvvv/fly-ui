/**
 * Zero-dependency isomorphic TypeScript BM25 search engine for Design Skill CSV knowledge bases.
 * Supports both English word tokenization and CJK unigram + bigram tokenization.
 */

export type CsvRecord = Record<string, string>

export interface Bm25SearchHit {
  id: string
  category: string
  score: number
  record: CsvRecord
  matchedTerms: string[]
}

interface IndexedDocument {
  id: string
  category: string
  record: CsvRecord
  termFreq: Map<string, number>
  length: number
}

/**
 * Parse RFC-4180 CSV text into an array of header-keyed string records.
 */
export function parseCsvRecords(csvText: string): CsvRecord[] {
  const normalized = csvText.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          currentField += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        currentField += ch
      }
      continue
    }

    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      currentRow.push(currentField.trim())
      currentField = ''
    } else if (ch === '\r') {
      if (normalized[i + 1] === '\n') i += 1
      currentRow.push(currentField.trim())
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow)
      }
      currentRow = []
      currentField = ''
    } else if (ch === '\n') {
      currentRow.push(currentField.trim())
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow)
      }
      currentRow = []
      currentField = ''
    } else {
      currentField += ch
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim())
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow)
    }
  }

  if (rows.length < 2) return []
  const headers = rows[0].map((h) => h.trim())
  const records: CsvRecord[] = []

  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r]
    const rec: CsvRecord = {}
    for (let c = 0; c < headers.length; c += 1) {
      const header = headers[c]
      if (!header) continue
      rec[header] = row[c] ?? ''
    }
    records.push(rec)
  }

  return records
}

/**
 * Tokenize English/ASCII alphanumeric terms and CJK character unigrams + bigrams.
 */
export function tokenizeBilingual(text: string): string[] {
  const lower = text.toLowerCase()
  const tokens: string[] = []

  const asciiMatches = lower.match(/[a-z0-9][a-z0-9._-]*/g)
  if (asciiMatches) {
    for (const word of asciiMatches) {
      tokens.push(word)
      if (word.includes('-') || word.includes('_')) {
        for (const part of word.split(/[-_.]+/)) {
          if (part.length > 1) tokens.push(part)
        }
      }
    }
  }

  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g)
  if (cjkRuns) {
    for (const run of cjkRuns) {
      for (let i = 0; i < run.length; i += 1) {
        tokens.push(run[i])
        if (i + 1 < run.length) {
          tokens.push(run.slice(i, i + 2))
        }
      }
    }
  }

  return tokens
}

export class Bm25Index {
  private readonly k1: number
  private readonly b: number
  private readonly docs: IndexedDocument[] = []
  private readonly docFreq = new Map<string, number>()
  private totalLength = 0

  constructor(options?: { k1?: number; b?: number }) {
    this.k1 = options?.k1 ?? 1.5
    this.b = options?.b ?? 0.75
  }

  get size(): number {
    return this.docs.length
  }

  addRecords(category: string, records: CsvRecord[]): void {
    for (let idx = 0; idx < records.length; idx += 1) {
      const record = records[idx]
      const id = record.id || `${category}-${idx + 1}`
      const combined = Object.values(record).join(' ')
      const tokens = tokenizeBilingual(combined)
      if (tokens.length === 0) continue

      const termFreq = new Map<string, number>()
      const seenInDoc = new Set<string>()
      for (const tok of tokens) {
        termFreq.set(tok, (termFreq.get(tok) ?? 0) + 1)
        if (!seenInDoc.has(tok)) {
          seenInDoc.add(tok)
          this.docFreq.set(tok, (this.docFreq.get(tok) ?? 0) + 1)
        }
      }

      this.docs.push({
        id,
        category,
        record,
        termFreq,
        length: tokens.length,
      })
      this.totalLength += tokens.length
    }
  }

  search(query: string, limit = 5, categoryFilter?: string): Bm25SearchHit[] {
    const queryTokens = Array.from(new Set(tokenizeBilingual(query)))
    if (queryTokens.length === 0 || this.docs.length === 0) return []

    const n = this.docs.length
    const avgDl = this.totalLength / n || 1
    const hits: Bm25SearchHit[] = []

    for (const doc of this.docs) {
      if (categoryFilter && doc.category !== categoryFilter) continue

      let score = 0
      const matchedTerms: string[] = []

      for (const term of queryTokens) {
        const tf = doc.termFreq.get(term) ?? 0
        if (tf === 0) continue
        matchedTerms.push(term)

        const df = this.docFreq.get(term) ?? 0
        const idf = Math.log((n - df + 0.5) / (df + 0.5) + 1)
        const tfNorm =
          (tf * (this.k1 + 1)) / (tf + this.k1 * (1 - this.b + (this.b * doc.length) / avgDl))
        // Boost multi-character tokens slightly over single CJK unigrams for sharper precision
        const weight = term.length >= 2 ? 1.25 : 0.75
        score += idf * tfNorm * weight
      }

      if (score > 0) {
        hits.push({
          id: doc.id,
          category: doc.category,
          score,
          record: doc.record,
          matchedTerms,
        })
      }
    }

    hits.sort((a, b) => b.score - a.score)
    return hits.slice(0, Math.max(1, limit))
  }
}
