<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, nextTick, shallowRef } from 'vue'
import { initMonaco } from '~~/app/composables/monaco/index'
import type { FileNode } from '~~/app/composables/monaco/filesystem'
import type { InsertPayload } from '../monaco/Menu.vue'

const props = defineProps<{
  initialCode?: string
  language?: string
  activePath?: string
  files?: FileNode[]
  moduleId?: string | null
  enterpriseId?: string
  onSave?: () => void
}>()

const emit = defineEmits<{
  (e: 'update:code', code: string): void
}>()

const editorContainer = ref<HTMLElement | null>(null)
let editorInstance: any = null
let monacoInstance: any = null
let monacoCtx: any = null
let isSyncingModel = false
let filesSyncTimer: ReturnType<typeof setTimeout> | null = null

const isMenuOpen = ref(false)
const menuPosition = ref({ x: 0, y: 0 })
const menuFiles = shallowRef<FileNode[]>([])
const isToolbarVisible = ref(true)

function toggleToolbar() {
  isToolbarVisible.value = !isToolbarVisible.value
  try {
    localStorage.setItem('molo_monaco_toolbar_visible', String(isToolbarVisible.value))
  } catch {}
  nextTick(() => {
    editorInstance?.layout()
  })
}

function getOrCreateModel(path: string, code: string, language: string) {
  if (!monacoInstance) return null
  const clean = path.replace(/^\/+/, '').replace(/\\/g, '/')
  const uri = monacoInstance.Uri.parse(`file:///${clean}`)
  let model = monacoInstance.editor.getModel(uri)
  if (!model) {
    model = monacoInstance.editor.createModel(code, language, uri)
  } else {
    if (model.getLanguageId() !== language) {
      monacoInstance.editor.setModelLanguage(model, language)
    }
    if (model.getValue() !== code) {
      model.setValue(code)
    }
  }
  return model
}

function applyActiveDocument(code: string, language: string, activePath?: string) {
  if (!editorInstance || !monacoInstance) return
  isSyncingModel = true
  try {
    if (activePath) {
      const targetModel = getOrCreateModel(activePath, code, language)
      if (targetModel && editorInstance.getModel() !== targetModel) {
        editorInstance.setModel(targetModel)
      }
    } else {
      const model = editorInstance.getModel()
      if (model) {
        if (model.getLanguageId() !== language) {
          monacoInstance.editor.setModelLanguage(model, language)
        }
        if (model.getValue() !== code) {
          editorInstance.setValue(code)
        }
      }
    }
  } finally {
    isSyncingModel = false
  }
}

onMounted(async () => {
  try {
    const saved = localStorage.getItem('molo_monaco_toolbar_visible')
    if (saved !== null) {
      isToolbarVisible.value = saved === 'true'
    }
  } catch {}

  await nextTick()
  if (!editorContainer.value) return

  const files = props.files || []
  const { ctx } = initMonaco(editorContainer.value, {
    language: props.language || 'typescript',
    moduleId: props.moduleId || undefined,
    enterpriseId: props.enterpriseId,
    files,
    onSave: props.onSave
  })

  editorInstance = ctx.editor
  monacoInstance = ctx.monaco
  monacoCtx = ctx

  applyActiveDocument(props.initialCode ?? '', props.language || 'typescript', props.activePath)

  editorInstance.onDidChangeModelContent(() => {
    if (isSyncingModel) return
    const code = editorInstance.getValue()
    emit('update:code', code)
  })

  editorInstance.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.Space, () => {
    openMenuAtCursor()
  })

  requestAnimationFrame(() => {
    editorInstance?.layout()
  })

  menuFiles.value = files
})

function openMenuAtCursor() {
  if (!editorInstance || !editorContainer.value) return

  const position = editorInstance.getPosition()
  if (!position) return

  const editorRect = editorContainer.value.getBoundingClientRect()
  const cursorCoords = editorInstance.getScrolledVisiblePosition(position)
  if (!cursorCoords) return

  const lineHeight = editorInstance.getOption(monacoInstance.editor.EditorOption.lineHeight)
  const x = editorRect.left + cursorCoords.left
  const y = editorRect.top + cursorCoords.top + lineHeight

  menuPosition.value = { x, y }
  menuFiles.value = props.files || []
  isMenuOpen.value = true
}

function openMenuFromButton(event: MouseEvent) {
  const button = event.currentTarget as HTMLElement
  const rect = button.getBoundingClientRect()

  menuPosition.value = {
    x: rect.left,
    y: rect.bottom + 4
  }
  menuFiles.value = props.files || []
  isMenuOpen.value = true
}

function findImportInsertLine(model: any): number {
  const lineCount = model.getLineCount()
  let lastImportLine = 0

  for (let i = 1; i <= lineCount; i++) {
    const lineContent = model.getLineContent(i)
    if (/^\s*import\s.+from\s+['"]/.test(lineContent)) {
      lastImportLine = i
      continue
    }
    if (lineContent.trim() === '' && lastImportLine > 0) {
      continue
    }
    if (lastImportLine > 0) {
      break
    }
  }

  return lastImportLine > 0 ? lastImportLine + 1 : 1
}

function insertCode(payload: InsertPayload) {
  if (!editorInstance || !monacoInstance) return

  const model = editorInstance.getModel()
  const position = editorInstance.getPosition()
  if (!model || !position) return

  const edits: any[] = []
  const fullText = model.getValue()

  if (payload.importStatement && !fullText.includes(payload.importStatement)) {
    const insertLine = findImportInsertLine(model)
    edits.push({
      range: new monacoInstance.Range(insertLine, 1, insertLine, 1),
      text: payload.importStatement + '\n'
    })
  }

  edits.push({
    range: new monacoInstance.Range(
        position.lineNumber,
        position.column,
        position.lineNumber,
        position.column
    ),
    text: payload.snippet
  })

  editorInstance.executeEdits('insert-code', edits)
  editorInstance.focus()

  isMenuOpen.value = false
}

function closeMenu() {
  isMenuOpen.value = false
}

onUnmounted(() => {
  if (filesSyncTimer) clearTimeout(filesSyncTimer)
  if (editorInstance) {
    editorInstance.dispose()
    editorInstance = null
  }
  monacoCtx = null
  monacoInstance = null
})

watch(() => [props.activePath, props.language, props.initialCode] as const, ([path, lang, code]) => {
  if (!editorInstance) return
  applyActiveDocument(code ?? '', lang || 'typescript', path)
})

watch(() => props.files, (newFiles) => {
  if (!monacoCtx || !newFiles) return
  if (filesSyncTimer) clearTimeout(filesSyncTimer)
  filesSyncTimer = setTimeout(() => {
    if (!monacoCtx) return
    monacoCtx.fs.loadFiles(newFiles)
    monacoCtx.vfs.syncFiles(newFiles, props.activePath)
    monacoCtx.refreshTypes(newFiles)
    menuFiles.value = newFiles
  }, 300)
})

defineExpose({
  getValue: () => editorInstance?.getValue() || '',
  setValue: (code: string) => {
    applyActiveDocument(code, props.language || 'typescript', props.activePath)
  },
  layout: () => {
    if (editorInstance) {
      editorInstance.layout()
    }
  },
  getEditor: () => editorInstance,
  getMonaco: () => monacoInstance,
  getContext: () => monacoCtx,
  openMenu: openMenuAtCursor,
  closeMenu
})
</script>

<template>
  <div class="monaco-wrapper">
    <div v-if="isToolbarVisible" class="monaco-toolbar">
      <div class="toolbar-left">
        <span class="toolbar-lang-badge">
          <UIMoloSticker name="code" :size="12" />
          <span>{{ props.language || 'typescript' }}</span>
        </span>
        <span v-if="props.files?.length" class="toolbar-files-badge">
          {{ props.files.length }} ф.
        </span>
      </div>

      <div class="toolbar-right">
        <UIMoloButton
            class="action small monaco-tools-btn"
            @click="openMenuFromButton"
            title="Вставить компонент или композабл (Ctrl+Space)"
        >
          <UIMoloSticker name="package" :size="13" />
          <span>Инструменты</span>
          <span class="hotkey-pill">Ctrl+Space</span>
        </UIMoloButton>

        <UIMoloButton
            class="transparent small monaco-collapse-btn"
            @click="toggleToolbar"
            title="Скрыть панель инструментов"
        >
          <UIMoloSticker name="eye-off" :size="13" />
        </UIMoloButton>
      </div>
    </div>

    <UIMoloButton
        v-else
        class="monaco-floating-toggle confirm"
        @click="toggleToolbar"
        title="Показать панель инструментов (Ctrl+Space открывает меню)"
    >
      <UIMoloSticker name="package" :size="14" />
    </UIMoloButton>

    <div ref="editorContainer" class="monaco-container"></div>

    <Teleport to="body">
      <MonacoMenu
          v-if="isMenuOpen"
          :files="menuFiles"
          :position="menuPosition"
          :on-insert="insertCode"
          :on-close="closeMenu"
      />
    </Teleport>
  </div>
</template>

<style scoped>
.monaco-wrapper {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  background: #1a1b26;
  position: relative;
  overflow: hidden;
}

.monaco-toolbar {
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px;
  background: rgba(15, 17, 26, 0.75);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--half_opacity_border, rgba(255, 255, 255, 0.08));
  flex-shrink: 0;
  z-index: 5;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
}

.toolbar-lang-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-family: monospace;
  color: #8592a6;
  background: rgba(255, 255, 255, 0.04);
  padding: 2px 7px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.06);
  text-transform: lowercase;
}

.toolbar-files-badge {
  font-size: 10px;
  color: #64748b;
}

.monaco-tools-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  padding: 3px 8px;
}

.hotkey-pill {
  font-size: 9px;
  font-family: monospace;
  padding: 1px 4px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.7);
  letter-spacing: 0.2px;
}

.monaco-collapse-btn {
  padding: 4px 6px;
  opacity: 0.65;
  transition: opacity 0.2s ease;
}

.monaco-collapse-btn:hover {
  opacity: 1;
}

.monaco-floating-toggle {
  position: absolute;
  top: 6px;
  right: 14px;
  z-index: 10;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(20, 23, 33, 0.65);
  backdrop-filter: blur(8px);
  color: #94a3b8;
  cursor: pointer;
  opacity: 0.45;
  transition: all 0.2s ease;
}

.monaco-floating-toggle:hover {
  opacity: 1;
  color: #38bdf8;
  border-color: rgba(56, 189, 248, 0.4);
  background: rgba(20, 23, 33, 0.95);
  transform: scale(1.05);
}

.monaco-container {
  flex: 1;
  min-height: 0;
  width: 100%;
}
</style>