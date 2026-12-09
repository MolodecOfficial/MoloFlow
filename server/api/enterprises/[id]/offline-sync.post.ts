import { createError, defineEventHandler, getRouterParam, readBody, setResponseStatus } from 'h3'
import { isMongoConnectivityError } from '~~/server/utils/db/mongoHealth'
import { resolveActor, toHttpError } from '~~/server/utils/moloDb/access'
import { applyOfflineOp, type OfflineSyncOp } from '~~/server/utils/offline/applyOfflineOp'
import { getTenantConnection } from '~~/server/utils/tenant/tenantDb'

const RECEIPTS_COLLECTION = 'molo_sync_receipts'
const receiptIndexedTenants = new Set<string>()

async function getReceiptsCollection(enterpriseId: string) {
    const conn = getTenantConnection(enterpriseId)
    const db = conn.db
    if (!db) return null
    const col = db.collection(RECEIPTS_COLLECTION)
    if (!receiptIndexedTenants.has(enterpriseId)) {
        receiptIndexedTenants.add(enterpriseId)
        try {
            await col.createIndex({ opId: 1 }, { unique: true, name: 'molo_sync_op_id' })
            await col.createIndex({ createdAt: 1 }, { expireAfterSeconds: 7 * 86400, name: 'molo_sync_ttl' })
        } catch {
            receiptIndexedTenants.delete(enterpriseId)
        }
    }
    return col
}

function compactReceiptResult(result: any): any {
    if (!result || typeof result !== 'object') return result ?? null
    const out: Record<string, any> = {}
    for (const key of ['success', 'ok', 'id', '_id', 'matched', 'modified', 'deleted', 'upserted']) {
        if (key in result) out[key] = result[key]
    }
    if (result.item && typeof result.item === 'object') {
        out.item = {
            _id: result.item._id ?? result.item.id,
            updatedAt: result.item.updatedAt
        }
    }
    if (result.module && typeof result.module === 'object') {
        out.module = {
            _id: result.module._id,
            version: result.module.version,
            updatedAt: result.module.updatedAt
        }
    }
    return out
}

export default defineEventHandler(async (event) => {
    try {
        const enterpriseId = getRouterParam(event, 'id')
        if (!enterpriseId) throw createError({ statusCode: 400, message: 'Не указано предприятие' })

        const actor = await resolveActor(event, enterpriseId, 'data')
        const body = (await readBody(event)) || {}
        const ops: OfflineSyncOp[] = Array.isArray(body.ops) ? body.ops : []

        if (!ops.length) {
            return { ok: true, results: [] }
        }
        if (ops.length > 100) {
            throw createError({ statusCode: 400, message: 'Слишком большой пакет синхронизации (максимум 100 операций)' })
        }

        const receiptsCol = await getReceiptsCollection(enterpriseId)
        const results: any[] = []
        let halted: { opId: string; retryable: true; message: string } | null = null

        for (const op of ops) {
            if (!op || !op.opId || !op.kind) {
                results.push({
                    opId: op?.opId || '',
                    status: 'error',
                    retryable: false,
                    statusCode: 400,
                    message: 'Некорректный формат операции синхронизации'
                })
                continue
            }

            if (receiptsCol) {
                const existingReceipt = await receiptsCol.findOne({ opId: op.opId })
                if (existingReceipt) {
                    results.push({
                        opId: op.opId,
                        status: 'ok',
                        deduplicated: true,
                        result: existingReceipt.result ?? null
                    })
                    continue
                }
            }

            try {
                const result = await applyOfflineOp(event, enterpriseId, actor, op)
                if (receiptsCol) {
                    await receiptsCol
                        .updateOne(
                            { opId: op.opId },
                            {
                                $setOnInsert: {
                                    opId: op.opId,
                                    enterpriseId,
                                    kind: op.kind,
                                    result: compactReceiptResult(result),
                                    createdAt: new Date()
                                }
                            },
                            { upsert: true }
                        )
                        .catch(() => {})
                }
                results.push({
                    opId: op.opId,
                    status: 'ok',
                    result
                })
            } catch (err: any) {
                if (isMongoConnectivityError(err)) {
                    halted = {
                        opId: op.opId,
                        retryable: true,
                        message: err?.message || 'Потеряно соединение с базой данных'
                    }
                    break
                }
                const statusCode = err?.statusCode || err?.status || 400
                const message = err?.data?.message || err?.statusMessage || err?.message || 'Ошибка применения изменения'
                results.push({
                    opId: op.opId,
                    status: 'error',
                    retryable: false,
                    statusCode,
                    message
                })
            }
        }

        if (halted && results.length === 0) {
            setResponseStatus(event, 503)
        }

        return {
            ok: !halted,
            results,
            halted
        }
    } catch (e: any) {
        if (isMongoConnectivityError(e)) {
            throw createError({ statusCode: 503, message: 'MongoDB временно недоступна' })
        }
        throw toHttpError(e)
    }
})
