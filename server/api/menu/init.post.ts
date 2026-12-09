// server/api/menu/init.post.ts
// Ручная или повторная инициализация меню конкретного предприятия в его локальной базе данных.
import { defineEventHandler, getQuery, readBody, createError } from 'h3'
import { syncTenantMenu } from '~~/server/utils/seeds/defaultMenuSeed'

export default defineEventHandler(async (event) => {
    try {
        const query = getQuery(event)
        const body = (await readBody(event).catch(() => ({}))) || {}
        const enterpriseId = String(body.enterpriseId || query.enterpriseId || '').trim()
        const force = body.force === true || query.force === 'true'

        if (!enterpriseId) {
            throw createError({
                statusCode: 400,
                message: 'enterpriseId обязателен для инициализации меню'
            })
        }

        await syncTenantMenu(enterpriseId, force)

        return {
            success: true,
            message: 'Меню предприятия успешно синхронизировано и обновлено',
            initialized: true
        }
    } catch (error: any) {
        console.error('❌ Ошибка в POST /api/menu/init:', error.message)
        throw createError({
            statusCode: error.statusCode || 500,
            message: error.message || 'Ошибка синхронизации меню'
        })
    }
})
