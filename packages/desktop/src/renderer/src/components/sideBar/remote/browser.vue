<template>
  <div class="remote-browser">
    <div class="path-bar">
      <button
        type="button"
        class="plain-button"
        :title="t('sideBar.remote.browser.up')"
        :aria-label="t('sideBar.remote.browser.up')"
        :disabled="remoteStore.currentDirectory === '/'"
        @click="remoteStore.navigateUp()"
      >
        <el-icon :size="14">
          <Top />
        </el-icon>
      </button>
      <button
        type="button"
        class="plain-button"
        :title="t('sideBar.remote.browser.home')"
        :aria-label="t('sideBar.remote.browser.home')"
        @click="remoteStore.navigateHome()"
      >
        <el-icon :size="14">
          <HomeFilled />
        </el-icon>
      </button>
      <input
        v-model="pathInput"
        type="text"
        class="path-input"
        spellcheck="false"
        :aria-label="t('sideBar.remote.browser.path')"
        @keydown.enter="goToTypedPath"
        @blur="pathInput = remoteStore.currentDirectory"
      >
      <button
        type="button"
        class="plain-button"
        :title="t('sideBar.remote.browser.refresh')"
        :aria-label="t('sideBar.remote.browser.refresh')"
        @click="remoteStore.refresh()"
      >
        <el-icon :size="14">
          <Refresh />
        </el-icon>
      </button>
      <button
        type="button"
        class="plain-button"
        :title="t('sideBar.remote.bookmarks.add')"
        :aria-label="t('sideBar.remote.bookmarks.add')"
        @click="addBookmark(remoteStore.currentDirectory)"
      >
        <el-icon :size="14">
          <Star />
        </el-icon>
      </button>
    </div>
    <div class="tree-container">
      <el-tree
        :key="treeKey"
        lazy
        :load="loadNode"
        :props="TREE_PROPS"
        node-key="path"
        :indent="12"
        :empty-text="t('sideBar.remote.browser.empty')"
        @node-click="handleNodeClick"
      >
        <template #default="{ data }">
          <div
            class="remote-node"
            :class="{ unsupported: !data.isDirectory && !data.isSupported }"
            :title="data.path"
          >
            <el-icon
              class="remote-node-icon"
              :size="14"
            >
              <Folder v-if="data.isDirectory" />
              <Grid v-else-if="data.isCsv" />
              <EditPen v-else-if="data.isCode" />
              <Document v-else />
            </el-icon>
            <span class="node-name">{{ data.name }}</span>
            <span
              v-if="data.isDirectory"
              class="node-actions"
            >
              <button
                type="button"
                class="plain-button"
                :title="t('sideBar.remote.browser.enter')"
                :aria-label="t('sideBar.remote.browser.enter')"
                @click.stop="remoteStore.navigate(data.path)"
              >
                <el-icon :size="12"><Right /></el-icon>
              </button>
              <button
                type="button"
                class="plain-button"
                :title="t('sideBar.remote.bookmarks.add')"
                :aria-label="t('sideBar.remote.bookmarks.add')"
                @click.stop="addBookmark(data.path)"
              >
                <el-icon :size="12"><Star /></el-icon>
              </button>
            </span>
          </div>
        </template>
      </el-tree>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Document, EditPen, Folder, Grid, HomeFilled, Refresh, Right, Star, Top } from '@element-plus/icons-vue'
import type { SshRemoteEntry } from '@shared/types/ssh'
import { isCodeFilename, isCsvFilename, isSupportedDocumentFilename } from '@/util/fileType'
import { useSshRemoteStore } from '@/store/sshRemote'
import { promptBookmarkLabel } from './bookmarkPrompt'

interface RemoteTreeNode extends SshRemoteEntry {
  isLeaf: boolean
  isSupported: boolean
  isCsv: boolean
  isCode: boolean
}

const TREE_PROPS = { label: 'name', isLeaf: 'isLeaf' }

const { t } = useI18n()
const remoteStore = useSshRemoteStore()
const pathInput = ref(remoteStore.currentDirectory)

const treeKey = computed(
  () => `${remoteStore.currentServerId}:${remoteStore.currentDirectory}:${remoteStore.treeRevision}`
)

watch(
  () => remoteStore.currentDirectory,
  (directory) => {
    pathInput.value = directory
  }
)

const toTreeNode = (entry: SshRemoteEntry): RemoteTreeNode => ({
  ...entry,
  isLeaf: !entry.isDirectory,
  isSupported: !entry.isDirectory && isSupportedDocumentFilename(entry.name),
  isCsv: !entry.isDirectory && isCsvFilename(entry.name),
  isCode: !entry.isDirectory && isCodeFilename(entry.name)
})

const loadNode = (
  node: { level: number; data: unknown },
  resolve: (children: RemoteTreeNode[]) => void
): void => {
  const directory = node.level === 0 ? remoteStore.currentDirectory : (node.data as RemoteTreeNode).path
  if (!directory) {
    resolve([])
    return
  }
  void remoteStore.listDirectory(directory).then((entries) => resolve(entries.map(toTreeNode)))
}

const handleNodeClick = (data: RemoteTreeNode): void => {
  if (data.isSupported) void remoteStore.openFile(data)
}

const goToTypedPath = (): void => {
  const typed = pathInput.value.trim()
  if (typed.startsWith('/')) remoteStore.navigate(typed)
  else pathInput.value = remoteStore.currentDirectory
}

const addBookmark = async(directory: string): Promise<void> => {
  const serverId = remoteStore.currentServerId
  if (!serverId || !directory) return
  const defaultLabel = directory.split('/').filter(Boolean).pop() ?? '/'
  const label = await promptBookmarkLabel(t, defaultLabel)
  if (label === null) return
  await remoteStore.saveBookmark({ id: '', label, serverId, path: directory })
}
</script>

<style scoped>
.remote-browser {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}

.path-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px 8px 6px;
}

.path-bar button,
.node-actions button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 4px;
  color: var(--sideBarIconColor);
  flex-shrink: 0;
}

.path-bar button:hover:not(:disabled),
.node-actions button:hover {
  background: var(--sideBarItemHoverBgColor);
}

.path-bar button:disabled {
  opacity: 0.4;
}

.path-input {
  flex: 1;
  min-width: 0;
  height: 22px;
  padding: 0 6px;
  font-size: 12px;
  color: var(--sideBarColor);
  background: transparent;
  border: 1px solid var(--itemBgColor);
  border-radius: 3px;
  outline: none;
}

.path-input:focus {
  border-color: var(--focusColor);
}

.tree-container {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.tree-container :deep(.el-tree) {
  --el-tree-node-hover-bg-color: var(--sideBarItemHoverBgColor);
  --el-tree-text-color: var(--sideBarColor);
  background: transparent;
  color: var(--sideBarColor);
}

.tree-container :deep(.el-tree-node__content) {
  height: 26px;
}

.remote-node {
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
  padding-right: 8px;
  font-size: 13px;
}

.remote-node.unsupported {
  opacity: 0.5;
  cursor: default;
}

.remote-node-icon {
  flex-shrink: 0;
  margin-right: 4px;
  color: var(--sideBarIconColor);
}

.node-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-actions {
  display: none;
  gap: 2px;
}

.remote-node:hover .node-actions,
.remote-node:focus-within .node-actions {
  display: flex;
}
</style>
