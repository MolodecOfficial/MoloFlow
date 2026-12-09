<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { SYSTEM_WINDOWS } from '~/composables/window/systemWindows'
import { useAppStore } from '~~/stores/appStore'
import { useMenuStore } from '~~/stores/menuStore'
import { useModulesStore } from '~~/stores/modulesStore'
import { useWorkspaceStore } from '~~/stores/workspaceStore'
import { useDirectoryStore } from '~~/stores/directoryStore'
import { useWindowManager } from '~/composables/window/useWindowManager'
import { executeServerModule } from '~/composables/compiler/useServerExecute'
import { PERMISSIONS, ROLE_DEFAULT_PERMISSIONS, type UserRole } from '~/types/permissions'

type FilterKey = 'all' | 'system' | 'module' | 'files' | 'directory'

interface PaletteEntry {
  id: string
  type: 'Раздел' | 'Модуль' | 'Команда' | 'Папка' | 'Документ' | 'Запись справочника'
  category: Exclude<FilterKey, 'all'>
  icon: string
  title: string
  description: string
  keywords: string
  action: () => any
}

const appStore = useAppStore()
const menuStore = useMenuStore()
const modulesStore = useModulesStore()
const workspaceStore = useWorkspaceStore()
const directoryStore = useDirectoryStore()
const { openWindow } = useWindowManager()

const isOpen = ref(false)
const query = ref('')
const activeFilter = ref<FilterKey>('all')
const selectedIndex = ref(0)
const isLoading = ref(false)
const loadError = ref('')
const resultDirectoryEntries = ref<PaletteEntry[]>([])

const searchWrapRef = ref<HTMLElement | null>(null)
const resultsListRef = ref<HTMLElement | null>(null)

const FILTER_TABS: { key: FilterKey; label: string; icon: string }[] = [
  { key: 'all', label: 'Все', icon: 'command' },
  { key: 'system', label: 'Разделы', icon: 'grid' },
  { key: 'module', label: 'Модули', icon: 'puzzle' },
  { key: 'files', label: 'Файлы', icon: 'folder' },
  { key: 'directory', label: 'Справочники', icon: 'glossary' }
]

const SYSTEM_META: Record<string, { description: string; keywords: string; icon: string }> = {
  control: { description: 'Сотрудники, предприятие, управление', keywords: 'настройки организация команда сотрудники', icon: 'management' },
  access: { description: 'Права доступа и роли', keywords: 'права роли безопасность конфигуратор', icon: 'shield' },
  configurator: { description: 'Права доступа и роли', keywords: 'права роли безопасность конфигуратор', icon: 'shield' },
  workspace: { description: 'Файлы, документы и папки', keywords: 'файлы документы пространство диск', icon: 'folder' },
  directory: { description: 'Данные и справочники предприятия', keywords: 'контрагенты сотрудники номенклатура отделы', icon: 'glossary' },
  browser: { description: 'Каталог готовых модулей', keywords: 'маркетплейс каталог расширения', icon: 'package' },
  modules: { description: 'Разработка собственных модулей', keywords: 'код ide редактор разработка программирование', icon: 'it' },
  creature: { description: 'Разработка собственных модулей', keywords: 'код ide редактор разработка программирование', icon: 'it' },
  plugins: { description: 'Разработка и управление плагинами', keywords: 'расширения плагины разработка', icon: 'plug' },
  molodb: { description: 'Базы данных и коллекции', keywords: 'база данных коллекции записи', icon: 'database' },
  customisation: { description: 'Внешний вид и оформление', keywords: 'тема цвет интерфейс внешний вид', icon: 'palette' },
  documentation: { description: 'Справка по MoloFlow', keywords: 'помощь инструкция справка', icon: 'help' },
  standard: { description: 'Настройка стандартов отображения', keywords: 'оформление интерфейс', icon: 'layers' },
  'dev:json': { description: 'Просмотр и форматирование JSON', keywords: 'разработчик форматировать json', icon: 'dev-json' },
  'dev:regex': { description: 'Проверка регулярных выражений', keywords: 'разработчик regexp регулярка', icon: 'dev-regex' },
  'dev:encode': { description: 'Кодирование и декодирование', keywords: 'base64 url encode decode', icon: 'dev-encode' },
  'dev:notes': { description: 'Быстрые заметки', keywords: 'блокнот записки', icon: 'dev-notes' },
  'dev:calculator': { description: 'Калькулятор', keywords: 'вычисления математика', icon: 'dev-calculator' },
  'dev:clock': { description: 'Часы', keywords: 'время', icon: 'dev-clock' },
  'dev:calendar': { description: 'Календарь событий', keywords: 'дата расписание', icon: 'dev-calendar' }
}

const DIRECTORY_ICON_MAP: Record<string, string> = {
  departments: 'departments',
  directory_departments: 'departments',
  counterparties: 'counterparties',
  nomenclature: 'nomenclature',
  bank_accounts: 'bank',
  glossary: 'glossary'
}

const normalize = (value: unknown) =>
    String(value ?? '')
        .toLocaleLowerCase('ru')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/ё/g, 'е')
        .trim()

const score = (haystack: string, needle: string) => {
  if (!needle) return 1
  const h = normalize(haystack)
  const q = normalize(needle)
  if (h === q) return 100
  if (h.startsWith(q)) return 80
  const words = q.split(/\s+/).filter(Boolean)
  if (words.every(word => h.includes(word))) return 60 + words.length
  return 0
}

const entries = computed<PaletteEntry[]>(() => {
  const result: PaletteEntry[] = [...resultDirectoryEntries.value]

  for (const [key, definition] of Object.entries(SYSTEM_WINDOWS)) {
    if (['login', 'register', 'confirm', 'terms-of-use'].includes(key)) continue
    const meta = SYSTEM_META[key] || { description: 'Системный раздел MoloFlow', keywords: '', icon: 'command' }
    result.push({
      id: `system:${key}`,
      type: 'Раздел',
      category: 'system',
      icon: meta.icon,
      title: definition.title,
      description: meta.description,
      keywords: `${key} ${meta.keywords}`,
      action: () => openWindow(key)
    })
  }

  const flatten = (items: any[], group: any, parents: string[] = []) => {
    for (const item of items || []) {
      if (!item || item.isActive === false) continue
      const path = [...parents, group.title, item.title].filter(Boolean).join(' / ')
      if (item.items?.length) {
        flatten(item.items, group, [...parents, item.title])
      } else if (item.isModule) {
        result.push({
          id: `module:${item.moduleId || item.id}`,
          type: 'Модуль',
          category: 'module',
          icon: item.isScript ? 'terminal' : 'puzzle',
          title: item.title || item.name,
          description: path,
          keywords: `${item.format || ''} ${item.placeName || ''}`,
          action: () =>
              item.isScript
                  ? executeServerModule(item.moduleId, undefined, {
                    moduleName: item.title,
                    enterpriseId: appStore.getEnterpriseId(),
                    moduleId: item.moduleId
                  })
                  : openWindow(item.placeName, item.moduleData)
        })
      } else {
        result.push({
          id: `menu:${item.id || item.placeName}`,
          type: 'Команда',
          category: 'system',
          icon: 'zap',
          title: item.title || item.name,
          description: path,
          keywords: `${item.placeName || ''} ${item.description || ''}`,
          action: () => openWindow(item.id || item.placeName, item.data)
        })
      }
    }
  }

  for (const group of menuStore.menuGroups || []) flatten(group.items || [], group)

  for (const module of modulesStore.enterpriseModules || []) {
    if (!module?._id) continue
    const id = `module:${module._id}`
    if (result.some(entry => entry.id === id)) continue
    result.push({
      id,
      type: 'Модуль',
      category: 'module',
      icon: module.format && module.format !== 'vue' ? 'terminal' : 'puzzle',
      title: module.name || module.title || 'Без названия',
      description: 'Мои модули',
      keywords: `${module.fileName || ''} ${(module.tags || []).join(' ')}`,
      action: () =>
          module.format && module.format !== 'vue'
              ? executeServerModule(module._id, undefined, {
                moduleName: module.name,
                enterpriseId: appStore.getEnterpriseId(),
                moduleId: module._id
              })
              : openWindow(module.fileName || `module_${module._id}`, {
                _id: module._id,
                name: module.name,
                format: module.format,
                code: module.code || '',
                fileName: module.fileName
              })
    })
  }

  for (const folder of workspaceStore.folders || []) {
    result.push({
      id: `folder:${folder.id}`,
      type: 'Папка',
      category: 'files',
      icon: 'folder',
      title: folder.name,
      description: 'Пространство / Папка',
      keywords: 'файлы документы',
      action: () => {
        workspaceStore.activeFolderId = folder.id
        openWindow('workspace')
      }
    })
  }

  for (const doc of workspaceStore.documents || []) {
    result.push({
      id: `document:${doc.id}`,
      type: 'Документ',
      category: 'files',
      icon: 'file-text',
      title: doc.name,
      description: `Пространство / ${doc.type || 'Файл'}`,
      keywords: `${doc.type || ''} ${doc.id}`,
      action: () => {
        workspaceStore.activeId = doc.id
        openWindow('workspace')
      }
    })
  }

  return result
})

const filtered = computed(() => {
  const q = query.value.trim()
  const byCategory =
      activeFilter.value === 'all'
          ? entries.value
          : entries.value.filter(item => item.category === activeFilter.value)

  if (!q) {
    if (activeFilter.value === 'all') {
      const preferred = ['workspace', 'directory', 'control', 'molodb', 'modules', 'creature', 'browser', 'customisation']
      return byCategory
          .filter(item => preferred.some(key => item.id === `system:${key}`))
          .slice(0, 8)
    }
    return byCategory.slice(0, 20)
  }

  return byCategory
      .map(item => ({ ...item, rank: score(`${item.title} ${item.description} ${item.keywords}`, q) }))
      .filter(item => item.rank > 0)
      .sort((a, b) => b.rank - a.rank || a.title.localeCompare(b.title, 'ru'))
      .slice(0, 30)
})

const resultsCountText = computed(() => {
  const n = filtered.value.length
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return `${n} результат`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} результата`
  return `${n} результатов`
})

const focusSearchInput = async () => {
  await nextTick()
  await nextTick()
  requestAnimationFrame(() => {
    const input = searchWrapRef.value?.querySelector('input') as HTMLInputElement | null
    input?.focus()
  })
}

const scrollSelectedIntoView = () => {
  nextTick(() => {
    const container = resultsListRef.value
    if (!container) return
    const activeEl = container.querySelector('.result-row.is-selected') as HTMLElement | null
    activeEl?.scrollIntoView({ block: 'nearest' })
  })
}

const open = async () => {
  if (isOpen.value) {
    void focusSearchInput()
    return
  }

  isOpen.value = true
  query.value = ''
  activeFilter.value = 'all'
  selectedIndex.value = 0
  loadError.value = ''
  resultDirectoryEntries.value = []
  isLoading.value = true

  void focusSearchInput()

  try {
    const enterpriseId = appStore.getEnterpriseId()
    await Promise.all([
      menuStore.loadMenu(appStore.currentMemberRole || 'Пользователь'),
      enterpriseId ? modulesStore.loadEnterpriseModules(enterpriseId) : Promise.resolve(),
      workspaceStore.loadWorkspace()
    ])

    const currentRole = String(appStore.currentMemberRole || appStore.currentUser?.role || 'Пользователь') as UserRole
    const canSearchDirectories =
        currentRole === 'Администратор' ||
        (ROLE_DEFAULT_PERMISSIONS[currentRole] || []).includes(PERMISSIONS.DIRECTORY_VIEW)

    if (canSearchDirectories) {
      await directoryStore.loadAllDirectories()

      const indexed: PaletteEntry[] = []
      for (const slug of directoryStore.allSlugs) {
        const meta = directoryStore.allConfigs[slug]
        const dirTitle = meta?.label || slug
        const icon = DIRECTORY_ICON_MAP[slug] || meta?.sticker || 'database'

        for (const record of directoryStore.getItems(slug)) {
          const title = record.title || record.code || 'Запись без названия'
          const attributes = record.attributes && typeof record.attributes === 'object' ? record.attributes : {}
          const searchableAttributes = Object.entries(attributes)
              .map(([key, value]) => `${key} ${typeof value === 'object' ? JSON.stringify(value) : String(value ?? '')}`)
              .join(' ')

          indexed.push({
            id: `directory-record:${slug}:${record._id || record.code || title}`,
            type: 'Запись справочника',
            category: 'directory',
            icon,
            title: String(title),
            description: `${dirTitle}${record.code ? ` · ${record.code}` : ''}`,
            keywords: `${record.code || ''} ${record.description || ''} ${searchableAttributes}`,
            action: () => openWindow('directory', { directoryType: slug, directorySearch: String(title) })
          })
        }
      }

      for (const dept of directoryStore.allDepartments) {
        indexed.push({
          id: `directory-record:directory_departments:${dept._id || dept.key || dept.name}`,
          type: 'Запись справочника',
          category: 'directory',
          icon: 'departments',
          title: String(dept.name || dept.key),
          description: 'Отделы',
          keywords: `${dept.key || ''} ${dept.description || ''}`,
          action: () => openWindow('directory', { directoryType: 'departments', directorySearch: String(dept.name || '') })
        })
      }

      resultDirectoryEntries.value = indexed
    }
  } catch (error: any) {
    loadError.value = error?.data?.message || error?.message || 'Не удалось загрузить часть результатов'
  } finally {
    isLoading.value = false
    selectedIndex.value = 0
  }
}

const close = () => {
  isOpen.value = false
  query.value = ''
  activeFilter.value = 'all'
}

const clearQuery = () => {
  query.value = ''
  selectedIndex.value = 0
  void focusSearchInput()
}

const selectFilter = (key: FilterKey) => {
  activeFilter.value = key
  selectedIndex.value = 0
  void focusSearchInput()
}

const run = async (item?: PaletteEntry) => {
  if (!item) return
  try {
    await item.action()
    close()
  } catch (error: any) {
    loadError.value = error?.data?.message || error?.message || 'Не удалось выполнить команду'
  }
}

const onKeydown = (event: KeyboardEvent) => {
  if (!isOpen.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    selectedIndex.value = Math.min(selectedIndex.value + 1, Math.max(filtered.value.length - 1, 0))
    scrollSelectedIntoView()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    selectedIndex.value = Math.max(selectedIndex.value - 1, 0)
    scrollSelectedIntoView()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    void run(filtered.value[selectedIndex.value])
  }
}

const onOpenEvent = () => {
  void open()
}

const onQueryChange = () => {
  selectedIndex.value = 0
}

watch(isOpen, (val) => {
  if (!val) {
    query.value = ''
    activeFilter.value = 'all'
  }
})

onMounted(() => {
  window.addEventListener('molo-command-bar-open', onOpenEvent)
  window.addEventListener('keydown', onKeydown, true)
})

onUnmounted(() => {
  window.removeEventListener('molo-command-bar-open', onOpenEvent)
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <UIMoloModal
      v-model="isOpen"
      title="Командная палитра"
      width="680px"
      close-on-overlay
      @close="close"
  >
    <!-- Шапка: статус индексации + кнопка закрытия вместо стандартных Отмена/Подтвердить -->
    <template #header>
      <div class="palette-head-tools">
        <span v-if="isLoading" class="indexing-pill">
          <UIMoloLoaders btn-loader />
          <span>Индексация…</span>
        </span>
        <kbd class="kbd-chip">ESC</kbd>
        <UIMoloButton
            class="small transparent close-icon-btn"
            title="Закрыть (ESC)"
            @click="close"
        >
          <UIMoloSticker name="x" :size="15" />
        </UIMoloButton>
      </div>
    </template>

    <!-- Тело модалки: Поиск + Фильтры + Список результатов -->
    <template #body>
      <div class="palette-body">
        <!-- Поле поиска на UIMoloInput -->
        <div ref="searchWrapRef" class="search-bar">
          <UIMoloSticker name="search" :size="16" class="search-lead-icon" />

          <div class="search-input-slot">
            <UIMoloInput
                v-model="query"
                placeholder="Найти раздел, модуль, документ или запись справочника…"
                @update:model-value="onQueryChange"
            />
          </div>

          <UIMoloButton
              v-if="query"
              class="small transparent clear-query-btn"
              title="Очистить запрос"
              @click="clearQuery"
          >
            <UIMoloSticker name="x" :size="13" />
          </UIMoloButton>
        </div>

        <!-- Фильтры категорий на UIMoloButton -->
        <div class="btn-group">
          <UIMoloButton
              v-for="tab in FILTER_TABS"
              :key="tab.key"
              class="small filter-pill"
              :class="activeFilter === tab.key ? 'confirm' : 'action'"
              @click="selectFilter(tab.key)"
          >
            <UIMoloSticker :name="tab.icon" :size="12" />
            <span>{{ tab.label }}</span>
          </UIMoloButton>
        </div>

        <!-- Подпись секции -->
        <div class="results-meta">
          <span class="meta-heading">
            {{ query.trim() ? 'РЕЗУЛЬТАТЫ ПОИСКА' : 'БЫСТРЫЙ ДОСТУП' }}
          </span>
          <span class="meta-count">{{ resultsCountText }}</span>
        </div>

        <!-- Список результатов -->
        <div v-if="filtered.length" ref="resultsListRef" class="results-list">
          <UIMoloButton
              v-for="(item, index) in filtered"
              :key="item.id"
              class="transparent full result-row"
              :class="{ 'confirm': index === selectedIndex }"
              @mouseenter="selectedIndex = index"
              @click="run(item)"
          >
            <span class="result-icon" :class="`cat-${item.category}`">
              <UIMoloSticker :name="item.icon" :size="16" />
            </span>

            <span class="result-copy">
              <strong class="result-title">{{ item.title }}</strong>
              <small class="result-desc">{{ item.description }}</small>
            </span>

            <span class="result-type-badge" :class="`badge-${item.category}`">
              {{ item.type }}
            </span>

            <span class="result-enter-hint">
              <UIMoloSticker name="corner-down-left" :size="12" />
            </span>
          </UIMoloButton>
        </div>

        <!-- Пустое состояние -->
        <div v-else-if="!isLoading" class="palette-empty">
          <div class="empty-icon-wrap">
            <UIMoloSticker name="search" :size="24" glow />
          </div>
          <strong>Ничего не найдено</strong>
          <span>Попробуйте изменить запрос или переключить категорию выше</span>
        </div>

        <!-- Ошибка -->
        <div v-if="loadError" class="palette-error">
          <UIMoloSticker name="alert-circle" :size="14" />
          <span>{{ loadError }}</span>
        </div>
      </div>
    </template>

  </UIMoloModal>
</template>

<style scoped>
/* ==========================================================================
   ШАПКА МОДАЛКИ
   ========================================================================== */
.palette-head-tools {
  display: flex;
  align-items: center;
  gap: 8px;
}

.indexing-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.12);
  border: 1px solid rgba(56, 189, 248, 0.28);
  color: #7dd3fc;
  font-size: 11px;
  font-weight: 500;
}

.close-icon-btn {
  min-width: 28px;
  padding: 4px !important;
  color: rgba(255, 255, 255, 0.6);
}

.close-icon-btn:hover {
  color: #ffffff;
}

.kbd-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: rgba(226, 232, 240, 0.72);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  line-height: 1;
}

/* ==========================================================================
   ОСНОВНОЙ КОНТЕНТ ПАЛИТРЫ
   ========================================================================== */
.palette-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.search-bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
}

.search-lead-icon {
  position: absolute;
  left: 12px;
  color: #38bdf8;
  pointer-events: none;
  z-index: 2;
}

.search-input-slot {
  flex: 1;
  min-width: 0;
}

.search-input-slot :deep(input) {
  padding-left: 36px;
  padding-right: 36px;
  height: 40px;
  font-size: 14px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
}

.clear-query-btn {
  position: absolute;
  right: 6px;
  z-index: 2;
  min-height: 26px !important;
  padding: 4px !important;
  color: rgba(255, 255, 255, 0.55);
}

.clear-query-btn:hover {
  color: #ffffff;
}

/* Фильтры */
.filter-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.filter-pill {
  font-size: 11.5px !important;
  padding: 4px 10px !important;
  min-height: 26px !important;
}

/* Подпись секции */
.results-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 4px 0;
  font-size: 10.5px;
  color: rgba(148, 163, 184, 0.8);
}

.meta-heading {
  font-weight: 700;
  letter-spacing: 0.09em;
}

.meta-count {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  opacity: 0.8;
}

/* ==========================================================================
   СПИСОК РЕЗУЛЬТАТОВ (UIMoloButton)
   ========================================================================== */
.results-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 360px;
  overflow-y: auto;
  padding-right: 2px;
}

.result-row {
  padding: 8px 10px !important;
  min-height: 48px !important;
  border-radius: 9px !important;
  border: 1px solid transparent !important;
  text-align: left;
  transform: none !important;
}

.result-row :deep(.molo-btn__content) {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.result-row :deep(.molo-btn__sheen) {
  display: none;
}

.result-row:hover,
.result-row.is-selected {
  background: rgba(56, 189, 248, 0.1) !important;
}

.result-icon {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  background: rgba(148, 163, 184, 0.1);
  border: 1px solid rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
}

.cat-system {
  color: #7dd3fc;
  background: rgba(56, 189, 248, 0.12);
  border-color: rgba(56, 189, 248, 0.24);
}

.cat-module {
  color: #c4b5fd;
  background: rgba(139, 92, 246, 0.14);
  border-color: rgba(139, 92, 246, 0.28);
}

.cat-files {
  color: #fcd34d;
  background: rgba(245, 158, 11, 0.12);
  border-color: rgba(245, 158, 11, 0.25);
}

.cat-directory {
  color: #6ee7b7;
  background: rgba(16, 185, 129, 0.12);
  border-color: rgba(16, 185, 129, 0.25);
}

.result-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.result-title {
  font-size: 13px;
  font-weight: 600;
  color: #f8fafc;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.result-desc {
  font-size: 11px;
  font-weight: 400;
  color: rgba(148, 163, 184, 0.85);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.result-type-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.08);
  color: rgba(203, 213, 225, 0.8);
  flex-shrink: 0;
}

.badge-system { color: #7dd3fc; }
.badge-module { color: #c4b5fd; }
.badge-files { color: #fcd34d; }
.badge-directory { color: #6ee7b7; }

.result-enter-hint {
  width: 22px;
  height: 22px;
  border-radius: 5px;
  display: grid;
  place-items: center;
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(56, 189, 248, 0.32);
  color: #e0f2fe;
  opacity: 0;
  transition: opacity 0.12s ease;
  flex-shrink: 0;
}

.result-row.is-selected .result-enter-hint {
  opacity: 1;
}

/* ==========================================================================
   ПУСТОЕ СОСТОЯНИЕ И ОШИБКА
   ========================================================================== */
.palette-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 36px 16px;
  text-align: center;
  color: rgba(148, 163, 184, 0.85);
}

.empty-icon-wrap {
  width: 46px;
  height: 46px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: rgba(56, 189, 248, 0.1);
  border: 1px solid rgba(56, 189, 248, 0.25);
  color: #38bdf8;
  margin-bottom: 4px;
}

.palette-empty strong {
  font-size: 14px;
  color: #f1f5f9;
}

.palette-empty span {
  font-size: 12px;
}

.palette-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(244, 63, 94, 0.12);
  border: 1px solid rgba(244, 63, 94, 0.3);
  color: #fda4af;
  font-size: 12px;
}

/* ==========================================================================
   ФУТЕР МОДАЛКИ
   ========================================================================== */
.palette-footer {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 11px;
  color: rgba(148, 163, 184, 0.8);
}

.footer-hints {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.hint-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.footer-brand {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.12em;
  color: rgba(148, 163, 184, 0.55);
}

@media (max-width: 600px) {
  .result-type-badge,
  .footer-brand {
    display: none;
  }
  .results-list {
    max-height: 55vh;
  }
}
</style>