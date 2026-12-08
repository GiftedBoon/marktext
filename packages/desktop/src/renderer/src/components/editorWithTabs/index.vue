<template>
  <div
    class="editor-with-tabs"
    :style="{ 'max-width': `calc(100vw - ${effectiveSideBarWidth}px)`, '--editor-min-width': `${MIN_EDITOR_WIDTH}px` }"
  >
    <tabs v-show="showTabBar" />
    <div class="container">
      <document-outline v-if="documentKind === 'markdown'" />
      <div class="document-body">
        <csv-editor
          v-if="documentKind === 'csv' && !sourceCode"
          :content="markdown"
          :tab-id="currentFile?.id ?? ''"
          :read-only="!!currentFile?.readOnly"
          :filename="currentFile?.filename ?? ''"
          :text-direction="textDirection"
        />
        <code-editor
          v-if="documentKind === 'code'"
          :content="markdown"
          :tab-id="currentFile?.id ?? ''"
          :read-only="!!currentFile?.readOnly"
          :filename="currentFile?.filename ?? ''"
          :pathname="currentFile?.pathname ?? ''"
          :text-direction="textDirection"
        />
        <editor
          v-if="documentKind === 'markdown'"
          :markdown="markdown"
          :cursor="cursor"
          :text-direction="textDirection"
          :platform="platform"
        />
        <source-code
          v-if="sourceCode && documentKind !== 'code'"
          :markdown="markdown"
          :muya-index-cursor="muyaIndexCursor"
          :text-direction="textDirection"
        />
      </div>
    </div>
    <tab-notifications />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useEditorStore } from '@/store/editor'
import { useLayoutStore } from '@/store/layout'
import { resolveDocumentKind } from '@/util/fileType'
import { MIN_EDITOR_WIDTH } from '@/util/editorLayout'
import { storeToRefs } from 'pinia'
import DocumentOutline from './outline.vue'
import Tabs from './tabs.vue'
import Editor from './editor.vue'
import CsvEditor from './csvEditor.vue'
import CodeEditor from './codeEditor.vue'
import SourceCode from './sourceCode.vue'
import TabNotifications from './notifications.vue'

defineProps<{
  markdown: string
  // Tab cursor payloads cross the store boundary as unknown.
  cursor: unknown
  muyaIndexCursor?: unknown
  sourceCode: boolean
  showTabBar: boolean
  textDirection: string
  platform: string
}>()

const { effectiveSideBarWidth } = storeToRefs(useLayoutStore())
const { currentFile } = storeToRefs(useEditorStore())
const documentKind = computed(() =>
  resolveDocumentKind(currentFile.value?.filename || currentFile.value?.pathname || '')
)
</script>

<style scoped>
.editor-with-tabs {
  position: relative;
  height: 100%;
  flex: 1;
  min-width: 0;
  container-type: inline-size;
  display: flex;
  flex-direction: column;

  overflow: hidden;
  background: var(--editorBgColor);
  & > .container {
    display: flex;
    position: relative;
    min-height: 0;
    flex: 1;
    overflow-x: auto;
    overflow-y: hidden;
  }
}
.document-body {
  flex: 1;
  min-width: var(--editor-min-width);
  container-type: inline-size;
  height: 100%;
  overflow: hidden;
}
.container:has(.is-resizing) {
  cursor: col-resize;
  user-select: none;
}
</style>
