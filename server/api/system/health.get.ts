import { defineEventHandler, setResponseHeader, setResponseStatus } from 'h3'
import { pingMongo } from '~~/server/utils/db/mongoHealth'

export default defineEventHandler(async (event) => {
    setResponseHeader(event, 'Cache-Control', 'no-store')
    const ok = await pingMongo(2500)
    if (!ok) {
        setResponseStatus(event, 503)
        return { ok: false, mongo: 'disconnected', ts: Date.now() }
    }
    return { ok: true, mongo: 'connected', ts: Date.now() }
})
