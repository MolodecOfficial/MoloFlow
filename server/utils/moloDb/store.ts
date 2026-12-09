// server/utils/moloDb/store.ts
import { getTenantConnection, tenantModels } from '~~/server/utils/tenant/tenantDb'
import { ensureDirectoryStudioCollection } from '~~/server/utils/tenant/enterpriseDb'
import { Types } from 'mongoose'
import {
    LIMITS,
    MoloDbError,
    flattenRecord,
    validateRecord,
    type CollectionDef,
    type DatabaseDef
} from './schema'
import { buildFilter, buildSearch, buildSort, buildUpdate, clampInt, equalityFields, toObjectId } from './query'
import {
    DIRECTORY_ROOT_KEYS,
    ensureDepartmentExists,
    ensureRoleOptionExists,
    flattenDirectoryItem,
    invalidateDirMetaSync,
    makeDeptKey,
    resolveDepartmentPair,
    syncDepartmentOptionsInDefinition,
    syncDepartmentsFromEmployeesIfStale,
    syncRoleOptionsFromEmployeesIfStale
} from './directorySync'

export interface DbActor {
    kind: 'user' | 'module' | 'system'
    id?: string
    role?: string
}

export interface OpContext {
    enterpriseId: string
    db: string
    col: string
    actor: DbActor
}

export interface RecordsCollection {
    find(filter: any, opts?: any): { sort(s: any): any; skip(n: number): any; limit(n: number): any; toArray(): Promise<any[]> }
    findOne(filter: any, opts?: any): Promise<any | null>
    insertOne(doc: any): Promise<any>
    insertMany(docs: any[]): Promise<any>
    updateOne(filter: any, update: any): Promise<{ matchedCount: number; modifiedCount: number }>
    updateMany(filter: any, update: any): Promise<{ matchedCount: number; modifiedCount: number }>
    deleteOne(filter: any): Promise<{ deletedCount: number }>
    deleteMany(filter: any): Promise<{ deletedCount: number }>
    countDocuments(filter: any, opts?: any): Promise<number>
}

export interface StoreDeps {
    records: (enterpriseId: string) => Promise<RecordsCollection>
    loadDef: (enterpriseId: string, db: string) => Promise<DatabaseDef | null>
}

const READ_OPS = new Set(['find', 'findOne', 'get', 'count'])
const WRITE_OPS = new Set(['insert', 'insertMany', 'update', 'delete'])
const ADMIN_ROLE = 'Администратор'

function buildSafeProjection(raw: any, mapKey?: (k: string) => string): Record<string, 0 | 1> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    const out: Record<string, 0 | 1> = {}
    let mode: 0 | 1 | null = null

    for (const [k, v] of Object.entries(raw)) {
        if (!/^[a-zA-Z0-9_.]{1,100}$/.test(k)) continue
        const val: 0 | 1 | null = v === 0 || v === false ? 0 : (v === 1 || true === v ? 1 : null)
        if (val === null) continue
        if (k !== '_id') {
            if (mode === null) mode = val
            else if (mode !== val) continue
        }
        out[mapKey ? mapKey(k) : k] = val
    }
    return Object.keys(out).length ? out : undefined
}

const recordsCache = new Map<string, Promise<RecordsCollection>>()

async function defaultRecords(enterpriseId: string): Promise<RecordsCollection> {
    const cached = recordsCache.get(enterpriseId)
    if (cached) return cached
    const p = (async () => {
        const db = getTenantConnection(enterpriseId).db
        if (!db) throw new MoloDbError('MongoDB ещё не подключена', 503)
        const col = db.collection('molo_records')
        await col.createIndex({ db: 1, col: 1, createdAt: -1 }, { name: 'molo_scope_created' })
        await col.createIndex({ expireAt: 1 }, { name: 'molo_ttl', expireAfterSeconds: 0 })
        return col as unknown as RecordsCollection
    })().catch((e) => {
        recordsCache.delete(enterpriseId)
        throw e
    })
    recordsCache.set(enterpriseId, p)
    return p
}

const DEF_TTL_MS = 15_000
const defCache = new Map<string, { at: number; def: DatabaseDef | null }>()

export function invalidateDefCache(enterpriseId: string, db?: string) {
    if (db) defCache.delete(`${enterpriseId}:${db}`)
    else for (const k of defCache.keys()) if (k.startsWith(`${enterpriseId}:`)) defCache.delete(k)
}

async function defaultLoadDef(enterpriseId: string, db: string): Promise<DatabaseDef | null> {
    const key = `${enterpriseId}:${db}`
    const hit = defCache.get(key)
    if (hit && Date.now() - hit.at < DEF_TTL_MS) return hit.def

    const { MoloDatabase } = tenantModels(enterpriseId)
    const doc: any = await MoloDatabase.findOne({ name: db }).lean()
    const def: DatabaseDef | null = doc
        ? { name: doc.name, title: doc.title, description: doc.description, collections: doc.collections || [] }
        : null
    defCache.set(key, { at: Date.now(), def })
    return def
}

const defaultDeps: StoreDeps = { records: defaultRecords, loadDef: defaultLoadDef }

function assertAccess(coll: CollectionDef, actor: DbActor, kind: 'read' | 'write') {
    if (actor.kind !== 'user' || actor.role === ADMIN_ROLE) return
    const allowed = coll.access?.[kind] || []
    if (allowed.length && !allowed.includes(actor.role || '')) {
        throw new MoloDbError(
            `Нет доступа на ${kind === 'read' ? 'чтение' : 'запись'} в коллекцию «${coll.title || coll.name}»`,
            403
        )
    }
}

function idOrFilter(coll: CollectionDef, body: any): Record<string, any> {
    if (body.id !== undefined && body.id !== null && body.id !== '') return { _id: toObjectId(body.id) }
    return buildFilter(coll, body.filter)
}

async function checkUnique(
    records: RecordsCollection,
    base: Record<string, any>,
    coll: CollectionDef,
    data: Record<string, any>,
    excludeId?: Types.ObjectId
) {
    for (const f of coll.fields) {
        if (!f.unique || data[f.name] === undefined || data[f.name] === null) continue
        const q: Record<string, any> = { ...base, [`data.${f.name}`]: data[f.name] }
        if (excludeId) q._id = { $ne: excludeId }
        if ((await records.countDocuments(q, { limit: 1 })) > 0) {
            throw new MoloDbError(`Значение поля «${f.label || f.name}» уже используется`, 409)
        }
    }
}

function maxDocsOf(coll: CollectionDef) {
    return Math.min(coll.maxDocs ?? LIMITS.defaultMaxDocs, LIMITS.hardMaxDocs)
}

async function insertRecords(
    records: RecordsCollection,
    ctx: OpContext,
    coll: CollectionDef,
    inputs: any[],
    opts: { idempotent?: boolean } = {}
): Promise<any[]> {
    if (!inputs.length) return []
    if (inputs.length > LIMITS.batch) throw new MoloDbError(`За один раз можно добавить не больше ${LIMITS.batch} записей`)

    const base = { enterpriseId: ctx.enterpriseId, db: ctx.db, col: ctx.col }
    const requestedOids = inputs.map((doc) =>
        typeof doc?._id === 'string' && Types.ObjectId.isValid(doc._id) ? new Types.ObjectId(doc._id) : null
    )

    const existingByIdx = new Map<number, any>()
    if (opts.idempotent) {
        for (let i = 0; i < requestedOids.length; i++) {
            const oid = requestedOids[i]
            if (!oid) continue
            const found = await records.findOne({ ...base, _id: oid })
            if (found) existingByIdx.set(i, flattenRecord(found))
        }
    }

    const toInsertIndices: number[] = []
    const prepared: Record<string, any>[] = []
    inputs.forEach((doc, i) => {
        if (existingByIdx.has(i)) return
        const { data, errors } = validateRecord(coll, doc)
        if (errors.length) throw new MoloDbError(inputs.length > 1 ? `Запись ${i + 1}: ${errors[0]}` : errors.slice(0, 3).join('; '))
        toInsertIndices.push(i)
        prepared.push(data)
    })

    if (prepared.length > 0) {
        for (const f of coll.fields.filter((x) => x.unique)) {
            const seen = new Set<string>()
            for (const d of prepared) {
                if (d[f.name] === undefined || d[f.name] === null) continue
                const k = d[f.name] instanceof Date ? d[f.name].toISOString() : String(d[f.name])
                if (seen.has(k)) throw new MoloDbError(`Значение поля «${f.label || f.name}» повторяется в пачке`, 409)
                seen.add(k)
            }
        }

        const total = await records.countDocuments(base)
        if (total + prepared.length > maxDocsOf(coll)) {
            throw new MoloDbError(`Достигнут лимит записей в коллекции (${maxDocsOf(coll)})`, 413)
        }
        for (const d of prepared) await checkUnique(records, base, coll, d)

        const now = new Date()
        const docs = prepared.map((data, idx) => {
            const origIndex = toInsertIndices[idx]!
            return {
                _id: requestedOids[origIndex] || new Types.ObjectId(),
                ...base,
                data,
                createdAt: now,
                updatedAt: now,
                ...(ctx.actor.id ? { createdBy: ctx.actor.id } : {}),
                ...(coll.ttlDays ? { expireAt: new Date(now.getTime() + coll.ttlDays * 86_400_000) } : {})
            }
        })
        if (docs.length === 1) await records.insertOne(docs[0])
        else await records.insertMany(docs)

        docs.forEach((doc, idx) => {
            existingByIdx.set(toInsertIndices[idx]!, flattenRecord(doc))
        })
    }

    return inputs.map((_, i) => existingByIdx.get(i))
}

function moduleRow(doc: any) {
    return {
        _id: String(doc._id),
        name: doc.name || '',
        fileName: doc.fileName || '',
        format: doc.format || '',
        description: doc.description || '',
        isPublic: doc.isPublic === true,
        isActive: dOrTrue(doc.isActive),
        version: doc.version || 1,
        hasServerCode: doc.hasServerCode === true,
        tags: doc.tags || [],
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt
    }
}

function dOrTrue(v: any) {
    return v !== false
}

async function readSystemModules(ctx: OpContext, body: any) {
    const { DynamicModule } = tenantModels(ctx.enterpriseId)
    const filter: Record<string, any> = {}
    if (body.id) filter._id = body.id
    else if (body.filter && typeof body.filter === 'object' && !Array.isArray(body.filter)) {
        for (const [key, value] of Object.entries(body.filter)) {
            if (['_id', 'name', 'fileName', 'format', 'isPublic', 'isActive', 'version'].includes(key)) filter[key] = value
        }
    }
    if (body.search) {
        const q = String(body.search).trim().slice(0, 100)
        if (q) {
            const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            filter.$or = ['name', 'fileName', 'format', 'description', 'tags'].map((key) => ({ [key]: { $regex: escaped, $options: 'i' } }))
        }
    }
    if (body.op === 'count') return { count: await DynamicModule.countDocuments(filter) }
    if (body.op === 'get' || body.op === 'findOne') {
        const doc = body.op === 'get'
            ? await DynamicModule.findById(body.id).lean()
            : await DynamicModule.findOne(filter).sort({ updatedAt: -1 }).lean()
        return { item: doc ? moduleRow(doc) : null }
    }
    if (body.op !== 'find') throw new MoloDbError('Коллекция «modules» доступна только для чтения', 403)
    const limit = clampInt(body.limit, 50, 1, LIMITS.queryLimit)
    const skip = clampInt(body.skip, 0, 0, 100_000)
    const sortRaw = String(body.sort || '-updatedAt')
    const sortKey = sortRaw.startsWith('-') ? sortRaw.slice(1) : sortRaw
    const sortDir = sortRaw.startsWith('-') ? -1 : 1
    const allowedSort = ['name', 'fileName', 'format', 'isPublic', 'isActive', 'version', 'createdAt', 'updatedAt']
    const sort: Record<string, 1 | -1> = { [allowedSort.includes(sortKey) ? sortKey : 'updatedAt']: sortDir as 1 | -1 }
    const [docs, total] = await Promise.all([
        DynamicModule.find(filter).sort(sort).skip(skip).limit(limit).lean(),
        DynamicModule.countDocuments(filter)
    ])
    return { items: docs.map(moduleRow), total, limit, skip }
}

/**
 * Виртуальная маршрутизация системных коллекций в MoloDB Studio
 */
async function runTenantCollectionOp(ctx: OpContext, body: any, deps: StoreDeps = defaultDeps): Promise<any> {
    const { WorkspaceDocument, WorkspaceFolder, WorkspaceDocumentVersion, DirectoryDefinition, DirectoryItem, Department, Menu } = tenantModels(ctx.enterpriseId)
    let model: any = null
    let directorySlugOverride: string | null = null

    if (ctx.db === 'workspace') {
        if (ctx.col === 'workspace_documents') model = WorkspaceDocument
        else if (ctx.col === 'workspace_folders') model = WorkspaceFolder
        else if (ctx.col === 'workspace_versions') model = WorkspaceDocumentVersion
        else return null
    } else if (ctx.db === 'directories') {
        if (ctx.col === 'directory_definitions') {
            model = DirectoryDefinition
        } else if (ctx.col === 'directory_departments') {
            model = Department
        } else {
            model = DirectoryItem
            directorySlugOverride = ctx.col.replace(/^dir_/, '')
        }
    } else if (ctx.db === 'company' && (ctx.col === 'menus' || ctx.col === 'menu')) {
        model = Menu
    } else {
        return null
    }

    const op = body?.op
    const idFilter = (value: any) => {
        if (value === undefined || value === null || value === '') return undefined
        return Types.ObjectId.isValid(String(value)) ? new Types.ObjectId(String(value)) : value
    }

    const normalizeFilter = (input: any): Record<string, any> => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
        if (input.filter && typeof input.filter === 'object' && !Array.isArray(input.filter)) {
            input = input.filter
        }
        const out: Record<string, any> = {}
        for (const [key, value] of Object.entries(input)) {
            if (key === 'enterpriseId' || key === 'createdBy') continue
            if (key === '_id') {
                out._id = idFilter(value)
            } else if (directorySlugOverride && !DIRECTORY_ROOT_KEYS.has(key) && !key.startsWith('attributes.')) {
                out[`attributes.${key}`] = value
            } else {
                out[key] = value
            }
        }
        return out
    }

    const scope: Record<string, any> = {}
    if (directorySlugOverride) {
        scope.directorySlug = directorySlugOverride
    }

    const filter = { ...scope, ...normalizeFilter(body.filter) }

    if (body.search && typeof body.search === 'string' && body.search.trim()) {
        const rx = { $regex: body.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' }
        if (ctx.col === 'directory_departments') {
            filter.$or = [{ name: rx }, { key: rx }, { description: rx }]
        } else if (ctx.col === 'directory_definitions') {
            filter.$or = [{ title: rx }, { slug: rx }, { description: rx }]
        } else {
            const searchConditions: any[] = [
                { title: rx },
                { code: rx },
                { description: rx }
            ]
            if (directorySlugOverride) {
                searchConditions.push(
                    { 'attributes.phone': rx },
                    { 'attributes.role': rx },
                    { 'attributes.department': rx },
                    { 'attributes.inn': rx },
                    { 'attributes.kpp': rx },
                    { 'attributes.unit': rx }
                )
            }
            filter.$or = searchConditions
        }
    }

    const cleanDoc = (input: any) => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new MoloDbError('doc должен быть объектом')
        const doc = { ...input }
        delete doc._id
        delete doc.enterpriseId
        delete doc.createdBy

        if (ctx.db === 'workspace' && ctx.col === 'workspace_documents') {
            doc.type = doc.type || 'primary'
            doc.content = doc.content ?? ''
            doc.nameLower = String(doc.nameLower ?? doc.name ?? '').toLowerCase()
            doc.size = Number(doc.size ?? (typeof doc.content === 'string' ? Buffer.byteLength(doc.content) : 0))
        }

        if (ctx.db === 'workspace' && ctx.col === 'workspace_folders') {
            doc.name = String(doc.name || '').trim()
            doc.parentId = doc.parentId && Types.ObjectId.isValid(String(doc.parentId)) ? new Types.ObjectId(String(doc.parentId)) : null
        }

        if (ctx.db === 'directories' && ctx.col === 'directory_departments') {
            doc.name = String(doc.name || doc.title || '').trim()
            doc.key = makeDeptKey(doc.name, doc.key || doc.slug)
            doc.description = String(doc.description || '').trim()
        }

        if (ctx.db === 'directories' && ctx.col === 'directory_definitions') {
            doc.slug = String(doc.slug || '').trim().toLowerCase()
            doc.title = String(doc.title || '').trim()
            doc.description = String(doc.description || '').trim()
            doc.codeLabel = String(doc.codeLabel || 'Код / Идентификатор').trim()
            doc.titleLabel = String(doc.titleLabel || 'Наименование').trim()
            doc.icon = String(doc.icon || 'folder').trim()
            doc.groupByKey = String(doc.groupByKey || '').trim()
            doc.aliases = Array.isArray(doc.aliases) ? doc.aliases : []
            doc.fields = Array.isArray(doc.fields) ? doc.fields : []
        }

        if (ctx.db === 'company' && (ctx.col === 'menus' || ctx.col === 'menu')) {
            doc.id = String(doc.id || doc.placeName || `menu_${Date.now()}`).trim()
            doc.placeName = String(doc.placeName || doc.id).trim()
            doc.title = String(doc.title || doc.placeName).trim()
            doc.items = Array.isArray(doc.items) ? doc.items : []
        }

        if (directorySlugOverride) {
            doc.directorySlug = directorySlugOverride
            const rawAttrs = doc.attributes && typeof doc.attributes === 'object' ? doc.attributes : {}
            const attrs: Record<string, any> = {}
            for (const [k, v] of Object.entries(rawAttrs)) {
                if (k !== 'attributes' && k !== '__v') attrs[k] = v
            }
            for (const [k, v] of Object.entries(doc)) {
                if (!DIRECTORY_ROOT_KEYS.has(k) && k !== 'attributes' && k !== '__v') {
                    attrs[k] = v
                    delete doc[k]
                }
            }
            if (attrs.department && !doc.departmentKey) {
                const deptKey = makeDeptKey(String(attrs.department), attrs.departmentKey)
                doc.departmentKey = deptKey
                attrs.departmentKey = deptKey
            }
            if (doc.departmentKey && !attrs.departmentKey) {
                attrs.departmentKey = doc.departmentKey
            }
            doc.attributes = attrs
        }
        return { ...doc, enterpriseId: ctx.enterpriseId }
    }

    const plain = (value: any) => {
        if (!value) return null
        if (directorySlugOverride) return flattenDirectoryItem(value)
        return typeof value.toObject === 'function' ? value.toObject() : value
    }

    const assertTenantUnique = async (cleaned: Record<string, any>, excludeId?: any) => {
        if (ctx.col === 'directory_departments') {
            if (!cleaned.name) throw new MoloDbError('Укажите название отдела')
            if (!cleaned.key) throw new MoloDbError('Укажите системный ключ отдела')
            const query: Record<string, any> = { key: cleaned.key }
            if (excludeId) query._id = { $ne: idFilter(excludeId) }
            const exists = await Department.findOne(query).select('_id').lean()
            if (exists) {
                throw new MoloDbError(`Отдел с ключом «${cleaned.key}» уже существует`, 409)
            }
            return
        }

        if (ctx.col === 'directory_definitions') {
            if (!cleaned.slug) throw new MoloDbError('Укажите системный ключ справочника')
            const query: Record<string, any> = { slug: cleaned.slug }
            if (excludeId) query._id = { $ne: idFilter(excludeId) }
            const exists = await DirectoryDefinition.findOne(query).select('_id').lean()
            if (exists) {
                throw new MoloDbError(`Справочник с ключом «${cleaned.slug}» уже существует`, 409)
            }
            return
        }

        if (!directorySlugOverride) return

        let coll: CollectionDef | undefined
        try {
            const def = await deps.loadDef(ctx.enterpriseId, ctx.db)
            coll = def?.collections?.find((c) => c.name === ctx.col)
        } catch { }

        const uniqueChecks: Array<{ fieldName: string; label: string; queryKey: string; val: any }> = []

        if (cleaned.code !== undefined && cleaned.code !== null && String(cleaned.code).trim() !== '') {
            const codeVal = String(cleaned.code).trim()
            const codeLabel = coll?.fields?.find((f) => f.name === 'code')?.label || 'Табельный номер / ID'
            uniqueChecks.push({ fieldName: 'code', label: codeLabel, queryKey: 'code', val: codeVal })
        }

        if (coll?.fields) {
            for (const f of coll.fields) {
                if (!f.unique || f.name === 'code') continue
                let val: any
                let queryKey = f.name
                if (f.name === 'title' || f.name === 'description') {
                    val = cleaned[f.name]
                } else {
                    val = cleaned.attributes?.[f.name] ?? cleaned[f.name]
                    queryKey = `attributes.${f.name}`
                }
                if (val !== undefined && val !== null && (typeof val !== 'string' || val.trim() !== '')) {
                    uniqueChecks.push({ fieldName: f.name, label: f.label || f.name, queryKey, val })
                }
            }
        }

        for (const check of uniqueChecks) {
            const query: Record<string, any> = {
                enterpriseId: ctx.enterpriseId,
                directorySlug: directorySlugOverride,
                [check.queryKey]: check.val
            }
            if (excludeId) {
                query._id = { $ne: excludeId }
            }

            const exists = await model.findOne(query).select('_id').lean()
            if (exists) {
                throw new MoloDbError(`Значение «${check.val}» поля «${check.label}» уже используется в этом справочнике`, 409)
            }
        }
    }

    const projection = buildSafeProjection(
        body.projection,
        directorySlugOverride
            ? (k) => (DIRECTORY_ROOT_KEYS.has(k) || k.startsWith('attributes.') ? k : `attributes.${k}`)
            : undefined
    )

    const defaultLimit = ctx.col === 'directory_departments' ? 500 : 50
    const limit = clampInt(body.limit, defaultLimit, 1, LIMITS.queryLimit)
    const skip = clampInt(body.skip, 0, 0, 100_000)

    switch (op) {
        case 'find': {
            if (ctx.col === 'directory_departments') {
                await syncDepartmentsFromEmployeesIfStale(ctx.enterpriseId)
            }
            if (ctx.col === 'directory_definitions') {
                await syncRoleOptionsFromEmployeesIfStale(ctx.enterpriseId)
            }

            const sortText = String(body.sort || (ctx.col === 'directory_departments' ? 'name' : '-updatedAt'))
            const desc = sortText.startsWith('-')
            const rawKey = desc ? sortText.slice(1) : sortText
            const actualKey = directorySlugOverride && !DIRECTORY_ROOT_KEYS.has(rawKey) ? `attributes.${rawKey}` : rawKey
            const sort: Record<string, 1 | -1> = { [actualKey || 'updatedAt']: desc ? -1 : 1 }

            const q = model.find(filter)
            if (projection) q.select(projection)

            const [items, total] = await Promise.all([
                q.sort(sort).skip(skip).limit(limit).lean(),
                body.withTotal === false ? Promise.resolve(undefined) : model.countDocuments(filter)
            ])
            return { items: items.map(plain), limit, skip, ...(total === undefined ? {} : { total }) }
        }
        case 'findOne': {
            const q = model.findOne(filter)
            if (projection) q.select(projection)
            const item = await q.sort({ updatedAt: -1, createdAt: -1 }).lean()
            return { item: plain(item) }
        }
        case 'get': {
            const id = idFilter(body.id)
            if (!id) throw new MoloDbError('Некорректный ID записи')
            const q = model.findOne({ ...scope, _id: id })
            if (projection) q.select(projection)
            return { item: plain(await q.lean()) }
        }
        case 'count': return { count: await model.countDocuments(filter) }
        case 'insert': {
            const clientOid = idFilter(body.doc?._id)
            if (clientOid && body._idempotent) {
                const existing = await model.findOne({ ...scope, _id: clientOid }).lean()
                if (existing) return { item: plain(existing) }
            }
            const cleaned = cleanDoc(body.doc)
            if (directorySlugOverride === 'departments' && (cleaned.attributes?.department || cleaned.departmentKey || cleaned.attributes?.departmentKey)) {
                const pair = await resolveDepartmentPair(
                    ctx.enterpriseId,
                    cleaned.attributes?.department,
                    cleaned.attributes?.departmentKey || cleaned.departmentKey
                )
                if (pair.name) cleaned.attributes.department = pair.name
                if (pair.key) {
                    cleaned.departmentKey = pair.key
                    cleaned.attributes.departmentKey = pair.key
                }
            }
            await assertTenantUnique(cleaned)
            const item = await model.create(clientOid ? { ...cleaned, _id: clientOid } : cleaned)

            if (directorySlugOverride === 'departments') {
                invalidateDirMetaSync(ctx.enterpriseId)
                if (cleaned.attributes?.department) {
                    await ensureDepartmentExists(ctx.enterpriseId, cleaned.attributes.department, cleaned.attributes.departmentKey)
                }
                if (cleaned.attributes?.role) {
                    await ensureRoleOptionExists(ctx.enterpriseId, cleaned.attributes.role)
                }
            } else if (ctx.col === 'directory_departments') {
                await syncDepartmentOptionsInDefinition(ctx.enterpriseId)
            }

            return { item: plain(item) }
        }
        case 'insertMany': {
            if (!Array.isArray(body.docs)) throw new MoloDbError('docs должен быть массивом')
            if (body.docs.length > LIMITS.batch) throw new MoloDbError(`За один раз можно добавить не больше ${LIMITS.batch} записей`)
            const outItems: any[] = []
            const toInsert: any[] = []
            for (const rawDoc of body.docs) {
                const clientOid = idFilter(rawDoc?._id)
                if (clientOid && body._idempotent) {
                    const existing = await model.findOne({ ...scope, _id: clientOid }).lean()
                    if (existing) {
                        outItems.push(plain(existing))
                        continue
                    }
                }
                const cleaned = cleanDoc(rawDoc)
                await assertTenantUnique(cleaned)
                toInsert.push(clientOid ? { ...cleaned, _id: clientOid } : cleaned)
            }
            if (toInsert.length) {
                const created = await model.insertMany(toInsert)
                outItems.push(...created.map(plain))
                if (directorySlugOverride === 'departments') {
                    invalidateDirMetaSync(ctx.enterpriseId)
                    for (const c of toInsert) {
                        if (c.attributes?.department) {
                            await ensureDepartmentExists(ctx.enterpriseId, c.attributes.department, c.attributes.departmentKey)
                        }
                    }
                }
            }
            return { items: outItems }
        }
        case 'update': {
            const targetFilter = body.id ? { _id: idFilter(body.id) } : normalizeFilter(body.filter)
            if (!Object.keys(targetFilter).length) throw new MoloDbError('Для изменения записи укажите id или filter')

            const target = await model.findOne({ ...scope, ...targetFilter }).lean()
            if (!target) {
                if (body.upsert) {
                    const insertDoc = cleanDoc({ ...(body.filter || {}), ...(body.patch || {}) })
                    await assertTenantUnique(insertDoc)
                    const created = await model.create(insertDoc)
                    const createdPlain: any = plain(created)
                    if (directorySlugOverride === 'departments') {
                        invalidateDirMetaSync(ctx.enterpriseId)
                        const finalDeptName = createdPlain?.attributes?.department
                        const finalDeptKey = createdPlain?.attributes?.departmentKey || createdPlain?.departmentKey
                        if (finalDeptName) {
                            await ensureDepartmentExists(ctx.enterpriseId, finalDeptName, finalDeptKey)
                        }
                        if (createdPlain?.attributes?.role) {
                            await ensureRoleOptionExists(ctx.enterpriseId, createdPlain.attributes.role)
                        }
                    }
                    return { matched: 0, modified: 0, upserted: true, item: createdPlain }
                }
                return { matched: 0, modified: 0 }
            }

            const patch = body.patch && typeof body.patch === 'object' && !Array.isArray(body.patch) ? { ...body.patch } : {}
            for (const protectedKey of ['_id', 'enterpriseId', 'createdBy']) delete patch[protectedKey]

            let updateSet: Record<string, any> = { updatedAt: new Date() }

            if (directorySlugOverride) {
                for (const [k, v] of Object.entries(patch)) {
                    if (k === '__v') continue
                    if (DIRECTORY_ROOT_KEYS.has(k)) {
                        updateSet[k] = v
                    } else if (k === 'attributes' && v && typeof v === 'object') {
                        for (const [ak, av] of Object.entries(v)) {
                            if (ak === 'attributes' || ak === '__v') continue
                            updateSet[`attributes.${ak}`] = av
                        }
                    } else {
                        updateSet[`attributes.${k}`] = v
                    }
                }
                const nextDeptName = patch.department ?? patch.attributes?.department
                const nextDeptKey = patch.departmentKey ?? patch.attributes?.departmentKey
                if (directorySlugOverride === 'departments' && (nextDeptName !== undefined || nextDeptKey !== undefined)) {
                    if (!nextDeptName && !nextDeptKey) {
                        updateSet['departmentKey'] = ''
                        updateSet['attributes.departmentKey'] = ''
                        if (nextDeptName !== undefined) updateSet['attributes.department'] = ''
                    } else {
                        const pair = await resolveDepartmentPair(ctx.enterpriseId, nextDeptName, nextDeptKey)
                        if (pair.name) updateSet['attributes.department'] = pair.name
                        if (pair.key) {
                            updateSet['departmentKey'] = pair.key
                            updateSet['attributes.departmentKey'] = pair.key
                        }
                    }
                } else if (nextDeptName !== undefined) {
                    const deptKey = nextDeptName ? makeDeptKey(String(nextDeptName), nextDeptKey) : ''
                    updateSet['departmentKey'] = deptKey
                    updateSet['attributes.departmentKey'] = deptKey
                } else if (nextDeptKey !== undefined) {
                    const deptKey = String(nextDeptKey || '').trim().toLowerCase()
                    updateSet['departmentKey'] = deptKey
                    updateSet['attributes.departmentKey'] = deptKey
                }
            } else if (ctx.col === 'directory_departments') {
                if (patch.name !== undefined) updateSet['name'] = String(patch.name || '').trim()
                if (patch.description !== undefined) updateSet['description'] = String(patch.description || '').trim()
                if (patch.key !== undefined) updateSet['key'] = makeDeptKey(updateSet['name'] || target.name, patch.key)
            } else {
                updateSet = { ...patch, updatedAt: new Date() }
            }

            const mergedDoc = {
                ...target,
                ...updateSet,
                attributes: { ...(target.attributes || {}), ...(updateSet.attributes || {}) }
            }
            await assertTenantUnique(mergedDoc, target._id)

            const updateOp: Record<string, any> = { $set: updateSet }
            if (directorySlugOverride && target.attributes && ('attributes' in target.attributes || '__v' in target.attributes)) {
                updateOp.$unset = { 'attributes.attributes': '', 'attributes.__v': '' }
            }

            if (body.many) {
                const result = await model.updateMany({ ...scope, ...targetFilter }, updateOp)
                if (directorySlugOverride === 'departments') invalidateDirMetaSync(ctx.enterpriseId)
                return { matched: result.matchedCount, modified: result.modifiedCount }
            }

            const item = await model.findOneAndUpdate(
                { _id: target._id },
                updateOp,
                { new: true, runValidators: true }
            ).lean()

            if (directorySlugOverride === 'departments') {
                invalidateDirMetaSync(ctx.enterpriseId)
                const finalDeptName = item?.attributes?.department
                const finalDeptKey = item?.attributes?.departmentKey || item?.departmentKey
                if (finalDeptName) {
                    await ensureDepartmentExists(ctx.enterpriseId, finalDeptName, finalDeptKey)
                }
                if (item?.attributes?.role) {
                    await ensureRoleOptionExists(ctx.enterpriseId, item.attributes.role)
                }
            }

            if (ctx.col === 'directory_departments') {
                const oldKey = target.key
                const oldName = target.name
                const newKey = updateSet.key || oldKey
                const newName = updateSet.name || oldName

                if (oldKey !== newKey || oldName !== newName) {
                    await DirectoryItem.updateMany(
                        {
                            enterpriseId: ctx.enterpriseId,
                            $or: [
                                { 'attributes.departmentKey': oldKey },
                                { 'attributes.department': oldName },
                                { departmentKey: oldKey }
                            ]
                        },
                        {
                            $set: {
                                'attributes.departmentKey': newKey,
                                'attributes.department': newName,
                                departmentKey: newKey
                            }
                        }
                    )
                }
                await syncDepartmentOptionsInDefinition(ctx.enterpriseId)
            }

            if (ctx.col === 'directory_definitions') {
                try {
                    await ensureDirectoryStudioCollection(ctx.enterpriseId, mergedDoc.slug || target.slug, mergedDoc.title, mergedDoc.fields)
                } catch (e) {
                    console.warn('[Directory Studio Sync Warning]:', e)
                }
            }

            return { matched: item ? 1 : 0, modified: item ? 1 : 0, item: plain(item) }
        }
        case 'delete': {
            const targetFilter = body.id ? { _id: idFilter(body.id) } : normalizeFilter(body.filter)
            if (!Object.keys(targetFilter).length && body.all !== true) throw new MoloDbError('Для удаления укажите id/filter или all: true')

            if (ctx.col === 'directory_departments') {
                const targetDept: any = await Department.findOne({ enterpriseId: ctx.enterpriseId, ...targetFilter }).lean()
                if (targetDept?.key) {
                    await DirectoryItem.updateMany(
                        { enterpriseId: ctx.enterpriseId, $or: [{ 'attributes.departmentKey': targetDept.key }, { 'attributes.department': targetDept.name }] },
                        { $unset: { 'attributes.departmentKey': '', 'attributes.department': '' }, $set: { departmentKey: '' } }
                    )
                }
            } else if (ctx.col === 'directory_definitions') {
                const targetDef: any = await DirectoryDefinition.findOne({ enterpriseId: ctx.enterpriseId, ...targetFilter }).lean()
                if (targetDef?.isSystem) {
                    throw new MoloDbError('Системный справочник не может быть удален', 403)
                }
                if (targetDef?.slug) {
                    await DirectoryItem.deleteMany({ enterpriseId: ctx.enterpriseId, directorySlug: targetDef.slug })
                }
            } else if (directorySlugOverride) {
                const targetItem: any = await DirectoryItem.findOne({ ...scope, ...targetFilter }).lean()
                if (targetItem?.attributes?.system) {
                    throw new MoloDbError('Системная запись сотрудника не может быть удалена напрямую. Исключите его из штата.', 403)
                }
                if (directorySlugOverride === 'departments') invalidateDirMetaSync(ctx.enterpriseId)
            }

            const result = body.many || body.all
                ? await model.deleteMany({ ...scope, ...targetFilter })
                : await model.deleteOne({ ...scope, ...targetFilter })
            if (ctx.col === 'directory_departments') {
                await syncDepartmentOptionsInDefinition(ctx.enterpriseId)
            }
            return { deleted: result.deletedCount || 0 }
        }
        default: return null
    }
}

export async function runDbOp(ctx: OpContext, body: any, deps: StoreDeps = defaultDeps): Promise<any> {
    const op = body?.op
    if (!READ_OPS.has(op) && !WRITE_OPS.has(op)) throw new MoloDbError(`Неизвестная операция «${op}»`)

    const tenantResult = await runTenantCollectionOp(ctx, body, deps)
    if (tenantResult !== null) return tenantResult

    if (ctx.db === 'company' && ctx.col === 'modules') return readSystemModules(ctx, body)
    if (ctx.db === 'company' && ctx.col === 'plugins') {
        const { runPluginsOp } = await import('./systemPlugins')
        return runPluginsOp(null as any, ctx.enterpriseId, body)
    }

    const def = await deps.loadDef(ctx.enterpriseId, ctx.db)
    if (!def) throw new MoloDbError(`База «${ctx.db}» не найдена`, 404)
    const coll = def.collections.find((c) => c.name === ctx.col)
    if (!coll) throw new MoloDbError(`Коллекция «${ctx.col}» не найдена в базе «${ctx.db}»`, 404)

    assertAccess(coll, ctx.actor, READ_OPS.has(op) ? 'read' : 'write')

    const records = await deps.records(ctx.enterpriseId)
    const base = { enterpriseId: ctx.enterpriseId, db: ctx.db, col: ctx.col }
    const projection = buildSafeProjection(body.projection, (k) =>
        k === '_id' || k === 'createdAt' || k === 'updatedAt' || k.startsWith('data.') ? k : `data.${k}`
    )

    const scoped = (filter: Record<string, any>, search?: any) => {
        const q: Record<string, any> = { ...base, ...filter }
        const s = buildSearch(coll, search)
        if (s) q.$and = [...(q.$and || []), s]
        return q
    }

    switch (op) {
        case 'find': {
            const limit = clampInt(body.limit, 50, 1, LIMITS.queryLimit)
            const skip = clampInt(body.skip, 0, 0, 100_000)
            const query = scoped(buildFilter(coll, body.filter), body.search)
            const docs = await records
                .find(query, projection ? { projection } : undefined)
                .sort(buildSort(coll, body.sort))
                .skip(skip)
                .limit(limit)
                .toArray()
            const out: Record<string, any> = { items: docs.map(flattenRecord), limit, skip }
            if (body.withTotal !== false) out.total = await records.countDocuments(query)
            return out
        }

        case 'findOne': {
            const query = scoped(buildFilter(coll, body.filter), body.search)
            const docs = await records
                .find(query, projection ? { projection } : undefined)
                .sort(buildSort(coll, body.sort))
                .skip(0)
                .limit(1)
                .toArray()
            return { item: docs[0] ? flattenRecord(docs[0]) : null }
        }

        case 'get': {
            const doc = await records.findOne(
                { ...base, _id: toObjectId(body.id) },
                projection ? { projection } : undefined
            )
            return { item: doc ? flattenRecord(doc) : null }
        }

        case 'count':
            return { count: await records.countDocuments(scoped(buildFilter(coll, body.filter), body.search)) }

        case 'insert': {
            const [item] = await insertRecords(records, ctx, coll, [body.doc], { idempotent: body._idempotent === true })
            return { item }
        }

        case 'insertMany': {
            if (!Array.isArray(body.docs)) throw new MoloDbError('docs должен быть массивом')
            return { items: await insertRecords(records, ctx, coll, body.docs, { idempotent: body._idempotent === true }) }
        }

        case 'update': {
            const filter = idOrFilter(coll, body)
            const query = { ...base, ...filter }
            const { update, touched } = buildUpdate(coll, body)
            const touchesUnique = coll.fields.some((f) => f.unique && touched.includes(f.name))

            if (body.many) {
                if (body.upsert) throw new MoloDbError('upsert нельзя сочетать с many')
                if (touchesUnique) throw new MoloDbError('Уникальные поля нельзя менять сразу у нескольких записей')
                const res = await records.updateMany(query, update)
                return { matched: res.matchedCount, modified: res.modifiedCount }
            }

            const target = await records.findOne(query, { sort: { createdAt: -1, _id: -1 } })
            if (!target) {
                if (!body.upsert) return { matched: 0, modified: 0 }
                const data: Record<string, any> = { ...equalityFields(coll, body.filter), ...(body.patch || {}) }
                for (const [k, n] of Object.entries(body.inc || {})) data[k] = ((data[k] as number) || 0) + (n as number)
                const [item] = await insertRecords(records, ctx, coll, [data])
                return { matched: 0, modified: 0, upserted: true, item }
            }

            if (touchesUnique) {
                const { data } = validateRecord(coll, body.patch ?? {}, { partial: true })
                await checkUnique(records, base, coll, data, target._id)
            }
            const res = await records.updateOne({ _id: target._id }, update)
            const fresh = await records.findOne({ _id: target._id })
            return { matched: res.matchedCount, modified: res.modifiedCount, item: fresh ? flattenRecord(fresh) : null }
        }

        case 'delete': {
            const filter = idOrFilter(coll, body)
            const query = { ...base, ...filter }
            if (body.many) {
                if (!Object.keys(filter).length && body.all !== true) {
                    throw new MoloDbError('Пустой фильтр удалит все записи. Передайте all: true, если это нужно')
                }
                const res = await records.deleteMany(query)
                return { deleted: res.deletedCount }
            }
            const target = await records.findOne(query, { sort: { createdAt: -1, _id: -1 } })
            if (!target) return { deleted: 0 }
            const res = await records.deleteOne({ _id: target._id })
            return { deleted: res.deletedCount }
        }
    }
}

export async function purgeRecords(enterpriseId: string, db: string, cols?: string[], deps: StoreDeps = defaultDeps) {
    const records = await deps.records(enterpriseId)
    const q: Record<string, any> = { enterpriseId, db }
    if (cols) q.col = { $in: cols }
    const res = await records.deleteMany(q)
    return res.deletedCount
}