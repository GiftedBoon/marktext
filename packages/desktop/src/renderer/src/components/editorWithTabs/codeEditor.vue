<template>
  <div
    class="code-editor"
    :class="{ 'is-read-only': readOnly }"
    :dir="textDirection"
  >
    <div
      class="code-toolbar"
      role="toolbar"
      :aria-label="filename || 'Code'"
    >
      <div class="code-toolbar-group">
        <span class="code-lang-badge">{{ language.label }}</span>
        <span
          v-if="readOnly"
          class="code-readonly-badge"
        >
          {{ t('codeEditor.readOnlyBadge') }}
        </span>
      </div>
      <div class="code-toolbar-group">
        <button
          type="button"
          class="code-btn"
          :class="{ 'is-active': wordWrap }"
          :aria-pressed="wordWrap"
          @click="toggleWordWrap"
        >
          {{ t('codeEditor.wordWrap') }}
        </button>
        <span class="code-cursor-info">
          {{ t('codeEditor.cursorPosition', { line: cursorLine, col: cursorCol }) }}
        </span>
        <span class="code-lines-info">
          {{ t('codeEditor.lineCount', { count: lineCount }) }}
        </span>
      </div>
    </div>

    <div
      ref="editorContainerRef"
      class="code-editor-body"
      @scroll.passive="handleScroll"
    />

    <editor-search :get-search-selection="getSearchSelection" />
  </div>
</template>

<script setup lang="ts">
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import type CodeMirror from 'codemirror'
import codeMirror, { setCursorAtFirstLine, setTextDirection } from '@/codeMirror'
import { resolveCodeLanguage } from '@/codeMirror/fileMode'
import { getSourceExtraKeys } from '@/codeMirror/keybindings'
import { oneDarkThemes, railscastsThemes } from '@/config'
import { useEditorStore } from '@/store/editor'
import { usePreferencesStore } from '@/store/preferences'
import {
  captureSourceHistory,
  registerDocumentView,
  restoreSourceHistory
} from '@/services/documentMode'
import { documentViewChanged, registerSourceViewState } from '@/services/documentViewState'
import EditorSearch from '@/components/search/index.vue'
import { buildCsvSearchRegex, type CsvSearchOptions } from 'common/csv'
import { isWindows } from '@/util'
import bus from '@/bus'

interface CodeMatchRange {
  from: CodeMirror.Position
  to: CodeMirror.Position
}

const TWO_SPACE_MODES = new Set(['javascript', 'jsx', 'vue', 'yaml', 'htmlmixed', 'xml', 'css', 'sass'])

const props = defineProps<{
  content: string
  tabId: string
  readOnly: boolean
  filename: string
  pathname: string
  textDirection: string
}>()

const { t } = useI18n()
const editorStore = useEditorStore()
const preferencesStore = usePreferencesStore()
const { theme } = storeToRefs(preferencesStore)

const editorContainerRef = ref<HTMLDivElement | null>(null)
const cmInstance = shallowRef<CodeMirror.Editor | null>(null)

const wordWrap = ref(true)
const cursorLine = ref(1)
const cursorCol = ref(1)
const lineCount = ref(1)

const language = computed(() => resolveCodeLanguage(props.filename || props.pathname))

let activeTabId: string | null = null
let lastEmittedText: string | null = null
let modeLoadToken = 0
let suppressChange = false
let resizeObserver: ResizeObserver | undefined
let releaseViewState: (() => void) | undefined

// Search highlight markers managed inside the active CodeMirror document.
const searchQuery = ref('')
const searchOptions = ref<CsvSearchOptions>({})
const searchVisible = ref(false)
let searchMatches: CodeMatchRange[] = []
let activeMatchIndex = -1
let searchMarkers: CodeMirror.TextMarker[] = []

const computeCodeWordCount = (text: string) => {
  const lines = text ? text.split('\n').length : 0
  const words = text.trim() ? text.trim().split(/\s+/).length : 0
  return {
    paragraph: lines,
    word: words,
    character: text.replace(/\s/g, '').length,
    all: text.length
  }
}

const getIndentUnit = (mode: string | null): number =>
  mode && TWO_SPACE_MODES.has(mode) ? 2 : 4

const applyLanguageMode = (cm: CodeMirror.Editor, name: string): void => {
  const lang = resolveCodeLanguage(name)
  const indent = getIndentUnit(lang.mode)
  cm.setOption('tabSize', indent)
  cm.setOption('indentUnit', indent)

  const token = ++modeLoadToken
  if (!lang.mode) {
    cm.setOption('mode', null)
    return
  }

  const modeName = lang.mode
  const modeSpec = lang.mime || lang.mode
  codeMirror.requireMode(modeName, () => {
    if (token !== modeLoadToken || cmInstance.value !== cm) return
    cm.setOption('mode', modeSpec)
  })
}

const updateCursorMetrics = (cm: CodeMirror.Editor): void => {
  const cursor = cm.getCursor()
  cursorLine.value = cursor.line + 1
  cursorCol.value = cursor.ch + 1
  lineCount.value = cm.lineCount()
}

const commitContent = (cm: CodeMirror.Editor): void => {
  if (!activeTabId || props.readOnly) return
  const nextText = cm.getValue()
  if (nextText === lastEmittedText) return
  lastEmittedText = nextText
  editorStore.LISTEN_FOR_CONTENT_CHANGE({
    id: activeTabId,
    markdown: nextText,
    wordCount: computeCodeWordCount(nextText),
    muyaIndexCursor: {
      anchor: cm.getCursor('anchor'),
      focus: cm.getCursor('head')
    }
  })
}

const flushActiveEditor = (): void => {
  if (cmInstance.value) {
    commitContent(cmInstance.value)
  }
}

const clearSearchMarkers = (): void => {
  for (const marker of searchMarkers) marker.clear()
  searchMarkers = []
}

const syncStoreSearchMatches = (): void => {
  if (!editorStore.currentFile || editorStore.currentFile.id !== props.tabId) return
  editorStore.currentFile.searchMatches = {
    index: activeMatchIndex,
    matches: searchMatches,
    value: searchQuery.value
  }
}

const renderSearchMarkers = (cm: CodeMirror.Editor): void => {
  clearSearchMarkers()
  if (!searchVisible.value || searchMatches.length === 0) return
  cm.operation(() => {
    searchMatches.forEach((range, index) => {
      const className = index === activeMatchIndex ? 'code-search-match-active' : 'code-search-match'
      searchMarkers.push(cm.markText(range.from, range.to, { className }))
    })
  })
}

const revealMatch = (cm: CodeMirror.Editor, index: number): void => {
  const match = searchMatches[index]
  if (!match) return
  cm.scrollIntoView(match.from, 80)
  cm.setSelection(match.from, match.to, { scroll: false })
}

const runSearch = (
  value: string,
  opt: CsvSearchOptions & { selectHighlight?: boolean } = {},
  scrollToMatch = true
): void => {
  const cm = cmInstance.value
  searchQuery.value = value
  searchOptions.value = {
    isCaseSensitive: opt.isCaseSensitive,
    isWholeWord: opt.isWholeWord,
    isRegexp: opt.isRegexp
  }

  if (!cm || !value) {
    clearSearchMarkers()
    searchMatches = []
    activeMatchIndex = -1
    syncStoreSearchMatches()
    return
  }

  const regex = buildCsvSearchRegex(value, searchOptions.value)
  if (!regex) {
    clearSearchMarkers()
    searchMatches = []
    activeMatchIndex = -1
    syncStoreSearchMatches()
    return
  }

  const found: CodeMatchRange[] = []
  const totalLines = cm.lineCount()
  for (let line = 0; line < totalLines; line++) {
    const lineText = cm.getLine(line) ?? ''
    if (!lineText) continue
    regex.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = regex.exec(lineText)) !== null) {
      if (match[0].length === 0) break
      found.push({
        from: { line, ch: match.index },
        to: { line, ch: match.index + match[0].length }
      })
    }
  }

  searchMatches = found
  activeMatchIndex = found.length > 0 ? Math.min(Math.max(activeMatchIndex, 0), found.length - 1) : -1
  syncStoreSearchMatches()
  renderSearchMarkers(cm)

  if (scrollToMatch && opt.selectHighlight !== false && activeMatchIndex >= 0) {
    revealMatch(cm, activeMatchIndex)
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
  const cm = cmInstance.value
  const total = searchMatches.length
  if (!cm || total === 0) return
  if (action === 'previous') {
    activeMatchIndex = activeMatchIndex <= 0 ? total - 1 : activeMatchIndex - 1
  } else {
    activeMatchIndex = (activeMatchIndex + 1) % total
  }
  syncStoreSearchMatches()
  renderSearchMarkers(cm)
  revealMatch(cm, activeMatchIndex)
}

const computeReplacementText = (matchedText: string, replacement: string): string => {
  if (!searchOptions.value.isRegexp) return replacement
  const regex = buildCsvSearchRegex(searchQuery.value, searchOptions.value)
  if (!regex) return replacement
  return matchedText.replace(new RegExp(regex.source, searchOptions.value.isCaseSensitive ? '' : 'i'), replacement)
}

const handleReplaceValue = (payload: unknown): void => {
  const cm = cmInstance.value
  if (!cm || props.readOnly || !searchQuery.value || searchMatches.length === 0) return
  const { value = '', opt = {} } = (payload ?? {}) as {
    value?: string
    opt?: CsvSearchOptions & { isSingle?: boolean }
  }

  if (opt.isSingle) {
    const idx = activeMatchIndex >= 0 ? activeMatchIndex : 0
    const target = searchMatches[idx]
    if (!target) return
    const original = cm.getRange(target.from, target.to)
    cm.replaceRange(computeReplacementText(original, value), target.from, target.to)
    runSearch(searchQuery.value, searchOptions.value, true)
    return
  }

  cm.operation(() => {
    for (let i = searchMatches.length - 1; i >= 0; i--) {
      const target = searchMatches[i]
      if (!target) continue
      const original = cm.getRange(target.from, target.to)
      cm.replaceRange(computeReplacementText(original, value), target.from, target.to)
    }
  })
  runSearch(searchQuery.value, searchOptions.value, false)
}

const handleSearchVisibility = (visible: unknown): void => {
  searchVisible.value = Boolean(visible)
  if (!searchVisible.value) {
    clearSearchMarkers()
    searchMatches = []
    activeMatchIndex = -1
    syncStoreSearchMatches()
  } else if (searchQuery.value) {
    runSearch(searchQuery.value, searchOptions.value, false)
  }
}

const handleSearchFocusEditor = (): void => {
  cmInstance.value?.focus()
}

const getSearchSelection = (): string => cmInstance.value?.getSelection() ?? ''

const loadTabIntoEditor = (tabId: string, nextText: string, isSameTabReload: boolean): void => {
  const cm = cmInstance.value
  if (!cm) return

  const scroller = editorContainerRef.value
  const savedScrollTop = isSameTabReload && scroller ? scroller.scrollTop : 0

  if (!isSameTabReload && activeTabId && activeTabId !== tabId) {
    commitContent(cm)
    captureSourceHistory(
      activeTabId,
      cm,
      editorStore.tabs.find((tab) => tab.id === activeTabId)?.markdown
    )
  }

  activeTabId = tabId
  lastEmittedText = nextText

  if (cm.getValue() !== nextText) {
    suppressChange = true
    cm.setValue(nextText)
    suppressChange = false
  }

  if (!isSameTabReload) {
    restoreSourceHistory(tabId, cm)
    setCursorAtFirstLine(cm)
  } else if (scroller) {
    const restore = () => {
      scroller.scrollTop = savedScrollTop
    }
    restore()
    void nextTick(restore)
  }

  applyLanguageMode(cm, props.filename || props.pathname)
  cm.setOption('readOnly', props.readOnly)
  updateCursorMetrics(cm)

  if (searchVisible.value && searchQuery.value) {
    runSearch(searchQuery.value, searchOptions.value, false)
  }
}

const toggleWordWrap = (): void => {
  wordWrap.value = !wordWrap.value
  cmInstance.value?.setOption('lineWrapping', wordWrap.value)
}

const handleScroll = (): void => {
  documentViewChanged()
}

const handleFocus = (): void => {
  cmInstance.value?.focus()
}

const handleSelectAll = (): void => {
  const cm = cmInstance.value
  if (cm && cm.hasFocus()) {
    cm.execCommand('selectAll')
  }
}

const handleUndo = (): void => {
  if (props.readOnly) return
  cmInstance.value?.execCommand('undo')
}

const handleRedo = (): void => {
  if (props.readOnly) return
  cmInstance.value?.execCommand('redo')
}

const handleFileChanged = (payload: unknown): void => {
  const data = payload as { id?: string; markdown?: string } | undefined
  if (!data || data.id !== props.tabId || typeof data.markdown !== 'string') return
  if (data.markdown === lastEmittedText) return
  loadTabIntoEditor(props.tabId, data.markdown, true)
}

watch(
  () => props.tabId,
  (nextId) => {
    loadTabIntoEditor(nextId, props.content, false)
  }
)

watch(
  () => props.content,
  (nextContent) => {
    if (nextContent === lastEmittedText) return
    loadTabIntoEditor(props.tabId, nextContent, true)
  }
)

watch(
  () => [props.filename, props.pathname],
  () => {
    if (cmInstance.value) {
      applyLanguageMode(cmInstance.value, props.filename || props.pathname)
    }
  }
)

watch(
  () => props.readOnly,
  (locked) => {
    cmInstance.value?.setOption('readOnly', locked)
  }
)

watch(
  () => props.textDirection,
  (value, oldValue) => {
    if (value !== oldValue && cmInstance.value) {
      setTextDirection(cmInstance.value, value)
    }
  }
)

watch(theme, (nextTheme) => {
  if (!cmInstance.value) return
  if (railscastsThemes.includes(nextTheme)) {
    cmInstance.value.setOption('theme', 'railscasts')
  } else if (oneDarkThemes.includes(nextTheme)) {
    cmInstance.value.setOption('theme', 'one-dark')
  } else {
    cmInstance.value.setOption('theme', 'default')
  }
})

onMounted(() => {
  const container = editorContainerRef.value
  if (!container) return

  const config: Record<string, unknown> = {
    value: props.content,
    lineNumbers: true,
    lineWrapping: wordWrap.value,
    autoCloseBrackets: true,
    styleActiveLine: true,
    readOnly: props.readOnly,
    autofocus: true,
    extraKeys: getSourceExtraKeys(isWindows),
    direction: props.textDirection,
    viewportMargin: 40
  }

  if (railscastsThemes.includes(theme.value)) {
    config.theme = 'railscasts'
  } else if (oneDarkThemes.includes(theme.value)) {
    config.theme = 'one-dark'
  }

  const cm = markRaw(codeMirror(container, config))
  cmInstance.value = cm
  activeTabId = props.tabId
  lastEmittedText = props.content

  applyLanguageMode(cm, props.filename || props.pathname)
  restoreSourceHistory(props.tabId, cm)
  updateCursorMetrics(cm)

  cm.on('changes', () => {
    if (suppressChange) return
    updateCursorMetrics(cm)
    commitContent(cm)
    if (searchVisible.value && searchQuery.value) {
      runSearch(searchQuery.value, searchOptions.value, false)
    }
  })

  cm.on('cursorActivity', () => {
    updateCursorMetrics(cm)
    documentViewChanged()
  })

  registerDocumentView((locked) => {
    cm.setOption('readOnly', locked)
  })

  releaseViewState = registerSourceViewState({
    documentId: () => activeTabId,
    view: { editor: cm, container }
  })

  let measuredWidth = 0
  resizeObserver = new ResizeObserver(([entry]) => {
    if (!entry) return
    const width = entry.contentRect.width
    if (width <= 0 || width === measuredWidth) return
    measuredWidth = width
    cm.refresh()
  })
  resizeObserver.observe(container)

  bus.on('flush-active-editor', flushActiveEditor)
  bus.on('editor-focus', handleFocus)
  bus.on('selectAll', handleSelectAll)
  bus.on('undo', handleUndo)
  bus.on('redo', handleRedo)
  bus.on('file-changed', handleFileChanged)
  bus.on('searchValue', handleSearchValue)
  bus.on('find-action', handleFindAction)
  bus.on('replaceValue', handleReplaceValue)
  bus.on('search-visibility', handleSearchVisibility)
  bus.on('search-focus-editor', handleSearchFocusEditor)
})

onBeforeUnmount(() => {
  const cm = cmInstance.value
  if (cm && activeTabId) {
    commitContent(cm)
    captureSourceHistory(
      activeTabId,
      cm,
      editorStore.tabs.find((tab) => tab.id === activeTabId)?.markdown
    )
  }

  clearSearchMarkers()
  registerDocumentView(null)
  releaseViewState?.()
  resizeObserver?.disconnect()

  bus.off('flush-active-editor', flushActiveEditor)
  bus.off('editor-focus', handleFocus)
  bus.off('selectAll', handleSelectAll)
  bus.off('undo', handleUndo)
  bus.off('redo', handleRedo)
  bus.off('file-changed', handleFileChanged)
  bus.off('searchValue', handleSearchValue)
  bus.off('find-action', handleFindAction)
  bus.off('replaceValue', handleReplaceValue)
  bus.off('search-visibility', handleSearchVisibility)
  bus.off('search-focus-editor', handleSearchFocusEditor)
})
</script>

<style scoped>
.code-editor {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--editorBgColor);
  color: var(--editorColor);
}

.code-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 5px 12px;
  border-bottom: 1px solid var(--editorColor10);
  background: var(--sideBarBgColor);
  font-size: 12px;
  flex-shrink: 0;
  user-select: none;
}

.code-toolbar-group {
  display: flex;
  align-items: center;
  gap: 10px;
}

.code-lang-badge {
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--itemBgColor);
  color: var(--editorColor);
  font-weight: 500;
}

.code-readonly-badge {
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--editorColor10);
  color: var(--editorColor50);
  font-size: 11px;
}

.code-btn {
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid var(--editorColor10);
  border-radius: 4px;
  background: var(--editorBgColor);
  color: var(--editorColor50);
  font-size: 12px;
  cursor: pointer;
}

.code-btn:hover {
  background: var(--floatHoverColor);
  color: var(--editorColor);
}

.code-btn.is-active {
  border-color: var(--themeColor);
  color: var(--themeColor);
}

.code-btn:focus-visible {
  outline: 2px solid var(--themeColor);
  outline-offset: 1px;
}

.code-cursor-info,
.code-lines-info {
  color: var(--editorColor50);
  font-variant-numeric: tabular-nums;
}

.code-editor-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
</style>

<style>
.code-editor .CodeMirror {
  height: 100%;
  background: transparent;
  color: var(--editorColor);
  font-family: var(--codeFontFamily, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: var(--codeFontSize, 14px);
  line-height: 1.6;
}

.code-editor .CodeMirror-gutters {
  background: var(--sideBarBgColor);
  border-right: 1px solid var(--editorColor10);
}

.code-editor .CodeMirror-linenumber {
  color: var(--editorColor50);
}

.code-editor .CodeMirror-activeline-background,
.code-editor .CodeMirror-activeline-gutter {
  background: var(--floatHoverColor);
}

.code-editor .code-search-match {
  background: var(--highlightColor);
}

.code-editor .code-search-match-active {
  background: var(--selectionColor);
  outline: 1px solid var(--themeColor);
}
</style>
