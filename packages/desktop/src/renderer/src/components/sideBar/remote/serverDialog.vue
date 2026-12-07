<template>
  <el-dialog
    :model-value="modelValue"
    :title="t('sideBar.remote.manageServers')"
    width="520px"
    append-to-body
    :close-on-click-modal="false"
    @update:model-value="emit('update:modelValue', $event)"
    @closed="closeSubviews"
  >
    <div
      v-if="isImporting"
      class="config-host-list"
    >
      <p class="hint">
        {{ t('sideBar.remote.sshConfig.hint') }}
      </p>
      <p
        v-if="!remoteStore.configHosts.length"
        class="empty"
      >
        {{ t('sideBar.remote.sshConfig.empty') }}
      </p>
      <div
        v-for="host of remoteStore.configHosts"
        :key="host.alias"
        class="server-row"
      >
        <div class="server-info">
          <div class="server-name">
            {{ host.alias }}
          </div>
          <div
            class="server-address"
            :title="host.unsupportedReason ?? describeConfigHost(t, host)"
          >
            {{ host.unsupportedReason ?? describeConfigHost(t, host) }}
          </div>
        </div>
        <el-tag
          v-if="host.existingServerId"
          size="small"
          type="info"
        >
          {{ t('sideBar.remote.sshConfig.added') }}
        </el-tag>
        <el-button
          v-else
          size="small"
          type="primary"
          plain
          :disabled="!!host.unsupportedReason"
          @click="importHost(host.alias)"
        >
          {{ t('sideBar.remote.sshConfig.import') }}
        </el-button>
      </div>
    </div>

    <div
      v-else-if="!editing"
      class="server-list"
    >
      <p
        v-if="!servers.length"
        class="empty"
      >
        {{ t('sideBar.remote.noServers') }}
      </p>
      <div
        v-for="server of servers"
        :key="server.id"
        class="server-row"
      >
        <div class="server-info">
          <div class="server-name">
            {{ server.name }}
          </div>
          <div class="server-address">
            {{ server.username }}@{{ server.host }}:{{ server.port }}
            <span v-if="server.jumpServerId">
              · {{ t('sideBar.remote.form.via', { name: serverName(server.jumpServerId) }) }}
            </span>
          </div>
        </div>
        <el-button
          size="small"
          @click="startEdit(server)"
        >
          {{ t('sideBar.remote.edit') }}
        </el-button>
        <el-button
          size="small"
          type="danger"
          plain
          @click="removeServer(server)"
        >
          {{ t('sideBar.remote.delete') }}
        </el-button>
      </div>
    </div>

    <el-form
      v-else
      ref="formRef"
      :model="editing"
      :rules="rules"
      label-width="120px"
      size="small"
      @submit.prevent
    >
      <el-form-item
        :label="t('sideBar.remote.form.name')"
        prop="name"
      >
        <el-input v-model="editing.name" />
      </el-form-item>
      <el-form-item
        :label="t('sideBar.remote.form.host')"
        prop="host"
      >
        <div class="host-row">
          <el-input
            v-model="editing.host"
            placeholder="example.com"
          />
          <el-input-number
            v-model="editing.port"
            :min="1"
            :max="65535"
            :controls="false"
            class="port-input"
            :aria-label="t('sideBar.remote.form.port')"
          />
        </div>
      </el-form-item>
      <el-form-item
        :label="t('sideBar.remote.form.username')"
        prop="username"
      >
        <el-input v-model="editing.username" />
      </el-form-item>
      <el-form-item :label="t('sideBar.remote.form.authMethod')">
        <el-radio-group v-model="editing.authMethod">
          <el-radio value="password">
            {{ t('sideBar.remote.form.authPassword') }}
          </el-radio>
          <el-radio value="privateKey">
            {{ t('sideBar.remote.form.authPrivateKey') }}
          </el-radio>
          <el-radio value="agent">
            {{ t('sideBar.remote.form.authAgent') }}
          </el-radio>
        </el-radio-group>
      </el-form-item>
      <template v-if="editing.authMethod === 'password'">
        <el-form-item :label="t('sideBar.remote.form.password')">
          <el-input
            v-model="editing.password"
            type="password"
            show-password
            autocomplete="off"
            :disabled="editing.forgetPassword"
            :placeholder="editing.hasPassword ? t('sideBar.remote.form.secretSaved') : t('sideBar.remote.form.secretOptional')"
          />
          <el-checkbox
            v-if="editing.hasPassword"
            v-model="editing.forgetPassword"
          >
            {{ t('sideBar.remote.form.forgetSecret') }}
          </el-checkbox>
        </el-form-item>
      </template>
      <template v-if="editing.authMethod === 'privateKey'">
        <el-form-item
          :label="t('sideBar.remote.form.privateKey')"
          prop="privateKeyPath"
        >
          <div class="host-row">
            <el-input
              v-model="editing.privateKeyPath"
              placeholder="~/.ssh/id_ed25519"
            />
            <el-button @click="choosePrivateKey">
              {{ t('sideBar.remote.form.browse') }}
            </el-button>
          </div>
        </el-form-item>
        <el-form-item :label="t('sideBar.remote.form.passphrase')">
          <el-input
            v-model="editing.passphrase"
            type="password"
            show-password
            autocomplete="off"
            :disabled="editing.forgetPassphrase"
            :placeholder="editing.hasPassphrase ? t('sideBar.remote.form.secretSaved') : t('sideBar.remote.form.secretOptional')"
          />
          <el-checkbox
            v-if="editing.hasPassphrase"
            v-model="editing.forgetPassphrase"
          >
            {{ t('sideBar.remote.form.forgetSecret') }}
          </el-checkbox>
        </el-form-item>
      </template>
      <el-form-item
        v-if="editing.authMethod !== 'password'"
        :label="t('sideBar.remote.form.agentSocket')"
      >
        <el-input
          v-model="editing.agentSocketPath"
          :placeholder="t('sideBar.remote.form.agentSocketHint')"
        />
      </el-form-item>
      <el-form-item :label="t('sideBar.remote.form.defaultDirectory')">
        <el-input
          v-model="editing.defaultDirectory"
          :placeholder="t('sideBar.remote.form.defaultDirectoryHint')"
        />
      </el-form-item>
      <el-form-item :label="t('sideBar.remote.form.jumpHost')">
        <el-select
          v-model="editing.jumpServerId"
          clearable
          :placeholder="t('sideBar.remote.form.noJumpHost')"
        >
          <el-option
            v-for="server of jumpCandidates"
            :key="server.id"
            :label="server.name"
            :value="server.id"
          />
        </el-select>
      </el-form-item>
    </el-form>

    <template #footer>
      <template v-if="isImporting">
        <el-button @click="isImporting = false">
          {{ t('sideBar.remote.back') }}
        </el-button>
      </template>
      <template v-else-if="!editing">
        <el-button @click="openImport">
          {{ t('sideBar.remote.sshConfig.importFrom') }}
        </el-button>
        <el-button
          type="primary"
          @click="startEdit(null)"
        >
          {{ t('sideBar.remote.addServer') }}
        </el-button>
      </template>
      <template v-else>
        <el-button @click="editing = null">
          {{ t('dialog.cancel') }}
        </el-button>
        <el-button
          type="primary"
          :loading="isSaving"
          @click="submit"
        >
          {{ t('sideBar.remote.save') }}
        </el-button>
      </template>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { useI18n } from 'vue-i18n'
import type { SshServerInput, SshServerView } from '@shared/types/ssh'
import { useSshRemoteStore } from '@/store/sshRemote'
import { describeConfigHost } from './configHostLabel'
import { createServerDraft, draftToInput, type ServerDraft } from './serverDraft'

const props = defineProps<{ modelValue: boolean; initialServerId?: string | null }>()
const emit = defineEmits<{ (event: 'update:modelValue', value: boolean): void }>()

const { t } = useI18n()
const remoteStore = useSshRemoteStore()
const formRef = ref<FormInstance>()
const editing = ref<ServerDraft | null>(null)
const isSaving = ref(false)
const isImporting = ref(false)

const servers = computed(() => remoteStore.config.servers)
const jumpCandidates = computed(() => servers.value.filter((server) => server.id !== editing.value?.id))

const required = (key: string) => ({ required: true, message: t(key), trigger: 'blur' })
const rules = computed<FormRules>(() => ({
  name: [required('sideBar.remote.form.nameRequired')],
  host: [required('sideBar.remote.form.hostRequired')],
  username: [required('sideBar.remote.form.usernameRequired')],
  privateKeyPath: [required('sideBar.remote.form.privateKeyRequired')]
}))

const serverName = (serverId: string): string =>
  servers.value.find((server) => server.id === serverId)?.name ?? ''

const startEdit = (server: SshServerView | null): void => {
  isImporting.value = false
  editing.value = createServerDraft(server)
}

const closeSubviews = (): void => {
  editing.value = null
  isImporting.value = false
}

const openImport = (): void => {
  isImporting.value = true
  void remoteStore.loadConfigHosts()
}

/** Imports the host, then opens it for editing so a default directory can be set. */
const importHost = async(alias: string): Promise<void> => {
  const serverId = await remoteStore.importConfigHost(alias)
  const server = servers.value.find((item) => item.id === serverId)
  if (server) startEdit(server)
}

watch(
  () => props.modelValue,
  (isOpen) => {
    if (!isOpen) return
    const initial = servers.value.find((server) => server.id === props.initialServerId)
    editing.value = initial ? createServerDraft(initial) : servers.value.length ? null : createServerDraft(null)
  }
)

const choosePrivateKey = async(): Promise<void> => {
  const chosen = await window.electron.ipcRenderer.invoke('mt::ssh::choose-private-key')
  if (chosen && editing.value) editing.value.privateKeyPath = chosen
}

const submit = async(): Promise<void> => {
  const draft = editing.value
  if (!draft || !formRef.value) return
  const isValid = await formRef.value.validate().catch(() => false)
  if (!isValid) return
  const input: SshServerInput = draftToInput(draft)
  isSaving.value = true
  try {
    const result = await remoteStore.saveServer(input)
    if (result.ok) editing.value = null
  } finally {
    isSaving.value = false
  }
}

const removeServer = async(server: SshServerView): Promise<void> => {
  try {
    await ElMessageBox.confirm(
      t('sideBar.remote.deleteServerConfirm', { name: server.name }),
      t('sideBar.remote.manageServers'),
      { type: 'warning', confirmButtonText: t('sideBar.remote.delete'), cancelButtonText: t('dialog.cancel') }
    )
  } catch {
    return
  }
  await remoteStore.deleteServer(server.id)
}
</script>

<style scoped>
.hint {
  margin-top: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.config-host-list .empty,
.server-list .empty {
  color: var(--el-text-color-secondary);
}

.server-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.server-info {
  flex: 1;
  min-width: 0;
}

.server-name {
  font-weight: 600;
}

.server-address {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.host-row {
  display: flex;
  gap: 6px;
  width: 100%;
}

.port-input {
  width: 90px;
  flex-shrink: 0;
}
</style>
