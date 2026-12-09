import Dexie, { type Table } from 'dexie'

export interface CachedDbDef {
    key: string
    enterpriseId: string
    name: string
    title: string
    description: string
    collections: any[]
    updatedAt: number
}

export interface CachedMoloRecord {
    pk: string
    enterpriseId: string
    db: string
    col: string
    _id: string
    doc: Record<string, any>
    updatedAt: number
}

export interface CachedWorkspaceFolder {
    pk: string
    enterpriseId: string
    id: string
    name: string
    parentId: string | null
    createdAt: number
    updatedAt: number
}

export interface CachedWorkspaceDocument {
    pk: string
    enterpriseId: string
    id: string
    folderId: string | null
    name: string
    type: 'excel' | 'word' | 'pdf' | 'primary' | 'image'
    size: number
    data: any
    hasContent: boolean
    createdAt: number
    updatedAt: number
}

export interface CachedWorkspaceVersion {
    pk: string
    enterpriseId: string
    docId: string
    id: string
    createdAt: number
    comment: string
    size: number
    data?: any
}

export interface CachedDynamicModule {
    pk: string
    enterpriseId: string
    _id: string
    fileName: string
    doc: Record<string, any>
    hasFullContent: boolean
    updatedAt: number
}

export interface CachedMenuGroup {
    pk: string
    enterpriseId: string
    id: string
    order: number
    doc: Record<string, any>
    updatedAt: number
}

export interface CachedPlugin {
    pk: string
    enterpriseId: string
    _id: string
    name: string
    doc: Record<string, any>
    updatedAt: number
}

export interface CachedKvEntry {
    key: string
    enterpriseId: string
    value: any
    updatedAt: number
}

export type OutboxStatus = 'pending' | 'syncing' | 'failed'

export interface OutboxItem {
    seq?: number
    opId: string
    enterpriseId: string
    kind: string
    db?: string
    col?: string
    targetId?: string
    query?: Record<string, any>
    body?: any
    label: string
    createdAt: number
    attempts: number
    status: OutboxStatus
    lastError?: string | null
    nextRetryAt: number
}

export interface OfflineIdMapping {
    pk: string
    enterpriseId: string
    tempId: string
    realId: string
    updatedAt: number
}

export class MoloFlowOfflineDB extends Dexie {
    moloDbDefs!: Table<CachedDbDef, string>
    moloDbRecords!: Table<CachedMoloRecord, string>
    workspaceFolders!: Table<CachedWorkspaceFolder, string>
    workspaceDocuments!: Table<CachedWorkspaceDocument, string>
    workspaceVersions!: Table<CachedWorkspaceVersion, string>
    dynamicModules!: Table<CachedDynamicModule, string>
    menuGroups!: Table<CachedMenuGroup, string>
    plugins!: Table<CachedPlugin, string>
    kvCache!: Table<CachedKvEntry, string>
    outbox!: Table<OutboxItem, number>
    idMap!: Table<OfflineIdMapping, string>

    constructor(dbName = 'MoloFlowOfflineDB') {
        super(dbName)

        this.version(1).stores({
            moloDbDefs: 'key, enterpriseId, [enterpriseId+name]',
            moloDbRecords: 'pk, enterpriseId, [enterpriseId+db+col], [enterpriseId+db+col+_id]',
            workspaceFolders: 'pk, enterpriseId, [enterpriseId+id]',
            workspaceDocuments: 'pk, enterpriseId, [enterpriseId+id], [enterpriseId+folderId]',
            workspaceVersions: 'pk, enterpriseId, [enterpriseId+docId]',
            dynamicModules: 'pk, enterpriseId, [enterpriseId+fileName]',
            menuGroups: 'pk, enterpriseId',
            plugins: 'pk, enterpriseId, [enterpriseId+name]',
            kvCache: 'key, enterpriseId',
            outbox: '++seq, opId, enterpriseId, status, [enterpriseId+status+seq], [enterpriseId+kind+targetId]',
            idMap: 'pk, enterpriseId'
        })
    }
}

let dbInstance: MoloFlowOfflineDB | null = null

export function getOfflineDb(): MoloFlowOfflineDB {
    if (!dbInstance) {
        dbInstance = new MoloFlowOfflineDB()
    }
    return dbInstance
}

export function setOfflineDbInstance(customDb: MoloFlowOfflineDB | null) {
    dbInstance = customDb
}

export const recPk = (enterpriseId: string, db: string, col: string, id: string) =>
    `${enterpriseId}:${db}:${col}:${id}`
export const entPk = (enterpriseId: string, id: string) => `${enterpriseId}:${id}`
export const verPk = (enterpriseId: string, docId: string, id: string) => `${enterpriseId}:${docId}:${id}`
