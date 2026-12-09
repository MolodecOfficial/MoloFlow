import dns from 'node:dns'
import { ensureMongoConnected } from '~~/server/utils/db/mongoHealth'

// Опционально: настраиваем Cloudflare DNS только если стандартный резолвер сбоит,
// либо аккуратно оборачиваем, чтобы не ронять системные запросы
try {
    dns.setServers(['1.1.1.1', '1.0.0.1'])
} catch {
    console.warn('⚠️ Не удалось установить кастомные DNS-серверы, используем системные')
}

export default defineNitroPlugin(async () => {
    const config = useRuntimeConfig()
    const uri = (config.mongodb as string) || process.env.MONGODB_URI

    if (!uri) {
        console.error('❌ MONGODB_URI не задан в .env или nuxt.config.ts')
        return
    }

    console.log('⇆ Устанавливаю подключение к MongoDB...')
    const ok = await ensureMongoConnected({ timeoutMs: 8000, force: true })
    if (ok) {
        console.log('✓ MongoDB успешно подключена')
    } else {
        console.warn('⚠️ MongoDB недоступна при запуске — переподключение произойдёт автоматически при появлении сети')
    }
})
