// server/utils/moloDb/directorySync.ts
// Хелперы нормализации карточек справочников и автосинхронизации отделов / должностей.
import { tenantModels } from '~~/server/utils/tenant/tenantDb'

const META_SYNC_TTL_MS = 60_000
const deptSyncAt = new Map<string, number>()
const roleSyncAt = new Map<string, number>()

export const DIRECTORY_ROOT_KEYS = new Set([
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

const CYRILLIC_TRANSLIT: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd',
    е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i',
    й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
    о: 'o', п: 'p', р: 'r', с: 's', т: 't',
    у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch',
    ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
    э: 'e', ю: 'yu', я: 'ya'
}

export function invalidateDirMetaSync(enterpriseId: string) {
    deptSyncAt.delete(enterpriseId)
    roleSyncAt.delete(enterpriseId)
}

export function flattenDirectoryItem(doc: any) {
    if (!doc) return null
    const plain = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc }
    const rawAttrs = plain.attributes && typeof plain.attributes === 'object' ? plain.attributes : {}
    const attrs: Record<string, any> = {}
    for (const [k, v] of Object.entries(rawAttrs)) {
        if (k !== 'attributes' && k !== '__v') attrs[k] = v
    }
    return {
        ...plain,
        ...attrs,
        attributes: attrs,
        _id: String(plain._id),
        title: plain.title || '',
        code: plain.code || '',
        description: plain.description || '',
        createdAt: plain.createdAt,
        updatedAt: plain.updatedAt
    }
}

export function makeDeptKey(rawName: string, rawKey?: any): string {
    const base = String(rawKey || rawName || '')
        .trim()
        .toLowerCase()
        .split('')
        .map(ch => CYRILLIC_TRANSLIT[ch] ?? ch)
        .join('')
        .replace(/[^a-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .replace(/_+/g, '_')
    return base || `dept_${Date.now().toString(36)}`
}

export async function syncDepartmentOptionsInDefinition(enterpriseId: string): Promise<void> {
    try {
        const { Department, DirectoryDefinition } = tenantModels(enterpriseId)
        const [depts, def]: any[] = await Promise.all([
            Department.find({}).select('name key').lean(),
            DirectoryDefinition.findOne({ slug: 'departments' }).lean()
        ])
        if (!def || !Array.isArray(def.fields)) return
        const deptIdx = def.fields.findIndex((f: any) => f.key === 'department')
        if (deptIdx === -1) return

        const nextOptions = (depts || [])
            .filter((d: any) => d?.name && d?.key)
            .map((d: any) => ({ label: String(d.name).trim(), value: String(d.key).trim() }))
            .sort((a: any, b: any) => a.label.localeCompare(b.label, 'ru'))

        await DirectoryDefinition.updateOne(
            { _id: def._id },
            { $set: { [`fields.${deptIdx}.options`]: nextOptions, updatedAt: new Date() } }
        )
    } catch {
        // non-critical sync
    }
}

export async function resolveDepartmentPair(
    enterpriseId: string,
    rawDept: any,
    rawKey?: any
): Promise<{ name: string; key: string }> {
    const cleanDept = String(rawDept || '').trim()
    const cleanKey = String(rawKey || '').trim()
    const { Department } = tenantModels(enterpriseId)

    const orConds: any[] = []
    if (cleanKey) {
        const escapedKey = cleanKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        orConds.push({ key: new RegExp(`^${escapedKey}$`, 'i') })
    }
    if (cleanDept) {
        const escapedDept = cleanDept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        orConds.push({ key: new RegExp(`^${escapedDept}$`, 'i') })
        orConds.push({ name: new RegExp(`^${escapedDept}$`, 'i') })
    }

    if (orConds.length) {
        const found: any = await Department.findOne({ $or: orConds }).select('name key').lean()
        if (found?.name && found?.key) {
            return { name: String(found.name), key: String(found.key) }
        }
    }

    return {
        name: cleanDept,
        key: cleanDept ? makeDeptKey(cleanDept, cleanKey) : (cleanKey ? makeDeptKey(cleanKey) : '')
    }
}

export async function ensureDepartmentExists(enterpriseId: string, rawName: any, rawKey?: any): Promise<void> {
    const name = String(rawName || '').trim()
    if (!name || name === 'Без отдела' || name === 'Общее' || name === '—') return

    const { Department } = tenantModels(enterpriseId)
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const key = makeDeptKey(name, rawKey)

    const existing = await Department.findOne({
        $or: [{ name: new RegExp(`^${escapedName}$`, 'i') }, { key }]
    }).select('_id').lean()

    if (existing) return

    try {
        await Department.updateOne(
            { key },
            { $setOnInsert: { enterpriseId, key, name, description: '' } },
            { upsert: true }
        )
    } catch {
        // ignore concurrent duplicate
    }
}

export async function syncDepartmentsFromEmployeesIfStale(enterpriseId: string): Promise<void> {
    const now = Date.now()
    if (now - (deptSyncAt.get(enterpriseId) || 0) <= META_SYNC_TTL_MS) return
    deptSyncAt.set(enterpriseId, now)

    try {
        const { DirectoryItem, Department } = tenantModels(enterpriseId)
        const [empDepts, existingDepts] = await Promise.all([
            DirectoryItem.distinct('attributes.department', { directorySlug: 'departments' }),
            Department.find({}).select('name key').lean()
        ])

        const existingNames = new Set((existingDepts || []).map((d: any) => String(d.name || '').trim().toLowerCase()).filter(Boolean))
        const existingKeys = new Set((existingDepts || []).map((d: any) => String(d.key || '').trim().toLowerCase()).filter(Boolean))

        let added = false
        for (const raw of empDepts || []) {
            const name = String(raw || '').trim()
            if (!name || name === 'Без отдела' || name === 'Общее' || name === '—') continue
            const key = makeDeptKey(name)
            if (existingNames.has(name.toLowerCase()) || existingKeys.has(key)) continue

            await ensureDepartmentExists(enterpriseId, name, key)
            existingNames.add(name.toLowerCase())
            existingKeys.add(key)
            added = true
        }
        if (added) {
            await syncDepartmentOptionsInDefinition(enterpriseId)
        }
    } catch {
        // non-critical sync
    }
}

export async function ensureRoleOptionExists(enterpriseId: string, rawRole: any): Promise<void> {
    const role = String(rawRole || '').trim()
    if (!role || role === 'Без должности' || role === '—') return

    try {
        const { DirectoryDefinition } = tenantModels(enterpriseId)
        const def: any = await DirectoryDefinition.findOne({ slug: 'departments' }).lean()
        if (!def || !Array.isArray(def.fields)) return

        const roleIdx = def.fields.findIndex((f: any) => f.key === 'role' && f.type === 'select')
        if (roleIdx === -1) return

        const currentOpts: any[] = Array.isArray(def.fields[roleIdx].options) ? [...def.fields[roleIdx].options] : []
        const lower = role.toLowerCase()
        const exists = currentOpts.some(
            (o: any) =>
                String(o?.value ?? '').trim().toLowerCase() === lower ||
                String(o?.label ?? '').trim().toLowerCase() === lower
        )
        if (exists) return

        currentOpts.push({ label: role, value: role })
        await DirectoryDefinition.updateOne(
            { _id: def._id },
            { $set: { [`fields.${roleIdx}.options`]: currentOpts, updatedAt: new Date() } }
        )
    } catch {
        // non-critical sync
    }
}

export async function syncRoleOptionsFromEmployeesIfStale(enterpriseId: string): Promise<void> {
    const now = Date.now()
    if (now - (roleSyncAt.get(enterpriseId) || 0) <= META_SYNC_TTL_MS) return
    roleSyncAt.set(enterpriseId, now)

    try {
        const { DirectoryItem, DirectoryDefinition } = tenantModels(enterpriseId)
        const def: any = await DirectoryDefinition.findOne({ slug: 'departments' }).lean()
        if (!def || !Array.isArray(def.fields)) return

        const roleIdx = def.fields.findIndex((f: any) => f.key === 'role' && f.type === 'select')
        if (roleIdx === -1) return

        const empRoles = await DirectoryItem.distinct('attributes.role', { directorySlug: 'departments' })
        const currentOpts: any[] = Array.isArray(def.fields[roleIdx].options) ? [...def.fields[roleIdx].options] : []
        const seenValues = new Set(currentOpts.map((o: any) => String(o?.value ?? '').trim().toLowerCase()).filter(Boolean))
        const seenLabels = new Set(currentOpts.map((o: any) => String(o?.label ?? '').trim().toLowerCase()).filter(Boolean))

        let changed = false
        for (const raw of empRoles || []) {
            const role = String(raw || '').trim()
            if (!role || role === 'Без должности' || role === '—') continue
            const lower = role.toLowerCase()
            if (seenValues.has(lower) || seenLabels.has(lower)) continue
            currentOpts.push({ label: role, value: role })
            seenValues.add(lower)
            seenLabels.add(lower)
            changed = true
        }

        if (changed) {
            await DirectoryDefinition.updateOne(
                { _id: def._id },
                { $set: { [`fields.${roleIdx}.options`]: currentOpts, updatedAt: new Date() } }
            )
        }
    } catch {
        // non-critical sync
    }
}
