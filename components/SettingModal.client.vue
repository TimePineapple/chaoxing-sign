<script setup lang="ts">
import { defaultSetting } from '~/constants/setting'
import { signTypeMap } from '~/constants/cx'
import type { Setting } from '~/types/account'
import { readSavedMapPoint } from '~/utils/baiduMap.client'

const props = defineProps<{
  show: boolean
  uid: string
  setting: Setting
}>()

const emit = defineEmits<{
  (e: 'update:show', show: boolean): void
}>()

const saving = ref(false)
const removing = ref(false)
const locationPickerOpen = ref(false)
const locationPickerButton = ref<{ $el: HTMLButtonElement } | null>(null)
const accountStore = useAccountStore()

const show = computed({
  get() {
    return props.show
  },
  set(show: boolean) {
    emit('update:show', show)
  },
})

const form = ref(copySetting(props.setting))
const savedPoint = computed(() => readSavedMapPoint(form.value.location))

function copySetting(setting: Setting): Setting {
  return {
    ...setting,
    signType: [...setting.signType],
    location: { ...setting.location },
  }
}

async function handleSave() {
  saving.value = true
  await accountStore.updateSetting(props.uid, copySetting(form.value)).finally(() => {
    saving.value = false
  })
}

async function handleLogout() {
  removing.value = true
  await accountStore.logout(props.uid).finally(() => {
    removing.value = false
  })
  show.value = false
}

function handleReset() {
  form.value = copySetting(defaultSetting)
}

function setLocation(location: Setting['location']) {
  if (show.value && locationPickerOpen.value)
    form.value.location = location
}

watch([show, () => props.uid], ([value]) => {
  locationPickerOpen.value = false
  if (value)
    form.value = copySetting(props.setting)
})

watch(locationPickerOpen, (opened) => {
  if (!opened && show.value)
    locationPickerButton.value?.$el.focus({ preventScroll: true })
}, { flush: 'post' })
</script>

<template>
  <n-modal
    v-model:show="show"
    :mask-closable="false"
    :close-on-esc="!locationPickerOpen"
    title="设置"
    preset="card"
    :auto-focus="false"
    :closable="false"
    class="mobile-sheet setting-sheet"
  >
    <template #header-extra>
      <button class="icon-button" type="button" aria-label="关闭设置" @click="show = false"><Icon name="ant-design:close-circle-outlined" /></button>
    </template>
    <n-spin :show="saving">
      <n-form
        :model="form"
        label-placement="top"
        label-width="auto"
        require-mark-placement="right-hanging"
        :show-feedback="false"
        size="medium"
      >
        <n-form-item label="签到延迟" path="delay">
          <n-input-number
            v-model:value="form.delay"
            placeholder=""
            :min="0"
            :step="100"
            :max="10000"
          />
        </n-form-item>
        <n-divider />
        <n-form-item label="签到位置" path="location">
          <div class="setting-location">
            <p>{{ form.location.text || (savedPoint ? '未记录地址' : '未设置') }}</p>
            <n-text v-if="savedPoint" depth="3">
              经度 {{ form.location.longitude }}，纬度 {{ form.location.latitude }}
            </n-text>
            <n-button ref="locationPickerButton" block :disabled="saving" @click="locationPickerOpen = true">
              <template #icon><Icon name="material-symbols:add-location-outline-rounded" /></template>
              百度地图选点
            </n-button>
          </div>
        </n-form-item>
        <!-- <n-form-item label="拍照签到" path="photo">
        <div />
      </n-form-item> -->
        <n-divider />
        <!-- <n-form-item label="自动监控" path="monitor">
          <n-switch v-model:value="form.monitor" />
        </n-form-item> -->
        <n-form-item label="签到类型" path="signType">
          <n-checkbox-group v-model:value="form.signType" name="signType">
            <n-space>
              <n-checkbox v-for="[value, label] in (Object.entries(signTypeMap))" :key="value" :label="label" :value="value" />
            </n-space>
          </n-checkbox-group>
        </n-form-item>
        <n-form-item class="setting-actions">
          <n-space justify="end">
            <n-button @click="handleReset">
              重置
            </n-button>
            <n-button type="primary" :loading="saving" @click="handleSave">
              保存
            </n-button>
          </n-space>
        </n-form-item>
        <n-form-item class="setting-remove">
          <n-popconfirm :negative-text="null" @positive-click="handleLogout()">
            <template #trigger>
              <n-button block secondary type="error" :loading="removing">
                <template #icon><Icon name="material-symbols:logout-sharp" /></template>
                移除账号
              </n-button>
            </template>
            确认退出? 这将会清空本系统该账号的所有信息
          </n-popconfirm>
        </n-form-item>
      </n-form>
    </n-spin>
    <BaiduMapLocationModal
      :key="uid"
      v-model:show="locationPickerOpen"
      :location="form.location"
      @confirm="setLocation"
    />
  </n-modal>
</template>

<style scoped>
.n-form-item {
  --at-apply: mb-2;
}

.setting-location {
  display: grid;
  gap: 6px;
  width: 100%;
  overflow-wrap: anywhere;
}

.setting-location p {
  margin: 0;
}

.setting-location .n-button {
  min-height: 44px;
}

:deep(.n-divider:not(.n-divider--vertical)){
  margin-top: 12px;
  margin-bottom: 12px;
}
</style>
