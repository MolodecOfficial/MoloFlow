import { defineEventHandler, getRouterParam, createError } from 'h3'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'

export default defineEventHandler(async (event) => {
    const enterpriseId = getRouterParam(event, 'id') || getRouterParam(event, 'enterpriseId')
    const pluginId = getRouterParam(event, 'pluginId')
    if (!enterpriseId || !pluginId) {
        throw createError({ statusCode: 400, message: 'ID предприятия или плагина не указан' })
    }

    const { Plugin } = tenantModels(enterpriseId)
    const existing = await Plugin.findOne({
        $or: [{ _id: pluginId }, { name: pluginId }],
        isActive: { $ne: false }
    })

    if (!existing) {
        throw createError({ statusCode: 404, message: 'Плагин не найден' })
    }

    // Мягкое удаление (isActive: false)
    await Plugin.findByIdAndUpdate(existing._id, { $set: { isActive: false } })

    return { success: true }
})
