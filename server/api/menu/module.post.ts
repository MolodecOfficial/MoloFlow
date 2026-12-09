// server/api/menu/module.post.ts
// Привязка динамического модуля к меню предприятия.
// Изменения сохраняются исключительно в базе данных предприятия (molo_ent_<id>, коллекция menus).
import { defineEventHandler, readBody, createError } from 'h3'
import { Types } from 'mongoose'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'
import { checkEnterpriseAccess } from '~~/server/utils/auth/enterpriseAuth'

export default defineEventHandler(async (event) => {
    const body = (await readBody(event)) || {}
    const { enterpriseId, groupId, parentId, module } = body

    if (!enterpriseId || !groupId || !module) {
        throw createError({ statusCode: 400, statusMessage: 'Не переданы обязательные поля (enterpriseId, groupId, module)' })
    }

    await checkEnterpriseAccess(event, enterpriseId, ['Администратор', 'Управляющий'])

    const { Menu } = tenantModels(enterpriseId)

    // Поиск группы по ObjectId либо по строковому id (placeName)
    const groupQuery: any = Types.ObjectId.isValid(groupId)
        ? { $or: [{ _id: new Types.ObjectId(groupId) }, { id: String(groupId) }, { placeName: String(groupId) }] }
        : { $or: [{ id: String(groupId) }, { placeName: String(groupId) }] }

    const group: any = await Menu.findOne(groupQuery)
    if (!group) {
        throw createError({ statusCode: 404, statusMessage: `Группа меню "${groupId}" не найдена` })
    }

    const newMenuItem = {
        id: module.fileName || `module_${module._id}`,
        placeName: module.fileName,
        title: module.name,
        format: module.format || 'vue',
        isModule: true,
        moduleId: String(module._id),
        isActive: true,
        requiredRole: module.requiredRole || [],
        items: []
    }

    const items = group.items || []

    if (parentId) {
        const insertIntoChildren = (list: any[]): boolean => {
            for (const item of list) {
                if (String(item.id) === String(parentId) || String(item._id) === String(parentId) || item.placeName === String(parentId)) {
                    item.items = item.items || []
                    item.items.push(newMenuItem)
                    return true
                }
                if (item.items && insertIntoChildren(item.items)) {
                    return true
                }
            }
            return false
        }

        const inserted = insertIntoChildren(items)
        if (!inserted) {
            items.push(newMenuItem)
        }
    } else {
        items.push(newMenuItem)
    }

    await Menu.updateOne(
        { _id: group._id },
        { $set: { items, updatedAt: new Date() } }
    )

    return { success: true, item: newMenuItem }
})
