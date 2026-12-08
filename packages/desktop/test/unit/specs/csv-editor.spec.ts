import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../../../static/locales/en.json'

vi.hoisted(() => {
  const w = globalThis as unknown as {
    window: {
      path?: unknown
      electron?: unknown
      fileUtils?: unknown
    }
  }
  w.window.path = {
    sep: '/',
    dirname: (p: string) => p.split('/').slice(0, -1).join('/'),
    basename: (p: string) => p.split('/').pop() ?? ''
  }
  w.window.electron = {
    ipcRenderer: { send: vi.fn(), on: vi.fn(() => () => {}), invoke: vi.fn() },
    clipboard: { writeText: vi.fn().mockResolvedValue(true) }
  }
  w.window.fileUtils = {
    hasCsvExtension: (name: string) => name.toLowerCase().endsWith('.csv'),
    hasMarkdownExtension: (name: string) => name.toLowerCase().endsWith('.md'),
    hasSupportedDocumentExtension: (name: string) =>
      name.toLowerCase().endsWith('.md') || name.toLowerCase().endsWith('.csv'),
    isSamePathSync: (a: string, b: string) => a === b
  }
})

vi.mock('@/components/search/index.vue', () => ({
  default: { name: 'EditorSearch', render: () => null }
}))

import CsvEditor from '@/components/editorWithTabs/csvEditor.vue'
import { clearCsvTabStates } from '@/components/editorWithTabs/csvState'
import { useEditorStore } from '@/store/editor'
import { createDocumentState } from '@/store/help'
import bus from '@/bus'

// Stub ResizeObserver for jsdom.
class MockResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

describe('CsvEditor component', () => {
  let host: HTMLDivElement
  let app: App<Element> | null = null

  beforeEach(() => {
    clearCsvTabStates()
    ;(globalThis as unknown as { ResizeObserver: typeof MockResizeObserver }).ResizeObserver =
      MockResizeObserver

    const w = globalThis as unknown as {
      window: {
        electron?: unknown
        fileUtils?: unknown
        path?: unknown
      }
    }
    w.window.electron = {
      ipcRenderer: { send: vi.fn(), on: vi.fn(() => () => {}), invoke: vi.fn() },
      clipboard: { writeText: vi.fn().mockResolvedValue(true) }
    }
    w.window.fileUtils = {
      hasCsvExtension: (name: string) => name.toLowerCase().endsWith('.csv'),
      hasMarkdownExtension: (name: string) => name.toLowerCase().endsWith('.md'),
      hasSupportedDocumentExtension: (name: string) =>
        name.toLowerCase().endsWith('.md') || name.toLowerCase().endsWith('.csv'),
      isSamePathSync: (a: string, b: string) => a === b
    }
    w.window.path = {
      sep: '/',
      dirname: (p: string) => p.split('/').slice(0, -1).join('/'),
      basename: (p: string) => p.split('/').pop() ?? ''
    }

    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    app?.unmount()
    app = null
    host.remove()
  })

  const mountCsvEditor = async(initial: { content: string; readOnly?: boolean; filename?: string }) => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      messages: { en }
    })

    const editorStore = useEditorStore()
    const tab = createDocumentState(
      {
        filename: initial.filename ?? 'data.csv',
        pathname: `/tmp/${initial.filename ?? 'data.csv'}`,
        markdown: initial.content,
        readOnly: initial.readOnly ?? false,
        trimTrailingNewline: 2
      },
      'csv-tab-1'
    )
    editorStore.tabs = [tab]
    editorStore.currentFile = tab
    editorStore.updateTabIdToIndex()

    const contentRef = ref(initial.content)
    const readOnlyRef = ref(initial.readOnly ?? false)

    const changeSpy = vi.spyOn(editorStore, 'LISTEN_FOR_CONTENT_CHANGE').mockImplementation((payload) => {
      tab.markdown = payload.markdown
      tab.isSaved = false
      contentRef.value = payload.markdown
    })

    app = createApp({
      render: () =>
        h(CsvEditor, {
          content: contentRef.value,
          tabId: tab.id,
          readOnly: readOnlyRef.value,
          filename: tab.filename,
          textDirection: 'ltr'
        })
    })
    app.use(pinia)
    app.use(i18n)
    app.mount(host)
    await nextTick()

    return { tab, contentRef, readOnlyRef, changeSpy }
  }

  it('renders CSV headers and rows, sorts columns, and filters rows', async() => {
    await mountCsvEditor({
      content: 'Name,Score\nCharlie,10\nAlice,2\nBob,30'
    })

    const headers = [...host.querySelectorAll('thead th.csv-header-cell .csv-header-title')].map(
      (el) => el.textContent
    )
    expect(headers).toEqual(['Name', 'Score'])

    const getFirstCol = () =>
      [...host.querySelectorAll('tbody tr.csv-data-row td:nth-child(2) .csv-cell-text')].map(
        (el) => el.textContent
      )
    expect(getFirstCol()).toEqual(['Charlie', 'Alice', 'Bob'])

    // Click Score header button to sort numerically ascending.
    const scoreSortBtn = host.querySelectorAll<HTMLButtonElement>('thead th.csv-header-cell .csv-sort-button')[1]
    if (!scoreSortBtn) throw new Error('Missing score sort button')
    scoreSortBtn.click()
    await nextTick()
    expect(getFirstCol()).toEqual(['Alice', 'Charlie', 'Bob'])
    expect(scoreSortBtn.closest('th')?.getAttribute('aria-sort')).toBe('ascending')

    // Filter rows by "bob".
    const filterInput = host.querySelector<HTMLInputElement>('.csv-filter-input')
    if (!filterInput) throw new Error('Missing filter input')
    filterInput.value = 'bob'
    filterInput.dispatchEvent(new Event('input'))
    await nextTick()
    expect(getFirstCol()).toEqual(['Bob'])
  })

  it('edits a cell inline, commits CSV output, and supports undo/redo', async() => {
    const { contentRef } = await mountCsvEditor({
      content: 'Name,Role\nAlice,Engineer'
    })

    const cell = host.querySelectorAll<HTMLTableCellElement>('tbody tr.csv-data-row td')[1]
    if (!cell) throw new Error('Missing editable cell')
    cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await nextTick()

    const editorInput = host.querySelector<HTMLTextAreaElement>('textarea.csv-cell-editor')
    expect(editorInput).not.toBeNull()
    if (!editorInput) return
    editorInput.value = 'Staff, Engineer'
    editorInput.dispatchEvent(new Event('input'))
    editorInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await nextTick()

    expect(contentRef.value).toBe('Name,Role\nAlice,"Staff, Engineer"')

    // Undo restores previous CSV content.
    bus.emit('undo')
    await nextTick()
    expect(contentRef.value).toBe('Name,Role\nAlice,Engineer')

    // Redo reapplies edit.
    bus.emit('redo')
    await nextTick()
    expect(contentRef.value).toBe('Name,Role\nAlice,"Staff, Engineer"')
  })

  it('prevents mutations in read-only mode while allowing sorting and filtering', async() => {
    const { changeSpy } = await mountCsvEditor({
      content: 'Key,Val\nb,2\na,1',
      readOnly: true
    })

    expect(host.querySelector('.csv-readonly-badge')).not.toBeNull()
    const cell = host.querySelector<HTMLTableCellElement>('tbody tr.csv-data-row td')
    if (!cell) throw new Error('Missing data cell')
    cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await nextTick()
    expect(host.querySelector('textarea.csv-cell-editor')).toBeNull()
    expect(changeSpy).not.toHaveBeenCalled()

    // Sorting still works in read-only mode without dirtying the file.
    const keySortBtn = host.querySelector<HTMLButtonElement>('thead th.csv-header-cell .csv-sort-button')
    if (!keySortBtn) throw new Error('Missing sort button')
    keySortBtn.click()
    await nextTick()
    const firstCol = [...host.querySelectorAll('tbody tr.csv-data-row td:nth-child(2) .csv-cell-text')].map(
      (el) => el.textContent
    )
    expect(firstCol).toEqual(['a', 'b'])
    expect(changeSpy).not.toHaveBeenCalled()
  })

  it('appends rows and columns and finds/replaces via the search bus', async() => {
    const { contentRef } = await mountCsvEditor({
      content: 'Item,Status\nTask1,todo\nTask2,todo'
    })

    const toolbarButtons = [...host.querySelectorAll<HTMLButtonElement>('.csv-toolbar-actions .csv-btn')]
    const addRowBtn = toolbarButtons.find((btn) => btn.textContent?.includes('Row'))
    if (!addRowBtn) throw new Error('Missing add row button')
    addRowBtn.click()
    await nextTick()
    expect(contentRef.value).toBe('Item,Status\nTask1,todo\nTask2,todo\n,')

    bus.emit('search-visibility', true)
    bus.emit('searchValue', { value: 'todo', opt: { selectHighlight: true } })
    await nextTick()
    expect(host.querySelectorAll('.csv-data-cell.is-match')).toHaveLength(2)

    bus.emit('replaceValue', { value: 'done', opt: { isSingle: false } })
    await nextTick()
    expect(contentRef.value).toBe('Item,Status\nTask1,done\nTask2,done\n,')
  })
})
