// composables/monaco/bootstrap.ts
import * as monaco from 'monaco-editor'
import { FileSystem, type FileNode } from './filesystem'
import { VirtualFileSystem } from './virtualFS'
import { ApiService } from './services'
import { registerCompletionProviders } from './completions'
import { registerIntelliSense } from './intelliSense'
import { setupTypeSystem, syncExtraLibs } from './typeSystem'
import { defineMoloTheme } from './theme'
import { registerPythonSupport, attachPythonDiagnostics } from './python'
import './workers'

export type MonacoContext = {
    editor: monaco.editor.IStandaloneCodeEditor
    monaco: typeof monaco
    fs: FileSystem
    vfs: VirtualFileSystem
    api: ApiService
    refreshTypes: (files: FileNode[]) => void
}

export const LANGUAGE_MAP: Record<string, string> = {
    vue: 'html',
    js: 'javascript',
    ts: 'typescript',
    json: 'json',
    env: 'ini',
    css: 'css',
    scss: 'scss',
    html: 'html',
    xml: 'xml',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    sh: 'shell',
    bash: 'shell',
    py: 'python',
    rb: 'ruby',
    go: 'go',
    rs: 'rust',
    php: 'php',
    java: 'java',
    c: 'c',
    cpp: 'cpp',
    cs: 'csharp',
    swift: 'swift',
    kt: 'kotlin',
    dart: 'dart',
    lua: 'lua',
    r: 'r',
    sql: 'sql'
}

export function getMonacoLanguage(format: string): string {
    return LANGUAGE_MAP[format] || 'plaintext'
}

let themeRegistered = false

export function createMonaco(el: HTMLElement, options?: {
    files?: FileNode[]
    apiBase?: string
    language?: string
    moduleId?: string
    enterpriseId?: string
    onSave?: () => void
}) {
    setupTypeSystem(monaco)
    if (!themeRegistered) {
        defineMoloTheme(monaco)
        themeRegistered = true
    }

    const fs = new FileSystem(options?.files || [], {
        apiBase: options?.apiBase,
        moduleId: options?.moduleId,
        enterpriseId: options?.enterpriseId
    })

    const vfs = new VirtualFileSystem(monaco)
    if (options?.files?.length) {
        vfs.addFiles(options.files.map(f => ({
            path: f.path,
            content: f.content,
            language: f.language
        })))
    }

    const refreshTypes = (files: FileNode[]) => syncExtraLibs(monaco, files)
    refreshTypes(options?.files || [])

    const api = new ApiService(options?.apiBase)

    const editor = monaco.editor.create(el, {
        value: '',
        language: options?.language || 'typescript',
        theme: 'molo-dark',
        automaticLayout: true,
        fontSize: 13,
        fontFamily: 'JetBrains Mono, Fira Code, Consolas, monospace',
        fontLigatures: true,
        fontWeight: 'normal',
        lineHeight: 1.6,
        letterSpacing: 0.3,
        padding: { top: 12, bottom: 12 },
        minimap: { enabled: true, scale: 1, renderCharacters: true },
        scrollBeyondLastLine: false,
        wordWrap: 'on',
        formatOnPaste: true,
        formatOnType: true,
        suggestOnTriggerCharacters: true,
        quickSuggestions: { other: true, comments: false, strings: false },
        parameterHints: { enabled: true },
        snippetSuggestions: 'top',
        acceptSuggestionOnEnter: 'on',
        tabCompletion: 'on',
        wordBasedSuggestions: 'matchingDocuments',
        renderWhitespace: 'selection',
        renderControlCharacters: true,
        renderLineHighlight: 'all',
        cursorBlinking: 'smooth',
        cursorSmoothCaretAnimation: 'on',
        smoothScrolling: true,
        bracketPairColorization: { enabled: true },
        matchBrackets: 'always',
        guides: { bracketPairs: true, indentation: true, highlightActiveIndentation: true },
        autoClosingBrackets: 'always',
        autoClosingQuotes: 'always',
        autoSurround: 'languageDefined',
        codeLens: { enabled: true },
        semanticHighlighting: { enabled: true },
        stickyScroll: { enabled: true },
        inlayHints: { enabled: 'on' },
        folding: true,
        foldingStrategy: 'indentation',
        showFoldingControls: 'mouseover',
        occurrencesHighlight: 'singleFile',
        linkedEditing: true,
        multiCursorModifier: 'ctrlCmd',
        find: { seedSearchStringFromSelection: 'always', autoFindInSelection: 'multiline' },
        overviewRulerBorder: false,
    })

    const isOwnedModel = (model: monaco.editor.ITextModel) => editor.getModel() === model

    const providerDisposables = [
        ...registerCompletionProviders(monaco, fs, isOwnedModel),
        ...registerIntelliSense(monaco, vfs, isOwnedModel)
    ]
    registerPythonSupport(monaco)
    const pythonDiagnostics = attachPythonDiagnostics(monaco, editor)

    editor.onDidDispose(() => {
        providerDisposables.forEach(d => d.dispose())
        pythonDiagnostics.dispose()
    })

    registerApiCommands(editor, monaco, api, fs, vfs)
    registerKeybindings(editor, monaco, options?.onSave)

    const ctx: MonacoContext = {
        editor,
        monaco,
        fs,
        vfs,
        api,
        refreshTypes
    }

    return ctx
}

function registerKeybindings(
    editor: monaco.editor.IStandaloneCodeEditor,
    monacoNs: typeof monaco,
    onSave?: () => void
) {
    editor.addCommand(monacoNs.KeyMod.CtrlCmd | monacoNs.KeyCode.KeyS, () => {
        onSave?.()
    })

    editor.addCommand(monacoNs.KeyMod.Shift | monacoNs.KeyMod.Alt | monacoNs.KeyCode.KeyF, () => {
        editor.getAction('editor.action.formatDocument')?.run()
    })
}

function registerApiCommands(
    editor: monaco.editor.IStandaloneCodeEditor,
    monacoNs: typeof monaco,
    _api: ApiService,
    fs: FileSystem,
    vfs: VirtualFileSystem
) {
    editor.addAction({
        id: 'load-files-from-db',
        label: 'Load Files from Database',
        contextMenuGroupId: 'navigation',
        run: async () => {
            const model = editor.getModel()
            if (!model) return

            const code = model.getValue()
            const match = code.match(/moduleId:\s*['"]([^'"]+)['"]/)
            if (match) {
                const moduleId = match[1]!
                const enterpriseId = localStorage.getItem('currentEnterprise')
                    ? JSON.parse(localStorage.getItem('currentEnterprise')!)._id
                    : ''

                if (moduleId && enterpriseId) {
                    await fs.loadFilesFromDB(moduleId, enterpriseId)
                    await vfs.loadFromDB(moduleId, enterpriseId)

                    const files = fs.listFiles()
                    model.setValue(JSON.stringify(files, null, 2))
                    monacoNs.editor.setModelLanguage(model, 'json')
                }
            }
        }
    })

    editor.addAction({
        id: 'save-current-file',
        label: 'Save Current File to Database',
        contextMenuGroupId: 'navigation',
        run: async () => {
            const model = editor.getModel()
            if (!model) return

            const path = model.uri.path.replace('/', '')
            const content = model.getValue()
            const language = model.getLanguageId()

            await fs.saveFileToDB(path, content, language)
            vfs.updateFile(path, content)
        }
    })

    editor.addAction({
        id: 'list-files',
        label: 'List Files',
        run: () => {
            const files = fs.listFiles()
            console.table(files)

            const model = editor.getModel()
            if (model) {
                const currentContent = model.getValue()
                const fileList = files.map(f => `- ${f.path} (${f.language})`).join('\n')
                model.setValue(`// Files in system:\n\n${fileList}\n\n// To see content, use: fs.readFile('path')\n\n${currentContent}`)
            }
        }
    })

    editor.addAction({
        id: 'list-virtual-files',
        label: 'List Virtual Files (IntelliSense)',
        run: () => {
            const files = vfs.listFiles()
            console.table(files)

            const model = editor.getModel()
            if (model) {
                const fileList = files.map(f => `- ${f.path} (${f.content.length} chars)`).join('\n')
                model.setValue(`// Virtual files for IntelliSense:\n\n${fileList}`)
            }
        }
    })

    editor.addAction({
        id: 'open-file',
        label: 'Open File...',
        contextMenuGroupId: 'navigation',
        run: async () => {
            const paths = fs.getFilePaths()
            const path = prompt('Enter file path:', paths[0] || '')
            if (path && fs.exists(path)) {
                const file = fs.readFile(path)
                const model = editor.getModel()
                if (model && file) {
                    model.setValue(file.content)
                    monacoNs.editor.setModelLanguage(model, file.language || 'plaintext')
                }
            } else {
                console.warn(`File ${path} not found`)
            }
        }
    })
}