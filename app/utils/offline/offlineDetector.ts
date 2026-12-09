/**
 * Safely strips Vue reactive proxies and non-cloneable fields before writing to IndexedDB.
 */
export function toPlain<T>(value: T): T {
    if (value === undefined || value === null) return value
    if (typeof value !== 'object') return value
    if (value instanceof Date) return value.toISOString() as unknown as T
    try {
        return JSON.parse(JSON.stringify(value))
    } catch {
        if (Array.isArray(value)) {
            return value.map((item) => toPlain(item)) as unknown as T
        }
        const out: Record<string, any> = {}
        for (const [k, v] of Object.entries(value as Record<string, any>)) {
            if (typeof v === 'function' || typeof v === 'symbol') continue
            out[k] = toPlain(v)
        }
        return out as T
    }
}

export function isBrowserOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false
}

export function extractErrorStatus(err: any): number | undefined {
    const code = err?.statusCode ?? err?.status ?? err?.response?.status
    return typeof code === 'number' ? code : undefined
}

export function extractErrorMessage(err: any): string {
    return String(
        err?.data?.message ||
        err?.data?.statusMessage ||
        err?.statusMessage ||
        err?.message ||
        ''
    )
}

/**
 * Classifies errors caused by loss of internet or MongoDB unavailability,
 * carefully excluding real 4xx business/auth/validation rejections.
 */
export function isOfflineError(err: any): boolean {
    if (isBrowserOffline()) return true
    if (!err) return false

    const status = extractErrorStatus(err)
    const msg = extractErrorMessage(err)

    // Real client/business errors (400, 401, 403, 404, 409, 413, 422) are NOT offline
    if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) {
        return false
    }

    if (status === 408 || status === 502 || status === 503 || status === 504) {
        return true
    }

    if (status === undefined) {
        // FetchError / TypeError / AbortError with no HTTP status = network or timeout failure
        return true
    }

    if (status >= 500) {
        return /MongoDB|MongoNetworkError|MongoServerSelectionError|MongoNotConnectedError|MongoWaitQueueTimeoutError|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONNRESET|Topology is closed|Server selection timed out|buffering timed out|временно недоступна|не подключена|нет подключения/i.test(
            msg
        )
    }

    return /Failed to fetch|NetworkError|Load failed|fetch failed|net::ERR_|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NAME_NOT_RESOLVED|aborted|timeout/i.test(
        msg
    )
}
