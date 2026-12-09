import { defineEventHandler, getRouterParam, getQuery, createError } from 'h3'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'
import { ensureCompanyDb } from '~~/server/utils/tenant/enterpriseDb'

export default defineEventHandler(async (event) => {
    const enterpriseId = getRouterParam(event, 'id') || getRouterParam(event, 'enterpriseId')
    if (!enterpriseId) {
        throw createError({ statusCode: 400, message: 'ID предприятия не указан' })
    }

    await ensureCompanyDb(enterpriseId)

    const query = getQuery(event)
    const targetWindow = (query.targetWindow as string) || (query.window as string) || ''

    const filter: any = {
        isActive: { $ne: false }
    }

    if (targetWindow && targetWindow !== 'all') {
        filter.$or = [
            { targetWindow },
            { targetWindow: 'all' },
            { targetFileName: targetWindow }
        ]
    }

    const { Plugin } = tenantModels(enterpriseId)
    const plugins = await Plugin.find(filter)
        .sort({ createdAt: -1 })
        .lean()

    return { success: true, plugins, total: plugins.length }
})
