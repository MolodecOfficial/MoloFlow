import { getOfflineDb, type OutboxItem } from './offlineDb'
import { toPlain } from './offlineDetector'

function makeOpId(): string {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
        return globalThis.crypto.randomUUID()
    }
    return `op_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`
}

export interface EnqueueOpInput {
    enterpriseId: string
    kind: string
    db?: string
    col?: string
    targetId?: string
    query?: Record<string, any>
    body?: any
    label: string
}

/**
 * Enqueues an offline mutation into IndexedDB outbox with smart coalescing:
 * - Multiple edits to the same doc/record/module/plugin merge into one pending op.
 * - Deleting an un-synced create removes the create + edits completely (0 requests).
 */
export async function enqueueOfflineOp(input: EnqueueOpInput): Promise<OutboxItem | null> {
    const db = getOfflineDb()
    const enterpriseId = String(input.enterpriseId || '')
    if (!enterpriseId) throw new Error('enterpriseId is required for outbox')

    const body = toPlain(input.body)
    const query = input.query ? toPlain(input.query) : undefined
    const targetId = input.targetId ? String(input.targetId) : undefined

    const pending = await db.outbox
        .where('[enterpriseId+status+seq]')
        .between([enterpriseId, 'pending', -Infinity], [enterpriseId, 'pending', Infinity])
        .toArray()

    // 1. Workspace document coalescing
    if (input.kind === 'workspace:doc:patch' && targetId) {
        // Never coalesce across a pending version snapshot on the same document
        const hasLaterSnapshot = (() => {
            for (let i = pending.length - 1; i >= 0; i--) {
                const item = pending[i]!
                if (item.targetId === targetId && (item.kind === 'workspace:version:create' || item.kind === 'workspace:version:restore')) {
                    return true
                }
                if (item.targetId === targetId && (item.kind === 'workspace:doc:patch' || item.kind === 'workspace:doc:create')) {
                    return false
                }
            }
            return false
        })()

        if (!hasLaterSnapshot) {
            for (let i = pending.length - 1; i >= 0; i--) {
                const item = pending[i]!
                if (item.targetId === targetId && (item.kind === 'workspace:doc:create' || item.kind === 'workspace:doc:patch')) {
                    const mergedBody = { ...(item.body || {}), ...(body || {}) }
                    await db.outbox.update(item.seq!, {
                        body: mergedBody,
                        label: input.label || item.label,
                        createdAt: Date.now()
                    })
                    return { ...item, body: mergedBody }
                }
            }
        }
    }

    if (input.kind === 'workspace:doc:delete' && targetId) {
        const createItem = pending.find((p) => p.kind === 'workspace:doc:create' && p.targetId === targetId)
        const related = pending.filter(
            (p) =>
                p.targetId === targetId &&
                (p.kind === 'workspace:doc:create' ||
                    p.kind === 'workspace:doc:patch' ||
                    p.kind === 'workspace:version:create' ||
                    p.kind === 'workspace:version:restore')
        )
        if (createItem) {
            await db.outbox.bulkDelete(related.map((r) => r.seq!).filter(Boolean))
            return null
        }
        const patches = pending.filter((p) => p.targetId === targetId && p.kind === 'workspace:doc:patch')
        if (patches.length) {
            await db.outbox.bulkDelete(patches.map((r) => r.seq!).filter(Boolean))
        }
    }

    // 2. Workspace folder coalescing
    if (input.kind === 'workspace:folder:patch' && targetId) {
        for (let i = pending.length - 1; i >= 0; i--) {
            const item = pending[i]!
            if (item.targetId === targetId && (item.kind === 'workspace:folder:create' || item.kind === 'workspace:folder:patch')) {
                const mergedBody = { ...(item.body || {}), ...(body || {}) }
                await db.outbox.update(item.seq!, {
                    body: mergedBody,
                    label: input.label || item.label,
                    createdAt: Date.now()
                })
                return { ...item, body: mergedBody }
            }
        }
    }

    if (input.kind === 'workspace:folder:delete' && targetId) {
        const createItem = pending.find((p) => p.kind === 'workspace:folder:create' && p.targetId === targetId)
        const referencedElsewhere = pending.some(
            (p) =>
                p.targetId !== targetId &&
                (p.body?.folderId === targetId || p.body?.parentId === targetId)
        )
        if (createItem && !referencedElsewhere) {
            const related = pending.filter(
                (p) => p.targetId === targetId && (p.kind === 'workspace:folder:create' || p.kind === 'workspace:folder:patch')
            )
            await db.outbox.bulkDelete(related.map((r) => r.seq!).filter(Boolean))
            return null
        }
    }

    // 3. MoloDB record coalescing
    if (input.kind === 'moloDb:op' && targetId && input.db && input.col) {
        const opName = body?.op
        if (opName === 'update' && !body?.many && !body?.inc && !body?.unset) {
            for (let i = pending.length - 1; i >= 0; i--) {
                const item = pending[i]!
                if (item.kind !== 'moloDb:op' || item.db !== input.db || item.col !== input.col || item.targetId !== targetId) {
                    continue
                }
                if (item.body?.op === 'insert' && item.body?.doc) {
                    const mergedDoc = { ...item.body.doc, ...(body.patch || {}) }
                    const nextBody = { ...item.body, doc: mergedDoc }
                    await db.outbox.update(item.seq!, { body: nextBody, createdAt: Date.now() })
                    return { ...item, body: nextBody }
                }
                if (item.body?.op === 'update' && !item.body?.many && !item.body?.inc && !item.body?.unset) {
                    const mergedPatch = { ...(item.body.patch || {}), ...(body.patch || {}) }
                    const nextBody = { ...item.body, patch: mergedPatch }
                    await db.outbox.update(item.seq!, { body: nextBody, createdAt: Date.now() })
                    return { ...item, body: nextBody }
                }
            }
        }

        if (opName === 'delete' && !body?.many && !body?.all) {
            const insertItem = pending.find(
                (p) =>
                    p.kind === 'moloDb:op' &&
                    p.db === input.db &&
                    p.col === input.col &&
                    p.targetId === targetId &&
                    p.body?.op === 'insert'
            )
            if (insertItem) {
                const related = pending.filter(
                    (p) => p.kind === 'moloDb:op' && p.db === input.db && p.col === input.col && p.targetId === targetId
                )
                await db.outbox.bulkDelete(related.map((r) => r.seq!).filter(Boolean))
                return null
            }
            const pendingUpdates = pending.filter(
                (p) =>
                    p.kind === 'moloDb:op' &&
                    p.db === input.db &&
                    p.col === input.col &&
                    p.targetId === targetId &&
                    p.body?.op === 'update'
            )
            if (pendingUpdates.length) {
                await db.outbox.bulkDelete(pendingUpdates.map((r) => r.seq!).filter(Boolean))
            }
        }
    }

    // 4. Plugin & Module coalescing
    if ((input.kind === 'plugin:update' || input.kind === 'module:update') && targetId) {
        const createKind = input.kind === 'plugin:update' ? 'plugin:create' : 'module:create'
        for (let i = pending.length - 1; i >= 0; i--) {
            const item = pending[i]!
            if (item.targetId === targetId && (item.kind === createKind || item.kind === input.kind)) {
                const mergedBody = { ...(item.body || {}), ...(body || {}) }
                await db.outbox.update(item.seq!, {
                    body: mergedBody,
                    label: input.label || item.label,
                    createdAt: Date.now()
                })
                return { ...item, body: mergedBody }
            }
        }
    }

    if ((input.kind === 'plugin:delete' || input.kind === 'module:delete') && targetId) {
        const createKind = input.kind === 'plugin:delete' ? 'plugin:create' : 'module:create'
        const updateKind = input.kind === 'plugin:delete' ? 'plugin:update' : 'module:update'
        const createItem = pending.find((p) => p.kind === createKind && p.targetId === targetId)
        if (createItem) {
            const related = pending.filter(
                (p) =>
                    p.targetId === targetId &&
                    (p.kind === createKind || p.kind === updateKind || p.kind === 'module:files' || p.kind === 'module:deps')
            )
            await db.outbox.bulkDelete(related.map((r) => r.seq!).filter(Boolean))
            return null
        }
    }

    const entry: OutboxItem = {
        opId: makeOpId(),
        enterpriseId,
        kind: input.kind,
        db: input.db,
        col: input.col,
        targetId,
        query,
        body,
        label: input.label,
        createdAt: Date.now(),
        attempts: 0,
        status: 'pending',
        lastError: null,
        nextRetryAt: 0
    }

    const seq = await db.outbox.add(entry)
    return { ...entry, seq }
}

export async function getEnterpriseOutbox(enterpriseId: string): Promise<OutboxItem[]> {
    if (!enterpriseId) return []
    const db = getOfflineDb()
    const items = await db.outbox.where('enterpriseId').equals(enterpriseId).toArray()
    return items.sort((a, b) => (a.seq || 0) - (b.seq || 0))
}

export async function getPendingTargetIds(enterpriseId: string): Promise<Set<string>> {
    const items = await getEnterpriseOutbox(enterpriseId)
    const ids = new Set<string>()
    for (const item of items) {
        if (item.targetId) ids.add(item.targetId)
        if (item.body?._id) ids.add(String(item.body._id))
        if (item.body?.id) ids.add(String(item.body.id))
        if (item.body?.doc?._id) ids.add(String(item.body.doc._id))
        if (Array.isArray(item.body?.docs)) {
            for (const d of item.body.docs) {
                if (d?._id) ids.add(String(d._id))
            }
        }
    }
    return ids
}

export async function hasPendingOutbox(enterpriseId: string): Promise<boolean> {
    if (!enterpriseId) return false
    const db = getOfflineDb()
    const count = await db.outbox
        .where('[enterpriseId+status+seq]')
        .between([enterpriseId, 'pending', -Infinity], [enterpriseId, 'pending', Infinity])
        .count()
    const syncingCount = await db.outbox
        .where('[enterpriseId+status+seq]')
        .between([enterpriseId, 'syncing', -Infinity], [enterpriseId, 'syncing', Infinity])
        .count()
    return count + syncingCount > 0
}

export async function hasPendingForMoloDbCol(enterpriseId: string, dbName: string, colName: string): Promise<boolean> {
    if (!enterpriseId) return false
    const items = await getEnterpriseOutbox(enterpriseId)
    return items.some(
        (i) =>
            (i.status === 'pending' || i.status === 'syncing') &&
            ((i.kind === 'moloDb:op' && i.db === dbName && i.col === colName) ||
                (i.kind === 'moloDb:updateDb' && i.db === dbName) ||
                (i.kind === 'moloDb:deleteDb' && i.db === dbName) ||
                (dbName === 'company' && colName === 'plugins' && i.kind.startsWith('plugin:')) ||
                (dbName === 'company' && colName === 'modules' && i.kind.startsWith('module:')) ||
                (dbName === 'company' && (colName === 'menus' || colName === 'menu') && i.kind.startsWith('menu:')) ||
                (dbName === 'workspace' && colName === 'workspace_folders' && i.kind.startsWith('workspace:folder:')) ||
                (dbName === 'workspace' && colName === 'workspace_documents' && i.kind.startsWith('workspace:doc:')) ||
                (dbName === 'workspace' && colName === 'workspace_versions' && i.kind.startsWith('workspace:version:')))
    )
}

export async function hasPendingKindPrefix(enterpriseId: string, prefix: string): Promise<boolean> {
    if (!enterpriseId) return false
    const items = await getEnterpriseOutbox(enterpriseId)
    return items.some((i) => (i.status === 'pending' || i.status === 'syncing') && i.kind.startsWith(prefix))
}

export async function recoverStuckSyncingOps(): Promise<void> {
    const db = getOfflineDb()
    const stuck = await db.outbox.where('status').equals('syncing').toArray()
    if (!stuck.length) return
    await Promise.all(stuck.map((item) => db.outbox.update(item.seq!, { status: 'pending' })))
}
