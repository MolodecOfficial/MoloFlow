import { computed, ref } from 'vue'
import { ofetch } from 'ofetch'
import { buildAuthHeaders } from '~~/server/utils/auth/authContext'
import { useLogger } from '~/composables/useLogger'
import { useNotifications } from '~/composables/useNotifications'
import { entPk, getOfflineDb, type OutboxItem } from './offlineDb'
import { extractErrorMessage, isBrowserOffline, isOfflineError, toPlain } from './offlineDetector'
import { getEnterpriseOutbox, recoverStuckSyncingOps } from './outboxManager'

const MAX_BATCH_OPS = 20
const MAX_BATCH_BYTES = 3 * 1024 * 1024
const PROBE_INTERVAL_MS = 2500
const SOFT_OFFLINE_COOLDOWN_MS = 3000
const HYDRATE_COOLDOWN_MS = 120_000

const isBrowserOnline = ref(typeof navigator === 'undefined' ? true : navigator.onLine !== false)
const isServerReachable = ref(typeof navigator === 'undefined' ? true : navigator.onLine !== false)
const isSyncing = ref(false)
const isHydrating = ref(false)
const lastSyncAt = ref<number | null>(null)
const lastSyncError = ref<string | null>(null)
const lastSyncedCount = ref(0)
const pendingItems = ref<OutboxItem[]>([])
const failedItems = ref<OutboxItem[]>([])

let activeEnterpriseId = ''
let softOfflineUntil = 0
let syncPromise: Promise<boolean> | null = null
let probeTimer: ReturnType<typeof setInterval> | null = null
let initialized = false
let notifiedOfflineOnce = false
const hydratedAtByEnterprise = new Map<string, number>()

// Dedicated raw fetcher that bypasses the offline interceptor to talk directly to Nitro
const rawFetch = ofetch.create()

function getCurrentEnterpriseId(): string {
    if (activeEnterpriseId) return activeEnterpriseId
    if (typeof localStorage !== 'undefined') {
        try {
            const raw = localStorage.getItem('currentEnterprise')
            if (raw) {
                const parsed = JSON.parse(raw)
                const id = parsed?._id || parsed?.id
                if (id) return String(id)
            }
        } catch {
            // ignore
        }
    }
    return ''
}

function getRawAuthHeaders(): Record<string, string> {
    const headers = buildAuthHeaders()
    const entId = getCurrentEnterpriseId()
    if (entId && !headers['x-enterprise-id']) {
        headers['x-enterprise-id'] = entId
    }
    return headers
}

export function setActiveSyncEnterprise(enterpriseId: string) {
    activeEnterpriseId = String(enterpriseId || '')
    void refreshOutboxState(activeEnterpriseId)
}

export function isSoftOfflineActive(): boolean {
    if (isBrowserOffline()) return true
    return Date.now() < softOfflineUntil
}

export function markNetworkOffline() {
    isServerReachable.value = false
    softOfflineUntil = Date.now() + SOFT_OFFLINE_COOLDOWN_MS
    if (!notifiedOfflineOnce && typeof window !== 'undefined') {
        notifiedOfflineOnce = true
        try {
            useLogger('Офлайн-режим').addLog('warning', 'Нет связи с сервером — работа продолжается локально в IndexedDB')
        } catch {
            // ignore in headless test context
        }
    }
    ensureProbeTimer()
}

export function markNetworkOnline() {
    const wasOffline = !isServerReachable.value || !isBrowserOnline.value
    isBrowserOnline.value = typeof navigator === 'undefined' ? true : navigator.onLine !== false
    isServerReachable.value = true
    softOfflineUntil = 0
    notifiedOfflineOnce = false
    if (wasOffline && pendingItems.value.length > 0) {
        void syncOutboxNow()
    }
}

export async function refreshOutboxState(enterpriseId?: string): Promise<void> {
    const entId = enterpriseId || getCurrentEnterpriseId()
    if (!entId) {
        pendingItems.value = []
        failedItems.value = []
        return
    }
    const items = await getEnterpriseOutbox(entId)
    pendingItems.value = items.filter((i) => i.status === 'pending' || i.status === 'syncing')
    failedItems.value = items.filter((i) => i.status === 'failed')
    if (pendingItems.value.length > 0) {
        ensureProbeTimer()
    }
}

export async function probeServerHealth(): Promise<boolean> {
    if (isBrowserOffline()) {
        isBrowserOnline.value = false
        isServerReachable.value = false
        return false
    }
    isBrowserOnline.value = true
    try {
        const res = await rawFetch<{ ok: boolean }>('/api/system/health', {
            method: 'GET',
            timeout: 2500,
            cache: 'no-store'
        })
        const ok = res?.ok === true
        if (ok) {
            isServerReachable.value = true
            softOfflineUntil = 0
            notifiedOfflineOnce = false
        } else {
            isServerReachable.value = false
        }
        return ok
    } catch {
        isServerReachable.value = false
        return false
    }
}

function splitIntoBatches(items: OutboxItem[]): OutboxItem[][] {
    const batches: OutboxItem[][] = []
    let current: OutboxItem[] = []
    let currentBytes = 0

    for (const item of items) {
        const approxBytes = JSON.stringify(item).length
        if (current.length >= MAX_BATCH_OPS || (current.length > 0 && currentBytes + approxBytes > MAX_BATCH_BYTES)) {
            batches.push(current)
            current = []
            currentBytes = 0
        }
        current.push(item)
        currentBytes += approxBytes
    }
    if (current.length) batches.push(current)
    return batches
}

export async function syncOutboxNow(enterpriseId?: string): Promise<boolean> {
    const entId = enterpriseId || getCurrentEnterpriseId()
    if (!entId) return true
    if (isBrowserOffline()) {
        markNetworkOffline()
        return false
    }
    if (syncPromise) return syncPromise

    syncPromise = (async () => {
        const db = getOfflineDb()
        const allPending = (await getEnterpriseOutbox(entId)).filter((i) => i.status === 'pending')
        if (!allPending.length) {
            await refreshOutboxState(entId)
            stopProbeTimerIfIdle()
            return true
        }

        isSyncing.value = true
        lastSyncError.value = null
        let totalSynced = 0
        let hadNetworkAbort = false

        try {
            const batches = splitIntoBatches(allPending)
            for (const batch of batches) {
                if (isBrowserOffline()) {
                    hadNetworkAbort = true
                    break
                }

                await Promise.all(batch.map((item) => db.outbox.update(item.seq!, { status: 'syncing' })))
                await refreshOutboxState(entId)

                try {
                    const payloadOps = batch.map((item) => ({
                        opId: item.opId,
                        kind: item.kind,
                        db: item.db,
                        col: item.col,
                        targetId: item.targetId,
                        query: item.query,
                        body: item.body
                    }))

                    const res = await rawFetch<{
                        ok: boolean
                        results: Array<{ opId: string; status: 'ok' | 'error'; retryable?: boolean; message?: string; result?: any }>
                        halted?: { opId: string; retryable: true; message: string } | null
                    }>(`/api/enterprises/${entId}/offline-sync`, {
                        method: 'POST',
                        headers: getRawAuthHeaders(),
                        body: { ops: payloadOps },
                        timeout: 25_000
                    })

                    isServerReachable.value = true
                    softOfflineUntil = 0
                    const resultMap = new Map((res?.results || []).map((r) => [r.opId, r]))

                    for (const item of batch) {
                        const r = resultMap.get(item.opId)
                        if (!r) {
                            // Not processed because batch halted on an earlier item
                            await db.outbox.update(item.seq!, { status: 'pending' })
                            continue
                        }
                        if (r.status === 'ok') {
                            await db.outbox.delete(item.seq!)
                            totalSynced++
                        } else if (r.retryable) {
                            await db.outbox.update(item.seq!, {
                                status: 'pending',
                                attempts: (item.attempts || 0) + 1,
                                lastError: r.message || 'Временная ошибка'
                            })
                        } else {
                            await db.outbox.update(item.seq!, {
                                status: 'failed',
                                attempts: (item.attempts || 0) + 1,
                                lastError: r.message || 'Ошибка валидации на сервере'
                            })
                            lastSyncError.value = r.message || 'Часть изменений не принята сервером'
                        }
                    }

                    if (res?.halted) {
                        hadNetworkAbort = true
                        markNetworkOffline()
                        break
                    }
                } catch (err: any) {
                    // Revert batch back to pending if network dropped mid-flight
                    await Promise.all(
                        batch.map((item) =>
                            db.outbox.update(item.seq!, {
                                status: 'pending',
                                attempts: (item.attempts || 0) + 1,
                                lastError: extractErrorMessage(err) || 'Нет связи с сервером'
                            })
                        )
                    )
                    if (isOfflineError(err)) {
                        hadNetworkAbort = true
                        markNetworkOffline()
                    } else {
                        lastSyncError.value = extractErrorMessage(err) || 'Ошибка синхронизации'
                    }
                    break
                }
            }
        } finally {
            isSyncing.value = false
            await refreshOutboxState(entId)
            if (totalSynced > 0) {
                lastSyncedCount.value = totalSynced
                lastSyncAt.value = Date.now()
                try {
                    useLogger('Офлайн-синхронизация').addLog('success', `Синхронизировано изменений с базой: ${totalSynced}`)
                    useNotifications('Синхронизация').addNotification(
                        'success',
                        `Синхронизировано изменений в основную базу: ${totalSynced}`
                    )
                } catch {
                    // ignore outside app context
                }
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(
                        new CustomEvent('moloflow:offline-synced', {
                            detail: { enterpriseId: entId, syncedCount: totalSynced }
                        })
                    )
                }
            }
            stopProbeTimerIfIdle()
        }

        return !hadNetworkAbort
    })().finally(() => {
        syncPromise = null
    })

    return syncPromise
}

export async function retryFailedOps(enterpriseId?: string): Promise<boolean> {
    const entId = enterpriseId || getCurrentEnterpriseId()
    if (!entId) return false
    const db = getOfflineDb()
    const failed = (await getEnterpriseOutbox(entId)).filter((i) => i.status === 'failed')
    if (!failed.length) return true
    await Promise.all(failed.map((item) => db.outbox.update(item.seq!, { status: 'pending', lastError: null })))
    await refreshOutboxState(entId)
    return syncOutboxNow(entId)
}

export async function discardFailedOp(seq: number, enterpriseId?: string): Promise<void> {
    const db = getOfflineDb()
    await db.outbox.delete(seq)
    await refreshOutboxState(enterpriseId)
}

export async function discardAllFailedOps(enterpriseId?: string): Promise<void> {
    const entId = enterpriseId || getCurrentEnterpriseId()
    if (!entId) return
    const db = getOfflineDb()
    const failed = (await getEnterpriseOutbox(entId)).filter((i) => i.status === 'failed')
    await db.outbox.bulkDelete(failed.map((f) => f.seq!).filter(Boolean))
    await refreshOutboxState(entId)
}

/**
 * Best-effort keepalive flush on tab/app close when the pending payload fits in the browser keepalive budget.
 */
export function flushOutboxKeepalive(enterpriseId?: string) {
    const entId = enterpriseId || getCurrentEnterpriseId()
    if (!entId || isBrowserOffline() || typeof fetch === 'undefined') return
    const pending = pendingItems.value.filter((i) => i.enterpriseId === entId && i.status === 'pending')
    if (!pending.length) return

    const ops = pending.slice(0, 15).map((item) => ({
        opId: item.opId,
        kind: item.kind,
        db: item.db,
        col: item.col,
        targetId: item.targetId,
        query: item.query,
        body: item.body
    }))
    const payload = JSON.stringify({ ops })
    if (payload.length > 60_000) return

    try {
        void fetch(`/api/enterprises/${encodeURIComponent(entId)}/offline-sync`, {
            method: 'POST',
            keepalive: true,
            headers: {
                'Content-Type': 'application/json',
                ...getRawAuthHeaders()
            },
            body: payload
        }).catch(() => {})
    } catch {
        // Items stay safely in IndexedDB outbox for next startup
    }
}

function ensureProbeTimer() {
    if (probeTimer || typeof window === 'undefined') return
    probeTimer = setInterval(async () => {
        const hasPending = pendingItems.value.length > 0
        if (!hasPending && isServerReachable.value) {
            stopProbeTimerIfIdle()
            return
        }
        if (isBrowserOffline()) return
        const healthy = await probeServerHealth()
        if (healthy && pendingItems.value.length > 0) {
            await syncOutboxNow()
        }
    }, PROBE_INTERVAL_MS)
}

function stopProbeTimerIfIdle() {
    if (probeTimer && pendingItems.value.length === 0 && isServerReachable.value) {
        clearInterval(probeTimer)
        probeTimer = null
    }
}

/**
 * Pre-warms IndexedDB with enterprise directories, workspace documents, modules, menu, and plugins
 * while online so the user can immediately continue working offline without missing unvisited records.
 */
export async function hydrateEnterpriseOfflineCache(enterpriseId?: string, force = false): Promise<void> {
    const entId = enterpriseId || getCurrentEnterpriseId()
    if (!entId || isBrowserOffline() || isHydrating.value) return
    if (!force) {
        const lastAt = hydratedAtByEnterprise.get(entId) || 0
        if (Date.now() - lastAt < HYDRATE_COOLDOWN_MS) return
    }
    // Wait until pending outbox changes are pushed first so server cache is consistent
    if (pendingItems.value.length > 0) {
        const synced = await syncOutboxNow(entId)
        if (!synced || pendingItems.value.length > 0) return
    }

    isHydrating.value = true
    const db = getOfflineDb()
    const headers = getRawAuthHeaders()

    try {
        // 1. MoloDB schemas + directory metadata + menu + plugins + modules list
        const [dbsRes, foldersRes, docsRes, modsRes, menuRes, pluginsRes] = await Promise.allSettled([
            rawFetch<any>(`/api/enterprises/${entId}/moloDb`, { headers }),
            rawFetch<any[]>('/api/workspace/folders', { query: { enterpriseId: entId }, headers }),
            rawFetch<any[]>('/api/workspace/documents', { query: { enterpriseId: entId }, headers }),
            rawFetch<any>(`/api/enterprises/${entId}/dynamicModules`, { params: { minimal: '0' }, headers }),
            rawFetch<any>('/api/menu', { query: { enterpriseId: entId }, headers }),
            rawFetch<any>(`/api/enterprises/${entId}/moloDb/company/plugins`, {
                method: 'POST',
                headers,
                body: { op: 'find', filter: {}, limit: 200 }
            })
        ])

        if (dbsRes.status === 'fulfilled' && Array.isArray(dbsRes.value?.databases)) {
            for (const d of dbsRes.value.databases) {
                await db.moloDbDefs.put({
                    key: entPk(entId, d.name),
                    enterpriseId: entId,
                    name: d.name,
                    title: d.title || '',
                    description: d.description || '',
                    collections: toPlain(d.collections || []),
                    updatedAt: Date.now()
                })
            }
        }

        if (foldersRes.status === 'fulfilled' && Array.isArray(foldersRes.value)) {
            for (const f of foldersRes.value) {
                await db.workspaceFolders.put({
                    pk: entPk(entId, f.id),
                    enterpriseId: entId,
                    id: String(f.id),
                    name: String(f.name),
                    parentId: f.parentId ? String(f.parentId) : null,
                    createdAt: Number(f.createdAt || Date.now()),
                    updatedAt: Number(f.updatedAt || Date.now())
                })
            }
        }

        const docMetas: any[] = docsRes.status === 'fulfilled' && Array.isArray(docsRes.value) ? docsRes.value : []
        for (const meta of docMetas) {
            const pk = entPk(entId, meta.id)
            const existing = await db.workspaceDocuments.get(pk)
            const staleOrMissing = !existing || !existing.hasContent || Number(existing.updatedAt) < Number(meta.updatedAt)
            if (!existing) {
                await db.workspaceDocuments.put({
                    pk,
                    enterpriseId: entId,
                    id: String(meta.id),
                    folderId: meta.folderId ? String(meta.folderId) : null,
                    name: String(meta.name),
                    type: meta.type,
                    size: Number(meta.size || 0),
                    data: meta.type === 'word' || meta.type === 'pdf' || meta.type === 'image' ? '' : {},
                    hasContent: false,
                    createdAt: Number(meta.createdAt || Date.now()),
                    updatedAt: Number(meta.updatedAt || Date.now())
                })
            }
            if (staleOrMissing && Number(meta.size || 0) <= 5 * 1024 * 1024) {
                try {
                    const full = await rawFetch<any>(`/api/workspace/documents/${meta.id}`, {
                        query: { enterpriseId: entId },
                        headers
                    })
                    await db.workspaceDocuments.put({
                        pk,
                        enterpriseId: entId,
                        id: String(full.id),
                        folderId: full.folderId ? String(full.folderId) : null,
                        name: String(full.name),
                        type: full.type,
                        size: Number(full.size || 0),
                        data: toPlain(full.data),
                        hasContent: true,
                        createdAt: Number(full.createdAt || Date.now()),
                        updatedAt: Number(full.updatedAt || Date.now())
                    })
                } catch {
                    // ignore individual doc errors
                }
            }
        }

        if (modsRes.status === 'fulfilled' && Array.isArray(modsRes.value?.modules)) {
            for (const m of modsRes.value.modules) {
                const id = String(m._id || m.moduleId)
                await db.dynamicModules.put({
                    pk: entPk(entId, id),
                    enterpriseId: entId,
                    _id: id,
                    fileName: String(m.fileName || ''),
                    doc: toPlain(m),
                    hasFullContent: typeof m.code === 'string',
                    updatedAt: Date.now()
                })
            }
        }

        if (menuRes.status === 'fulfilled' && Array.isArray(menuRes.value?.groups)) {
            for (const g of menuRes.value.groups) {
                const id = String(g.id || g.placeName || g._id)
                await db.menuGroups.put({
                    pk: entPk(entId, id),
                    enterpriseId: entId,
                    id,
                    order: Number(g.order || 0),
                    doc: toPlain(g),
                    updatedAt: Date.now()
                })
            }
        }

        if (pluginsRes.status === 'fulfilled' && Array.isArray(pluginsRes.value?.items)) {
            for (const p of pluginsRes.value.items) {
                const id = String(p._id || p.id)
                await db.plugins.put({
                    pk: entPk(entId, id),
                    enterpriseId: entId,
                    _id: id,
                    name: String(p.name || id),
                    doc: toPlain(p),
                    updatedAt: Date.now()
                })
            }
        }

        // 2. Cache directories (departments, definitions, base & custom directories)
        const dirCols = new Set<string>([
            'directory_departments',
            'directory_definitions',
            'departments',
            'counterparties',
            'bank_accounts',
            'nomenclature',
            'glossary'
        ])
        if (dbsRes.status === 'fulfilled' && Array.isArray(dbsRes.value?.databases)) {
            const dirDb = dbsRes.value.databases.find((d: any) => d.name === 'directories')
            for (const c of dirDb?.collections || []) {
                if (c?.name) dirCols.add(String(c.name))
            }
        }

        for (const colName of dirCols) {
            if (isBrowserOffline()) break
            try {
                const res = await rawFetch<any>(`/api/enterprises/${entId}/moloDb/directories/${colName}`, {
                    method: 'POST',
                    headers,
                    body: { op: 'find', filter: {}, limit: 1000 }
                })
                if (Array.isArray(res?.items)) {
                    for (const item of res.items) {
                        const id = String(item._id || item.id || '')
                        if (!id) continue
                        await db.moloDbRecords.put({
                            pk: `${entId}:directories:${colName}:${id}`,
                            enterpriseId: entId,
                            db: 'directories',
                            col: colName,
                            _id: id,
                            doc: toPlain(item),
                            updatedAt: Date.now()
                        })
                    }
                }
            } catch {
                // continue hydrating other collections
            }
        }

        hydratedAtByEnterprise.set(entId, Date.now())
    } finally {
        isHydrating.value = false
    }
}

export async function initOfflineSync(): Promise<void> {
    if (initialized) return
    initialized = true

    await recoverStuckSyncingOps()
    await refreshOutboxState()

    if (typeof window !== 'undefined') {
        window.addEventListener('online', () => {
            isBrowserOnline.value = true
            void probeServerHealth().then((ok) => {
                if (ok) void syncOutboxNow()
            })
        })
        window.addEventListener('offline', () => {
            isBrowserOnline.value = false
            markNetworkOffline()
        })
        window.addEventListener('focus', () => {
            if (!isBrowserOffline() && (pendingItems.value.length > 0 || !isServerReachable.value)) {
                void probeServerHealth().then((ok) => {
                    if (ok && pendingItems.value.length > 0) void syncOutboxNow()
                })
            }
        })
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && !isBrowserOffline() && pendingItems.value.length > 0) {
                void probeServerHealth().then((ok) => {
                    if (ok) void syncOutboxNow()
                })
            }
        })
        window.addEventListener('beforeunload', () => {
            flushOutboxKeepalive()
        })
        window.addEventListener('pagehide', () => {
            flushOutboxKeepalive()
        })
    }

    if (pendingItems.value.length > 0 && !isBrowserOffline()) {
        void syncOutboxNow()
    }
}

export function useOfflineSync() {
    const pendingCount = computed(() => pendingItems.value.length)
    const failedCount = computed(() => failedItems.value.length)
    const isOfflineMode = computed(() => !isBrowserOnline.value || !isServerReachable.value)

    return {
        isBrowserOnline,
        isServerReachable,
        isOfflineMode,
        isSyncing,
        isHydrating,
        pendingItems,
        failedItems,
        pendingCount,
        failedCount,
        lastSyncAt,
        lastSyncError,
        lastSyncedCount,
        syncNow: () => syncOutboxNow(),
        retryFailed: () => retryFailedOps(),
        discardFailed: (seq: number) => discardFailedOp(seq),
        discardAllFailed: () => discardAllFailedOps(),
        hydrateCache: (force = true) => hydrateEnterpriseOfflineCache(undefined, force),
        refreshState: () => refreshOutboxState()
    }
}
