import { generateObjectId } from './objectId'
import {
    entPk,
    getOfflineDb,
    recPk,
    type CachedDynamicModule,
    type CachedMoloRecord
} from './offlineDb'
import { toPlain } from './offlineDetector'

const DIRECTORY_ROOT_KEYS = new Set([
    '_id',
    'id',
    'title',
    'code',
    'description',
    'parentId',
    'directorySlug',
    'enterpriseId',
    'createdAt',
    'updatedAt',
    'departmentKey'
])

function getByPath(obj: any, path: string): any {
    if (!obj || typeof obj !== 'object') return undefined
    if (path in obj) return obj[path]
    const parts = path.split('.')
    let cur = obj
    for (const part of parts) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
        cur = cur[part]
    }
    return cur
}

function setByPath(obj: Record<string, any>, path: string, val: any) {
    if (!path.includes('.')) {
        obj[path] = val
        return
    }
    const parts = path.split('.')
    let cur: Record<string, any> = obj
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i]!
        if (!cur[part] || typeof cur[part] !== 'object') cur[part] = {}
        cur = cur[part]
    }
    cur[parts[parts.length - 1]!] = val
}

function unsetByPath(obj: Record<string, any>, path: string) {
    if (!path.includes('.')) {
        delete obj[path]
        return
    }
    const parts = path.split('.')
    let cur: any = obj
    for (let i = 0; i < parts.length - 1; i++) {
        cur = cur?.[parts[i]!]
        if (!cur || typeof cur !== 'object') return
    }
    delete cur[parts[parts.length - 1]!]
}

function normalizeComparable(v: any): any {
    if (v instanceof Date) return v.getTime()
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) {
        const t = Date.parse(v)
        if (!Number.isNaN(t)) return t
    }
    return v
}

function valuesEqual(a: any, b: any): boolean {
    if (a === b) return true
    if (a === undefined || a === null || b === undefined || b === null) return a === b
    if (Array.isArray(a)) return a.some((el) => valuesEqual(el, b))
    const na = normalizeComparable(a)
    const nb = normalizeComparable(b)
    return na === nb
}

function matchCondition(val: any, cond: any): boolean {
    if (cond === null || cond === undefined || typeof cond !== 'object' || cond instanceof Date || Array.isArray(cond)) {
        return valuesEqual(val, cond)
    }

    const keys = Object.keys(cond)
    if (!keys.some((k) => k.startsWith('$'))) {
        return JSON.stringify(val) === JSON.stringify(cond)
    }

    for (const [op, target] of Object.entries(cond)) {
        switch (op) {
            case '$eq':
                if (!valuesEqual(val, target)) return false
                break
            case '$ne':
                if (valuesEqual(val, target)) return false
                break
            case '$gt':
                if (val === undefined || val === null || !(normalizeComparable(val) > normalizeComparable(target))) return false
                break
            case '$gte':
                if (val === undefined || val === null || !(normalizeComparable(val) >= normalizeComparable(target))) return false
                break
            case '$lt':
                if (val === undefined || val === null || !(normalizeComparable(val) < normalizeComparable(target))) return false
                break
            case '$lte':
                if (val === undefined || val === null || !(normalizeComparable(val) <= normalizeComparable(target))) return false
                break
            case '$in':
                if (!Array.isArray(target) || !target.some((item) => valuesEqual(val, item))) return false
                break
            case '$nin':
                if (Array.isArray(target) && target.some((item) => valuesEqual(val, item))) return false
                break
            case '$exists': {
                const exists = val !== undefined
                if (Boolean(target) !== exists) return false
                break
            }
            case '$contains': {
                const needle = String(target ?? '').toLowerCase()
                if (Array.isArray(val)) {
                    if (!val.some((x) => String(x ?? '').toLowerCase().includes(needle))) return false
                } else if (!String(val ?? '').toLowerCase().includes(needle)) {
                    return false
                }
                break
            }
            case '$startsWith': {
                const needle = String(target ?? '').toLowerCase()
                if (!String(val ?? '').toLowerCase().startsWith(needle)) return false
                break
            }
            case '$regex': {
                try {
                    const rx = target instanceof RegExp ? target : new RegExp(String(target), String(cond.$options || 'i'))
                    if (Array.isArray(val)) {
                        if (!val.some((x) => rx.test(String(x ?? '')))) return false
                    } else if (!rx.test(String(val ?? ''))) {
                        return false
                    }
                } catch {
                    return false
                }
                break
            }
            case '$options':
                break
            default:
                return false
        }
    }
    return true
}

export function matchesFilter(doc: Record<string, any>, filter: any): boolean {
    if (!filter || typeof filter !== 'object' || Array.isArray(filter)) return true
    for (const [key, val] of Object.entries(filter)) {
        if (key === '$and' && Array.isArray(val)) {
            if (!val.every((sub) => matchesFilter(doc, sub))) return false
            continue
        }
        if (key === '$or' && Array.isArray(val)) {
            if (!val.some((sub) => matchesFilter(doc, sub))) return false
            continue
        }
        if (key === '$nor' && Array.isArray(val)) {
            if (val.some((sub) => matchesFilter(doc, sub))) return false
            continue
        }
        const docVal = getByPath(doc, key)
        if (!matchCondition(docVal, val)) return false
    }
    return true
}

function matchesSearch(doc: Record<string, any>, search: any): boolean {
    const q = typeof search === 'string' ? search.trim().toLowerCase() : ''
    if (!q) return true

    const checkValue = (v: any): boolean => {
        if (v === null || v === undefined) return false
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
            return String(v).toLowerCase().includes(q)
        }
        if (Array.isArray(v)) return v.some(checkValue)
        if (typeof v === 'object') return Object.values(v).some(checkValue)
        return false
    }

    for (const [k, v] of Object.entries(doc)) {
        if (k === '_id' || k === 'enterpriseId') continue
        if (checkValue(v)) return true
    }
    return false
}

function sortDocs(docs: Record<string, any>[], sortSpec: any): Record<string, any>[] {
    let entries: Array<[string, 1 | -1]> = []
    const parseToken = (tok: string): [string, 1 | -1] =>
        tok.startsWith('-') ? [tok.slice(1), -1] : [tok.replace(/^\+/, ''), 1]

    if (typeof sortSpec === 'string' && sortSpec.trim()) {
        entries = sortSpec.split(',').map((s) => parseToken(s.trim()))
    } else if (Array.isArray(sortSpec)) {
        entries = sortSpec.map((s) => parseToken(String(s)))
    } else if (sortSpec && typeof sortSpec === 'object') {
        entries = Object.entries(sortSpec).map(([k, d]) => [k, d === -1 || d === 'desc' ? -1 : 1])
    }
    if (!entries.length) entries = [['createdAt', -1]]

    return [...docs].sort((a, b) => {
        for (const [key, dir] of entries) {
            const av = getByPath(a, key)
            const bv = getByPath(b, key)
            if (av === bv) continue
            if (av === undefined || av === null) return 1
            if (bv === undefined || bv === null) return -1
            const na = normalizeComparable(av)
            const nb = normalizeComparable(bv)
            if (typeof na === 'string' && typeof nb === 'string') {
                const cmp = na.localeCompare(nb, 'ru')
                if (cmp !== 0) return cmp * dir
            } else if (na < nb) {
                return -1 * dir
            } else if (na > nb) {
                return 1 * dir
            }
        }
        return 0
    })
}

function flattenDirectoryDoc(enterpriseId: string, directorySlug: string, raw: Record<string, any>): Record<string, any> {
    const rawAttrs = raw.attributes && typeof raw.attributes === 'object' ? raw.attributes : {}
    const attrs: Record<string, any> = {}
    for (const [k, v] of Object.entries(rawAttrs)) {
        if (k !== 'attributes' && k !== '__v') attrs[k] = v
    }
    const doc: Record<string, any> = { ...raw }
    for (const [k, v] of Object.entries(doc)) {
        if (!DIRECTORY_ROOT_KEYS.has(k) && k !== 'attributes' && k !== '__v') {
            attrs[k] = v
        }
    }
    if (attrs.department && !doc.departmentKey && !attrs.departmentKey) {
        const key = String(attrs.department).trim().toLowerCase()
        doc.departmentKey = key
        attrs.departmentKey = key
    }
    const id = String(doc._id || generateObjectId())
    const now = new Date().toISOString()
    return {
        ...doc,
        ...attrs,
        _id: id,
        enterpriseId,
        directorySlug,
        title: doc.title || '',
        code: doc.code || '',
        description: doc.description || '',
        attributes: attrs,
        createdAt: doc.createdAt || now,
        updatedAt: doc.updatedAt || now
    }
}

function normalizeDirectoryTargetFilter(rawFilter: any): any {
    if (!rawFilter || typeof rawFilter !== 'object' || Array.isArray(rawFilter)) return {}
    if (rawFilter.filter && typeof rawFilter.filter === 'object' && !Array.isArray(rawFilter.filter)) {
        return rawFilter.filter
    }
    return rawFilter
}

async function readVirtualRecords(enterpriseId: string, dbName: string, colName: string): Promise<Record<string, any>[] | null> {
    const db = getOfflineDb()

    if (dbName === 'workspace') {
        if (colName === 'workspace_folders') {
            const rows = await db.workspaceFolders.where('enterpriseId').equals(enterpriseId).toArray()
            return rows.map((f) => ({
                _id: f.id,
                id: f.id,
                name: f.name,
                parentId: f.parentId,
                enterpriseId,
                createdAt: new Date(f.createdAt).toISOString(),
                updatedAt: new Date(f.updatedAt).toISOString()
            }))
        }
        if (colName === 'workspace_documents') {
            const rows = await db.workspaceDocuments.where('enterpriseId').equals(enterpriseId).toArray()
            return rows.map((d) => ({
                _id: d.id,
                id: d.id,
                folderId: d.folderId,
                name: d.name,
                nameLower: d.name.toLowerCase(),
                type: d.type,
                size: d.size,
                enterpriseId,
                createdAt: new Date(d.createdAt).toISOString(),
                updatedAt: new Date(d.updatedAt).toISOString()
            }))
        }
        if (colName === 'workspace_versions') {
            const rows = await db.workspaceVersions.where('enterpriseId').equals(enterpriseId).toArray()
            return rows.map((v) => ({
                _id: v.id,
                id: v.id,
                documentId: v.docId,
                comment: v.comment,
                size: v.size,
                enterpriseId,
                createdAt: new Date(v.createdAt).toISOString()
            }))
        }
    }

    if (dbName === 'company' && colName === 'plugins') {
        const rows = await db.plugins.where('enterpriseId').equals(enterpriseId).toArray()
        return rows.map((r) => r.doc).filter((d) => d && d.isActive !== false)
    }

    if (dbName === 'company' && colName === 'modules') {
        const rows = await db.dynamicModules.where('enterpriseId').equals(enterpriseId).toArray()
        return rows.map((r) => r.doc).filter((d) => d && d.isActive !== false)
    }

    if (dbName === 'company' && (colName === 'menus' || colName === 'menu')) {
        const rows = await db.menuGroups.where('enterpriseId').equals(enterpriseId).toArray()
        return rows.map((r) => r.doc)
    }

    return null
}

async function readCollectionRecords(enterpriseId: string, dbName: string, colName: string): Promise<Record<string, any>[]> {
    const virtual = await readVirtualRecords(enterpriseId, dbName, colName)
    if (virtual !== null) return virtual

    const db = getOfflineDb()
    const rows = await db.moloDbRecords
        .where('[enterpriseId+db+col]')
        .equals([enterpriseId, dbName, colName])
        .toArray()
    return rows.map((r) => r.doc)
}

async function writeRecordToDb(enterpriseId: string, dbName: string, colName: string, doc: Record<string, any>) {
    const db = getOfflineDb()
    const plain = toPlain(doc)
    const id = String(plain._id || plain.id)

    if (dbName === 'workspace' && colName === 'workspace_folders') {
        await db.workspaceFolders.put({
            pk: entPk(enterpriseId, id),
            enterpriseId,
            id,
            name: String(plain.name || ''),
            parentId: plain.parentId ? String(plain.parentId) : null,
            createdAt: plain.createdAt ? new Date(plain.createdAt).getTime() : Date.now(),
            updatedAt: plain.updatedAt ? new Date(plain.updatedAt).getTime() : Date.now()
        })
        return
    }

    if (dbName === 'company' && colName === 'plugins') {
        await db.plugins.put({
            pk: entPk(enterpriseId, id),
            enterpriseId,
            _id: id,
            name: String(plain.name || id),
            doc: { ...plain, _id: id },
            updatedAt: Date.now()
        })
        return
    }

    if (dbName === 'company' && colName === 'modules') {
        const existing = await db.dynamicModules.get(entPk(enterpriseId, id))
        const entry: CachedDynamicModule = {
            pk: entPk(enterpriseId, id),
            enterpriseId,
            _id: id,
            fileName: String(plain.fileName || existing?.fileName || ''),
            doc: { ...(existing?.doc || {}), ...plain, _id: id },
            hasFullContent: !!(plain.code || existing?.hasFullContent),
            updatedAt: Date.now()
        }
        await db.dynamicModules.put(entry)
        return
    }

    if (dbName === 'company' && (colName === 'menus' || colName === 'menu')) {
        const menuId = String(plain.id || plain._id || id)
        await db.menuGroups.put({
            pk: entPk(enterpriseId, menuId),
            enterpriseId,
            id: menuId,
            order: Number(plain.order || 0),
            doc: { ...plain, id: menuId },
            updatedAt: Date.now()
        })
        return
    }

    const row: CachedMoloRecord = {
        pk: recPk(enterpriseId, dbName, colName, id),
        enterpriseId,
        db: dbName,
        col: colName,
        _id: id,
        doc: { ...plain, _id: id },
        updatedAt: Date.now()
    }
    await db.moloDbRecords.put(row)
}

async function deleteRecordFromDb(enterpriseId: string, dbName: string, colName: string, id: string) {
    const db = getOfflineDb()
    if (dbName === 'workspace' && colName === 'workspace_folders') {
        await db.workspaceFolders.delete(entPk(enterpriseId, id))
        return
    }
    if (dbName === 'company' && colName === 'plugins') {
        await db.plugins.delete(entPk(enterpriseId, id))
        return
    }
    if (dbName === 'company' && colName === 'modules') {
        await db.dynamicModules.delete(entPk(enterpriseId, id))
        return
    }
    if (dbName === 'company' && (colName === 'menus' || colName === 'menu')) {
        await db.menuGroups.delete(entPk(enterpriseId, id))
        return
    }
    await db.moloDbRecords.delete(recPk(enterpriseId, dbName, colName, id))
}

function isDirectoryItemsCollection(dbName: string, colName: string): string | null {
    if (dbName !== 'directories') return null
    if (colName === 'directory_departments' || colName === 'directory_definitions') return null
    return colName.replace(/^dir_/, '')
}

function prepareInsertDoc(enterpriseId: string, dbName: string, colName: string, rawInput: any): Record<string, any> {
    const now = new Date().toISOString()
    const input = toPlain(rawInput && typeof rawInput === 'object' ? rawInput : {})
    const _id = String(input._id || input.id || generateObjectId())
    const dirSlug = isDirectoryItemsCollection(dbName, colName)

    if (dirSlug) {
        return flattenDirectoryDoc(enterpriseId, dirSlug, { ...input, _id, createdAt: input.createdAt || now, updatedAt: now })
    }

    if (dbName === 'directories' && colName === 'directory_departments') {
        const name = String(input.name || input.title || '').trim()
        const key = String(input.key || input.slug || name).trim().toLowerCase()
        return {
            ...input,
            _id,
            enterpriseId,
            name,
            key,
            description: String(input.description || '').trim(),
            createdAt: input.createdAt || now,
            updatedAt: now
        }
    }

    if (dbName === 'directories' && colName === 'directory_definitions') {
        const slug = String(input.slug || '').trim().toLowerCase()
        return {
            ...input,
            _id,
            enterpriseId,
            slug,
            title: String(input.title || '').trim(),
            description: String(input.description || '').trim(),
            codeLabel: String(input.codeLabel || 'Код / Идентификатор').trim(),
            titleLabel: String(input.titleLabel || 'Наименование').trim(),
            icon: String(input.icon || 'folder').trim(),
            groupByKey: String(input.groupByKey || '').trim(),
            aliases: Array.isArray(input.aliases) ? input.aliases : [],
            fields: Array.isArray(input.fields) ? input.fields : [],
            createdAt: input.createdAt || now,
            updatedAt: now
        }
    }

    if (dbName === 'company' && colName === 'plugins') {
        const name = String(input.name || input.title || `plugin_${Date.now()}`)
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]/g, '_')
        return {
            ...input,
            _id,
            enterpriseId,
            name,
            title: input.title || name,
            description: input.description || '',
            sticker: input.sticker || 'puzzle',
            targetWindow: input.targetWindow || 'directory',
            slot: input.slot || 'top-bar',
            anchorComponent: input.anchorComponent || 'header-actions',
            format: input.format || 'vue',
            code: input.code || '',
            files: Array.isArray(input.files) ? input.files : [],
            dependencies: input.dependencies || {},
            devDependencies: input.devDependencies || {},
            isEnabled: input.isEnabled !== false,
            isActive: true,
            version: input.version || 1,
            config: input.config || {},
            createdAt: input.createdAt || now,
            updatedAt: now
        }
    }

    return {
        ...input,
        _id,
        createdAt: input.createdAt || now,
        updatedAt: now
    }
}

export async function runLocalDbOp(
    enterpriseId: string,
    dbName: string,
    colName: string,
    body: any
): Promise<any> {
    const op = body?.op
    const dirSlug = isDirectoryItemsCollection(dbName, colName)
    const rawFilter = dirSlug ? normalizeDirectoryTargetFilter(body.filter) : (body.filter || {})
    const allDocs = await readCollectionRecords(enterpriseId, dbName, colName)

    switch (op) {
        case 'find': {
            const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 10_000)
            const skip = Math.max(Number(body.skip) || 0, 0)
            const filtered = allDocs.filter(
                (d) => matchesFilter(d, rawFilter) && matchesSearch(d, body.search)
            )
            const sorted = sortDocs(filtered, body.sort || (dirSlug ? '-updatedAt' : '-createdAt'))
            const paged = sorted.slice(skip, skip + limit)
            const out: Record<string, any> = {
                success: true,
                items: paged,
                limit,
                skip
            }
            if (body.withTotal !== false) out.total = filtered.length
            return out
        }

        case 'findOne': {
            const filtered = allDocs.filter(
                (d) => matchesFilter(d, rawFilter) && matchesSearch(d, body.search)
            )
            const sorted = sortDocs(filtered, body.sort || '-updatedAt')
            return { success: true, item: sorted[0] || null }
        }

        case 'get': {
            const id = String(body.id ?? body.filter?._id ?? '')
            const item = allDocs.find((d) => String(d._id) === id || String(d.id) === id || (dbName === 'company' && colName === 'plugins' && d.name === id)) || null
            return { success: true, item }
        }

        case 'count': {
            const count = allDocs.filter(
                (d) => matchesFilter(d, rawFilter) && matchesSearch(d, body.search)
            ).length
            return { success: true, count }
        }

        case 'insert': {
            const prepared = prepareInsertDoc(enterpriseId, dbName, colName, body.doc || body.data || body.item || {})
            await writeRecordToDb(enterpriseId, dbName, colName, prepared)
            return { success: true, item: prepared }
        }

        case 'insertMany': {
            const list = Array.isArray(body.docs) ? body.docs : []
            const inserted: Record<string, any>[] = []
            for (const rawDoc of list) {
                const prepared = prepareInsertDoc(enterpriseId, dbName, colName, rawDoc)
                await writeRecordToDb(enterpriseId, dbName, colName, prepared)
                inserted.push(prepared)
            }
            return { success: true, items: inserted }
        }

        case 'update': {
            const targetId = body.id !== undefined && body.id !== null && body.id !== '' ? String(body.id) : null
            const targetFilter = targetId
                ? { $or: [{ _id: targetId }, { id: targetId }, ...(dbName === 'company' && colName === 'plugins' ? [{ name: targetId }] : [])] }
                : rawFilter
            const targets = allDocs.filter((d) => matchesFilter(d, targetFilter))

            if (!targets.length) {
                if (body.upsert && !body.many) {
                    const seed: Record<string, any> = {}
                    if (rawFilter && typeof rawFilter === 'object') {
                        for (const [k, v] of Object.entries(rawFilter)) {
                            if (!k.startsWith('$') && (typeof v !== 'object' || v === null)) seed[k] = v
                        }
                    }
                    const created = prepareInsertDoc(enterpriseId, dbName, colName, { ...seed, ...(body.patch || {}) })
                    await writeRecordToDb(enterpriseId, dbName, colName, created)
                    return { success: true, matched: 0, modified: 0, upserted: true, item: created }
                }
                return { success: true, matched: 0, modified: 0, item: null }
            }

            const patch = toPlain(body.patch || body.data || body.doc || {})
            const inc = toPlain(body.inc || {})
            const unset = Array.isArray(body.unset) ? body.unset : []
            const now = new Date().toISOString()

            const applyToDoc = (target: Record<string, any>) => {
                const updated = toPlain(target)
                for (const [k, v] of Object.entries(patch)) {
                    if (k === '_id' || k === 'enterpriseId') continue
                    if (dirSlug) {
                        if (k === '__v') continue
                        if (k === 'attributes' && v && typeof v === 'object') {
                            const cleanAttrs: Record<string, any> = {}
                            for (const [ak, av] of Object.entries(v)) {
                                if (ak !== 'attributes' && ak !== '__v') cleanAttrs[ak] = av
                            }
                            updated.attributes = { ...(updated.attributes || {}), ...cleanAttrs }
                            delete updated.attributes.attributes
                            delete updated.attributes.__v
                            Object.assign(updated, cleanAttrs)
                        } else if (DIRECTORY_ROOT_KEYS.has(k)) {
                            setByPath(updated, k, v)
                        } else {
                            setByPath(updated, k, v)
                            if (!k.startsWith('attributes.')) {
                                setByPath(updated, `attributes.${k}`, v)
                            } else {
                                const plainKey = k.replace(/^attributes\./, '')
                                updated[plainKey] = v
                            }
                        }
                    } else {
                        setByPath(updated, k, v)
                    }
                }
                for (const [k, delta] of Object.entries(inc)) {
                    const prev = Number(getByPath(updated, k) || 0)
                    setByPath(updated, k, prev + Number(delta || 0))
                }
                for (const k of unset) {
                    unsetByPath(updated, k)
                }
                updated.updatedAt = now
                return dirSlug ? flattenDirectoryDoc(enterpriseId, dirSlug, updated) : updated
            }

            const toUpdate = body.many ? targets : [targets[0]!]
            let lastUpdated: Record<string, any> | null = null

            for (const target of toUpdate) {
                const nextDoc = applyToDoc(target)
                await writeRecordToDb(enterpriseId, dbName, colName, nextDoc)
                lastUpdated = nextDoc

                // Cascade department rename to employees directory locally
                if (dbName === 'directories' && colName === 'directory_departments') {
                    const oldKey = target.key
                    const oldName = target.name
                    const newKey = nextDoc.key || oldKey
                    const newName = nextDoc.name || oldName
                    if (oldKey !== newKey || oldName !== newName) {
                        const employees = await readCollectionRecords(enterpriseId, 'directories', 'departments')
                        for (const emp of employees) {
                            const empKey = emp.attributes?.departmentKey || emp.departmentKey
                            const empDept = emp.attributes?.department || emp.department
                            if (empKey === oldKey || empDept === oldName) {
                                const patchedEmp = flattenDirectoryDoc(enterpriseId, 'departments', {
                                    ...emp,
                                    departmentKey: newKey,
                                    department: newName,
                                    attributes: {
                                        ...(emp.attributes || {}),
                                        departmentKey: newKey,
                                        department: newName
                                    }
                                })
                                await writeRecordToDb(enterpriseId, 'directories', 'departments', patchedEmp)
                            }
                        }
                    }
                }
            }

            return {
                success: true,
                matched: toUpdate.length,
                modified: toUpdate.length,
                ...(body.many ? {} : { item: lastUpdated })
            }
        }

        case 'delete': {
            const targetId = body.id !== undefined && body.id !== null && body.id !== '' ? String(body.id) : null
            const targetFilter = targetId
                ? { $or: [{ _id: targetId }, { id: targetId }, ...(dbName === 'company' && colName === 'plugins' ? [{ name: targetId }] : [])] }
                : body.all === true
                    ? {}
                    : rawFilter
            const targets = allDocs.filter((d) => matchesFilter(d, targetFilter))
            const toDelete = body.many || body.all ? targets : targets.slice(0, 1)

            for (const target of toDelete) {
                const id = String(target._id || target.id)
                if (dbName === 'directories' && colName === 'directory_departments' && target.key) {
                    const employees = await readCollectionRecords(enterpriseId, 'directories', 'departments')
                    for (const emp of employees) {
                        if (emp.attributes?.departmentKey === target.key || emp.attributes?.department === target.name) {
                            const nextAttrs = { ...(emp.attributes || {}) }
                            delete nextAttrs.departmentKey
                            delete nextAttrs.department
                            const cleaned = { ...emp, departmentKey: '', department: '', attributes: nextAttrs }
                            await writeRecordToDb(enterpriseId, 'directories', 'departments', cleaned)
                        }
                    }
                } else if (dbName === 'directories' && colName === 'directory_definitions' && target.slug) {
                    const items = await readCollectionRecords(enterpriseId, 'directories', target.slug)
                    for (const item of items) {
                        await deleteRecordFromDb(enterpriseId, 'directories', target.slug, String(item._id))
                    }
                }
                await deleteRecordFromDb(enterpriseId, dbName, colName, id)
            }

            return { success: true, deleted: toDelete.length }
        }

        default:
            throw new Error(`Неизвестная локальная операция «${op}»`)
    }
}

export async function cacheMoloDbRecords(
    enterpriseId: string,
    dbName: string,
    colName: string,
    items: any[],
    opts: { replaceCollection?: boolean; skipIds?: Set<string> } = {}
) {
    if (!Array.isArray(items)) return
    const db = getOfflineDb()
    const now = Date.now()
    const incomingIds = new Set<string>()

    for (const raw of items) {
        if (!raw) continue
        const plain = toPlain(raw)
        const id = String(plain._id || plain.id || '')
        if (!id) continue
        incomingIds.add(id)
        if (opts.skipIds?.has(id)) continue
        await writeRecordToDb(enterpriseId, dbName, colName, plain)
    }

    if (opts.replaceCollection && !isDirectoryItemsCollection(dbName, colName) && dbName !== 'workspace' && dbName !== 'company') {
        const existing = await db.moloDbRecords
            .where('[enterpriseId+db+col]')
            .equals([enterpriseId, dbName, colName])
            .toArray()
        for (const row of existing) {
            if (!incomingIds.has(row._id) && !opts.skipIds?.has(row._id)) {
                await db.moloDbRecords.delete(row.pk)
            }
        }
    }

    void now
}
