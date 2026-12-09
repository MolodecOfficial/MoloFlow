// server/api/menu/index.get.ts
// Меню всегда возвращается из базы данных предприятия (molo_ent_<id>, коллекция menus).
// Центральная база данных НЕ хранит меню.
import { defineEventHandler, getQuery, createError } from 'h3'
import { DEFAULT_MENU_TREE, syncTenantMenu } from '~~/server/utils/seeds/defaultMenuSeed'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'
import { isMongoConnected, isMongoConnectivityError } from '~~/server/utils/db/mongoHealth'

function deduplicateMenuGroups(groups: any[]): any[] {
    const map = new Map<string, any>()
    for (const g of groups) {
        const key = String(g.id || g.placeName || g.title || g._id)
        if (!map.has(key)) {
            map.set(key, { ...g })
        } else {
            // Если попался дубликат группы — мерджим уникальные подпункты
            const existing = map.get(key)
            const existingItems = Array.isArray(existing.items) ? existing.items : []
            const seenItems = new Set(existingItems.map((it: any) => String(it.id || it.placeName || it.title)))
            for (const item of (g.items || [])) {
                const itemKey = String(item.id || item.placeName || item.title)
                if (!seenItems.has(itemKey)) {
                    existingItems.push(item)
                    seenItems.add(itemKey)
                }
            }
            existing.items = existingItems
        }
    }
    return Array.from(map.values())
}

export default defineEventHandler(async (event) => {
    const query = getQuery(event)
    const enterpriseId = String(query.enterpriseId || '').trim()
    const force = query.force === 'true' || query.force === '1'

    // Если передан enterpriseId — работаем строго с базой предприятия
    if (enterpriseId) {
        if (!isMongoConnected()) {
            throw createError({ statusCode: 503, message: 'MongoDB недоступна в офлайн-режиме' })
        }
        try {
            await syncTenantMenu(enterpriseId, force)
            const { Menu } = tenantModels(enterpriseId)
            const tenantGroups = await Menu
                .find({ isActive: { $ne: false } })
                .sort({ order: 1 })
                .lean()

            if (tenantGroups && tenantGroups.length > 0) {
                return { groups: deduplicateMenuGroups(tenantGroups) }
            }
        } catch (e: any) {
            console.warn('[api/menu] Ошибка чтения меню предприятия:', e)
            if (isMongoConnectivityError(e)) {
                throw createError({ statusCode: 503, message: 'База данных меню временно недоступна' })
            }
        }
    }

    // Если предприятие не выбрано (начальный экран), отдаём дефолтное дерево в памяти
    return { groups: deduplicateMenuGroups(DEFAULT_MENU_TREE) }
})
