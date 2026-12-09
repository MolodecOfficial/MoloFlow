const OID_RE = /^[a-f0-9]{24}$/i

let counter = Math.floor(Math.random() * 0xffffff)
const machineBytes = (() => {
    const bytes = new Uint8Array(5)
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
        globalThis.crypto.getRandomValues(bytes)
    } else {
        for (let i = 0; i < 5; i++) bytes[i] = Math.floor(Math.random() * 256)
    }
    return bytes
})()

export function isValidObjectId(value: unknown): value is string {
    return typeof value === 'string' && OID_RE.test(value)
}

/**
 * Generates a valid 24-character hex MongoDB-compatible ObjectId on the client.
 * Using real ObjectId format lets offline-created records keep the same _id after sync.
 */
export function generateObjectId(): string {
    const ts = Math.floor(Date.now() / 1000) >>> 0
    counter = (counter + 1) & 0xffffff

    const buf = new Uint8Array(12)
    buf[0] = (ts >>> 24) & 0xff
    buf[1] = (ts >>> 16) & 0xff
    buf[2] = (ts >>> 8) & 0xff
    buf[3] = ts & 0xff
    buf[4] = machineBytes[0]!
    buf[5] = machineBytes[1]!
    buf[6] = machineBytes[2]!
    buf[7] = machineBytes[3]!
    buf[8] = machineBytes[4]!
    buf[9] = (counter >>> 16) & 0xff
    buf[10] = (counter >>> 8) & 0xff
    buf[11] = counter & 0xff

    let hex = ''
    for (let i = 0; i < 12; i++) {
        hex += buf[i]!.toString(16).padStart(2, '0')
    }
    return hex
}
