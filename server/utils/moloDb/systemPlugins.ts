// server/utils/moloDb/systemPlugins.ts
// Коллекция «plugins» в MoloDB Studio — это плагины предприятия.
// Хранятся в базе предприятия (molo_ent_<id>, коллекция plugins) под моделью Plugin.
import { createError, type H3Event } from 'h3'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const clamp = (v: any, def: number, min: number, max: number) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), min), max) : def
}
const bad = (message: string, statusCode = 400) => createError({ statusCode, message })
const isOid = (v: any): boolean => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v)

export function toClientPlugin(doc: any) {
    if (!doc) return null
    return {
        _id: String(doc._id),
        enterpriseId: doc.enterpriseId,
        name: doc.name,
        title: doc.title || doc.name,
        description: doc.description || '',
        sticker: doc.sticker || 'puzzle',
        targetWindow: doc.targetWindow || 'directory',
        slot: doc.slot || 'top-bar',
        anchorComponent: doc.anchorComponent || 'header-actions',
        format: doc.format || 'vue',
        code: doc.code || '',
        files: doc.files || [],
        dependencies: doc.dependencies || {},
        devDependencies: doc.devDependencies || {},
        isEnabled: doc.isEnabled !== false,
        isActive: doc.isActive !== false,
        version: doc.version || 1,
        config: doc.config || {},
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt
    }
}

export async function runPluginsOp(event: H3Event, enterpriseId: string, body: any): Promise<any> {
    const op = body?.op
    const { Plugin } = tenantModels(enterpriseId)

    switch (op) {
        case 'find': {
            const limit = clamp(body.limit, 50, 1, 500)
            const skip = clamp(body.skip, 0, 0, 100_000)
            const filter: Record<string, any> = { isActive: { $ne: false } }
            const q = typeof body.search === 'string' ? body.search.trim().slice(0, 100) : ''
            if (q) {
                const rx = { $regex: esc(q), $options: 'i' }
                filter.$or = [{ name: rx }, { title: rx }, { description: rx }]
            }
            if (body.filter && typeof body.filter === 'object') {
                Object.assign(filter, body.filter)
            }
            const [docs, total] = await Promise.all([
                Plugin.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean(),
                Plugin.countDocuments(filter)
            ])
            return { items: docs.map((d: any) => toClientPlugin(d)), total, limit, skip }
        }

        case 'findOne':
        case 'get': {
            const id = body.id ?? body.filter?._id
            const filter = isOid(id) ? { _id: id } : (body.filter || { name: id })
            const doc: any = await Plugin.findOne(filter).lean()
            return { item: doc ? toClientPlugin(doc) : null }
        }

        case 'count': {
            const filter = body.filter || { isActive: { $ne: false } }
            return { count: await Plugin.countDocuments(filter) }
        }

        case 'insert': {
            const data = body.doc || body.data || body.item || {}
            const clientId = isOid(data._id) ? String(data._id) : null
            if (clientId && body._idempotent) {
                const existing: any = await Plugin.findById(clientId).lean()
                if (existing) return { inserted: 0, item: toClientPlugin(existing) }
            }
            const name = String(data.name || data.title || `plugin_${Date.now()}`)
                .trim()
                .toLowerCase()
                .replace(/[^a-z0-9_-]/g, '_')

            const doc = await Plugin.create({
                ...(clientId ? { _id: clientId } : {}),
                enterpriseId,
                name,
                title: data.title || name,
                description: data.description || '',
                sticker: data.sticker || 'puzzle',
                targetWindow: data.targetWindow || 'directory',
                slot: data.slot || 'top-bar',
                anchorComponent: data.anchorComponent || 'header-actions',
                format: data.format || 'vue',
                code: data.code || '',
                files: Array.isArray(data.files) ? data.files : [],
                dependencies: data.dependencies || {},
                devDependencies: data.devDependencies || {},
                isEnabled: data.isEnabled !== false,
                isActive: true,
                version: data.version || 1,
                config: data.config || {}
            })
            return { inserted: 1, item: toClientPlugin(doc) }
        }

        case 'update': {
            const id = body.id ?? body.filter?._id
            const patch = body.patch || body.data || body.doc || {}
            let doc: any
            if (isOid(id)) {
                doc = await Plugin.findByIdAndUpdate(id, { $set: patch, updatedAt: new Date() }, { new: true })
            } else if (id) {
                doc = await Plugin.findOneAndUpdate({ name: id }, { $set: patch, updatedAt: new Date() }, { new: true })
            } else {
                throw bad('Для изменения плагина укажите id или name')
            }
            return { matched: doc ? 1 : 0, modified: doc ? 1 : 0, item: toClientPlugin(doc) }
        }

        case 'delete': {
            const id = body.id ?? body.filter?._id
            if (isOid(id)) {
                await Plugin.findByIdAndUpdate(id, { $set: { isActive: false } })
            } else if (id) {
                await Plugin.findOneAndUpdate({ name: id }, { $set: { isActive: false } })
            } else {
                throw bad('Для удаления плагина укажите id')
            }
            return { deleted: 1 }
        }

        default:
            throw bad(`Операция «${op}» для плагинов не поддерживается`)
    }
}
