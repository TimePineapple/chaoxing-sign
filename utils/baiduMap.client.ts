import type { Setting } from '~/types/account'

export interface BaiduPoint {
  lng: number
  lat: number
}

export interface BaiduPoi {
  title: string
  address?: string
  point: BaiduPoint
}

interface BaiduMarker {
  setPosition: (point: BaiduPoint) => void
}

export interface BaiduMap {
  centerAndZoom: (point: BaiduPoint, zoom: number) => void
  addOverlay: (marker: BaiduMarker) => void
  addControl: (control: object) => void
  disableScrollWheelZoom: () => void
  addEventListener: {
    (event: 'click', listener: (event: { point?: BaiduPoint }) => void): void
    (event: 'tilesloaded', listener: () => void): void
  }
  removeEventListener: BaiduMap['addEventListener']
  destroy: () => void
}

interface LocalSearchResult {
  getCurrentNumPois: () => number
  getPoi: (index: number) => BaiduPoi | undefined
}

interface LocalSearch {
  search: (keyword: string) => void
  getStatus: () => number
}

export interface BaiduMapApi {
  Map: new (container: HTMLElement) => BaiduMap
  Point: new (lng: number, lat: number) => BaiduPoint
  Marker: new (point: BaiduPoint) => BaiduMarker
  ZoomControl: new () => object
  LocalSearch: new (scope: BaiduMap | string, options: {
    pageCapacity: number
    onSearchComplete: (result: LocalSearchResult | null) => void
  }) => LocalSearch
  Geocoder: new () => {
    getLocation: (point: BaiduPoint, callback: (result: { address?: string } | null) => void) => void
  }
  Geolocation: new () => {
    getCurrentPosition: (
      callback: (result: { point?: BaiduPoint, accuracy?: number } | null) => void,
      options: { enableHighAccuracy: boolean, maximumAge: number, timeout: number },
    ) => void
    getStatus: () => number
  }
}

export const baiduStatus = {
  success: 0,
  cityList: 1,
  unknownLocation: 2,
  permissionDenied: 6,
  timeout: 8,
}

type BaiduWindow = Window & {
  BMap?: BaiduMapApi
  [callback: `__onBaiduMapReady${number}`]: (() => void) | undefined
}

let loadingApi: Promise<BaiduMapApi> | undefined
let loadAttempt = 0

export function loadBaiduMap(ak: string) {
  if (loadingApi)
    return loadingApi

  const browser = window as BaiduWindow
  const callback = `__onBaiduMapReady${++loadAttempt}` as const
  const url = new URL('https://api.map.baidu.com/api')
  url.search = new URLSearchParams({ v: '4.0', ak, callback }).toString()

  const script = document.createElement('script')
  script.async = true
  script.src = url.href

  loadingApi = withMapTimeout<BaiduMapApi>((resolve, reject) => {
    browser[callback] = () => {
      const api = browser.BMap
      if (api?.Map && api.Point && api.Marker && api.ZoomControl && api.LocalSearch && api.Geocoder && api.Geolocation)
        resolve(api)
      else
        reject(new Error('百度地图接口不可用'))
    }
    script.onerror = () => reject(new Error('百度地图脚本加载失败'))
    document.head.appendChild(script)
  }, 15000).catch((error) => {
    loadingApi = undefined
    script.remove()
    throw error
  }).finally(() => {
    delete browser[callback]
    script.onerror = null
  })

  return loadingApi
}

export function withMapTimeout<T>(
  request: (resolve: (result: T) => void, reject: (error: Error) => void) => void,
  timeout = 10000,
) {
  let timer: ReturnType<typeof setTimeout>
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('百度地图请求超时')), timeout)
    request(resolve, reject)
  }).finally(() => clearTimeout(timer))
}

export function isBaiduPoint(point?: BaiduPoint): point is BaiduPoint {
  return !!point
    && Number.isFinite(point.lng) && Math.abs(point.lng) <= 180
    && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90
    && !(point.lng === -1 && point.lat === -1)
}

export function readSavedMapPoint({ longitude, latitude }: Setting['location']): BaiduPoint | undefined {
  if (!String(longitude ?? '').trim() || !String(latitude ?? '').trim())
    return

  const point = { lng: Number(longitude), lat: Number(latitude) }
  return isBaiduPoint(point) ? point : undefined
}
