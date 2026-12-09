import { defineEventHandler, getRouterParam, readBody, createError } from 'h3'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'

export default defineEventHandler(async (event) => {
    const enterpriseId = getRouterParam(event, 'id') || getRouterParam(event, 'enterpriseId')
    const pluginId = getRouterParam(event, 'pluginId')
    if (!enterpriseId || !pluginId) {
        throw createError({ statusCode: 400, message: 'ID предприятия или плагина не указан' })
    }

    const body = (await readBody(event)) || {}
    const { Plugin } = tenantModels(enterpriseId)

    const existing = await Plugin.findOne({
        $or: [{ _id: pluginId }, { name: pluginId }],
        isActive: { $ne: false }
    })

    if (!existing) {
        throw createError({ statusCode: 404, message: 'Плагин не найден' })
    }

    const updateData: any = {
        updatedAt: new Date()
    }

    if (body.title !== undefined) updateData.title = String(body.title).trim()
    if (body.description !== undefined) updateData.description = body.description
    if (body.sticker !== undefined) updateData.sticker = body.sticker
    if (body.targetWindow !== undefined) updateData.targetWindow = body.targetWindow
    if (body.slot !== undefined) updateData.slot = body.slot
    if (body.anchorComponent !== undefined) updateData.anchorComponent = body.anchorComponent
    if (body.format !== undefined) updateData.format = body.format
    if (body.code !== undefined) updateData.code = body.code
    if (body.files !== undefined) updateData.files = body.files
    if (body.dependencies !== undefined) updateData.dependencies = body.dependencies
    if (body.devDependencies !== undefined) updateData.devDependencies = body.devDependencies
    if (body.isEnabled !== undefined) updateData.isEnabled = !!body.isEnabled
    if (body.version !== undefined) updateData.version = Number(body.version) + 1
    if (body.config !== undefined) updateData.config = body.config

    const updated = await Plugin.findByIdAndUpdate(
        existing._id,
        { $set: updateData },
        { new: true }
    ).lean()

    return { success: true, plugin: updated }
})
