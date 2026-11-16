<script setup lang="ts">
import type { Setting } from '~/types/account'
import type { BaiduMap, BaiduMapApi, BaiduPoi, BaiduPoint } from '~/utils/baiduMap.client'
import { baiduStatus, isBaiduPoint, loadBaiduMap, readSavedMapPoint, withMapTimeout } from '~/utils/baiduMap.client'

interface Selection {
  point: BaiduPoint
  text: string
  fallback?: string
  accuracy?: number
}

const props = defineProps<{
  show: boolean
  location: Setting['location']
}>()

const emit = defineEmits<{
  'update:show': [show: boolean]
  'confirm': [location: Setting['location']]
}>()

const config = useRuntimeConfig()
const heading = ref<HTMLElement | null>(null)
const mapElement = ref<HTMLDivElement | null>(null)
const mapReady = ref(false)
const mapError = ref('')
const keyword = ref('')
const city = ref('')
const results = shallowRef<BaiduPoi[]>([])
const searching = ref(false)
const searchMessage = ref('')
const locating = ref(false)
const locationError = ref('')
const selection = shallowRef<Selection>()
const resolving = ref(false)

let api: BaiduMapApi | undefined
let map: BaiduMap | undefined
let marker: InstanceType<BaiduMapApi['Marker']> | undefined
let mapLoadTimer: ReturnType<typeof setTimeout> | undefined
let mapSession = 0
let searchRequest = 0
let locationRequest = 0

function handleFirstTile() {
  clearTimeout(mapLoadTimer)
  map?.removeEventListener('tilesloaded', handleFirstTile)
  mapReady.value = true
}

function releaseMap() {
  mapSession++
  clearTimeout(mapLoadTimer)
  mapReady.value = false
  map?.removeEventListener('tilesloaded', handleFirstTile)
  map?.removeEventListener('click', handleMapClick)
  map?.destroy()
  map = undefined
  marker = undefined
  api = undefined
}

async function openMap() {
  heading.value?.focus()
  releaseMap()
  const session = mapSession
  mapError.value = ''
  keyword.value = ''
  city.value = ''
  results.value = []
  searchMessage.value = ''
  locationError.value = ''
  searching.value = false
  locating.value = false
  resolving.value = false

  const saved = readSavedMapPoint(props.location)
  const savedText = props.location.text?.trim() ?? ''
  selection.value = saved ? { point: saved, text: savedText } : undefined

  const ak = config.public.baiduMapBrowserAk.trim()
  if (!ak) {
    mapError.value = '未配置百度地图浏览器端 AK，请联系管理员。'
    return
  }

  try {
    const sdk = await loadBaiduMap(ak)
    if (!props.show || session !== mapSession || !mapElement.value)
      return

    api = sdk
    map = new sdk.Map(mapElement.value)
    map.disableScrollWheelZoom()
    map.addControl(new sdk.ZoomControl())
    map.addEventListener('tilesloaded', handleFirstTile)
    map.addEventListener('click', handleMapClick)
    mapLoadTimer = setTimeout(handleMapFailure, 12000)

    if (saved) {
      const point = new sdk.Point(saved.lng, saved.lat)
      map.centerAndZoom(point, 17)
      renderMarker(point)
      selection.value = { point, text: savedText }
    }
    else {
      map.centerAndZoom(new sdk.Point(104.2, 35.9), 3)
    }
  }
  catch {
    if (props.show && session === mapSession)
      handleMapFailure()
  }
}

function handleMapFailure() {
  releaseMap()
  mapError.value = '百度地图加载失败，请检查网络、浏览器端 AK 和域名白名单后重试。'
}

function renderMarker(point: BaiduPoint) {
  if (!map || !api)
    return

  if (marker) {
    marker.setPosition(point)
  }
  else {
    marker = new api.Marker(point)
    map.addOverlay(marker)
  }
}

function handleMapClick(event: { point?: BaiduPoint }) {
  if (mapReady.value && isBaiduPoint(event.point))
    selectPoint(event.point)
}

function selectPoint(point: BaiduPoint, fallback = '', accuracy?: number) {
  locationRequest++
  locating.value = false
  locationError.value = ''
  const candidate = { point, text: '', fallback, accuracy }
  selection.value = candidate
  renderMarker(point)
  void resolveAddress(candidate)
}

async function resolveAddress(candidate: Selection) {
  if (!api)
    return

  const session = mapSession
  const sdk = api
  resolving.value = true
  const address = await withMapTimeout<string>((resolve) => {
    new sdk.Geocoder().getLocation(candidate.point, result => resolve(result?.address?.trim() ?? ''))
  }).catch(() => '')

  if (session !== mapSession || selection.value !== candidate)
    return

  selection.value = { ...candidate, text: address || candidate.fallback || '' }
  resolving.value = false
}

async function searchPlaces() {
  const term = keyword.value.trim()
  if (!mapReady.value || !api || !map || !term)
    return

  const sdk = api
  const scope = city.value.trim() || map
  const session = mapSession
  const request = ++searchRequest
  searching.value = true
  results.value = []
  searchMessage.value = ''

  try {
    const pois = await withMapTimeout<BaiduPoi[]>((resolve, reject) => {
      const search = new sdk.LocalSearch(scope, {
        pageCapacity: 8,
        onSearchComplete(result) {
          const status = search.getStatus()
          if (status === baiduStatus.cityList || status === baiduStatus.unknownLocation) {
            resolve([])
            return
          }
          if (status !== baiduStatus.success) {
            reject(new Error('百度地图检索失败'))
            return
          }
          const places: BaiduPoi[] = []
          for (let index = 0; index < (result?.getCurrentNumPois() ?? 0); index++) {
            const poi = result?.getPoi(index)
            if (poi && isBaiduPoint(poi.point))
              places.push(poi)
          }
          resolve(places)
        },
      })
      search.search(term)
    })

    if (session === mapSession && request === searchRequest) {
      results.value = pois
      if (!pois.length)
        searchMessage.value = '没有找到地点，可以指定城市或换个关键词。'
    }
  }
  catch {
    if (session === mapSession && request === searchRequest)
      searchMessage.value = '地点搜索失败，请重试。'
  }
  finally {
    if (session === mapSession && request === searchRequest)
      searching.value = false
  }
}

function selectPoi(poi: BaiduPoi) {
  map?.centerAndZoom(poi.point, 17)
  selectPoint(poi.point, poi.address?.trim() || poi.title.trim())
  results.value = []
}

async function locate() {
  if (!mapReady.value || !api || locating.value)
    return

  const sdk = api
  const session = mapSession
  const request = ++locationRequest
  locating.value = true
  locationError.value = ''

  try {
    const result = await withMapTimeout<{ point: BaiduPoint, accuracy?: number }>((resolve, reject) => {
      const geolocation = new sdk.Geolocation()
      geolocation.getCurrentPosition((result) => {
        const status = geolocation.getStatus()
        if (status === baiduStatus.success && isBaiduPoint(result?.point)) {
          resolve({ point: result.point, accuracy: result.accuracy })
        }
        else if (status === baiduStatus.permissionDenied) {
          reject(new Error('定位权限被拒绝，可以搜索或在地图上选点。'))
        }
        else if (status === baiduStatus.timeout) {
          reject(new Error('定位超时，可以重试或在地图上选点。'))
        }
        else {
          reject(new Error('无法获取当前位置，可以搜索或在地图上选点。'))
        }
      }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 })
    }, 12000)

    if (session !== mapSession || request !== locationRequest)
      return

    map?.centerAndZoom(result.point, 17)
    selectPoint(result.point, '', result.accuracy)
  }
  catch (error) {
    if (session === mapSession && request === locationRequest)
      locationError.value = error instanceof Error ? error.message : '定位失败，请重试。'
  }
  finally {
    if (session === mapSession && request === locationRequest)
      locating.value = false
  }
}

const canConfirm = computed(() => mapReady.value && !locating.value && !resolving.value && !!selection.value?.text)

function close() {
  releaseMap()
  emit('update:show', false)
}

function confirm() {
  const picked = selection.value
  if (!props.show || !canConfirm.value || !picked)
    return

  emit('confirm', {
    text: picked.text,
    longitude: String(picked.point.lng),
    latitude: String(picked.point.lat),
  })
  close()
}

watch(() => props.show, (show) => {
  if (!show)
    releaseMap()
}, { flush: 'sync' })
watch([() => props.show, mapElement], ([show, element]) => {
  if (show && element)
    void openMap()
}, { flush: 'post' })
onBeforeUnmount(releaseMap)
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    class="mobile-sheet baidu-location-sheet"
    aria-label="百度地图选点"
    :auto-focus="false"
    :mask-closable="false"
    :closable="false"
    @update:show="close"
  >
    <template #header>
      <span ref="heading" tabindex="-1">百度地图选点</span>
    </template>
    <template #header-extra>
      <button class="icon-button" type="button" aria-label="关闭地图选点" @click="close">
        <Icon name="ant-design:close-circle-outlined" />
      </button>
    </template>

    <div class="baidu-location-content">
      <form class="location-search" role="search" @submit.prevent="searchPlaces">
        <n-input v-model:value="keyword" placeholder="搜索学校、地点或地址" :input-props="{ 'aria-label': '搜索学校、地点或地址' }" :disabled="!mapReady" />
        <n-input v-model:value="city" placeholder="城市（选填）" :input-props="{ 'aria-label': '搜索城市（选填）' }" :disabled="!mapReady" />
        <n-button attr-type="submit" :loading="searching" :disabled="!mapReady || !keyword.trim()">
          搜索
        </n-button>
      </form>
      <p v-if="searchMessage" role="status">{{ searchMessage }}</p>
      <ul v-if="results.length" class="location-results" aria-label="地点搜索结果">
        <li v-for="(poi, index) in results" :key="index">
          <button type="button" @click="selectPoi(poi)">
            {{ poi.title }}
            <small v-if="poi.address">{{ poi.address }}</small>
          </button>
        </li>
      </ul>

      <div class="baidu-map-frame">
        <div ref="mapElement" class="baidu-map-canvas" aria-label="百度地图" />
        <div v-if="!mapReady" class="baidu-map-status">
          <p v-if="mapError" role="alert">{{ mapError }}</p>
          <p v-else role="status">正在加载百度地图…</p>
          <n-button v-if="mapError && config.public.baiduMapBrowserAk.trim()" @click="openMap">
            重试加载
          </n-button>
        </div>
      </div>

      <n-button block :disabled="!mapReady" :loading="locating" @click="locate">
        定位到当前位置
      </n-button>
      <p v-if="locationError" role="status">{{ locationError }}</p>

      <div v-if="selection" class="location-preview" aria-live="polite">
        <p>{{ resolving ? '正在解析地址…' : (selection.text || '未能解析地址') }}</p>
        <n-text depth="3">经度 {{ selection.point.lng }}，纬度 {{ selection.point.lat }}</n-text>
        <n-text v-if="selection.accuracy && selection.accuracy > 0" depth="3">
          定位精度约 {{ Math.ceil(selection.accuracy) }} 米
        </n-text>
        <n-button v-if="mapReady && !resolving && !selection.text" size="small" @click="resolveAddress(selection)">
          重试解析地址
        </n-button>
      </div>
      <p v-else-if="mapReady">搜索地点或点击地图选点。</p>

      <div class="location-actions">
        <n-button @click="close">取消</n-button>
        <n-button type="primary" :disabled="!canConfirm" @click="confirm">确认位置</n-button>
      </div>
    </div>
  </n-modal>
</template>

<style scoped>
.baidu-location-content,
.location-preview {
  display: grid;
  gap: 8px;
  overflow-wrap: anywhere;
}

.baidu-location-content p {
  margin: 0;
}

.location-search {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
}

.location-search > :first-child {
  grid-column: 1 / -1;
}

.location-results {
  max-height: 148px;
  overflow: auto;
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--mobile-border);
  border-radius: 8px;
}

.location-results button {
  width: 100%;
  min-height: 44px;
  padding: 8px 12px;
  color: inherit;
  text-align: left;
  overflow-wrap: anywhere;
}

.location-results button:hover,
.location-results button:focus-visible {
  background: var(--mobile-border);
}

.location-results small {
  display: block;
  color: var(--mobile-muted);
}

.baidu-map-frame {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--mobile-border);
  border-radius: 10px;
}

.baidu-map-canvas {
  height: clamp(190px, 36vh, 360px);
}

.baidu-map-status {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 8px;
  padding: 16px;
  text-align: center;
  background: var(--mobile-surface);
}

.location-preview .n-button {
  justify-self: start;
}

.location-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.location-actions .n-button {
  min-height: 44px;
}
</style>
