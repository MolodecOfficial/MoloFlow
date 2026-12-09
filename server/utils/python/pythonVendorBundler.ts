import JSZip from 'jszip'

interface PyPiWheelInfo {
    filename: string
    url: string
    version: string
}

const WHEEL_BUFFER_CACHE = new Map<string, Buffer>()

// Пакеты, которые предоставляет WASM-мост или сам Pyodide (их НЕЛЬЗЯ упаковывать в vendor.zip)
const SKIP_VENDOR_PACKAGES = new Set([
    'moloflow-db', 'moloflow_db', 'aiohttp',
    'pydantic', 'pydantic-core', 'numpy', 'pandas', 'scipy', 'matplotlib',
    'pillow', 'lxml', 'cryptography', 'cffi', 'bcrypt', 'pynacl', 'pyyaml',
    'regex', 'orjson', 'ujson', 'markupsafe', 'msgpack', 'greenlet',
    'yarl', 'multidict', 'frozenlist', 'propcache', 'audioop-lts',
    'sys', 'os', 'json', 'typing', 'asyncio'
])

function normName(name: string): string {
    return String(name || '').trim().toLowerCase().replace(/[-_.]+/g, '-')
}

async function resolvePurePyPiWheel(pkgName: string, versionSpec: string): Promise<PyPiWheelInfo | null> {
    try {
        const cleanName = normName(pkgName)
        const res = await fetch(`https://pypi.org/pypi/${encodeURIComponent(cleanName)}/json`, {
            headers: { 'User-Agent': 'MoloFlow-WheelResolver/2.0' },
            signal: AbortSignal.timeout(10000)
        })
        if (!res.ok) return null

        const data: any = await res.json()
        const latestVersion = data.info?.version
        const targetVersion = (!versionSpec || versionSpec === 'latest' || versionSpec === '*')
            ? latestVersion
            : versionSpec.replace(/^[^0-9]+/, '')

        const releases = data.releases?.[targetVersion] || data.urls || []

        // СТРОГО только pure-Python wheel (none-any.whl), никогда не берём нативные .so/.pyd!
        const matched = releases.find((r: any) =>
            !r?.yanked &&
            r?.packagetype === 'bdist_wheel' &&
            r?.filename &&
            /none-any\.whl$/i.test(r.filename)
        )

        if (matched?.url) {
            return {
                filename: matched.filename,
                url: matched.url,
                version: targetVersion
            }
        }
        return null
    } catch (e) {
        console.warn(`[VendorBundler] Не удалось получить данные PyPI для ${pkgName}:`, e)
        return null
    }
}

async function fetchWheelBuffer(info: PyPiWheelInfo): Promise<Buffer | null> {
    const cacheKey = `${info.filename}@${info.version}`
    if (WHEEL_BUFFER_CACHE.has(cacheKey)) {
        return WHEEL_BUFFER_CACHE.get(cacheKey)!
    }

    try {
        const res = await fetch(info.url, {
            headers: { 'User-Agent': 'MoloFlow-WheelResolver/2.0' },
            signal: AbortSignal.timeout(30000)
        })
        if (!res.ok) return null
        const buf = Buffer.from(await res.arrayBuffer())
        if (WHEEL_BUFFER_CACHE.size > 20) {
            const first = WHEEL_BUFFER_CACHE.keys().next().value
            if (first) WHEEL_BUFFER_CACHE.delete(first)
        }
        WHEEL_BUFFER_CACHE.set(cacheKey, buf)
        return buf
    } catch (e) {
        console.warn(`[VendorBundler] Ошибка скачивания wheel ${info.filename}:`, e)
        return null
    }
}

export async function buildVendorZipBase64(dependencies: Record<string, string>): Promise<string> {
    const entries = Object.entries(dependencies || {})
        .filter(([n]) => !SKIP_VENDOR_PACKAGES.has(normName(n)))

    if (entries.length === 0) return ''

    const masterZip = new JSZip()
    let addedCount = 0

    for (const [pkgName, version] of entries) {
        const wheelInfo = await resolvePurePyPiWheel(pkgName, version)
        if (!wheelInfo) continue

        const buf = await fetchWheelBuffer(wheelInfo)
        if (!buf) continue

        try {
            const wheelZip = await JSZip.loadAsync(buf)
            for (const [relativePath, zipEntry] of Object.entries(wheelZip.files)) {
                if (relativePath.includes('.dist-info/') && (relativePath.endsWith('RECORD') || relativePath.endsWith('WHEEL'))) {
                    continue
                }
                if (/\.(so|pyd|dll|dylib)$/i.test(relativePath)) {
                    continue
                }
                if (!zipEntry.dir) {
                    const content = await zipEntry.async('nodebuffer')
                    masterZip.file(relativePath, content)
                }
            }
            addedCount++
        } catch (e) {
            console.warn(`[VendorBundler] Ошибка распаковки wheel для ${pkgName}:`, e)
        }
    }

    if (addedCount === 0) return ''

    const finalBuffer = await masterZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    return finalBuffer.toString('base64')
}