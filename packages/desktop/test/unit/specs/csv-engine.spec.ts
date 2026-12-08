import { describe, expect, it } from 'vitest'
import {
  compareCsvCells,
  detectCsvDelimiter,
  findCsvMatches,
  normalizeCsvRows,
  parseCsv,
  parseTabularClipboard,
  replaceAllCsvMatches,
  replaceCsvMatchInCell,
  serializeCsv,
  toColumnLabel
} from 'common/csv'

describe('RFC 4180 CSV parser & serializer', () => {
  it('parses standard comma-separated rows and strips trailing newline', () => {
    const csv = 'name,age,city\nAlice,30,Beijing\nBob,25,Shanghai\n'
    expect(parseCsv(csv)).toEqual([
      ['name', 'age', 'city'],
      ['Alice', '30', 'Beijing'],
      ['Bob', '25', 'Shanghai']
    ])
  })

  it('handles quoted commas, escaped quotes, embedded newlines, CRLF, and UTF-8 BOM', () => {
    const csv = '\uFEFF"Name","Bio"\r\n"Doe, ""Jane""","Line 1\r\nLine 2"\r\n'
    expect(parseCsv(csv)).toEqual([
      ['Name', 'Bio'],
      ['Doe, "Jane"', 'Line 1\nLine 2']
    ])
  })

  it('returns an empty array for empty text and tolerates unclosed quotes', () => {
    expect(parseCsv('')).toEqual([])
    expect(parseCsv('a,"unterminated')).toEqual([['a', 'unterminated']])
  })

  it('normalizes ragged rows to the maximum column count', () => {
    const { rows, columnCount } = normalizeCsvRows([['a', 'b'], ['1'], ['x', 'y', 'z']])
    expect(columnCount).toBe(3)
    expect(rows).toEqual([
      ['a', 'b', ''],
      ['1', '', ''],
      ['x', 'y', 'z']
    ])
  })

  it('serializes cells losslessly including quotes, delimiters, newlines, and 1-col empty rows', () => {
    const grid = [
      ['Header,1', 'Quote"Here', 'Multi\nLine'],
      ['plain', 'a;b', '']
    ]
    const serialized = serializeCsv(grid, ',')
    expect(serialized).toBe('"Header,1","Quote""Here","Multi\nLine"\nplain,a;b,')
    expect(parseCsv(serialized, ',')).toEqual(grid)

    const singleCol = [['only'], [''], ['tail']]
    const serializedSingle = serializeCsv(singleCol, ',')
    expect(parseCsv(serializedSingle, ',')).toEqual(singleCol)
  })

  it('auto-detects comma, semicolon, tab, and pipe delimiters', () => {
    expect(detectCsvDelimiter('a,b,c\n1,2,3\n4,5,6')).toBe(',')
    expect(detectCsvDelimiter('a;b;c\n1;2;3\n4;5;6')).toBe(';')
    expect(detectCsvDelimiter('a\tb\tc\n1\t2\t3\n4\t5\t6')).toBe('\t')
    expect(detectCsvDelimiter('a|b|c\n1|2|3\n4|5|6')).toBe('|')
    expect(detectCsvDelimiter('singleColumn\nvalue1\nvalue2')).toBe(',')
  })

  it('converts 0-based indices to spreadsheet column letters', () => {
    expect(toColumnLabel(0)).toBe('A')
    expect(toColumnLabel(25)).toBe('Z')
    expect(toColumnLabel(26)).toBe('AA')
    expect(toColumnLabel(51)).toBe('AZ')
    expect(toColumnLabel(52)).toBe('BA')
  })

  it('compares numeric cells numerically and places empty cells last', () => {
    const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
    expect(compareCsvCells('2', '10', collator)).toBeLessThan(0)
    expect(compareCsvCells('-5.5', '1.2', collator)).toBeLessThan(0)
    expect(compareCsvCells('', 'apple', collator)).toBeGreaterThan(0)
    expect(compareCsvCells('apple', '', collator)).toBeLessThan(0)
    expect(compareCsvCells('alpha', 'Beta', collator)).toBeLessThan(0)
  })

  it('parses tabular clipboard payloads from spreadsheets and plain text', () => {
    expect(parseTabularClipboard('a\tb\n1\t2\n')).toEqual([
      ['a', 'b'],
      ['1', '2']
    ])
    expect(parseTabularClipboard('hello, world')).toEqual([['hello, world']])
    expect(parseTabularClipboard('line1\nline2\n')).toEqual([['line1'], ['line2']])
  })

  it('finds and replaces matches across cells with options', () => {
    const grid = [
      ['Name', 'Note'],
      ['Alice', 'alice likes tea'],
      ['Bob', 'malice']
    ]
    const ci = findCsvMatches(grid, 'alice')
    expect(ci).toHaveLength(3)

    const csWhole = findCsvMatches(grid, 'alice', { isCaseSensitive: true, isWholeWord: true })
    expect(csWhole).toEqual([{ row: 1, col: 1, start: 0, end: 5 }])

    const firstMatch = csWhole[0]
    const cellText = grid[1]?.[1]
    if (!firstMatch || !cellText) throw new Error('Expected search match')
    const replacedCell = replaceCsvMatchInCell(
      cellText,
      firstMatch,
      'Carol',
      'alice',
      { isCaseSensitive: true, isWholeWord: true }
    )
    expect(replacedCell).toBe('Carol likes tea')

    const { rows: updated, replacedCount } = replaceAllCsvMatches(grid, 'alice', 'X', {
      isWholeWord: true
    })
    expect(replacedCount).toBe(2)
    expect(updated[1]).toEqual(['X', 'X likes tea'])
    expect(updated[2]).toEqual(['Bob', 'malice'])
  })
})
