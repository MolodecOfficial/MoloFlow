import { defineEventHandler, getRouterParam, readBody, createError } from 'h3'
import { Types } from 'mongoose'
import { resolveActor, toHttpError } from '~~/server/utils/moloDb/access'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'
import { isOid } from '~~/server/utils/modules/modules'
import { requireTenantId } from '~~/server/utils/tenant/tenantContext'

const SAFE_KEY = /^[A-Za-z0-9_-]{1,64}$/

export default defineEventHandler(async (event) => {
    try {
        const id = getRouterParam(event, 'id')
        if (!isOid(id)) {
            throw createError({ statusCode: 400, message: 'Некорректный ID записи' })
        }

        const enterpriseId = requireTenantId(event)
        await resolveActor(event, enterpriseId, 'data')

        const { DirectoryItem, Department } = tenantModels(enterpriseId)
        const doc = await DirectoryItem.findOne({ _id: new Types.ObjectId(id), enterpriseId })
        if (!doc) {
            throw createError({ statusCode: 404, message: 'Запись не найдена' })
        }

        if (doc.attributes?.system && event.node.req.method === 'DELETE') {
            throw createError({ statusCode: 403, message: 'Системная запись сотрудника не может быть удалена напрямую. Исключите его из штата.' })
        }

        if (event.node.req.method === 'PATCH') {
            const body = (await readBody(event).catch(() => ({}))) || {}
            const $set: Record<string, any> = {}

            if (Object.prototype.hasOwnProperty.call(body, 'title')) {
                $set['title'] = String(body.title ?? '').trim()
            }
            if (Object.prototype.hasOwnProperty.call(body, 'description')) {
                $set['description'] = String(body.description ?? '').trim()
            }
            if (Object.prototype.hasOwnProperty.call(body, 'code')) {
                const code = String(body.code ?? '').trim()
                if (code) {
                    const existing = await DirectoryItem.findOne({
                        enterpriseId,
                        directorySlug: doc.directorySlug,
                        code,
                        _id: { $ne: doc._id }
                    }).lean()
                    if (existing) {
                        throw createError({
                            statusCode: 409,
                            message: `Табельный номер / Код «${code}» уже используется в этом справочнике`
                        })
                    }
                }
                $set['code'] = code
            }

            // Обновление ключа отдела
            if (Object.prototype.hasOwnProperty.call(body, 'departmentKey')) {
                const key = String(body.departmentKey || '').trim().toLowerCase()
                $set['departmentKey'] = key
                $set['attributes.departmentKey'] = key
            }

            // РАЗРЕШАЕМ редактировать атрибуты (включая аватар и отдел) даже если запись системная!
            if (body.attributes && typeof body.attributes === 'object' && !Array.isArray(body.attributes)) {
                for (const [k, v] of Object.entries(body.attributes)) {
                    if (SAFE_KEY.test(k)) {
                        $set[`attributes.${k}`] = v
                    }
                }

                if (body.attributes.department) {
                    const deptName = String(body.attributes.department).trim()
                    const dept: any = await Department.findOne({
                        $or: [
                            { name: new RegExp(`^${deptName}$`, 'i') },
                            { key: deptName.toLowerCase() }
                        ]
                    }).lean()

                    if (dept) {
                        $set['departmentKey'] = dept.key
                        $set['attributes.departmentKey'] = dept.key
                        $set['attributes.department'] = dept.name
                    }
                } else if (body.attributes.department === '') {
                    $set['departmentKey'] = ''
                    $set['attributes.departmentKey'] = ''
                    $set['attributes.department'] = ''
                }
            }

            if (Object.keys($set).length) {
                await DirectoryItem.updateOne({ _id: new Types.ObjectId(id) }, { $set })
            }
            return await DirectoryItem.findById(id).lean()
        }

        if (event.node.req.method === 'DELETE') {
            await DirectoryItem.deleteOne({ _id: new Types.ObjectId(id) })
            return { success: true, id }
        }

        throw createError({ statusCode: 405, message: 'Метод не поддерживается' })
    } catch (e) {
        throw toHttpError(e)
    }
})