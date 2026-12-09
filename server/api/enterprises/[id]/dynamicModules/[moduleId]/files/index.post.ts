import { defineEventHandler, getRouterParam, readBody, createError } from 'h3'
import { resolveActor, toHttpError } from '~~/server/utils/moloDb/access'
import { updateModule, isOid } from '~~/server/utils/modules/modules'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'

// body: { action: 'add' | 'update' | 'delete' | 'bulk', file?, oldPath?, files? }
export default defineEventHandler(async (event) => {
    try {
        const enterpriseId = getRouterParam(event, 'id')
        const key = getRouterParam(event, 'moduleId')
        if (!enterpriseId || !key) throw createError({ statusCode: 400, message: 'Отсутствуют обязательные параметры' })
        await resolveActor(event, enterpriseId, 'schema')

        const body = (await readBody(event)) || {}
        const { action, file, oldPath } = body

        const { DynamicModule } = tenantModels(enterpriseId)
        const or: Record<string, unknown>[] = [{ fileName: key }]
        if (isOid(key)) or.push({ _id: key })
        const current: any = await DynamicModule.findOne({ $or: or })
        if (!current) throw createError({ statusCode: 404, message: 'Модуль не найден' })

        let files: any[] = Array.isArray(current.files) ? [...current.files] : []
        const now = new Date().toISOString()

        if (action === 'bulk') {
            const incoming = Array.isArray(body.files) ? body.files : []
            if (!incoming.length) throw createError({ statusCode: 400, message: 'Список файлов пуст' })

            const byPath = new Map<string, number>()
            files.forEach((f: any, idx: number) => {
                if (f?.path) byPath.set(String(f.path), idx)
            })

            for (const item of incoming) {
                if (!item?.path) continue
                const idx = byPath.get(String(item.path))
                if (idx === undefined) {
                    byPath.set(String(item.path), files.length)
                    files.push({ ...item, createdAt: now, updatedAt: now })
                } else {
                    files[idx] = { ...files[idx], ...item, updatedAt: now }
                }
            }
        } else if (action === 'add') {
            if (!file?.path) throw createError({ statusCode: 400, message: 'Укажите путь файла' })
            files.push({ ...file, createdAt: now, updatedAt: now })
        } else if (action === 'update') {
            if (!file?.path) throw createError({ statusCode: 400, message: 'Укажите путь файла' })
            let index = -1
            if (oldPath) index = files.findIndex((f) => f.path === oldPath)
            if (index === -1) index = files.findIndex((f) => f.path === file.path)
            if (index === -1) {
                files.push({ ...file, createdAt: now, updatedAt: now })
            } else {
                files[index] = { ...files[index], ...file, updatedAt: now }
            }
        } else if (action === 'delete') {
            if (!file?.path) throw createError({ statusCode: 400, message: 'Укажите путь файла' })
            files = files.filter((f) => f.path !== file.path)
        } else {
            throw createError({ statusCode: 400, message: 'Неизвестное действие' })
        }

        const saved: any = await updateModule(
            event,
            enterpriseId,
            String(current._id),
            { files },
            { preloadedDoc: current }
        )
        return { success: true, files: saved.files, version: saved.version }
    } catch (e) {
        throw toHttpError(e)
    }
})