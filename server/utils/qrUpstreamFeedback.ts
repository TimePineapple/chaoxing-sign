import type { CookieJar } from 'tough-cookie'

const MAX_PREVIEW_LENGTH = 240
const SAFE_COOKIE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

export function qrCookieSnapshot(jar: CookieJar | undefined, url: string): Map<string, string> {
  return new Map(jar?.getCookiesSync(url)
    .filter(cookie => SAFE_COOKIE_NAME.test(cookie.key))
    .map(cookie => [cookie.key, cookie.value]) ?? [])
}

export function qrSetCookieNames(header: string | string[] | undefined): string[] {
  const values = Array.isArray(header) ? header : header ? [header] : []
  return [...new Set(values.map(value => value.split('=', 1)[0]?.trim()).filter((name): name is string => Boolean(name && SAFE_COOKIE_NAME.test(name))))].sort()
}

export function summarizeQrCookieChanges(before: Map<string, string>, after: Map<string, string>) {
  return {
    cookieNamesBefore: [...before.keys()].sort(),
    cookieNamesAfter: [...after.keys()].sort(),
    addedCookieNames: [...after.keys()].filter(name => !before.has(name)).sort(),
    updatedCookieNames: [...after.keys()].filter(name => before.has(name) && before.get(name) !== after.get(name)).sort(),
  }
}

export function summarizeQrUpstreamBody(body: unknown) {
  if (typeof body !== 'string')
    return { bodyType: typeof body }

  const value = body.trim()
  if (!value)
    return { bodyLength: body.length, bodyPreview: '[空响应]' }

  // Upstream may return HTML or a URL containing account and sign parameters.
  if (value.length > MAX_PREVIEW_LENGTH
    || !/^[\p{L}\p{N}\p{Zs}_.，。,:：()（）+\-]+$/u.test(value))
    return { bodyLength: body.length, bodyPreview: '[非简短文本响应已隐藏]' }

  return {
    bodyLength: body.length,
    bodyPreview: value
      .replace(/-?\d{1,3}\.\d{4,}/g, '[坐标已隐藏]')
      .replace(/\b\d{7,}\b/g, '[数字已隐藏]'),
  }
}

const activityErrorCategories = [
  ['SESSION', /未登录|请(?:先|重新)登[录陆]|登[录陆](?:状态|已)?(?:过期|失效)|(?:session|login) expired|not logged in/i],
  ['ACTIVITY_UNAVAILABLE', /活动不存在|未找到(?:该)?活动|活动已(?:结束|删除)|activity (?:not found|(?:has )?ended)/i],
  ['ACCESS_DENIED', /无权访问|没有(?:访问)?权限|无访问权限|拒绝访问|access denied|forbidden/i],
  ['RATE_LIMITED', /(?:请求|访问|操作)(?:过于|太)?频繁|too many requests|rate limit/i],
] as const

export function summarizeQrActivityDetail(body: unknown, includeRawError = false) {
  const bodyType = body === null ? 'null' : Array.isArray(body) ? 'array' : typeof body
  const fields = bodyType === 'object' ? body as Record<string, unknown> : {}
  const hasId = Boolean(fields.id)
  const topLevelKeys = Object.keys(fields)
    .filter(key => /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/.test(key))
    .slice(0, 32)
    .sort()
  const errorMessage = [fields.errorMsg, fields.msg, fields.message]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
  const businessResult = [true, false, 0, 1].some(value => value === fields.result) ? fields.result : undefined
  // `code` also appears in activity details as QR data. Only read it from error envelopes.
  const isErrorEnvelope = !hasId && !Object.hasOwn(fields, 'enc') && !Object.hasOwn(fields, 'signCode')
    && (errorMessage !== undefined || fields.success === false || businessResult === false || businessResult === 0)
  const code = fields.errorCode ?? fields.errCode ?? fields.errno ?? (isErrorEnvelope ? fields.code : undefined)
  const businessCode = (typeof code === 'number' || typeof code === 'string')
    && /^(?:-?\d{1,6}|[A-Z][A-Z0-9]{0,15}(?:[_-][A-Z0-9]{1,15}){0,3})$/.test(String(code))
    ? code
    : undefined
  const errorCategory = isErrorEnvelope && errorMessage
    ? (activityErrorCategories.find(([, pattern]) => pattern.test(errorMessage))?.[0] ?? 'UNCLASSIFIED')
    : undefined

  const showRawError = includeRawError && isErrorEnvelope && businessCode === 'API_ACCESS_BLOCKED'
    && typeof fields.errorMsg === 'string'
  return {
    bodyType, topLevelKeys, hasId, businessCode, businessResult, errorCategory,
    ...(showRawError ? { errorMsg: fields.errorMsg } : {}),
  }
}

export function safeQrContentType(value: unknown): string | undefined {
  const contentType = Array.isArray(value) ? value[0] : value
  return typeof contentType === 'string' && /^[\w./;=+ -]{1,100}$/.test(contentType)
    ? contentType
    : undefined
}
