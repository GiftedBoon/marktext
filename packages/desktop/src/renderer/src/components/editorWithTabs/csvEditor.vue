<template>
  <div
    ref="rootRef"
    class="csv-editor"
    :class="{ 'is-read-only': readOnly }"
    :dir="textDirection"
    @click="closeContextMenu"
  >
    <div
      class="csv-toolbar"
      role="toolbar"
      :aria-label="t('csvEditor.tableCaption', { name: filename || 'CSV' })"
    >
      <div class="csv-toolbar-group">
        <label class="csv-field-label">
          <span>{{ t('csvEditor.delimiter') }}</span>
          <select
            :value="delimiter"
            class="csv-select"
            :aria-label="t('csvEditor.delimiter')"
            @change="handleDelimiterChange"
          >
            <option value=",">{{ t('csvEditor.delimiters.comma') }}</option>
            <option value=";">{{ t('csvEditor.delimiters.semicolon') }}</option>
            <option value="&#9;">{{ t('csvEditor.delimiters.tab') }}</option>
            <option value="|">{{ t('csvEditor.delimiters.pipe') }}</option>
          </select>
        </label>

        <label class="csv-checkbox-label">
          <input
            v-model="hasHeader"
            type="checkbox"
            @change="handleHeaderToggle"
          >
          <span>{{ t('csvEditor.firstRowHeader') }}</span>
        </label>

        <div class="csv-filter-box">
          <input
            v-model="filterQuery"
            type="search"
            class="csv-filter-input"
            :placeholder="t('csvEditor.filterPlaceholder')"
            :aria-label="t('csvEditor.filterPlaceholder')"
            @input="handleFilterInput"
          >
        </div>
      </div>

      <div class="csv-toolbar-group csv-toolbar-actions">
        <template v-if="!readOnly">
          <button
            type="button"
            class="csv-btn"
            @click="appendRow"
          >
            + {{ t('csvEditor.addRow') }}
          </button>
          <button
            type="button"
            class="csv-btn"
            @click="appendColumn"
          >
            + {{ t('csvEditor.addColumn') }}
          </button>
          <button
            v-if="sortState"
            type="button"
            class="csv-btn csv-btn-accent"
            @click="applySortToDocument"
          >
            {{ t('csvEditor.applySort') }}
          </button>
          <button
            type="button"
            class="csv-btn"
            :disabled="!canUndo"
            :title="t('csvEditor.undo')"
            :aria-label="t('csvEditor.undo')"
            @click="handleUndo"
          >
            {{ t('csvEditor.undo') }}
          </button>
          <button
            type="button"
            class="csv-btn"
            :disabled="!canRedo"
            :title="t('csvEditor.redo')"
            :aria-label="t('csvEditor.redo')"
            @click="handleRedo"
          >
            {{ t('csvEditor.redo') }}
          </button>
        </template>
        <button
          v-if="sortState"
          type="button"
          class="csv-btn"
          @click="clearSort"
        >
          {{ t('csvEditor.clearSort') }}
        </button>
        <span
          v-if="readOnly"
          class="csv-readonly-badge"
        >
          {{ t('csvEditor.readOnlyBadge') }}
        </span>
        <span class="csv-stats">
          <template v-if="filterQuery.trim()">
            {{ t('csvEditor.filteredRows', { visible: displayRows.length, total: bodyRowCount }) }}
          </template>
          <template v-else>
            {{ t('csvEditor.rowsAndCols', { rows: bodyRowCount, cols: columnCount }) }}
          </template>
        </span>
      </div>
    </div>

    <div
      v-if="columnCount > 0"
      class="csv-formula-bar"
    >
      <span class="csv-cell-ref">{{ activeCellLabel }}</span>
      <textarea
        ref="formulaInputRef"
        :value="activeCellValue"
        class="csv-formula-input"
        rows="1"
        :readonly="readOnly || !selectedCell"
        :placeholder="t('csvEditor.formulaPlaceholder')"
        :aria-label="activeCellLabel"
        @focus="handleFormulaFocus"
        @input="handleFormulaInput"
        @blur="handleFormulaBlur"
        @keydown="handleFormulaKeydown"
      />
    </div>

    <div
      v-if="columnCount === 0"
      class="csv-empty-state"
    >
      <p class="csv-empty-text">
        {{ readOnly ? t('csvEditor.emptyReadOnly') : t('csvEditor.emptyTitle') }}
      </p>
      <button
        v-if="!readOnly"
        type="button"
        class="csv-btn csv-btn-accent"
        @click="createInitialTable"
      >
        {{ t('csvEditor.createTable') }}
      </button>
    </div>

    <div
      v-else
      ref="scrollerRef"
      class="csv-table-wrapper"
      role="region"
      tabindex="0"
      :aria-labelledby="captionId"
      @scroll.passive="handleScroll"
      @keydown="handleGridKeydown"
      @copy="handleGridCopy"
      @paste="handleGridPaste"
    >
      <table class="csv-table">
        <caption
          :id="captionId"
          class="sr-only"
        >
          {{ t('csvEditor.tableCaption', { name: filename || 'CSV' }) }}
        </caption>
        <colgroup>
          <col class="csv-gutter-col">
          <col
            v-for="colIndex in columnCount"
            :key="colIndex - 1"
            :style="{ width: `${getColumnWidth(colIndex - 1)}px` }"
          >
        </colgroup>
        <thead>
          <tr>
            <th
              scope="col"
              class="csv-corner-cell"
              aria-label="#"
            >
              #
            </th>
            <th
              v-for="(headerText, colIndex) in headerLabels"
              :key="colIndex"
              scope="col"
              class="csv-header-cell"
              :class="{
                'is-selected-col': selectedCell?.col === colIndex,
                'is-selected': hasHeader && selectedCell?.row === 0 && selectedCell?.col === colIndex,
                'is-match': hasHeader && isCellMatched(0, colIndex),
                'is-active-match': hasHeader && isActiveMatchCell(0, colIndex)
              }"
              :aria-sort="getAriaSort(colIndex)"
              @contextmenu.prevent.stop="openHeaderContextMenu($event, colIndex)"
            >
              <div class="csv-header-inner">
                <input
                  v-if="editingCell && hasHeader && editingCell.row === 0 && editingCell.col === colIndex"
                  ref="inlineEditorRef"
                  v-model="editingValue"
                  type="text"
                  class="csv-header-input"
                  @keydown="handleInlineKeydown"
                  @blur="commitInlineEdit"
                >
                <button
                  v-else
                  type="button"
                  class="csv-sort-button"
                  aria-description="Sortable"
                  @click="handleHeaderClick(colIndex)"
                  @dblclick.stop="handleHeaderDblClick(colIndex)"
                >
                  <span class="csv-header-title">{{ headerText }}</span>
                  <span
                    class="csv-sort-indicator"
                    aria-hidden="true"
                  />
                </button>
                <span
                  class="csv-col-resizer"
                  aria-hidden="true"
                  @pointerdown.stop.prevent="startColumnResize($event, colIndex)"
                  @dblclick.stop.prevent="autoFitColumn(colIndex)"
                />
              </div>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-if="topSpacerHeight > 0"
            class="csv-spacer-row"
            aria-hidden="true"
          >
            <td
              :colspan="columnCount + 1"
              :style="{ height: `${topSpacerHeight}px` }"
            />
          </tr>
          <tr
            v-for="item in visibleDisplayRows"
            :key="item.sourceRowIndex"
            class="csv-data-row"
            :class="{ 'is-selected-row': selectedCell?.row === item.sourceRowIndex }"
          >
            <th
              scope="row"
              class="csv-row-header"
              @click="selectRow(item.sourceRowIndex)"
              @contextmenu.prevent.stop="openCellContextMenu($event, item.sourceRowIndex, selectedCell?.col ?? 0)"
            >
              {{ item.displayNumber }}
            </th>
            <td
              v-for="(cellValue, colIndex) in item.cells"
              :key="colIndex"
              class="csv-data-cell"
              :class="{
                'is-selected': selectedCell?.row === item.sourceRowIndex && selectedCell?.col === colIndex,
                'is-editing': editingCell?.row === item.sourceRowIndex && editingCell?.col === colIndex,
                'is-match': isCellMatched(item.sourceRowIndex, colIndex),
                'is-active-match': isActiveMatchCell(item.sourceRowIndex, colIndex)
              }"
              :title="cellValue"
              @mousedown="handleCellMouseDown(item.sourceRowIndex, colIndex)"
              @dblclick="startInlineEdit(item.sourceRowIndex, colIndex)"
              @contextmenu.prevent.stop="openCellContextMenu($event, item.sourceRowIndex, colIndex)"
            >
              <textarea
                v-if="editingCell?.row === item.sourceRowIndex && editingCell?.col === colIndex"
                ref="inlineEditorRef"
                v-model="editingValue"
                class="csv-cell-editor"
                rows="1"
                @keydown="handleInlineKeydown"
                @blur="commitInlineEdit"
              />
              <span
                v-else
                class="csv-cell-text"
              >{{ formatDisplayCell(cellValue) }}</span>
            </td>
          </tr>
          <tr
            v-if="bottomSpacerHeight > 0"
            class="csv-spacer-row"
            aria-hidden="true"
          >
            <td
              :colspan="columnCount + 1"
              :style="{ height: `${bottomSpacerHeight}px` }"
            />
          </tr>
        </tbody>
      </table>
    </div>

    <div
      class="sr-only"
      role="status"
      aria-live="polite"
    >
      {{ statusAnnouncement }}
    </div>

    <div
      v-if="contextMenu.visible"
      ref="contextMenuRef"
      class="csv-context-menu"
      role="menu"
      :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      @click.stop
    >
      <template v-if="contextMenu.target === 'header'">
        <button
          type="button"
          class="csv-context-item"
          role="menuitem"
          @click="runContextAction(() => setSort(contextMenu.col, 'asc'))"
        >
          {{ t('csvEditor.contextMenu.sortAsc') }}
        </button>
        <button
          type="button"
          class="csv-context-item"
          role="menuitem"
          @click="runContextAction(() => setSort(contextMenu.col, 'desc'))"
        >
          {{ t('csvEditor.contextMenu.sortDesc') }}
        </button>
        <button
          v-if="sortState"
          type="button"
          class="csv-context-item"
          role="menuitem"
          @click="runContextAction(clearSort)"
        >
          {{ t('csvEditor.contextMenu.clearSort') }}
        </button>
        <template v-if="!readOnly">
          <div class="csv-context-sep" />
          <button
            v-if="hasHeader"
            type="button"
            class="csv-context-item"
            role="menuitem"
            @click="runContextAction(() => startInlineEdit(0, contextMenu.col))"
          >
            {{ t('csvEditor.contextMenu.renameColumn') }}
          </button>
          <button
            type="button"
            class="csv-context-item"
            role="menuitem"
            @click="runContextAction(() => insertColumnAt(contextMenu.col))"
          >
            {{ t('csvEditor.contextMenu.insertColumnLeft') }}
          </button>
          <button
            type="button"
            class="csv-context-item"
            role="menuitem"
            @click="runContextAction(() => insertColumnAt(contextMenu.col + 1))"
          >
            {{ t('csvEditor.contextMenu.insertColumnRight') }}
          </button>
          <button
            type="button"
            class="csv-context-item is-danger"
            role="menuitem"
            :disabled="columnCount <= 1"
            @click="runContextAction(() => deleteColumnAt(contextMenu.col))"
          >
            {{ t('csvEditor.contextMenu.deleteColumn') }}
          </button>
        </template>
      </template>

      <template v-else>
        <button
          type="button"
          class="csv-context-item"
          role="menuitem"
          @click="runContextAction(() => copyCellValue(contextMenu.row, contextMenu.col))"
        >
          {{ t('csvEditor.contextMenu.copyCell') }}
        </button>
        <template v-if="!readOnly">
          <div class="csv-context-sep" />
          <button
            type="button"
            class="csv-context-item"
            role="menuitem"
            @click="runContextAction(() => insertRowAt(contextMenu.row))"
          >
            {{ t('csvEditor.contextMenu.insertRowAbove') }}
          </button>
          <button
            type="button"
            class="csv-context-item"
            role="menuitem"
            @click="runContextAction(() => insertRowAt(contextMenu.row + 1))"
          >
            {{ t('csvEditor.contextMenu.insertRowBelow') }}
          </button>
          <button
            type="button"
            class="csv-context-item"
            role="menuitem"
            @click="runContextAction(() => duplicateRowAt(contextMenu.row))"
          >
            {{ t('csvEditor.contextMenu.duplicateRow') }}
          </button>
          <button
            type="button"
            class="csv-context-item is-danger"
            role="menuitem"
            @click="runContextAction(() => deleteRowAt(contextMenu.row))"
          >
            {{ t('csvEditor.contextMenu.deleteRow') }}
          </button>
          <div class="csv-context-sep" />
          <button
            type="button"
            class="csv-context-item"
            role="menuitem"
            @click="runContextAction(() => insertColumnAt(contextMenu.col))"
          >
            {{ t('csvEditor.contextMenu.insertColumnLeft') }}
          </button>
          <button
            type="button"
            class="csv-context-item"
            role="menuitem"
            @click="runContextAction(() => insertColumnAt(contextMenu.col + 1))"
          >
            {{ t('csvEditor.contextMenu.insertColumnRight') }}
          </button>
          <button
            type="button"
            class="csv-context-item is-danger"
            role="menuitem"
            :disabled="columnCount <= 1"
            @click="runContextAction(() => deleteColumnAt(contextMenu.col))"
          >
            {{ t('csvEditor.contextMenu.deleteColumn') }}
          </button>
        </template>
      </template>
    </div>

    <editor-search :get-search-selection="getSearchSelection" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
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
  toColumnLabel,
  type CsvDelimiter,
  type CsvSearchMatch,
  type CsvSearchOptions
} from 'common/csv'
import { useEditorStore } from '@/store/editor'
import { registerDocumentView } from '@/services/documentMode'
import EditorSearch from '@/components/search/index.vue'
import bus from '@/bus'
import {
  getOrCreateCsvTabState,
  pruneCsvTabStates,
  pushCsvUndoSnapshot,
  type CsvCellCoord,
  type CsvSortState,
  type CsvTabState
} from './csvState'

interface DisplayRow {
  sourceRowIndex: number
  displayNumber: number
  cells: string[]
}

const props = defineProps<{
  content: string
  tabId: string
  readOnly: boolean
  filename: string
  textDirection: string
}>()

const { t } = useI18n()
const editorStore = useEditorStore()
const captionId = useId()

const ROW_HEIGHT = 32
const OVERSCAN_ROWS = 15
const DEFAULT_COLUMN_WIDTH = 160
const MIN_COLUMN_WIDTH = 64
const MAX_COLUMN_WIDTH = 600
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const rootRef = ref<HTMLElement | null>(null)
const scrollerRef = ref<HTMLElement | null>(null)
const formulaInputRef = ref<HTMLTextAreaElement | null>(null)
const inlineEditorRef = ref<Array<HTMLInputElement | HTMLTextAreaElement> | HTMLInputElement | HTMLTextAreaElement | null>(null)
const contextMenuRef = ref<HTMLElement | null>(null)

const rows = shallowRef<string[][]>([])
const columnCount = ref(0)
const delimiter = ref<CsvDelimiter>(',')
const hasHeader = ref(true)
const filterQuery = ref('')
const sortState = ref<CsvSortState | null>(null)
const columnWidths = ref<Record<number, number>>({})
const selectedCell = ref<CsvCellCoord | null>(null)
const editingCell = ref<CsvCellCoord | null>(null)
const editingValue = ref('')
const statusAnnouncement = ref('')

// Track formula-bar editing separately so typing in the bar creates one undo boundary per focus session.
let formulaSessionOriginal: string | null = null
let formulaSessionCoord: CsvCellCoord | null = null

// Virtual scrolling viewport metrics.
const viewportScrollTop = ref(0)
const viewportHeight = ref(600)
let scrollRaf = 0
let scrollerResizeObserver: ResizeObserver | null = null

// Search state mirrored into currentFile.searchMatches for the shared SearchBar.
const searchQuery = ref('')
const searchOptions = ref<CsvSearchOptions>({})
const searchMatches = shallowRef<CsvSearchMatch[]>([])
const activeMatchIndex = ref(-1)
const searchVisible = ref(false)

const undoCount = ref(0)
const redoCount = ref(0)
const canUndo = computed(() => undoCount.value > 0)
const canRedo = computed(() => redoCount.value > 0)

const contextMenu = reactive({
  visible: false,
  target: 'cell' as 'cell' | 'header',
  x: 0,
  y: 0,
  row: 0,
  col: 0
})

let activeResize: { col: number; startX: number; startWidth: number } | null = null

const currentTabState = (): CsvTabState => getOrCreateCsvTabState(props.tabId, props.content)

const syncHistoryCounts = (state: CsvTabState): void => {
  undoCount.value = state.undoStack.length
  redoCount.value = state.redoStack.length
}

const headerLabels = computed<string[]>(() => {
  const count = columnCount.value
  if (count === 0) return []
  if (hasHeader.value && rows.value.length > 0) {
    const headerRow = rows.value[0]!
    return Array.from({ length: count }, (_, idx) => {
      const text = headerRow[idx]?.trim()
      return text || toColumnLabel(idx)
    })
  }
  return Array.from({ length: count }, (_, idx) => toColumnLabel(idx))
})

const bodyStartIndex = computed(() => (hasHeader.value && rows.value.length > 0 ? 1 : 0))
const bodyRowCount = computed(() => Math.max(0, rows.value.length - bodyStartIndex.value))

const displayRows = computed<DisplayRow[]>(() => {
  const start = bodyStartIndex.value
  const allRows = rows.value
  const query = filterQuery.value.trim().toLowerCase()
  const items: DisplayRow[] = []

  for (let i = start; i < allRows.length; i++) {
    const rowCells = allRows[i]!
    if (query) {
      const matched = rowCells.some((cell) => cell.toLowerCase().includes(query))
      if (!matched) continue
    }
    items.push({
      sourceRowIndex: i,
      displayNumber: i - start + 1,
      cells: rowCells
    })
  }

  const sort = sortState.value
  if (sort && sort.col >= 0 && sort.col < columnCount.value) {
    const factor = sort.direction === 'asc' ? 1 : -1
    const colIdx = sort.col
    items.sort((a, b) => factor * compareCsvCells(a.cells[colIdx] ?? '', b.cells[colIdx] ?? '', collator))
  }

  return items
})

const visibleRange = computed(() => {
  const total = displayRows.value.length
  if (total === 0) return { start: 0, end: 0 }
  const visibleCount = Math.ceil(viewportHeight.value / ROW_HEIGHT)
  const start = Math.max(0, Math.floor(viewportScrollTop.value / ROW_HEIGHT) - OVERSCAN_ROWS)
  const end = Math.min(total, start + visibleCount + OVERSCAN_ROWS * 2)
  return { start, end }
})

const visibleDisplayRows = computed(() =>
  displayRows.value.slice(visibleRange.value.start, visibleRange.value.end)
)

const topSpacerHeight = computed(() => visibleRange.value.start * ROW_HEIGHT)
const bottomSpacerHeight = computed(
  () => Math.max(0, displayRows.value.length - visibleRange.value.end) * ROW_HEIGHT
)

const matchedCellKeys = computed<Set<string>>(() => {
  if (!searchVisible.value || searchMatches.value.length === 0) return new Set()
  const keys = new Set<string>()
  for (const match of searchMatches.value) {
    keys.add(`${match.row}:${match.col}`)
  }
  return keys
})

const activeMatch = computed<CsvSearchMatch | null>(() => {
  if (!searchVisible.value || activeMatchIndex.value < 0) return null
  return searchMatches.value[activeMatchIndex.value] ?? null
})

const isCellMatched = (row: number, col: number): boolean => matchedCellKeys.value.has(`${row}:${col}`)

const isActiveMatchCell = (row: number, col: number): boolean => {
  const current = activeMatch.value
  return !!current && current.row === row && current.col === col
}

const activeCellLabel = computed(() => {
  const cell = selectedCell.value
  if (!cell) return '-'
  const colLetter = toColumnLabel(cell.col)
  const headerName = headerLabels.value[cell.col]
  if (hasHeader.value && cell.row === 0) {
    return `${colLetter} (${headerName})`
  }
  const rowNum = hasHeader.value ? cell.row : cell.row + 1
  return `${colLetter}${rowNum}`
})

const activeCellValue = computed(() => {
  const cell = selectedCell.value
  if (!cell) return ''
  return rows.value[cell.row]?.[cell.col] ?? ''
})

const getColumnWidth = (col: number): number => columnWidths.value[col] ?? DEFAULT_COLUMN_WIDTH

const getAriaSort = (col: number): 'ascending' | 'descending' | undefined => {
  if (sortState.value?.col !== col) return undefined
  return sortState.value.direction === 'asc' ? 'ascending' : 'descending'
}

const formatDisplayCell = (value: string): string => {
  if (!value.includes('\n')) return value
  return value.replace(/\n/g, ' ↵ ')
}

const computeWordCount = (grid: readonly (readonly string[])[], rawText: string) => {
  let nonEmptyCells = 0
  for (const row of grid) {
    for (const cell of row) {
      if (cell.trim().length > 0) nonEmptyCells++
    }
  }
  return {
    paragraph: grid.length,
    word: nonEmptyCells,
    character: rawText.replace(/\s/g, '').length,
    all: rawText.length
  }
}

const parseAndLoad = (rawText: string, tabId: string, resetDelimiterIfAuto = false): void => {
  const state = getOrCreateCsvTabState(tabId, rawText)
  if (resetDelimiterIfAuto && !state.delimiterUserSelected) {
    state.delimiter = detectCsvDelimiter(rawText)
  }

  delimiter.value = state.delimiter
  hasHeader.value = state.hasHeader
  filterQuery.value = state.filterQuery
  sortState.value = state.sort ? { ...state.sort } : null
  columnWidths.value = { ...state.columnWidths }

  const parsed = normalizeCsvRows(parseCsv(rawText, state.delimiter))
  rows.value = parsed.rows
  columnCount.value = parsed.columnCount

  if (state.selectedCell && state.selectedCell.row < parsed.rows.length && state.selectedCell.col < parsed.columnCount) {
    selectedCell.value = { ...state.selectedCell }
  } else if (parsed.rows.length > 0 && parsed.columnCount > 0) {
    const initialRow = state.hasHeader && parsed.rows.length > 1 ? 1 : 0
    selectedCell.value = { row: initialRow, col: 0 }
  } else {
    selectedCell.value = null
  }

  editingCell.value = null
  editingValue.value = ''
  formulaSessionOriginal = null
  formulaSessionCoord = null
  syncHistoryCounts(state)

  if (searchVisible.value && searchQuery.value) {
    runSearch(searchQuery.value, searchOptions.value, false)
  }

  void nextTick(() => {
    if (scrollerRef.value) {
      scrollerRef.value.scrollTop = state.scrollTop
      scrollerRef.value.scrollLeft = state.scrollLeft
      viewportScrollTop.value = state.scrollTop
      viewportHeight.value = scrollerRef.value.clientHeight || 600
    }
  })
}

const emitDocumentContent = (
  nextRows: string[][],
  options: { recordUndo?: boolean; previousText?: string } = {}
): void => {
  if (props.readOnly) return
  const state = currentTabState()
  const previousText = options.previousText ?? props.content
  const normalized = normalizeCsvRows(nextRows)
  const serialized = serializeCsv(normalized.rows, delimiter.value)

  if (options.recordUndo !== false && serialized !== previousText) {
    pushCsvUndoSnapshot(state, previousText)
  }

  rows.value = normalized.rows
  columnCount.value = normalized.columnCount
  state.lastEmittedText = serialized
  syncHistoryCounts(state)

  editorStore.LISTEN_FOR_CONTENT_CHANGE({
    id: props.tabId,
    markdown: serialized,
    wordCount: computeWordCount(normalized.rows, serialized)
  })

  if (searchVisible.value && searchQuery.value) {
    runSearch(searchQuery.value, searchOptions.value, false)
  }
}

const applySnapshotText = (targetText: string): void => {
  if (props.readOnly) return
  const state = currentTabState()
  const parsed = normalizeCsvRows(parseCsv(targetText, delimiter.value))
  rows.value = parsed.rows
  columnCount.value = parsed.columnCount
  state.lastEmittedText = targetText
  editingCell.value = null
  editingValue.value = ''
  syncHistoryCounts(state)

  if (selectedCell.value) {
    if (parsed.rows.length === 0 || parsed.columnCount === 0) {
      selectedCell.value = null
    } else {
      selectedCell.value = {
        row: Math.min(selectedCell.value.row, parsed.rows.length - 1),
        col: Math.min(selectedCell.value.col, parsed.columnCount - 1)
      }
    }
  }

  editorStore.LISTEN_FOR_CONTENT_CHANGE({
    id: props.tabId,
    markdown: targetText,
    wordCount: computeWordCount(parsed.rows, targetText)
  })

  if (searchVisible.value && searchQuery.value) {
    runSearch(searchQuery.value, searchOptions.value, false)
  }
}

const handleUndo = (): void => {
  if (props.readOnly) return
  flushActiveCell()
  const state = currentTabState()
  const previous = state.undoStack.pop()
  if (previous === undefined) return
  state.redoStack.push(props.content)
  applySnapshotText(previous)
}

const handleRedo = (): void => {
  if (props.readOnly) return
  flushActiveCell()
  const state = currentTabState()
  const next = state.redoStack.pop()
  if (next === undefined) return
  state.undoStack.push(props.content)
  applySnapshotText(next)
}

const getInlineInputEl = (): HTMLInputElement | HTMLTextAreaElement | null => {
  const refVal = inlineEditorRef.value
  if (Array.isArray(refVal)) return refVal[0] ?? null
  return refVal
}

const focusGrid = (): void => {
  scrollerRef.value?.focus({ preventScroll: true })
}

const selectCell = (row: number, col: number): void => {
  if (row < 0 || row >= rows.value.length || col < 0 || col >= columnCount.value) return
  selectedCell.value = { row, col }
  currentTabState().selectedCell = { row, col }
}

const selectRow = (sourceRowIndex: number): void => {
  flushActiveCell()
  selectCell(sourceRowIndex, selectedCell.value?.col ?? 0)
  focusGrid()
}

const ensureRowVisible = (sourceRowIndex: number): void => {
  const scroller = scrollerRef.value
  if (!scroller) return
  if (hasHeader.value && sourceRowIndex === 0) {
    scroller.scrollTop = 0
    return
  }
  const displayIdx = displayRows.value.findIndex((item) => item.sourceRowIndex === sourceRowIndex)
  if (displayIdx < 0) return

  const headerOffset = ROW_HEIGHT
  const rowTop = displayIdx * ROW_HEIGHT
  const rowBottom = rowTop + ROW_HEIGHT
  const viewTop = scroller.scrollTop
  const viewBottom = viewTop + scroller.clientHeight - headerOffset

  if (rowTop < viewTop) {
    scroller.scrollTop = rowTop
  } else if (rowBottom > viewBottom) {
    scroller.scrollTop = Math.max(0, rowBottom - scroller.clientHeight + headerOffset)
  }
}

const startInlineEdit = (row: number, col: number, seedText?: string): void => {
  if (props.readOnly) return
  if (row < 0 || row >= rows.value.length || col < 0 || col >= columnCount.value) return
  selectCell(row, col)
  editingCell.value = { row, col }
  editingValue.value = seedText !== undefined ? seedText : (rows.value[row]?.[col] ?? '')
  void nextTick(() => {
    const input = getInlineInputEl()
    if (!input) return
    input.focus()
    if (seedText === undefined) {
      input.select()
    } else {
      const end = input.value.length
      input.setSelectionRange(end, end)
    }
  })
}

const commitInlineEdit = (): void => {
  const active = editingCell.value
  if (!active) return
  editingCell.value = null
  const currentValue = rows.value[active.row]?.[active.col] ?? ''
  if (editingValue.value === currentValue) return
  const nextRows = rows.value.map((r, idx) =>
    idx === active.row ? r.map((c, cIdx) => (cIdx === active.col ? editingValue.value : c)) : r
  )
  emitDocumentContent(nextRows)
}

const cancelInlineEdit = (): void => {
  editingCell.value = null
  editingValue.value = ''
  focusGrid()
}

const flushFormulaEdit = (): void => {
  if (formulaSessionOriginal !== null && formulaSessionCoord !== null) {
    const currentText = props.content
    if (currentText !== formulaSessionOriginal) {
      pushCsvUndoSnapshot(currentTabState(), formulaSessionOriginal)
      syncHistoryCounts(currentTabState())
    }
  }
  formulaSessionOriginal = null
  formulaSessionCoord = null
}

const flushActiveCell = (): void => {
  commitInlineEdit()
  flushFormulaEdit()
}

const handleCellMouseDown = (row: number, col: number): void => {
  if (editingCell.value && (editingCell.value.row !== row || editingCell.value.col !== col)) {
    commitInlineEdit()
  }
  selectCell(row, col)
}

const moveSelection = (deltaDisplayRow: number, deltaCol: number): void => {
  if (columnCount.value === 0 || rows.value.length === 0) return
  const current = selectedCell.value
  const list = displayRows.value

  if (!current) {
    const firstRow = list[0]?.sourceRowIndex ?? 0
    selectCell(firstRow, 0)
    ensureRowVisible(firstRow)
    return
  }

  let nextCol = current.col + deltaCol
  let nextRowDelta = deltaDisplayRow

  if (nextCol < 0) {
    nextCol = columnCount.value - 1
    nextRowDelta -= 1
  } else if (nextCol >= columnCount.value) {
    nextCol = 0
    nextRowDelta += 1
  }

  let nextSourceRow = current.row
  if (nextRowDelta !== 0) {
    if (hasHeader.value && current.row === 0) {
      if (nextRowDelta > 0 && list.length > 0) {
        const targetIndex = Math.min(list.length - 1, nextRowDelta - 1)
        nextSourceRow = list[targetIndex]!.sourceRowIndex
      }
    } else {
      const currentDisplayIdx = list.findIndex((item) => item.sourceRowIndex === current.row)
      if (currentDisplayIdx === -1) {
        nextSourceRow = list[0]?.sourceRowIndex ?? 0
      } else {
        const nextDisplayIdx = currentDisplayIdx + nextRowDelta
        if (nextDisplayIdx < 0) {
          nextSourceRow = hasHeader.value ? 0 : list[0]!.sourceRowIndex
        } else {
          const clamped = Math.min(list.length - 1, nextDisplayIdx)
          nextSourceRow = list[clamped]!.sourceRowIndex
        }
      }
    }
  }

  selectCell(nextSourceRow, nextCol)
  ensureRowVisible(nextSourceRow)
}

const handleInlineKeydown = (event: KeyboardEvent): void => {
  if (event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelInlineEdit()
    return
  }
  if (event.key === 'Enter' && (event.altKey || event.metaKey || event.ctrlKey)) {
    // Allow inserting a literal newline inside multiline CSV cells.
    const target = event.target as HTMLTextAreaElement
    if (target.tagName === 'TEXTAREA') {
      event.preventDefault()
      const start = target.selectionStart ?? editingValue.value.length
      const end = target.selectionEnd ?? editingValue.value.length
      editingValue.value = editingValue.value.slice(0, start) + '\n' + editingValue.value.slice(end)
      void nextTick(() => {
        target.setSelectionRange(start + 1, start + 1)
      })
    }
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    commitInlineEdit()
    moveSelection(event.shiftKey ? -1 : 1, 0)
    focusGrid()
    return
  }
  if (event.key === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    commitInlineEdit()
    moveSelection(0, event.shiftKey ? -1 : 1)
    focusGrid()
  }
}

const handleGridKeydown = (event: KeyboardEvent): void => {
  if (editingCell.value) return
  if (event.isComposing) return

  const mod = event.metaKey || event.ctrlKey
  if (mod && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) handleRedo()
    else handleUndo()
    return
  }
  if (mod && event.key.toLowerCase() === 'y') {
    event.preventDefault()
    handleRedo()
    return
  }

  if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveSelection(-1, 0)
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveSelection(1, 0)
    return
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    moveSelection(0, -1)
    return
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    moveSelection(0, 1)
    return
  }
  if (event.key === 'Tab') {
    event.preventDefault()
    moveSelection(0, event.shiftKey ? -1 : 1)
    return
  }
  if (event.key === 'Enter' || event.key === 'F2') {
    if (selectedCell.value && !props.readOnly) {
      event.preventDefault()
      startInlineEdit(selectedCell.value.row, selectedCell.value.col)
    }
    return
  }
  if (event.key === 'Backspace' || event.key === 'Delete') {
    if (selectedCell.value && !props.readOnly) {
      event.preventDefault()
      const { row, col } = selectedCell.value
      const currentValue = rows.value[row]?.[col] ?? ''
      if (currentValue !== '') {
        const nextRows = rows.value.map((r, idx) =>
          idx === row ? r.map((c, cIdx) => (cIdx === col ? '' : c)) : r
        )
        emitDocumentContent(nextRows)
      }
    }
    return
  }

  // Start typing directly into the active cell like a spreadsheet.
  if (!mod && !event.altKey && event.key.length === 1 && selectedCell.value && !props.readOnly) {
    event.preventDefault()
    startInlineEdit(selectedCell.value.row, selectedCell.value.col, event.key)
  }
}

const handleGridCopy = (event: ClipboardEvent): void => {
  if (editingCell.value || !selectedCell.value) return
  const { row, col } = selectedCell.value
  const value = rows.value[row]?.[col] ?? ''
  event.preventDefault()
  event.clipboardData?.setData('text/plain', value)
}

const handleGridPaste = (event: ClipboardEvent): void => {
  if (editingCell.value || props.readOnly || !selectedCell.value) return
  const text = event.clipboardData?.getData('text/plain')
  if (text === undefined) return
  event.preventDefault()

  const pastedGrid = parseTabularClipboard(text)
  const { row: startRow, col: startCol } = selectedCell.value
  const requiredRows = Math.max(rows.value.length, startRow + pastedGrid.length)
  const pastedMaxCols = pastedGrid.reduce((max, r) => Math.max(max, r.length), 0)
  const requiredCols = Math.max(columnCount.value, startCol + pastedMaxCols)

  const nextRows = Array.from({ length: requiredRows }, (_, rIdx) => {
    const existing = rows.value[rIdx] ?? []
    const nextRow = [...existing]
    while (nextRow.length < requiredCols) nextRow.push('')
    return nextRow
  })

  for (let r = 0; r < pastedGrid.length; r++) {
    const srcRow = pastedGrid[r]!
    for (let c = 0; c < srcRow.length; c++) {
      nextRows[startRow + r]![startCol + c] = srcRow[c]!
    }
  }

  emitDocumentContent(nextRows)
}

const handleFormulaFocus = (): void => {
  if (props.readOnly || !selectedCell.value) return
  formulaSessionOriginal = props.content
  formulaSessionCoord = { ...selectedCell.value }
}

const handleFormulaInput = (event: Event): void => {
  if (props.readOnly || !selectedCell.value) return
  const value = (event.target as HTMLTextAreaElement).value
  const { row, col } = selectedCell.value
  const nextRows = rows.value.map((r, idx) =>
    idx === row ? r.map((c, cIdx) => (cIdx === col ? value : c)) : r
  )
  emitDocumentContent(nextRows, { recordUndo: false })
}

const handleFormulaBlur = (): void => {
  flushFormulaEdit()
}

const handleFormulaKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
    event.preventDefault()
    flushFormulaEdit()
    moveSelection(1, 0)
    focusGrid()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    if (formulaSessionOriginal !== null) {
      const original = formulaSessionOriginal
      formulaSessionOriginal = null
      formulaSessionCoord = null
      applySnapshotText(original)
    }
    focusGrid()
  }
}

const handleDelimiterChange = (event: Event): void => {
  flushActiveCell()
  const value = (event.target as HTMLSelectElement).value as CsvDelimiter
  const state = currentTabState()
  state.delimiter = value
  state.delimiterUserSelected = true
  delimiter.value = value
  parseAndLoad(props.content, props.tabId, false)
}

const handleHeaderToggle = (): void => {
  flushActiveCell()
  const state = currentTabState()
  state.hasHeader = hasHeader.value
  if (!hasHeader.value && selectedCell.value?.row === 0) {
    ensureRowVisible(0)
  }
}

const handleFilterInput = (): void => {
  currentTabState().filterQuery = filterQuery.value
  if (scrollerRef.value) {
    scrollerRef.value.scrollTop = 0
    viewportScrollTop.value = 0
  }
}

const setSort = (col: number, direction: 'asc' | 'desc'): void => {
  const next: CsvSortState = { col, direction }
  sortState.value = next
  currentTabState().sort = { ...next }
  const colName = headerLabels.value[col] ?? toColumnLabel(col)
  const dirLabel = direction === 'asc' ? t('csvEditor.sortAscending') : t('csvEditor.sortDescending')
  statusAnnouncement.value = t('csvEditor.sortAnnouncement', {
    column: colName,
    direction: dirLabel,
    count: displayRows.value.length
  })
}

const clearSort = (): void => {
  sortState.value = null
  currentTabState().sort = null
}

const handleHeaderClick = (col: number): void => {
  flushActiveCell()
  if (hasHeader.value && rows.value.length > 0) {
    selectCell(0, col)
  }
  if (sortState.value?.col === col) {
    if (sortState.value.direction === 'asc') {
      setSort(col, 'desc')
    } else {
      clearSort()
    }
  } else {
    setSort(col, 'asc')
  }
}

const handleHeaderDblClick = (col: number): void => {
  if (props.readOnly || !hasHeader.value || rows.value.length === 0) return
  startInlineEdit(0, col)
}

const applySortToDocument = (): void => {
  if (props.readOnly || !sortState.value) return
  flushActiveCell()
  const start = bodyStartIndex.value
  const headerPart = start > 0 ? [rows.value[0]!] : []
  const bodyPart = rows.value.slice(start)
  const { col, direction } = sortState.value
  const factor = direction === 'asc' ? 1 : -1
  const sortedBody = [...bodyPart].sort(
    (a, b) => factor * compareCsvCells(a[col] ?? '', b[col] ?? '', collator)
  )
  clearSort()
  emitDocumentContent([...headerPart, ...sortedBody])
}

const createInitialTable = (): void => {
  if (props.readOnly) return
  const initial: string[][] = [
    [
      t('csvEditor.newColumnName', { index: 1 }),
      t('csvEditor.newColumnName', { index: 2 }),
      t('csvEditor.newColumnName', { index: 3 })
    ],
    ['', '', ''],
    ['', '', '']
  ]
  emitDocumentContent(initial)
  selectCell(1, 0)
  focusGrid()
}

const appendRow = (): void => {
  if (props.readOnly) return
  flushActiveCell()
  if (columnCount.value === 0) {
    createInitialTable()
    return
  }
  const newRow = Array.from({ length: columnCount.value }, () => '')
  const nextRows = [...rows.value, newRow]
  const newRowIndex = nextRows.length - 1
  emitDocumentContent(nextRows)
  selectCell(newRowIndex, selectedCell.value?.col ?? 0)
  void nextTick(() => ensureRowVisible(newRowIndex))
}

const insertRowAt = (targetRowIndex: number): void => {
  if (props.readOnly) return
  flushActiveCell()
  const clamped = Math.max(bodyStartIndex.value, Math.min(targetRowIndex, rows.value.length))
  const newRow = Array.from({ length: Math.max(1, columnCount.value) }, () => '')
  const nextRows = [...rows.value]
  nextRows.splice(clamped, 0, newRow)
  emitDocumentContent(nextRows)
  selectCell(clamped, selectedCell.value?.col ?? 0)
  void nextTick(() => ensureRowVisible(clamped))
}

const duplicateRowAt = (targetRowIndex: number): void => {
  if (props.readOnly) return
  flushActiveCell()
  const source = rows.value[targetRowIndex]
  if (!source) return
  const nextRows = [...rows.value]
  nextRows.splice(targetRowIndex + 1, 0, [...source])
  emitDocumentContent(nextRows)
  selectCell(targetRowIndex + 1, selectedCell.value?.col ?? 0)
  void nextTick(() => ensureRowVisible(targetRowIndex + 1))
}

const deleteRowAt = (targetRowIndex: number): void => {
  if (props.readOnly) return
  flushActiveCell()
  if (targetRowIndex < 0 || targetRowIndex >= rows.value.length) return
  const nextRows = rows.value.filter((_, idx) => idx !== targetRowIndex)
  emitDocumentContent(nextRows)
  if (nextRows.length === 0) {
    selectedCell.value = null
  } else {
    selectCell(Math.min(targetRowIndex, nextRows.length - 1), selectedCell.value?.col ?? 0)
  }
}

const appendColumn = (): void => {
  if (props.readOnly) return
  flushActiveCell()
  if (columnCount.value === 0) {
    createInitialTable()
    return
  }
  insertColumnAt(columnCount.value)
}

const insertColumnAt = (targetColIndex: number): void => {
  if (props.readOnly) return
  flushActiveCell()
  const clamped = Math.max(0, Math.min(targetColIndex, columnCount.value))
  const newHeader = hasHeader.value
    ? t('csvEditor.newColumnName', { index: columnCount.value + 1 })
    : ''
  const nextRows = rows.value.map((row, rowIdx) => {
    const nextRow = [...row]
    nextRow.splice(clamped, 0, rowIdx === 0 && hasHeader.value ? newHeader : '')
    return nextRow
  })
  if (sortState.value && sortState.value.col >= clamped) {
    sortState.value = { ...sortState.value, col: sortState.value.col + 1 }
    currentTabState().sort = { ...sortState.value }
  }
  emitDocumentContent(nextRows)
  selectCell(selectedCell.value?.row ?? bodyStartIndex.value, clamped)
}

const deleteColumnAt = (targetColIndex: number): void => {
  if (props.readOnly || columnCount.value <= 1) return
  flushActiveCell()
  if (targetColIndex < 0 || targetColIndex >= columnCount.value) return
  const nextRows = rows.value.map((row) => row.filter((_, idx) => idx !== targetColIndex))
  if (sortState.value) {
    if (sortState.value.col === targetColIndex) {
      clearSort()
    } else if (sortState.value.col > targetColIndex) {
      sortState.value = { ...sortState.value, col: sortState.value.col - 1 }
      currentTabState().sort = { ...sortState.value }
    }
  }
  emitDocumentContent(nextRows)
  selectCell(selectedCell.value?.row ?? bodyStartIndex.value, Math.min(targetColIndex, columnCount.value - 1))
}

const copyCellValue = (row: number, col: number): void => {
  const value = rows.value[row]?.[col] ?? ''
  void window.electron.clipboard.writeText(value)
}

const positionContextMenu = (event: MouseEvent): { x: number; y: number } => {
  const rect = rootRef.value?.getBoundingClientRect()
  if (!rect) return { x: event.clientX, y: event.clientY }
  const maxX = Math.max(8, rect.width - 210)
  const maxY = Math.max(8, rect.height - 260)
  return {
    x: Math.min(Math.max(8, event.clientX - rect.left), maxX),
    y: Math.min(Math.max(8, event.clientY - rect.top), maxY)
  }
}

const openCellContextMenu = (event: MouseEvent, row: number, col: number): void => {
  flushActiveCell()
  selectCell(row, col)
  const pos = positionContextMenu(event)
  contextMenu.target = 'cell'
  contextMenu.row = row
  contextMenu.col = col
  contextMenu.x = pos.x
  contextMenu.y = pos.y
  contextMenu.visible = true
}

const openHeaderContextMenu = (event: MouseEvent, col: number): void => {
  flushActiveCell()
  const pos = positionContextMenu(event)
  contextMenu.target = 'header'
  contextMenu.row = 0
  contextMenu.col = col
  contextMenu.x = pos.x
  contextMenu.y = pos.y
  contextMenu.visible = true
}

const closeContextMenu = (): void => {
  contextMenu.visible = false
}

const runContextAction = (action: () => void): void => {
  closeContextMenu()
  action()
}

const startColumnResize = (event: PointerEvent, col: number): void => {
  activeResize = {
    col,
    startX: event.clientX,
    startWidth: getColumnWidth(col)
  }
  window.addEventListener('pointermove', onColumnResizeMove)
  window.addEventListener('pointerup', stopColumnResize)
}

const onColumnResizeMove = (event: PointerEvent): void => {
  if (!activeResize) return
  const nextWidth = Math.max(
    MIN_COLUMN_WIDTH,
    Math.min(MAX_COLUMN_WIDTH, activeResize.startWidth + (event.clientX - activeResize.startX))
  )
  columnWidths.value = { ...columnWidths.value, [activeResize.col]: nextWidth }
  currentTabState().columnWidths[activeResize.col] = nextWidth
}

const stopColumnResize = (): void => {
  activeResize = null
  window.removeEventListener('pointermove', onColumnResizeMove)
  window.removeEventListener('pointerup', stopColumnResize)
}

const autoFitColumn = (col: number): void => {
  const sampleLimit = Math.min(rows.value.length, 200)
  let maxChars = (headerLabels.value[col] ?? '').length
  for (let i = 0; i < sampleLimit; i++) {
    const firstLine = (rows.value[i]?.[col] ?? '').split('\n')[0] ?? ''
    if (firstLine.length > maxChars) maxChars = firstLine.length
  }
  const estimated = Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, maxChars * 8 + 36))
  columnWidths.value = { ...columnWidths.value, [col]: estimated }
  currentTabState().columnWidths[col] = estimated
}

const handleScroll = (): void => {
  const scroller = scrollerRef.value
  if (!scroller) return
  const state = currentTabState()
  state.scrollTop = scroller.scrollTop
  state.scrollLeft = scroller.scrollLeft

  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    if (scrollerRef.value) {
      viewportScrollTop.value = scrollerRef.value.scrollTop
    }
  })
}

const syncStoreSearchMatches = (): void => {
  if (!editorStore.currentFile || editorStore.currentFile.id !== props.tabId) return
  editorStore.currentFile.searchMatches = {
    index: activeMatchIndex.value,
    matches: searchMatches.value,
    value: searchQuery.value
  }
}

const revealMatch = (index: number): void => {
  const match = searchMatches.value[index]
  if (!match) return
  selectCell(match.row, match.col)
  ensureRowVisible(match.row)
}

const runSearch = (
  value: string,
  opt: CsvSearchOptions & { selectHighlight?: boolean } = {},
  scrollToMatch = true
): void => {
  searchQuery.value = value
  searchOptions.value = {
    isCaseSensitive: opt.isCaseSensitive,
    isWholeWord: opt.isWholeWord,
    isRegexp: opt.isRegexp
  }

  if (!value) {
    searchMatches.value = []
    activeMatchIndex.value = -1
    syncStoreSearchMatches()
    return
  }

  const matches = findCsvMatches(rows.value, value, searchOptions.value)
  searchMatches.value = matches
  activeMatchIndex.value = matches.length > 0 ? Math.min(Math.max(activeMatchIndex.value, 0), matches.length - 1) : -1
  syncStoreSearchMatches()

  if (scrollToMatch && opt.selectHighlight !== false && activeMatchIndex.value >= 0) {
    revealMatch(activeMatchIndex.value)
  }
}

const handleSearchValue = (payload: unknown): void => {
  const { value = '', opt = {} } = (payload ?? {}) as {
    value?: string
    opt?: CsvSearchOptions & { selectHighlight?: boolean }
  }
  runSearch(value, opt, true)
}

const handleFindAction = (action: unknown): void => {
  const total = searchMatches.value.length
  if (total === 0) return
  if (action === 'previous') {
    activeMatchIndex.value = activeMatchIndex.value <= 0 ? total - 1 : activeMatchIndex.value - 1
  } else {
    activeMatchIndex.value = (activeMatchIndex.value + 1) % total
  }
  syncStoreSearchMatches()
  revealMatch(activeMatchIndex.value)
}

const handleReplaceValue = (payload: unknown): void => {
  if (props.readOnly) return
  const { value = '', opt = {} } = (payload ?? {}) as {
    value?: string
    opt?: CsvSearchOptions & { isSingle?: boolean }
  }
  if (!searchQuery.value || searchMatches.value.length === 0) return
  flushActiveCell()

  if (opt.isSingle) {
    const idx = activeMatchIndex.value >= 0 ? activeMatchIndex.value : 0
    const match = searchMatches.value[idx]
    if (!match) return
    const currentCellText = rows.value[match.row]?.[match.col] ?? ''
    const updatedCellText = replaceCsvMatchInCell(
      currentCellText,
      match,
      value,
      searchQuery.value,
      searchOptions.value
    )
    const nextRows = rows.value.map((r, rIdx) =>
      rIdx === match.row ? r.map((c, cIdx) => (cIdx === match.col ? updatedCellText : c)) : r
    )
    emitDocumentContent(nextRows)
    runSearch(searchQuery.value, searchOptions.value, true)
  } else {
    const { rows: nextRows, replacedCount } = replaceAllCsvMatches(
      rows.value,
      searchQuery.value,
      value,
      searchOptions.value
    )
    if (replacedCount > 0) {
      emitDocumentContent(nextRows)
    }
    runSearch(searchQuery.value, searchOptions.value, false)
  }
}

const handleSearchVisibility = (visible: unknown): void => {
  searchVisible.value = Boolean(visible)
  if (!searchVisible.value) {
    searchMatches.value = []
    activeMatchIndex.value = -1
    syncStoreSearchMatches()
  }
}

const handleSearchFocusEditor = (): void => {
  focusGrid()
}

const getSearchSelection = (): string => {
  const sel = window.getSelection()?.toString() ?? ''
  if (sel) return sel
  if (!selectedCell.value) return ''
  return rows.value[selectedCell.value.row]?.[selectedCell.value.col] ?? ''
}

const handleFileChanged = (payload: unknown): void => {
  const data = payload as { id?: string; markdown?: string } | undefined
  if (!data || data.id !== props.tabId || typeof data.markdown !== 'string') return
  const state = currentTabState()
  if (data.markdown === state.lastEmittedText) return
  state.lastEmittedText = data.markdown
  parseAndLoad(data.markdown, props.tabId, false)
}

watch(
  () => props.tabId,
  (nextTabId, prevTabId) => {
    if (prevTabId && prevTabId !== nextTabId) {
      flushActiveCell()
    }
    closeContextMenu()
    const activeIds = new Set(editorStore.tabs.map((tab) => tab.id))
    pruneCsvTabStates(activeIds)
    parseAndLoad(props.content, nextTabId, false)
  }
)

watch(
  () => props.content,
  (nextContent) => {
    const state = currentTabState()
    if (nextContent === state.lastEmittedText) return
    state.lastEmittedText = nextContent
    parseAndLoad(nextContent, props.tabId, false)
  }
)

watch(
  () => props.readOnly,
  (locked) => {
    if (locked) {
      cancelInlineEdit()
      flushFormulaEdit()
      closeContextMenu()
    }
  }
)

const handleWindowKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape' && contextMenu.visible) {
    closeContextMenu()
  }
}

onMounted(() => {
  parseAndLoad(props.content, props.tabId, false)
  registerDocumentView((locked) => {
    if (locked) {
      cancelInlineEdit()
      flushFormulaEdit()
      closeContextMenu()
    }
  })

  if (scrollerRef.value) {
    viewportHeight.value = scrollerRef.value.clientHeight || 600
    scrollerResizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry && entry.contentRect.height > 0) {
        viewportHeight.value = entry.contentRect.height
      }
    })
    scrollerResizeObserver.observe(scrollerRef.value)
  }

  bus.on('flush-active-editor', flushActiveCell)
  bus.on('editor-focus', focusGrid)
  bus.on('undo', handleUndo)
  bus.on('redo', handleRedo)
  bus.on('file-changed', handleFileChanged)
  bus.on('searchValue', handleSearchValue)
  bus.on('find-action', handleFindAction)
  bus.on('replaceValue', handleReplaceValue)
  bus.on('search-visibility', handleSearchVisibility)
  bus.on('search-focus-editor', handleSearchFocusEditor)
  window.addEventListener('keydown', handleWindowKeydown)
})

onBeforeUnmount(() => {
  flushActiveCell()
  registerDocumentView(null)
  stopColumnResize()
  scrollerResizeObserver?.disconnect()
  if (scrollRaf) cancelAnimationFrame(scrollRaf)

  bus.off('flush-active-editor', flushActiveCell)
  bus.off('editor-focus', focusGrid)
  bus.off('undo', handleUndo)
  bus.off('redo', handleRedo)
  bus.off('file-changed', handleFileChanged)
  bus.off('searchValue', handleSearchValue)
  bus.off('find-action', handleFindAction)
  bus.off('replaceValue', handleReplaceValue)
  bus.off('search-visibility', handleSearchVisibility)
  bus.off('search-focus-editor', handleSearchFocusEditor)
  window.removeEventListener('keydown', handleWindowKeydown)
})
</script>

<style scoped>
.csv-editor {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--editorBgColor);
  color: var(--editorColor);
  font-size: 13px;
  user-select: none;
}

.csv-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--editorColor10);
  background: var(--sideBarBgColor);
  flex-shrink: 0;
}

.csv-toolbar-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.csv-field-label,
.csv-checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--sideBarColor);
}

.csv-select,
.csv-filter-input {
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--editorColor10);
  border-radius: 4px;
  background: var(--editorBgColor);
  color: var(--editorColor);
  font-size: 12px;
  outline: none;
}

.csv-select:focus-visible,
.csv-filter-input:focus-visible {
  border-color: var(--themeColor);
}

.csv-filter-input {
  width: 180px;
}

.csv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 26px;
  min-width: 24px;
  padding: 0 10px;
  border: 1px solid var(--editorColor10);
  border-radius: 4px;
  background: var(--editorBgColor);
  color: var(--editorColor);
  font-size: 12px;
  cursor: pointer;
}

.csv-btn:hover:not(:disabled) {
  background: var(--floatHoverColor);
  border-color: var(--editorColor30);
}

.csv-btn:focus-visible {
  outline: 2px solid var(--themeColor);
  outline-offset: 1px;
}

.csv-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.csv-btn-accent {
  border-color: var(--themeColor);
  color: var(--themeColor);
}

.csv-readonly-badge {
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--editorColor10);
  color: var(--editorColor50);
  font-size: 11px;
}

.csv-stats {
  font-size: 12px;
  color: var(--editorColor50);
  font-variant-numeric: tabular-nums;
}

.csv-formula-bar {
  display: flex;
  align-items: stretch;
  border-bottom: 1px solid var(--editorColor10);
  background: var(--editorBgColor);
  flex-shrink: 0;
}

.csv-cell-ref {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 56px;
  padding: 4px 10px;
  border-inline-end: 1px solid var(--editorColor10);
  background: var(--sideBarBgColor);
  color: var(--editorColor50);
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.csv-formula-input {
  flex: 1;
  min-width: 0;
  min-height: 28px;
  max-height: 96px;
  padding: 5px 10px;
  border: none;
  background: transparent;
  color: var(--editorColor);
  font-size: 13px;
  font-family: inherit;
  line-height: 1.4;
  resize: vertical;
  outline: none;
  user-select: text;
}

.csv-empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--editorColor50);
}

.csv-empty-text {
  margin: 0;
  font-size: 14px;
}

.csv-table-wrapper {
  flex: 1;
  min-height: 0;
  overflow: auto;
  outline: none;
  container-type: inline-size;
}

.csv-table {
  width: max-content;
  min-inline-size: 100%;
  table-layout: fixed;
  border-collapse: separate;
  border-spacing: 0;
}

.csv-gutter-col {
  width: 52px;
}

thead {
  position: sticky;
  inset-block-start: 0;
  z-index: 3;
}

.csv-corner-cell {
  position: sticky;
  inset-inline-start: 0;
  z-index: 4;
  height: 32px;
  padding: 0 6px;
  background: var(--sideBarBgColor);
  color: var(--editorColor50);
  border-inline-end: 1px solid var(--editorColor10);
  border-block-end: 1px solid var(--editorColor10);
  font-size: 12px;
  font-weight: 500;
  text-align: center;
}

.csv-header-cell {
  height: 32px;
  padding: 0;
  background: var(--sideBarBgColor);
  color: var(--editorColor);
  border-inline-end: 1px solid var(--editorColor10);
  border-block-end: 1px solid var(--editorColor10);
  font-weight: 600;
  text-align: start;
}

.csv-header-cell.is-selected-col {
  background: var(--itemBgColor);
}

.csv-header-inner {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
}

.csv-sort-button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  height: 100%;
  min-height: 24px;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.csv-sort-button:hover {
  background: var(--floatHoverColor);
}

.csv-sort-button:focus-visible {
  outline: 2px solid var(--themeColor);
  outline-offset: -2px;
}

.csv-header-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.csv-sort-indicator {
  flex-shrink: 0;
  width: 10px;
  font-size: 10px;
  color: var(--editorColor50);
  text-align: center;
}

th[aria-sort='ascending'] .csv-sort-indicator::after {
  content: '▲';
  color: var(--themeColor);
}

th[aria-sort='descending'] .csv-sort-indicator::after {
  content: '▼';
  color: var(--themeColor);
}

.csv-header-input {
  width: 100%;
  height: 100%;
  padding: 0 8px;
  border: 2px solid var(--themeColor);
  box-sizing: border-box;
  background: var(--editorBgColor);
  color: var(--editorColor);
  font: inherit;
  outline: none;
  user-select: text;
}

.csv-col-resizer {
  position: absolute;
  inset-block: 0;
  inset-inline-end: -3px;
  width: 6px;
  cursor: col-resize;
  z-index: 2;
}

.csv-col-resizer:hover {
  background: var(--themeColor);
  opacity: 0.5;
}

.csv-data-row {
  height: 32px;
}

.csv-row-header {
  position: sticky;
  inset-inline-start: 0;
  z-index: 2;
  height: 32px;
  padding: 0 6px;
  background: var(--sideBarBgColor);
  color: var(--editorColor50);
  border-inline-end: 1px solid var(--editorColor10);
  border-block-end: 1px solid var(--editorColor10);
  font-size: 12px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  text-align: center;
  cursor: pointer;
}

.csv-data-row.is-selected-row .csv-row-header {
  background: var(--itemBgColor);
  color: var(--themeColor);
  font-weight: 600;
}

.csv-data-cell {
  position: relative;
  height: 32px;
  padding: 0;
  border-inline-end: 1px solid var(--editorColor10);
  border-block-end: 1px solid var(--editorColor10);
  background: var(--editorBgColor);
  vertical-align: middle;
  cursor: cell;
}

.csv-data-row:nth-child(even) .csv-data-cell {
  background: color-mix(in srgb, var(--editorBgColor) 96%, var(--editorColor) 4%);
}

.csv-cell-text {
  display: block;
  width: 100%;
  padding: 0 8px;
  box-sizing: border-box;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 31px;
}

.csv-data-cell.is-selected,
.csv-header-cell.is-selected {
  box-shadow: inset 0 0 0 2px var(--themeColor);
}

.csv-data-cell.is-match,
.csv-header-cell.is-match {
  background: var(--highlightColor);
}

.csv-data-cell.is-active-match,
.csv-header-cell.is-active-match {
  background: var(--selectionColor);
  box-shadow: inset 0 0 0 2px var(--themeColor);
}

.csv-cell-editor {
  display: block;
  width: 100%;
  height: 100%;
  padding: 5px 8px;
  box-sizing: border-box;
  border: 2px solid var(--themeColor);
  background: var(--editorBgColor);
  color: var(--editorColor);
  font: inherit;
  line-height: 1.4;
  resize: none;
  outline: none;
  user-select: text;
}

.csv-spacer-row td {
  padding: 0;
  border: none;
  background: transparent;
}

.csv-context-menu {
  position: absolute;
  z-index: 1000;
  min-width: 180px;
  padding: 4px 0;
  border: 1px solid var(--floatBorderColor);
  border-radius: 6px;
  background: var(--floatBgColor);
  box-shadow: var(--floatShadow);
}

.csv-context-item {
  display: block;
  width: 100%;
  padding: 6px 14px;
  border: none;
  background: transparent;
  color: var(--editorColor);
  font-size: 13px;
  text-align: start;
  cursor: pointer;
}

.csv-context-item:hover:not(:disabled) {
  background: var(--floatHoverColor);
}

.csv-context-item:disabled {
  opacity: 0.4;
  cursor: default;
}

.csv-context-item.is-danger:not(:disabled) {
  color: var(--deleteColor, #d9534f);
}

.csv-context-sep {
  height: 1px;
  margin: 4px 0;
  background: var(--editorColor10);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
