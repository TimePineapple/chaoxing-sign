import type { PrismaClient } from '@prisma/client'
import { ActivityStatusEnum, ActivityTypeEnum, SignMode } from '~/constants/cx'
import type { Cx } from '~/server/protocol/cx'
import { browserLocationToBaidu, offsetQrLocation } from '~/server/utils/qrLocation'
import { getCachedBaiduAddress } from '~/server/utils/baiduReverseGeocode'
import { safeQrContentType, summarizeQrUpstreamBody } from '~/server/utils/qrUpstreamFeedback'
import type { QrCoordinates } from '~/utils/qrLocation'
import { createSignLog } from '~/server/utils/createSignLog'
import { resolveQrCourseSlot } from '~/server/utils/qrCourseSlot'
import { CxSessionExpiredError } from '~/server/protocol/cx/session'

export interface QrSignInput {
  uid: string
  activityId: string
  code: string
  enc: string
  courseId?: string
  location?: QrCoordinates
}

class QrSignExecutionError extends Error {
  constructor(public readonly publicMessage: string, public readonly code: string) {
    super(publicMessage)
  }
}

interface QrCourseSlotCacheRecord {
  courseId: string
  courseName: string
}

interface QrCourseSlotCacheStore {
  findUnique: (args: unknown) => Promise<QrCourseSlotCacheRecord | null>
  upsert: (args: unknown) => Promise<unknown>
}

export async function executeQrSign(
  cx: Cx,
  prisma: PrismaClient,
  body: QrSignInput,
  signal: AbortSignal,
  traceId: string,
  onCourseNameResolved?: (name: string) => void,
): Promise<{ result: string; activityName?: string; courseName?: string }> {
  const startedAt = Date.now()
  let stage = '读取活动详情'
  const trace = (step: string, details: Record<string, string | number | boolean> = {}) => {
    console.info(`[qr-code-sign][${traceId}] ${step}`, { ...details, elapsedMs: Date.now() - startedAt })
  }
  try {
    trace('activity detail start')
    const activity = await cx.getActivityDetail(body.activityId, signal, traceId)
    signal.throwIfAborted()
    if (!activity?.id)
      throw new QrSignExecutionError('未获取到活动详情，请检查账号登录状态或活动是否存在', 'ACTIVITY_MISSING')
    trace('activity detail complete', { hasCourseId: Boolean(activity.courseId), hasClassId: Boolean(activity.clazzId) })

    if (!(activity.activeType === ActivityTypeEnum.Sign && activity.status === ActivityStatusEnum.Doing))
      return { result: '不是签到活动或活动已结束', activityName: activity.name }

    stage = '匹配签到课程'
    const classId = String(activity.clazzId ?? '').trim()
    const requestedCourseId = String(body.courseId ?? '').trim()
    let resolvedCourseId = String(activity.courseId ?? '').trim()
    let courseName: string | undefined
    let skipCourseNameRefresh = false
    if (resolvedCourseId && requestedCourseId && resolvedCourseId !== requestedCourseId)
      throw new QrSignExecutionError('二维码活动与当前课程不一致，请核对后重试', 'COURSE_MISMATCH')

    const slot = !resolvedCourseId && classId ? resolveQrCourseSlot() : null
    if (slot) {
      const slotCache = (prisma as unknown as { qrCourseSlotCache: QrCourseSlotCacheStore }).qrCourseSlotCache
      trace('course slot cache lookup start', { weekday: slot.weekday, slotStartMinute: slot.slotStartMinute })
      try {
        const cached = await slotCache.findUnique({
          where: {
            accountId_weekday_slotStartMinute_classId: {
              accountId: cx.user.uid,
              weekday: slot.weekday,
              slotStartMinute: slot.slotStartMinute,
              classId,
            },
          },
          select: { courseId: true, courseName: true },
        })
        signal.throwIfAborted()
        if (cached && requestedCourseId && cached.courseId !== requestedCourseId) {
          trace('course slot cache conflict', { weekday: slot.weekday, slotStartMinute: slot.slotStartMinute })
        }
        else if (cached) {
          resolvedCourseId = cached.courseId.trim()
          courseName = cached.courseName.trim() || undefined
          skipCourseNameRefresh = true
          trace('course slot cache hit', { weekday: slot.weekday, slotStartMinute: slot.slotStartMinute })
        }
        else {
          trace('course slot cache miss', { weekday: slot.weekday, slotStartMinute: slot.slotStartMinute })
        }
      }
      catch (error) {
        if (signal.aborted)
          throw error
        console.warn(`[qr-code-sign][${traceId}] course slot cache read unavailable`, {
          weekday: slot.weekday,
          slotStartMinute: slot.slotStartMinute,
          elapsedMs: Date.now() - startedAt,
        })
      }

      if (!resolvedCourseId) {
        trace('course live lookup start')
        const courses = await cx.getCourseList(signal)
        signal.throwIfAborted()
        const matched = courses.find(course => String(course.classId) === classId)
        resolvedCourseId = String(matched?.courseId ?? '').trim()
        courseName = matched?.name?.trim() || undefined
        if (matched && resolvedCourseId) {
          skipCourseNameRefresh = true
          try {
            await slotCache.upsert({
              where: {
                accountId_weekday_slotStartMinute_classId: {
                  accountId: cx.user.uid,
                  weekday: slot.weekday,
                  slotStartMinute: slot.slotStartMinute,
                  classId,
                },
              },
              create: {
                accountId: cx.user.uid,
                weekday: slot.weekday,
                slotStartMinute: slot.slotStartMinute,
                classId,
                courseId: resolvedCourseId,
                courseName: courseName || '',
              },
              update: { courseId: resolvedCourseId, courseName: courseName || '' },
            })
            trace('course slot cache write complete', { weekday: slot.weekday, slotStartMinute: slot.slotStartMinute })
          }
          catch {
            console.warn(`[qr-code-sign][${traceId}] course slot cache write unavailable`, {
              weekday: slot.weekday,
              slotStartMinute: slot.slotStartMinute,
              elapsedMs: Date.now() - startedAt,
            })
          }
        }
      }
    }
    else if (!resolvedCourseId) {
      if (classId)
        resolvedCourseId = String(cx.courseList?.find(course => String(course.classId) === classId)?.courseId ?? '')

      if (!resolvedCourseId && classId) {
        trace('course database lookup start')
        const saved = await prisma.course.findFirst({
          where: { classId, accounts: { some: { uid: cx.user.uid } } },
          select: { courseId: true },
        })
        signal.throwIfAborted()
        resolvedCourseId = saved?.courseId || ''
      }

      if (!resolvedCourseId && requestedCourseId)
        resolvedCourseId = requestedCourseId

      if (!resolvedCourseId && classId) {
        trace('course live lookup start')
        const courses = await cx.getCourseList(signal)
        signal.throwIfAborted()
        resolvedCourseId = String(courses.find(course => String(course.classId) === classId)?.courseId ?? '')
      }
    }

    if (resolvedCourseId && requestedCourseId && resolvedCourseId !== requestedCourseId)
      throw new QrSignExecutionError('二维码活动与当前课程不一致，请核对后重试', 'COURSE_MISMATCH')

    if (!resolvedCourseId)
      throw new QrSignExecutionError(classId
        ? '未能在该账号的课程列表中匹配签到班级，请先同步课程后重试'
        : '活动详情缺少班级 ID 和课程 ID，无法预签到', 'COURSE_MISSING')

    courseName ||= cx.courseList?.find(course => String(course.courseId) === resolvedCourseId
      && (!classId || String(course.classId) === classId))?.name?.trim()

    activity.code = body.code
    activity.enc = body.enc
    let requiresLocation: boolean | undefined
    if (body.location) {
      try {
        requiresLocation = await cx.getQrSignLocationRequirement(activity.id, signal)
        trace('location requirement resolved', {
          requirement: requiresLocation === undefined ? 'unknown' : requiresLocation ? 'required' : 'not-required',
        })
      }
      catch {
        trace('location requirement lookup unavailable')
      }
      signal.throwIfAborted()
    }
    stage = '预签到'
    trace('pre-sign start')
    const status = await cx.preSign({ classId: activity.clazzId, courseId: resolvedCourseId } as CX.Course, activity, signal, traceId)
    signal.throwIfAborted()
    trace('pre-sign complete', { hasResult: Boolean(status) })

    let result = status
    if (!result) {
      stage = '提交签到'
      const coordinates = body.location && requiresLocation !== false
        ? browserLocationToBaidu(offsetQrLocation(body.location))
        : undefined
      let location: (QrCoordinates & { address: string }) | undefined
      if (coordinates && body.location) {
        stage = '解析签到位置地址'
        const ak = process.env.BAIDU_MAP_SERVER_AK?.trim()
        if (!ak)
          throw new QrSignExecutionError('未配置百度地图服务端 AK，无法获取扫码签到地址', 'BAIDU_MAP_AK_MISSING')
        try {
          const address = await getCachedBaiduAddress(body.location, ak)
          location = { ...coordinates, address }
        }
        catch (error) {
          if (signal.aborted)
            throw error
          throw new QrSignExecutionError('百度地图未能解析当前位置，请检查 AK、逆地理编码权限和服务端网络', 'LOCATION_ADDRESS_UNAVAILABLE')
        }
        signal.throwIfAborted()
      }
      stage = '提交签到'
      trace('sign submit start', {
        locationIncluded: Boolean(location),
        sourceLocationIsDefault: body.location?.latitude === -1 && body.location?.longitude === -1,
        outgoingLocationIsDefault: location?.latitude === -1 && location?.longitude === -1,
      })
      result = await cx.signQrCode(activity, body.enc, resolvedCourseId, signal, location, traceId)
      signal.throwIfAborted()
      trace('sign submit complete', { hasResult: Boolean(result) })
    }
    if (typeof result !== 'string' || !result.trim())
      throw new QrSignExecutionError('学习通返回了空的签到结果，请检查账号状态及服务端日志', 'EMPTY_RESULT')

    if (result !== '签到成功') {
      const upstreamCode = /^locationAuthError(?:_[A-Z0-9]{1,32})?$/i.test(result.trim())
        ? result.trim()
        : 'UPSTREAM_REJECTED'
      console.warn(`[qr-code-sign][${traceId}] upstream rejected`, {
        code: upstreamCode,
        elapsedMs: Date.now() - startedAt,
      })
    }

    stage = '保存签到记录（签到请求已发送，请先核对签到状态）'
    trace('sign log save start', { success: result === '签到成功' })
    signal.throwIfAborted()
    await createSignLog(cx, prisma, {
      activityId: String(activity.id), activityName: activity.name,
      courseId: resolvedCourseId, classId, courseName, skipCourseNameRefresh,
      type: activity.otherId, mode: SignMode.Manual, result,
    }, onCourseNameResolved)
    trace('request complete', { success: result === '签到成功' })
    return { result, activityName: activity.name, courseName }
  }
  catch (error) {
    if (error instanceof CxSessionExpiredError)
      throw error
    const failure = error as { code?: string; response?: { statusCode?: number; headers?: Record<string, unknown>; body?: unknown } }
    const code = error instanceof QrSignExecutionError ? error.code
      : typeof failure?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(failure.code)
        ? failure.code : 'UNKNOWN_ERROR'
    const status = failure?.response?.statusCode
    console.error(`[qr-code-sign][${traceId}] request failed`, {
      stage,
      code,
      status,
      contentType: safeQrContentType(failure?.response?.headers?.['content-type']),
      ...(failure?.response ? summarizeQrUpstreamBody(failure.response.body) : {}),
      elapsedMs: Date.now() - startedAt,
    })
    if (error instanceof QrSignExecutionError)
      throw error
    throw new QrSignExecutionError(`${stage}失败（${code}${status ? `，HTTP ${status}` : ''}）`, code)
  }
}
