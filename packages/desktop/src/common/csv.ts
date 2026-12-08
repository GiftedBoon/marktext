export type CsvDelimiter = ',' | ';' | '\t' | '|'

export const CSV_DELIMITERS: readonly CsvDelimiter[] = Object.freeze([',', ';', '\t', '|'])

export interface CsvSearchOptions {
  isCaseSensitive?: boolean
  isWholeWord?: boolean
  isRegexp?: boolean
}

export interface CsvSearchMatch {
  row: number
  col: number
  start: number
  end: number
}

const NUMERIC_VALUE_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

const stripBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

/**
 * Parses RFC 4180 CSV text into a 2D array of string cells.
 * Tolerates CRLF/LF/CR line endings, embedded quotes/newlines, and unclosed quotes.
 */
export const parseCsv = (rawText: string, delimiter: CsvDelimiter = ','): string[][] => {
  const text = stripBom(rawText)
  if (!text) return []

  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  let i = 0
  const len = text.length

  while (i < len) {
    const ch = text[i] ?? ''

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          cell += '"'
          i += 2
        } else {
          inQuotes = false
          i += 1
        }
      } else if (ch === '\r') {
        cell += '\n'
        i += i + 1 < len && text[i + 1] === '\n' ? 2 : 1
      } else {
        cell += ch
        i += 1
      }
      continue
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true
      i += 1
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
      i += 1
    } else if (ch === '\r' || ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      i += ch === '\r' && i + 1 < len && text[i + 1] === '\n' ? 2 : 1
    } else {
      cell += ch
      i += 1
    }
  }

  // A trailing line break terminates the previous row rather than creating a phantom blank row.
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }

  return rows
}

/**
 * Pads ragged rows so every row shares the widest column count.
 */
export const normalizeCsvRows = (
  rows: readonly (readonly string[])[]
): { rows: string[][]; columnCount: number } => {
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0)
  const normalized = rows.map((row) => {
    if (row.length === columnCount) return [...row]
    const padded = [...row]
    while (padded.length < columnCount) padded.push('')
    return padded
  })
  return { rows: normalized, columnCount }
}

const escapeCsvCell = (value: string, delimiter: CsvDelimiter): string => {
  const needsQuotes =
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  if (!needsQuotes) return value
  return `"${value.replace(/"/g, '""')}"`
}

/**
 * Serializes a 2D array of cells back to RFC 4180 CSV using LF line breaks.
 * File-level CRLF conversion is handled by the main process save pipeline.
 */
export const serializeCsv = (
  rows: readonly (readonly string[])[],
  delimiter: CsvDelimiter = ','
): string => {
  if (rows.length === 0) return ''
  return rows
    .map((row) => {
      // Quote a lone empty cell so an intentional blank row in a 1-column CSV round-trips.
      if (row.length === 1 && row[0] === '') return '""'
      return row.map((cell) => escapeCsvCell(cell, delimiter)).join(delimiter)
    })
    .join('\n')
}

/**
 * Detects the most plausible delimiter by inspecting up to 20 sampled records.
 * Falls back to ',' when counts are tied or there is only one column.
 */
export const detectCsvDelimiter = (rawText: string): CsvDelimiter => {
  const sample = stripBom(rawText).slice(0, 32_768)
  if (!sample) return ','

  let best: CsvDelimiter = ','
  let bestScore = -1

  for (const candidate of CSV_DELIMITERS) {
    const parsed = parseCsv(sample, candidate).slice(0, 20)
    if (parsed.length === 0) continue

    const counts = parsed.map((r) => r.length)
    const maxCols = Math.max(...counts)
    if (maxCols <= 1) continue

    const frequency = new Map<number, number>()
    for (const count of counts) {
      if (count > 1) frequency.set(count, (frequency.get(count) ?? 0) + 1)
    }

    let modeCount = 0
    let modeCols = 1
    for (const [cols, freq] of frequency) {
      if (freq > modeCount || (freq === modeCount && cols > modeCols)) {
        modeCount = freq
        modeCols = cols
      }
    }

    // Prefer consistent multi-column rows; break ties in favor of comma.
    const consistency = modeCount / parsed.length
    const score = consistency * 1000 + Math.min(modeCols, 50) + (candidate === ',' ? 0.5 : 0)
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }

  return best
}

/**
 * Converts a 0-based column index into spreadsheet letters (0 -> A, 25 -> Z, 26 -> AA).
 */
export const toColumnLabel = (index: number): string => {
  let n = index
  let label = ''
  while (n >= 0) {
    label = String.fromCharCode((n % 26) + 65) + label
    n = Math.floor(n / 26) - 1
  }
  return label
}

export const compareCsvCells = (a: string, b: string, collator: Intl.Collator): number => {
  const trimmedA = a.trim()
  const trimmedB = b.trim()

  if (trimmedA === '' && trimmedB === '') return 0
  if (trimmedA === '') return 1
  if (trimmedB === '') return -1

  if (NUMERIC_VALUE_RE.test(trimmedA) && NUMERIC_VALUE_RE.test(trimmedB)) {
    const diff = Number(trimmedA) - Number(trimmedB)
    if (Number.isFinite(diff) && diff !== 0) return diff
  }

  return collator.compare(trimmedA, trimmedB)
}

/**
 * Parses clipboard text into a grid for pasting into selected cells.
 * Tab-separated text (Excel / Google Sheets) splits into columns and rows;
 * plain multi-line text fills vertically without splitting commas inside values.
 */
export const parseTabularClipboard = (text: string): string[][] => {
  if (!text) return [['']]
  if (text.includes('\t')) {
    return parseCsv(text, '\t')
  }
  if (text.includes('\n') || text.includes('\r')) {
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const lines = normalized.endsWith('\n') ? normalized.slice(0, -1).split('\n') : normalized.split('\n')
    return lines.map((line) => [line])
  }
  return [[text]]
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const buildCsvSearchRegex = (
  query: string,
  options: CsvSearchOptions = {}
): RegExp | null => {
  if (!query) return null
  const { isCaseSensitive = false, isWholeWord = false, isRegexp = false } = options
  let source = isRegexp ? query : escapeRegExp(query)
  if (isWholeWord) {
    source = `\\b(?:${source})\\b`
  }
  try {
    const regex = new RegExp(source, isCaseSensitive ? 'g' : 'gi')
    if (regex.test('')) return null
    regex.lastIndex = 0
    return regex
  } catch {
    return null
  }
}

export const findCsvMatches = (
  rows: readonly (readonly string[])[],
  query: string,
  options: CsvSearchOptions = {}
): CsvSearchMatch[] => {
  const regex = buildCsvSearchRegex(query, options)
  if (!regex) return []

  const matches: CsvSearchMatch[] = []
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]
    if (!row) continue
    for (let colIndex = 0; colIndex < row.length; colIndex++) {
      const value = row[colIndex] ?? ''
      if (!value) continue
      regex.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = regex.exec(value)) !== null) {
        if (match[0].length === 0) break
        matches.push({
          row: rowIndex,
          col: colIndex,
          start: match.index,
          end: match.index + match[0].length
        })
      }
    }
  }
  return matches
}

export const replaceCsvMatchInCell = (
  cellValue: string,
  match: CsvSearchMatch,
  replacement: string,
  query: string,
  options: CsvSearchOptions = {}
): string => {
  if (options.isRegexp) {
    const regex = buildCsvSearchRegex(query, options)
    if (!regex) return cellValue
    const slice = cellValue.slice(match.start, match.end)
    const replaced = slice.replace(new RegExp(regex.source, options.isCaseSensitive ? '' : 'i'), replacement)
    return cellValue.slice(0, match.start) + replaced + cellValue.slice(match.end)
  }
  return cellValue.slice(0, match.start) + replacement + cellValue.slice(match.end)
}

export const replaceAllCsvMatches = (
  rows: readonly (readonly string[])[],
  query: string,
  replacement: string,
  options: CsvSearchOptions = {}
): { rows: string[][]; replacedCount: number } => {
  const regex = buildCsvSearchRegex(query, options)
  if (!regex) return { rows: rows.map((row) => [...row]), replacedCount: 0 }

  let replacedCount = 0
  const nextRows = rows.map((row) =>
    row.map((cell) => {
      if (!cell) return cell
      regex.lastIndex = 0
      let countInCell = 0
      const updated = cell.replace(regex, (...args) => {
        countInCell++
        if (options.isRegexp) {
          const full = args[0] as string
          return full.replace(new RegExp(regex.source, options.isCaseSensitive ? '' : 'i'), replacement)
        }
        return replacement
      })
      replacedCount += countInCell
      return updated
    })
  )
  return { rows: nextRows, replacedCount }
}
