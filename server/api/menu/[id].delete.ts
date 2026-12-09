// server/api/menu/[id].delete.ts
// Удаление группы или элемента меню строго внутри базы предприятия.
import { defineEventHandler, getRouterParam, getQuery, createError } from 'h3'
import { Types } from 'mongoose'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'
import { checkEnterpriseAccess } from '~~/server/utils/auth/enterpriseAuth'

export default defineEventHandler(async (event) => {
    const id = getRouterParam(event, 'id')
    const query = getQuery(event)
    const enterpriseId = String(query.enterpriseId || '').trim()

    if (!enterpriseId || !Types.ObjectId.isValid(enterpriseId)) {
        throw createError({ statusCode: 400, statusMessage: 'Не передан или некорректный enterpriseId' })
    }

    await checkEnterpriseAccess(event, enterpriseId, ['Администратор', 'Управляющий'])

    const { Menu } = tenantModels(enterpriseId)

    // Удаление целой группы (по _id или строковому id)
    let deleted = false
    if (Types.ObjectId.isValid(String(id))) {
        const res = await Menu.findByIdAndDelete(id)
        if (res) deleted = true
    }
    if (!deleted) {
        const res = await Menu.findOneAndDelete({ id })
        if (res) deleted = true
    }

    // Если удаляется отдельный элемент меню (не группа) — удаляем его из списков items групп
    if (!deleted) {
        await Menu.updateMany(
            {},
            { $pull: { items: { $or: [{ id }, { placeName: id }] } } as any }
        )
    }

    return { success: true }
})
