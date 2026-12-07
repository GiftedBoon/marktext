<template>
  <div
    v-if="bookmarks.length"
    class="remote-bookmarks"
    role="list"
    :aria-label="t('sideBar.remote.bookmarks.title')"
  >
    <el-tag
      v-for="bookmark of bookmarks"
      :key="bookmark.id"
      class="bookmark-tag"
      :class="{ disconnected: !remoteStore.isConnected(bookmark.serverId) }"
      role="listitem"
      size="small"
      closable
      :disable-transitions="true"
      :title="tooltipFor(bookmark)"
      @click="remoteStore.openBookmark(bookmark)"
      @close="removeBookmark(bookmark)"
      @contextmenu.prevent="renameBookmark(bookmark)"
    >
      {{ bookmark.label }}
    </el-tag>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ElMessageBox } from 'element-plus'
import { useI18n } from 'vue-i18n'
import type { SshBookmark } from '@shared/types/ssh'
import { useSshRemoteStore } from '@/store/sshRemote'
import { promptBookmarkLabel } from './bookmarkPrompt'

const { t } = useI18n()
const remoteStore = useSshRemoteStore()

const bookmarks = computed(() => remoteStore.config.bookmarks)

const serverName = (serverId: string): string =>
  remoteStore.config.servers.find((server) => server.id === serverId)?.name ?? ''

const tooltipFor = (bookmark: SshBookmark): string =>
  t('sideBar.remote.bookmarks.tooltip', { server: serverName(bookmark.serverId), path: bookmark.path })

const renameBookmark = async(bookmark: SshBookmark): Promise<void> => {
  const label = await promptBookmarkLabel(t, bookmark.label)
  if (label === null) return
  await remoteStore.saveBookmark({ ...bookmark, label })
}

const removeBookmark = async(bookmark: SshBookmark): Promise<void> => {
  try {
    await ElMessageBox.confirm(
      t('sideBar.remote.bookmarks.deleteConfirm', { label: bookmark.label }),
      t('sideBar.remote.bookmarks.title'),
      { type: 'warning', confirmButtonText: t('sideBar.remote.delete'), cancelButtonText: t('dialog.cancel') }
    )
  } catch {
    return
  }
  await remoteStore.deleteBookmark(bookmark.id)
}
</script>

<style scoped>
.remote-bookmarks {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px 12px 6px;
  max-height: 96px;
  overflow-y: auto;
}

.bookmark-tag {
  cursor: pointer;
  max-width: 100%;
}

.bookmark-tag :deep(.el-tag__content) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bookmark-tag.disconnected {
  opacity: 0.7;
}
</style>
