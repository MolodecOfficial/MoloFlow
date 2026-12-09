// composables/monaco/virtualFS.ts
import type * as monaco from 'monaco-editor'

export class VirtualFileSystem {
    private files = new Map<string, string>()
    private modelCache = new Map<string, monaco.editor.ITextModel>()
    private monacoInstance: typeof monaco | null = null

    constructor(monacoNs?: typeof monaco) {
        if (monacoNs) {
            this.monacoInstance = monacoNs
        }
    }

    setMonaco(monacoNs: typeof monaco) {
        this.monacoInstance = monacoNs
    }

    addFile(path: string, content: string, language?: string) {
        const normalizedPath = this.normalizePath(path)
        this.files.set(normalizedPath, content)

        if (this.monacoInstance) {
            this.createModel(normalizedPath, content, language)
        }
    }

    addFiles(files: Array<{ path: string; content: string; language?: string }>) {
        for (const file of files) {
            this.addFile(file.path, file.content, file.language)
        }
    }

    syncFiles(
        files: Array<{ path: string; content: string; language?: string }>,
        skipUriPath?: string
    ) {
        const nextMap = new Map<string, { path: string; content: string; language?: string }>()
        for (const f of files || []) {
            if (!f?.path) continue
            const norm = this.normalizePath(f.path)
            nextMap.set(norm, { path: norm, content: f.content || '', language: f.language })
        }

        const skipNorm = skipUriPath ? this.normalizePath(skipUriPath) : null

        for (const [path, model] of [...this.modelCache.entries()]) {
            if (!nextMap.has(path) && path !== skipNorm) {
                try {
                    model.dispose()
                } catch {}
                this.modelCache.delete(path)
                this.files.delete(path)
            }
        }

        for (const [path, f] of nextMap.entries()) {
            this.files.set(path, f.content)
            if (!this.monacoInstance || path === skipNorm) continue

            const uri = this.monacoInstance.Uri.parse(`file:///${path}`)
            const existing = this.monacoInstance.editor.getModel(uri)
            if (existing) {
                if (existing.getValue() !== f.content) {
                    existing.setValue(f.content)
                }
                if (f.language && existing.getLanguageId() !== f.language) {
                    this.monacoInstance.editor.setModelLanguage(existing, f.language)
                }
                this.modelCache.set(path, existing)
            } else {
                const model = this.monacoInstance.editor.createModel(
                    f.content,
                    f.language || this.getLanguageFromPath(path),
                    uri
                )
                this.modelCache.set(path, model)
            }
        }
    }

    private createModel(path: string, content: string, language?: string) {
        if (!this.monacoInstance) return

        const normalizedPath = this.normalizePath(path)
        const uri = this.monacoInstance.Uri.parse(`file:///${normalizedPath}`)

        const existingModel = this.monacoInstance.editor.getModel(uri)
        if (existingModel) {
            if (existingModel.getValue() !== content) {
                existingModel.setValue(content)
            }
            if (language && existingModel.getLanguageId() !== language) {
                this.monacoInstance.editor.setModelLanguage(existingModel, language)
            }
            this.modelCache.set(normalizedPath, existingModel)
            return
        }

        const model = this.monacoInstance.editor.createModel(
            content,
            language || this.getLanguageFromPath(path),
            uri
        )

        this.modelCache.set(normalizedPath, model)
    }

    private getLanguageFromPath(path: string): string {
        const ext = path.split('.').pop()?.toLowerCase() || ''
        const map: Record<string, string> = {
            vue: 'html',
            js: 'javascript',
            ts: 'typescript',
            json: 'json',
            css: 'css',
            html: 'html',
            py: 'python'
        }
        return map[ext] || 'plaintext'
    }

    private normalizePath(path: string): string {
        return path.replace(/^\/+/, '').replace(/\\/g, '/')
    }

    getFile(path: string): string | null {
        const normalized = this.normalizePath(path)
        return this.files.get(normalized) || null
    }

    updateFile(path: string, content: string) {
        const normalized = this.normalizePath(path)
        this.files.set(normalized, content)

        if (this.modelCache.has(normalized)) {
            const model = this.modelCache.get(normalized)
            if (model && model.getValue() !== content) {
                model.setValue(content)
            }
        }
    }

    deleteFile(path: string) {
        const normalized = this.normalizePath(path)
        this.files.delete(normalized)

        if (this.modelCache.has(normalized)) {
            const model = this.modelCache.get(normalized)
            if (model) {
                model.dispose()
            }
            this.modelCache.delete(normalized)
        }
    }

    getPaths(): string[] {
        return Array.from(this.files.keys())
    }

    listFiles(): Array<{ path: string; content: string }> {
        return Array.from(this.files.entries()).map(([path, content]) => ({
            path,
            content
        }))
    }

    clear() {
        for (const [path, model] of this.modelCache) {
            try {
                const uri = this.monacoInstance?.Uri.parse(`file:///${path}`)
                if (uri) {
                    const existingModel = this.monacoInstance?.editor.getModel(uri)
                    if (existingModel) existingModel.dispose()
                }
                model.dispose()
            } catch {}
        }
        this.modelCache.clear()
        this.files.clear()
    }

    async loadFromDB(moduleId: string, enterpriseId: string) {
        try {
            const response = await fetch(
                `/api/enterprises/${enterpriseId}/dynamicModules/${moduleId}/files`
            )
            const data = await response.json()

            if (data.success) {
                this.clear()

                if (data.mainFile) {
                    this.addFile(
                        data.mainFile.path,
                        data.mainFile.code || '',
                        this.getLanguageFromPath(data.mainFile.path)
                    )
                }

                if (data.files) {
                    for (const file of data.files) {
                        this.addFile(
                            file.path,
                            file.code || '',
                            this.getLanguageFromPath(file.path)
                        )
                    }
                }
            }
        } catch {}
    }

    async loadModuleFiles(moduleData: any) {
        this.clear()

        if (moduleData.code) {
            const mainPath = `${moduleData.fileName || 'module'}.${moduleData.format || 'vue'}`
            this.addFile(
                mainPath,
                moduleData.code,
                this.getLanguageFromPath(mainPath)
            )
        }

        if (moduleData.files) {
            for (const file of moduleData.files) {
                const path = file.path || `${file.name || 'file'}.${file.format || 'js'}`
                this.addFile(
                    path,
                    file.code || '',
                    this.getLanguageFromPath(path)
                )
            }
        }
    }
}

export const virtualFS = new VirtualFileSystem()