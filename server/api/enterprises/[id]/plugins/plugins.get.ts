// server/api/enterprises/[id]/plugins/plugins.get.ts
// Возвращает файлы активных плагинов для модуля/окна из БД предприятия.
import { defineEventHandler, getRouterParam, getQuery, createError } from 'h3'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'

export default defineEventHandler(async (event) => {
    const enterpriseId = getRouterParam(event, 'id') || getRouterParam(event, 'enterpriseId')
    const fileName = getRouterParam(event, 'fileName') || (getQuery(event).fileName as string)

    if (!enterpriseId || !fileName) {
        throw createError({ statusCode: 400, message: 'ID предприятия или fileName модуля не указан' })
    }

    const { Plugin } = tenantModels(enterpriseId)

    const plugins = await Plugin.find({
        $or: [
            { targetFileName: fileName },
            { targetWindow: fileName },
            { name: fileName }
        ],
        isActive: { $ne: false },
        isEnabled: { $ne: false }
    })
        .select('name fileName files targetFileName targetWindow')
        .lean()

    const files = plugins.flatMap((plugin: any) =>
        (plugin.files || []).map((file: any) => ({
            ...file,
            path: `plugins/${plugin.fileName || plugin.name}/${file.path || file.name}`,
            pluginId: plugin._id,
            pluginName: plugin.name
        }))
    )

    return { success: true, files, pluginsCount: plugins.length }
})
