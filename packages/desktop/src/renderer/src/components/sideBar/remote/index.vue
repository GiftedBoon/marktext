<template>
  <div class="side-bar-remote">
    <div class="remote-header">
      <icon-tooltip :content="t('sideBar.search.backToFiles')">
        <button
          type="button"
          class="plain-button"
          :aria-label="t('sideBar.search.backToFiles')"
          @click="emit('back')"
        >
          <el-icon
            :size="18"
            aria-hidden="true"
          >
            <Back />
          </el-icon>
        </button>
      </icon-tooltip>
      <span class="remote-title">{{ t('sideBar.remote.title') }}</span>
      <icon-tooltip :content="t('sideBar.remote.manageServers')">
        <button
          type="button"
          class="plain-button"
          :aria-label="t('sideBar.remote.manageServers')"
          @click="openServerDialog(null)"
        >
          <el-icon
            :size="16"
            aria-hidden="true"
          >
            <Setting />
          </el-icon>
        </button>
      </icon-tooltip>
    </div>

    <div
      v-if="!servers.length && !importableHosts.length"
      class="remote-empty"
    >
      <p>{{ t('sideBar.remote.noServers') }}</p>
      <el-button
        size="small"
        type="primary"
        @click="openServerDialog(null)"
      >
        {{ t('sideBar.remote.addServer') }}
      </el-button>
    </div>

    <template v-else>
      <div class="server-bar">
        <el-select
          :model-value="remoteStore.currentServerId ?? undefined"
          size="small"
          class="server-select"
          :placeholder="t('sideBar.remote.sshConfig.choose')"
          :aria-label="t('sideBar.remote.server')"
          @update:model-value="handleServerChoice"
          @visible-change="refreshConfigHosts"
        >
          <el-option-group
            v-if="servers.length"
            :label="t('sideBar.remote.savedServers')"
          >
            <el-option
              v-for="server of servers"
              :key="server.id"
              :label="server.name"
              :value="server.id"
            >
              <span
                class="status-dot"
                :class="{ online: remoteStore.isConnected(server.id) }"
              />
              {{ server.name }}
            </el-option>
          </el-option-group>
          <el-option-group
            v-if="importableHosts.length"
            :label="t('sideBar.remote.sshConfig.group')"
          >
            <el-option
              v-for="host of importableHosts"
              :key="host.alias"
              class="config-host-option"
              :label="host.alias"
              :value="`${CONFIG_HOST_PREFIX}${host.alias}`"
              :disabled="!!host.unsupportedReason"
              :title="host.unsupportedReason ?? describeConfigHost(t, host)"
            >
              <span class="config-host-alias">{{ host.alias }}</span>
              <span class="config-host-detail">{{ describeConfigHost(t, host) }}</span>
            </el-option>
          </el-option-group>
        </el-select>
        <el-button
          v-if="!remoteStore.isCurrentConnected"
          size="small"
          type="primary"
          :loading="!!remoteStore.connectingId"
          :disabled="!remoteStore.currentServerId"
          @click="connectCurrent"
        >
          {{ t('sideBar.remote.connect') }}
        </el-button>
        <el-button
          v-else
          size="small"
          @click="disconnectCurrent"
        >
          {{ t('sideBar.remote.disconnect') }}
        </el-button>
      </div>

      <remote-bookmarks />

      <remote-browser v-if="remoteStore.isCurrentConnected && remoteStore.currentDirectory" />
      <div
        v-else
        class="remote-empty"
      >
        <p>{{ t('sideBar.remote.notConnectedHint') }}</p>
      </div>
    </template>

    <server-dialog
      v-model="isServerDialogOpen"
      :initial-server-id="dialogServerId"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Back, Setting } from '@element-plus/icons-vue'
import IconTooltip from '@/components/iconTooltip/index.vue'
import { useSshRemoteStore } from '@/store/sshRemote'
import RemoteBookmarks from './bookmarks.vue'
import { describeConfigHost } from './configHostLabel'
import RemoteBrowser from './browser.vue'
import ServerDialog from './serverDialog.vue'

const emit = defineEmits<{ (event: 'back'): void }>()

const { t } = useI18n()
const remoteStore = useSshRemoteStore()
const isServerDialogOpen = ref(false)
const dialogServerId = ref<string | null>(null)

const CONFIG_HOST_PREFIX = 'ssh-config:'

const servers = computed(() => remoteStore.config.servers)
// Already-added hosts appear under saved servers instead.
const importableHosts = computed(() => remoteStore.configHosts.filter((host) => !host.existingServerId))

const handleServerChoice = (value: string): void => {
  if (value.startsWith(CONFIG_HOST_PREFIX)) void remoteStore.connectConfigHost(value.slice(CONFIG_HOST_PREFIX.length))
  else remoteStore.selectServer(value)
}

const refreshConfigHosts = (isOpen: boolean): void => {
  if (isOpen) void remoteStore.loadConfigHosts()
}

onMounted(() => {
  void remoteStore.initialize()
})

// A session opened from another window (or before a reload) has no browsed directory here yet;
// connecting again reuses that session and returns its starting directory.
watch(
  () => [remoteStore.currentServerId, remoteStore.isCurrentConnected, remoteStore.currentDirectory] as const,
  ([serverId, isConnected, directory]) => {
    if (serverId && isConnected && !directory) void remoteStore.connect(serverId)
  },
  { immediate: true }
)

const openServerDialog = (serverId: string | null): void => {
  dialogServerId.value = serverId
  isServerDialogOpen.value = true
}

const connectCurrent = (): void => {
  if (remoteStore.currentServerId) void remoteStore.connect(remoteStore.currentServerId)
}

const disconnectCurrent = (): void => {
  if (remoteStore.currentServerId) void remoteStore.disconnect(remoteStore.currentServerId)
}
</script>

<style scoped>
.side-bar-remote {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.remote-header {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  padding: 4px 8px;
}

.remote-header button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 4px;
  color: var(--sideBarIconColor);
}

.remote-header button:hover {
  background: var(--sideBarItemHoverBgColor);
}

.remote-title {
  flex: 1;
  padding-left: 4px;
  font-size: 13px;
}

.server-bar {
  display: flex;
  gap: 6px;
  padding: 2px 12px 6px;
}

.server-select {
  flex: 1;
  min-width: 0;
}

.config-host-option {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.config-host-alias {
  flex-shrink: 0;
}

.config-host-detail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.status-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 6px;
  border-radius: 50%;
  background: var(--el-text-color-placeholder);
  vertical-align: middle;
}

.status-dot.online {
  background: var(--el-color-success);
}

.remote-empty {
  padding: 12px 16px;
  font-size: 12px;
  color: var(--sideBarTextColor, var(--sideBarColor));
  opacity: 0.8;
}
</style>
