import type * as monaco from 'monaco-editor'
import type { FileSystem } from './filesystem'

export function registerCompletionProviders(
    monacoNs: typeof monaco,
    fs: FileSystem,
    isActiveModel?: (model: monaco.editor.ITextModel) => boolean
): monaco.IDisposable[] {
    const disposables: monaco.IDisposable[] = []
    const shouldHandle = (model: monaco.editor.ITextModel) => !isActiveModel || isActiveModel(model)

    disposables.push(
        monacoNs.languages.registerCompletionItemProvider('typescript', {
            provideCompletionItems: (model, position) => {
                if (!shouldHandle(model)) return { suggestions: [] }
                return getFileCompletions(monacoNs, fs, model, position)
            }
        })
    )

    disposables.push(
        monacoNs.languages.registerCompletionItemProvider('javascript', {
            provideCompletionItems: (model, position) => {
                if (!shouldHandle(model)) return { suggestions: [] }
                return getFileCompletions(monacoNs, fs, model, position)
            }
        })
    )

    disposables.push(
        monacoNs.languages.registerCompletionItemProvider('html', {
            provideCompletionItems: (model, position) => {
                if (!shouldHandle(model)) return { suggestions: [] }
                return getVueComponentCompletions(monacoNs, fs, model, position)
            }
        })
    )

    disposables.push(
        monacoNs.languages.registerCompletionItemProvider('vue', {
            provideCompletionItems: (model, position) => {
                if (!shouldHandle(model)) return { suggestions: [] }
                const text = model.getValue()
                const lines = text.split('\n')
                let inScript = false

                for (let i = 0; i < lines.length; i++) {
                    if (lines[i]!.includes('<script')) inScript = true
                    if (inScript && lines[i]!.includes('</script>')) inScript = false
                    if (inScript && i === position.lineNumber - 1) {
                        return getFileCompletions(monacoNs, fs, model, position)
                    }
                }

                return getVueComponentCompletions(monacoNs, fs, model, position)
            }
        })
    )

    return disposables
}

function getFileCompletions(
    monacoNs: typeof monaco,
    fs: FileSystem,
    model: monaco.editor.ITextModel,
    position: monaco.Position
): monaco.languages.ProviderResult<monaco.languages.CompletionList> {
    const word = model.getWordUntilPosition(position)
    const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn
    }

    const suggestions: monaco.languages.CompletionItem[] = []
    const files = fs.listFiles()
    const currentLine = model.getLineContent(position.lineNumber) || ''

    const isImportContext =
        currentLine.includes('import') ||
        currentLine.includes('from') ||
        currentLine.includes('require') ||
        currentLine.includes('import(')

    files.forEach(file => {
        const ext = file.path.split('.').pop() || ''
        const isVue = ext === 'vue'
        const isTs = ext === 'ts'
        const isJs = ext === 'js'

        if (isVue || isTs || isJs) {
            const importPath = file.path.replace(/\.[^/.]+$/, '')
            const fileName = file.path.split('/').pop() || ''
            const componentName = fileName.replace(/\.[^/.]+$/, '')

            if (isImportContext) {
                suggestions.push({
                    label: `'./${importPath}'`,
                    kind: monacoNs.languages.CompletionItemKind.File,
                    documentation: {
                        value: `📁 ${file.path}\n${file.isServerFile ? '🖥️ Server file' : '🌐 Client file'}`,
                        isTrusted: true
                    },
                    detail: `import from ${file.path}`,
                    insertText: `'./${importPath}'`,
                    range,
                    sortText: '0'
                })
            }

            if (isVue) {
                suggestions.push({
                    label: componentName,
                    kind: monacoNs.languages.CompletionItemKind.Class,
                    documentation: {
                        value: `🧩 Vue Component\n📁 ${file.path}\n\n${file.content?.slice(0, 200) || 'No preview'}`,
                        isTrusted: true
                    },
                    detail: `Vue component from ${file.path}`,
                    insertText: `<${componentName} />`,
                    range,
                    sortText: '0'
                })
            }

            if (isVue && isImportContext) {
                suggestions.push({
                    label: componentName,
                    kind: monacoNs.languages.CompletionItemKind.Class,
                    documentation: {
                        value: `🧩 Vue Component\n📁 ${file.path}`,
                        isTrusted: true
                    },
                    detail: `import ${componentName} from './${importPath}'`,
                    insertText: `${componentName}`,
                    range,
                    sortText: '1'
                })
            }
        }
    })

    if (isImportContext) {
        fs.getFilePaths().forEach(path => {
            suggestions.push({
                label: `'${path}'`,
                kind: monacoNs.languages.CompletionItemKind.File,
                documentation: `📁 File: ${path}`,
                insertText: `'${path}'`,
                range,
                sortText: '2'
            })
        })
    }

    return { suggestions }
}

function getVueComponentCompletions(
    monacoNs: typeof monaco,
    fs: FileSystem,
    model: monaco.editor.ITextModel,
    position: monaco.Position
): monaco.languages.ProviderResult<monaco.languages.CompletionList> {
    const word = model.getWordUntilPosition(position)
    const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn
    }

    const suggestions: monaco.languages.CompletionItem[] = []
    const files = fs.listFiles()

    files.forEach(file => {
        if (file.path.endsWith('.vue')) {
            const fileName = file.path.split('/').pop() || ''
            const componentName = fileName.replace('.vue', '')

            suggestions.push({
                label: componentName,
                kind: monacoNs.languages.CompletionItemKind.Class,
                documentation: {
                    value: `🧩 Vue Component\n📁 ${file.path}\n\n${file.content?.slice(0, 200) || 'No preview'}`,
                    isTrusted: true
                },
                detail: `Vue component from ${file.path}`,
                insertText: `<${componentName} />`,
                range,
                sortText: '0'
            })
        }
    })

    return { suggestions }
}