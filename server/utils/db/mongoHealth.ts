import mongoose from 'mongoose'

const globalForMongo = globalThis as unknown as {
    __moloMongoConnectPromise?: Promise<boolean> | null
    __moloMongoLastFailAt?: number
}

const FAIL_COOLDOWN_MS = 2500

function resolveMongoUri(): string {
    try {
        const config = useRuntimeConfig()
        if (config?.mongodb) return String(config.mongodb)
    } catch {
        // Fallback outside Nitro request/plugin context
    }
    return process.env.MONGODB_URI || ''
}

export function isMongoConnected(): boolean {
    return mongoose.connection.readyState === 1
}

export function isMongoConnectivityError(err: any): boolean {
    if (!err) return false
    const name = String(err?.name || '')
    const msg = String(err?.message || err?.statusMessage || '')
    const code = err?.statusCode ?? err?.status

    if (code === 502 || code === 503 || code === 504) return true
    if (
        name === 'MongoNetworkError' ||
        name === 'MongoServerSelectionError' ||
        name === 'MongoNotConnectedError' ||
        name === 'MongoWaitQueueTimeoutError' ||
        name === 'MongoNetworkTimeoutError'
    ) {
        return true
    }

    return /MongoDB ещё не подключена|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONNRESET|Topology is closed|Server selection timed out|Client must be connected|buffering timed out|connection.*closed/i.test(
        msg
    )
}

/**
 * Ensures Mongoose has an active connection.
 * Uses a single-flight lock and short fail cooldown so offline callers fail fast
 * instead of stalling, while immediately reconnecting as soon as internet returns.
 */
export async function ensureMongoConnected(
    opts: { timeoutMs?: number; force?: boolean } = {}
): Promise<boolean> {
    if (mongoose.connection.readyState === 1) return true

    const uri = resolveMongoUri()
    if (!uri) return false

    if (globalForMongo.__moloMongoConnectPromise) {
        return globalForMongo.__moloMongoConnectPromise
    }

    const lastFailAt = globalForMongo.__moloMongoLastFailAt || 0
    if (!opts.force && lastFailAt && Date.now() - lastFailAt < FAIL_COOLDOWN_MS) {
        return false
    }

    const timeoutMs = Math.max(1000, Math.min(opts.timeoutMs ?? 5000, 15000))

    globalForMongo.__moloMongoConnectPromise = (async () => {
        try {
            // If a stale disconnected socket state remains, reset cleanly before reconnecting
            if (mongoose.connection.readyState === 3) {
                try {
                    await mongoose.disconnect()
                } catch {
                    // ignore
                }
            }

            await mongoose.connect(uri, {
                serverSelectionTimeoutMS: timeoutMs,
                connectTimeoutMS: timeoutMs,
                heartbeatFrequencyMS: 5000,
                socketTimeoutMS: 20000
            })
            globalForMongo.__moloMongoLastFailAt = 0
            return mongoose.connection.readyState === 1
        } catch (err: any) {
            globalForMongo.__moloMongoLastFailAt = Date.now()
            console.warn('[MongoHealth] Не удалось подключиться к MongoDB:', err?.message || err)
            return false
        } finally {
            globalForMongo.__moloMongoConnectPromise = null
        }
    })()

    return globalForMongo.__moloMongoConnectPromise
}

/**
 * Performs a real ping to MongoDB with a bounded timeout so stale sockets are detected immediately.
 */
export async function pingMongo(timeoutMs = 2500): Promise<boolean> {
    const connected = await ensureMongoConnected({ timeoutMs, force: true })
    if (!connected || !mongoose.connection.db) return false

    let timer: ReturnType<typeof setTimeout> | null = null
    try {
        await Promise.race([
            mongoose.connection.db.admin().ping(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Mongo ping timeout')), timeoutMs)
            })
        ])
        return true
    } catch {
        globalForMongo.__moloMongoLastFailAt = Date.now()
        return false
    } finally {
        if (timer) clearTimeout(timer)
    }
}
