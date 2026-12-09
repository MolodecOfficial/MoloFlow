// app/composables/useMoloDb.ts
import { useAppStore } from '~~/stores/appStore'
import { buildAuthHeaders } from '~~/server/utils/auth/authContext'

export class MoloDbClientError extends Error {
    status?: number

    constructor(message: string, status?: number) {
        super(message)
        this.name = 'MoloDbClientError'
        this.status = status
    }
}

function session() {
    const app: any = typeof useAppStore === 'function' ? useAppStore() : null
    let enterpriseId = String(app?.getEnterpriseId?.() || app?.currentEnterprise?._id || app?.enterpriseId || '')
    if (!enterpriseId && typeof localStorage !== 'undefined') {
        enterpriseId = localStorage.getItem('last_enterprise_id') || localStorage.getItem('current_enterprise_id') || ''
    }
    return { enterpriseId, headers: (): Record<string, string> => buildAuthHeaders(app?.currentUser?._id) }
}

async function request<T = any>(path: string, opts: { method?: string; body?: any } = {}): Promise<T> {
    const { enterpriseId, headers } = session()
    if (!enterpriseId) throw new MoloDbClientError('Предприятие не выбрано')
    try {
        return await $fetch<T>(`/api/enterprises/${enterpriseId}${path}`, {
            method: (opts.method || 'GET') as any,
            body: opts.body,
            headers: headers()
        })
    } catch (e: any) {
        throw new MoloDbClientError(e?.data?.message || e?.statusMessage || e?.message || 'Ошибка запроса', e?.statusCode || e?.status)
    }
}

const strip = ({ success, ...rest }: any) => rest
const target = (t: any) => {
    if (typeof t === 'string') return { id: t }
    if (t && t._id) return { id: String(t._id) }
    if (t && typeof t === 'object' && 'filter' in t && typeof t.filter === 'object') return { filter: t.filter }
    return { filter: t ?? {} }
}

function collectionApi(call: (body: any) => Promise<any>) {
    return {
        find: async (filter: any = {}, o: any = {}) => (await call({ op: 'find', filter, ...o, withTotal: false })).items,
        page: async (filter: any = {}, o: any = {}) => strip(await call({ op: 'find', filter, ...o })),
        findOne: async (filter: any = {}, o: any = {}) => (await call({ op: 'findOne', filter, ...o })).item,
        get: async (id: string) => (await call({ op: 'get', id })).item,
        count: async (filter: any = {}) => (await call({ op: 'count', filter })).count,
        insert: async (doc: any) => (await call({ op: 'insert', doc })).item,
        insertMany: async (docs: any[]) => (await call({ op: 'insertMany', docs })).items,
        update: async (t: any, patch: any = {}, o: any = {}) => {
            let filterObj: any
            let patchObj: any = patch
            let optsObj: any = o

            if (t && typeof t === 'object' && !Array.isArray(t) && ('patch' in t || 'filter' in t) && (!patch || Object.keys(patch).length === 0)) {
                const { filter: f, patch: p, id: i, ...rest } = t
                filterObj = f ? { filter: f } : i ? { id: String(i) } : (t._id ? { id: String(t._id) } : { filter: {} })
                patchObj = p || {}
                optsObj = { ...rest, ...o }
            } else {
                filterObj = target(t)
            }

            return strip(await call({
                op: 'update',
                ...filterObj,
                patch: patchObj,
                ...optsObj
            }))
        },
        delete: async (t: any, o: any = {}) => {
            let filterObj: any
            let optsObj: any = o

            if (t && typeof t === 'object' && !Array.isArray(t) && 'filter' in t && !t._id) {
                const { filter: f, ...rest } = t
                filterObj = { filter: f }
                optsObj = { ...rest, ...o }
            } else {
                filterObj = target(t)
            }

            return strip(await call({ op: 'delete', ...filterObj, ...optsObj }))
        },
        clear: async () => strip(await call({ op: 'delete', filter: {}, many: true, all: true }))
    }
}

export function useMoloDb(dbName: string) {
    const collection = (name: string) => collectionApi((body) => request(`/moloDb/${dbName}/${name}`, {
        method: 'POST',
        body
    }))
    return new Proxy({ collection } as Record<string, any>, {
        get: (t, prop: string) => (prop in t ? t[prop] : typeof prop === 'string' ? collection(prop) : undefined)
    })
}

export function useMoloDbAdmin() {
    return {
        enterpriseId: () => session().enterpriseId,
        list: () => request<{ databases: any[]; limits: Record<string, number> }>('/moloDb'),
        createDb: (def: any) => request('/moloDb', { method: 'POST', body: def }),
        updateDb: (name: string, def: any, opts: {
            confirmDelete?: boolean
        } = {}) => request(`/moloDb/${name}`, {
            method: 'PUT',
            body: { ...def, confirmDelete: opts.confirmDelete === true }
        }),
        deleteDb: (name: string) => request(`/moloDb/${name}?confirm=true`, { method: 'DELETE' }),
        data: (db: string, col: string, body: any) => request(`/moloDb/${db}/${col}`, { method: 'POST', body }),

        syncEnterpriseData: () => request<{ success: boolean; message: string }>('/sync', { method: 'POST' }),

        endpoints: {
            list: async () => {
                const res = await request<{ endpoints: any[] }>('/moloEndpoints')
                return Array.isArray(res?.endpoints) ? res.endpoints : []
            },
            save: async (ep: any) => {
                const res = await request<any>('/moloEndpoints', { method: 'POST', body: ep })
                return {
                    ...(res?.endpoint || {}),
                    connectKey: res?.connectKey
                }
            },
            publish: async (id: string) => request(`/moloEndpoints/${id}/publish`, { method: 'POST' }),
            unpublish: async (id: string) => request(`/moloEndpoints/${id}/unpublish`, { method: 'POST' }),
            remove: (id: string) => request(`/moloEndpoints/${id}`, { method: 'DELETE' })
        },
        modules: async () => {
            const res: any = await request('/dynamicModules?minimal=1')
            return (res.modules || []).filter((m: any) => m.format === 'js' || m.format === 'ts' || m.format === 'py')
        },
        moduleFiles: async (moduleId: string) => {
            const res: any = await request(`/dynamicModules/${moduleId}/files`)
            return (res.files || []).filter((f: any) => f.isServerFile || f.format === 'py' || String(f.path || '').endsWith('.py'))
        },
        endpointUrl: (slug: string) => `${location.origin}/api/x/${session().enterpriseId}/${slug}`
    }
}