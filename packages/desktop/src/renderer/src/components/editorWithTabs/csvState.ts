import { detectCsvDelimiter, type CsvDelimiter } from 'common/csv'

export interface CsvSortState {
  col: number
  direction: 'asc' | 'desc'
}

export interface CsvCellCoord {
  row: number
  col: number
}

export interface CsvTabState {
  delimiter: CsvDelimiter
  delimiterUserSelected: boolean
  hasHeader: boolean
  filterQuery: string
  sort: CsvSortState | null
  columnWidths: Record<number, number>
  selectedCell: CsvCellCoord | null
  scrollTop: number
  scrollLeft: number
  undoStack: string[]
  redoStack: string[]
  lastEmittedText: string | null
}

const MAX_UNDO_HISTORY = 100
const tabStates = new Map<string, CsvTabState>()

export const getOrCreateCsvTabState = (tabId: string, rawText: string): CsvTabState => {
  const existing = tabStates.get(tabId)
  if (existing) return existing

  const state: CsvTabState = {
    delimiter: detectCsvDelimiter(rawText),
    delimiterUserSelected: false,
    hasHeader: true,
    filterQuery: '',
    sort: null,
    columnWidths: {},
    selectedCell: null,
    scrollTop: 0,
    scrollLeft: 0,
    undoStack: [],
    redoStack: [],
    lastEmittedText: null
  }
  tabStates.set(tabId, state)
  return state
}

export const pushCsvUndoSnapshot = (state: CsvTabState, previousText: string): void => {
  if (state.undoStack[state.undoStack.length - 1] === previousText) return
  state.undoStack.push(previousText)
  if (state.undoStack.length > MAX_UNDO_HISTORY) {
    state.undoStack.shift()
  }
  state.redoStack = []
}

export const pruneCsvTabStates = (activeTabIds: ReadonlySet<string>): void => {
  for (const id of tabStates.keys()) {
    if (!activeTabIds.has(id)) {
      tabStates.delete(id)
    }
  }
}

export const clearCsvTabStates = (): void => {
  tabStates.clear()
}
