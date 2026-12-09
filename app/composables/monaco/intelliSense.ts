// composables/monaco/intelliSense.ts
import type * as monaco from 'monaco-editor'
import { VirtualFileSystem } from './virtualFS'

const SUPPORTED_LANGUAGES = ['typescript', 'javascript', 'html', 'vue']

export function registerIntelliSense(
    monacoNs: typeof monaco,
    fs: VirtualFileSystem,
    isActiveModel?: (model: monaco.editor.ITextModel) => boolean
): monaco.IDisposable[] {
    const disposables: monaco.IDisposable[] = []
    const shouldHandle = (model: monaco.editor.ITextModel) => !isActiveModel || isActiveModel(model)

    for (const lang of SUPPORTED_LANGUAGES) {
        disposables.push(
            monacoNs.languages.registerCompletionItemProvider(lang, {
                provideCompletionItems: (model, position) => {
                    if (!shouldHandle(model)) return { suggestions: [] }
                    return getCompletions(monacoNs, fs, model, position, lang)
                }
            })
        )
    }

    for (const lang of SUPPORTED_LANGUAGES) {
        disposables.push(
            monacoNs.languages.registerHoverProvider(lang, {
                provideHover: (model, position) => {
                    if (!shouldHandle(model)) return null
                    return getHoverInfo(monacoNs, fs, model, position)
                }
            })
        )
    }

    return disposables
}

function getCompletions(
    monacoNs: typeof monaco,
    fs: VirtualFileSystem,
    model: monaco.editor.ITextModel,
    position: monaco.Position,
    language: string
): monaco.languages.ProviderResult<monaco.languages.CompletionList> {
    const word = model.getWordUntilPosition(position)
    const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn
    }

    const suggestions: monaco.languages.CompletionItem[] = []
    const currentLine = model.getLineContent(position.lineNumber)

    const isImport = currentLine.includes('import') || currentLine.includes('from')
    const isRequire = currentLine.includes('require')
    const isPath = currentLine.includes('"') || currentLine.includes("'")
    const isInHtml = language === 'html' || language === 'vue'

    const files = fs.listFiles()

    if (isImport || isRequire) {
        for (const file of files) {
            const path = file.path
            const name = path.split('/').pop()?.replace(/\.[^/.]+$/, '') || path
            const ext = path.split('.').pop()?.toLowerCase() || ''

            if (ext === 'vue') {
                suggestions.push({
                    label: `'./${name}'`,
                    kind: monacoNs.languages.CompletionItemKind.File,
                    detail: `Vue компонент: ${path}`,
                    documentation: `📁 ${path}\n🧩 Vue компонент`,
                    insertText: `'./${name}'`,
                    range,
                    sortText: '0'
                })

                suggestions.push({
                    label: name,
                    kind: monacoNs.languages.CompletionItemKind.Class,
                    detail: `import ${name} from './${name}'`,
                    documentation: `🧩 Компонент: ${path}`,
                    insertText: name,
                    range,
                    sortText: '1'
                })
            }

            if (ext === 'ts' || ext === 'js') {
                suggestions.push({
                    label: `'./${name}'`,
                    kind: monacoNs.languages.CompletionItemKind.File,
                    detail: `Файл: ${path}`,
                    documentation: `📁 ${path}`,
                    insertText: `'./${name}'`,
                    range,
                    sortText: '2'
                })
            }
        }
    }

    if (isPath && !isImport) {
        for (const file of files) {
            const path = file.path
            suggestions.push({
                label: `'${path}'`,
                kind: monacoNs.languages.CompletionItemKind.File,
                detail: `Путь: ${path}`,
                insertText: `'${path}'`,
                range,
                sortText: '3'
            })
        }
    }

    if (isInHtml) {
        for (const file of files) {
            if (file.path.endsWith('.vue')) {
                const name = file.path.split('/').pop()?.replace('.vue', '') || ''
                suggestions.push({
                    label: name,
                    kind: monacoNs.languages.CompletionItemKind.Class,
                    detail: `Vue компонент: ${file.path}`,
                    documentation: `🧩 ${name}\n📁 ${file.path}`,
                    insertText: `<${name} />`,
                    range,
                    sortText: '4'
                })
            }
        }
    }

    if (language === 'typescript' || language === 'javascript') {
        for (const file of files) {
            const exports = parseExports(file.content)
            for (const exp of exports) {
                suggestions.push({
                    label: exp.name,
                    kind: exp.type === 'function'
                        ? monacoNs.languages.CompletionItemKind.Function
                        : monacoNs.languages.CompletionItemKind.Variable,
                    detail: `Из: ${file.path}`,
                    documentation: `${exp.type}: ${exp.name}`,
                    insertText: exp.name,
                    range,
                    sortText: '5'
                })
            }
        }
    }

    return { suggestions }
}

function getHoverInfo(
    _monacoNs: typeof monaco,
    fs: VirtualFileSystem,
    model: monaco.editor.ITextModel,
    position: monaco.Position
): monaco.languages.ProviderResult<monaco.languages.Hover> {
    const word = model.getWordAtPosition(position)
    if (!word) return null

    const text = model.getValue()
    const files = fs.listFiles()

    const importRegex = new RegExp(`import\\s+{?\\s*${word.word}\\s*}?\\s+from\\s+['"]([^'"]+)['"]`, 'g')
    const match = importRegex.exec(text)

    if (match) {
        const importPath = match[1]!
        for (const file of files) {
            if (file.path.includes(importPath) || file.path.endsWith(importPath)) {
                return {
                    contents: [
                        { value: `**📁 ${file.path}**` },
                        { value: `\`\`\`\n${file.content.slice(0, 200)}${file.content.length > 200 ? '...' : ''}\n\`\`\`` }
                    ]
                }
            }
        }
    }

    for (const file of files) {
        if (file.path.endsWith('.vue')) {
            const name = file.path.split('/').pop()?.replace('.vue', '') || ''
            if (name === word.word) {
                return {
                    contents: [
                        { value: `**🧩 ${name}**` },
                        { value: `📁 ${file.path}` }
                    ]
                }
            }
        }
    }

    return null
}

function parseExports(content: string): Array<{ name: string; type: string }> {
    const exports: Array<{ name: string; type: string }> = []
    if (!content) return exports

    const patterns = [
        { regex: /export\s+function\s+(\w+)/g, type: 'function' },
        { regex: /export\s+const\s+(\w+)\s*=/g, type: 'variable' },
        { regex: /export\s+let\s+(\w+)\s*=/g, type: 'variable' },
        { regex: /export\s+var\s+(\w+)\s*=/g, type: 'variable' },
        { regex: /export\s+class\s+(\w+)/g, type: 'class' },
        { regex: /export\s+async\s+function\s+(\w+)/g, type: 'function' },
        { regex: /export\s+default\s+(\w+)/g, type: 'default' },
        { regex: /export\s*\{\s*([^}]*)\s*\}/g, type: 'named' }
    ]

    for (const pattern of patterns) {
        let match
        while ((match = pattern.regex.exec(content)) !== null) {
            if (pattern.type === 'named') {
                const names = match[1]!.split(',').map((n: string) => n.trim().split(' as ')[0]!.trim())
                for (const name of names) {
                    if (name) exports.push({ name, type: 'variable' })
                }
            } else {
                exports.push({ name: match[1]!, type: pattern.type })
            }
        }
    }

    return exports
}