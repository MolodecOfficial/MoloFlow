// stores/directoryStore.ts
// Единый кэширующий Pinia-стор для справочников, отделов и сотрудников предприятия.
// Устраняет дублирующие запросы между Directory.vue, CommandPalette и useDirectoryInterpolator.
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useAppStore } from './appStore'
import { useMoloDb } from '~/composables/useMoloDb'
import {
  BASE_DIRECTORY_CONFIG,
  SYSTEM_DIRECTORY_SLUGS,
  matchesDepartment,
  normalizeKey,
  type DepartmentItem,
  type DirectoryDefinitionRecord,
  type DirectoryItem,
  type DirectoryMeta,
  type FieldSchema
} from '~/utils/directory/helpers'

const CACHE_TTL_MS = 30_000
const META_DEPARTMENTS_KEY = '__departments__'
const META_DEFINITIONS_KEY = '__definitions__'

export const useDirectoryStore = defineStore('directory', () => {
  const appStore = useAppStore()

  const loadedEnterpriseId = ref('')
  const departments = ref<DepartmentItem[]>([])
  const definitions = ref<DirectoryDefinitionRecord[]>([])
  const itemsBySlug = ref<Record<string, DirectoryItem[]>>({})
  const loadedAt = ref<Record<string, number>>({})

  const loadingDepartments = ref(false)
  const loadingDefinitions = ref(false)
  const loadingSlugs = ref<Record<string, boolean>>({})

  const inflight = new Map<string, Promise<any>>()

  const resetState = () => {
    departments.value = []
    definitions.value = []
    itemsBySlug.value = {}
    loadedAt.value = {}
    loadingDepartments.value = false
    loadingDefinitions.value = false
    loadingSlugs.value = {}
    inflight.clear()
  }

  const resolveEnterpriseId = (explicitId?: string): string => {
    const id = String(explicitId || appStore.getEnterpriseId?.() || '').trim()
    if (id && loadedEnterpriseId.value && loadedEnterpriseId.value !== id) {
      resetState()
    }
    if (id) {
      loadedEnterpriseId.value = id
    }
    return id
  }

  // Автоматически очищаем кэш при смене/выходе из предприятия
  watch(
    () => appStore.enterpriseId,
    (nextId) => {
      const clean = String(nextId || '').trim()
      if (!clean) {
        loadedEnterpriseId.value = ''
        resetState()
      } else if (loadedEnterpriseId.value && loadedEnterpriseId.value !== clean) {
        loadedEnterpriseId.value = clean
        resetState()
      }
    }
  )

  const isFresh = (key: string) => {
    const ts = loadedAt.value[key]
    return typeof ts === 'number' && Date.now() - ts < CACHE_TTL_MS
  }

  // Единый список сотрудников берётся прямо из itemsBySlug.departments
  const employees = computed<DirectoryItem[]>(() => itemsBySlug.value.departments || [])

  const allDepartments = computed<DepartmentItem[]>(() => {
    const map = new Map<string, DepartmentItem>()

    for (const dept of departments.value) {
      if (!dept?.name) continue
      map.set(dept.name.trim().toLowerCase(), dept)
    }

    for (const emp of employees.value) {
      const attrs = emp.attributes || {}
      const deptName = String(attrs.department || (emp as any).department || '').trim()
      if (!deptName || deptName === 'Без отдела' || deptName === 'Общее') continue
      const lower = deptName.toLowerCase()
      if (!map.has(lower)) {
        map.set(lower, {
          key: String(attrs.departmentKey || emp.departmentKey || normalizeKey(deptName)),
          name: deptName,
          description: ''
        })
      }
    }

    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  })

  const departmentOptions = computed(() =>
    allDepartments.value.map(dept => ({
      label: dept.name,
      value: dept.key
    }))
  )

  const allConfigs = computed<Record<string, DirectoryMeta>>(() => {
    const result: Record<string, DirectoryMeta> = {}

    for (const [slug, baseMeta] of Object.entries(BASE_DIRECTORY_CONFIG)) {
      result[slug] = {
        ...baseMeta,
        fields: baseMeta.fields.map(f =>
          f.key === 'department' ? { ...f, options: departmentOptions.value } : { ...f }
        )
      }
    }

    for (const def of definitions.value) {
      const slug = def.slug
      const base = BASE_DIRECTORY_CONFIG[slug]

      const fields: FieldSchema[] = (def.fields || []).map((f: any) => ({
        key: f.key,
        label: f.label,
        type: f.type || 'text',
        required: Boolean(f.required),
        placeholder: f.placeholder || '',
        span: Number(f.span) === 2 ? 2 : 1,
        options: f.key === 'department' ? departmentOptions.value : (f.options || [])
      }))

      result[slug] = {
        label: def.title || base?.label || slug,
        value: slug,
        sticker: base?.sticker || def.icon || 'folder',
        codeLabel: def.codeLabel || base?.codeLabel || 'Код / ID',
        codePlaceholder: base?.codePlaceholder || '001',
        titleLabel: def.titleLabel || base?.titleLabel || 'Наименование',
        titlePlaceholder: base?.titlePlaceholder || 'Введите значение',
        groupByKey: def.groupByKey || base?.groupByKey,
        fields,
        isCustom: !base
      }
    }

    return result
  })

  const directoryTypes = computed(() => Object.values(allConfigs.value))

  const allSlugs = computed(() =>
    Array.from(
      new Set([
        ...SYSTEM_DIRECTORY_SLUGS,
        ...definitions.value.map(d => String(d.slug || '').trim()).filter(Boolean)
      ])
    )
  )

  const getItems = (slug: string): DirectoryItem[] => itemsBySlug.value[slug] || []
  const isSlugLoading = (slug: string): boolean => Boolean(loadingSlugs.value[slug])

  const getEmployeesByDepartment = (dept: DepartmentItem | null | undefined): DirectoryItem[] => {
    if (!dept) return []
    return employees.value.filter(emp => matchesDepartment(emp, dept))
  }

  const getDepartmentHeadcount = (dept: DepartmentItem | null | undefined): number =>
    getEmployeesByDepartment(dept).length

  const deduped = <T>(key: string, runner: () => Promise<T>): Promise<T> => {
    const existing = inflight.get(key)
    if (existing) return existing
    const p = runner().finally(() => inflight.delete(key))
    inflight.set(key, p)
    return p
  }

  const loadDepartments = async (opts: { enterpriseId?: string; force?: boolean; background?: boolean } = {}) => {
    const entId = resolveEnterpriseId(opts.enterpriseId)
    if (!entId) return []

    const hasCached = META_DEPARTMENTS_KEY in loadedAt.value
    if (!opts.force && hasCached) {
      if (!isFresh(META_DEPARTMENTS_KEY) && !inflight.has(META_DEPARTMENTS_KEY)) {
        void loadDepartments({ enterpriseId: entId, force: true, background: true })
      }
      return departments.value
    }

    return deduped(META_DEPARTMENTS_KEY, async () => {
      if (!opts.background && !hasCached) loadingDepartments.value = true
      try {
        const result = await useMoloDb('directories').directory_departments.find({}, { limit: 500, sort: 'name' })
        departments.value = Array.isArray(result)
          ? result.filter(item => item && (item.key || item.name))
          : []
        loadedAt.value = { ...loadedAt.value, [META_DEPARTMENTS_KEY]: Date.now() }
        return departments.value
      } catch (e) {
        if (!hasCached) departments.value = []
        throw e
      } finally {
        loadingDepartments.value = false
      }
    })
  }

  const loadDefinitions = async (opts: { enterpriseId?: string; force?: boolean; background?: boolean } = {}) => {
    const entId = resolveEnterpriseId(opts.enterpriseId)
    if (!entId) return []

    const hasCached = META_DEFINITIONS_KEY in loadedAt.value
    if (!opts.force && hasCached) {
      if (!isFresh(META_DEFINITIONS_KEY) && !inflight.has(META_DEFINITIONS_KEY)) {
        void loadDefinitions({ enterpriseId: entId, force: true, background: true })
      }
      return definitions.value
    }

    return deduped(META_DEFINITIONS_KEY, async () => {
      if (!opts.background && !hasCached) loadingDefinitions.value = true
      try {
        const result = await useMoloDb('directories').directory_definitions.find({})
        definitions.value = Array.isArray(result) ? result : []
        loadedAt.value = { ...loadedAt.value, [META_DEFINITIONS_KEY]: Date.now() }
        return definitions.value
      } catch (e) {
        if (!hasCached) definitions.value = []
        throw e
      } finally {
        loadingDefinitions.value = false
      }
    })
  }

  const loadItems = async (
    slug: string,
    opts: { enterpriseId?: string; force?: boolean; background?: boolean; search?: string } = {}
  ): Promise<DirectoryItem[]> => {
    const entId = resolveEnterpriseId(opts.enterpriseId)
    if (!entId || !slug) return []

    const hasSearch = Boolean(opts.search?.trim())
    const hasCached = slug in loadedAt.value

    if (!opts.force && !hasSearch && hasCached) {
      if (!isFresh(slug) && !inflight.has(`items:${slug}`)) {
        void loadItems(slug, { enterpriseId: entId, force: true, background: true })
      }
      return itemsBySlug.value[slug] || []
    }

    const reqKey = hasSearch ? `items:${slug}:q:${opts.search}` : `items:${slug}`
    return deduped(reqKey, async () => {
      if (!opts.background && (!hasCached || opts.force)) {
        loadingSlugs.value = { ...loadingSlugs.value, [slug]: true }
      }
      try {
        const result = await useMoloDb('directories')[slug].find(
          {},
          {
            search: opts.search?.trim() || undefined,
            sort: '-createdAt',
            limit: 1000
          }
        )
        const list = Array.isArray(result) ? result : []
        if (!hasSearch) {
          itemsBySlug.value = { ...itemsBySlug.value, [slug]: list }
          loadedAt.value = { ...loadedAt.value, [slug]: Date.now() }
        }
        return list
      } finally {
        loadingSlugs.value = { ...loadingSlugs.value, [slug]: false }
      }
    })
  }

  /**
   * Быстрая инициализация для окна справочников:
   * при наличии кэша отдаёт данные мгновенно и тихо обновляет устаревшее в фоне.
   */
  const ensureLoaded = async (activeSlug = 'departments', enterpriseId?: string) => {
    const entId = resolveEnterpriseId(enterpriseId)
    if (!entId) return

    const tasks: Promise<any>[] = [
      loadDepartments({ enterpriseId: entId }),
      loadDefinitions({ enterpriseId: entId }),
      loadItems('departments', { enterpriseId: entId })
    ]
    if (activeSlug && activeSlug !== 'departments') {
      tasks.push(loadItems(activeSlug, { enterpriseId: entId }))
    }
    await Promise.all(tasks)
  }

  const loadAllDirectories = async (opts: { enterpriseId?: string; force?: boolean } = {}) => {
    const entId = resolveEnterpriseId(opts.enterpriseId)
    if (!entId) return

    await Promise.all([
      loadDefinitions({ enterpriseId: entId, force: opts.force }),
      loadDepartments({ enterpriseId: entId, force: opts.force })
    ])

    await Promise.allSettled(
      allSlugs.value.map(slug => loadItems(slug, { enterpriseId: entId, force: opts.force }))
    )
  }

  const refreshAll = async (activeSlug = 'departments', enterpriseId?: string) => {
    const entId = resolveEnterpriseId(enterpriseId)
    if (!entId) return
    await Promise.all([
      loadDepartments({ enterpriseId: entId, force: true }),
      loadDefinitions({ enterpriseId: entId, force: true }),
      loadItems('departments', { enterpriseId: entId, force: true }),
      activeSlug && activeSlug !== 'departments'
        ? loadItems(activeSlug, { enterpriseId: entId, force: true })
        : Promise.resolve([])
    ])
  }

  const invalidate = (slug?: string) => {
    const next = { ...loadedAt.value }
    if (slug) {
      delete next[slug]
    } else {
      for (const k of Object.keys(next)) delete next[k]
    }
    loadedAt.value = next
  }

  const syncDepartmentDefinitionOptions = async () => {
    const def = definitions.value.find(d => d.slug === 'departments')
    if (!def || !Array.isArray(def.fields)) return
    const deptFieldIdx = def.fields.findIndex(f => f.key === 'department')
    if (deptFieldIdx === -1) return

    const nextOptions = departments.value
      .filter(d => d?.name && d?.key)
      .map(d => ({ label: d.name.trim(), value: d.key.trim() }))
      .sort((a, b) => a.label.localeCompare(b.label, 'ru'))

    const nextFields = def.fields.map((f, idx) => (idx === deptFieldIdx ? { ...f, options: nextOptions } : f))
    try {
      const targetFilter = def._id ? { _id: def._id } : { slug: 'departments' }
      await useMoloDb('directories').directory_definitions.update(targetFilter, { fields: nextFields })
      await loadDefinitions({ force: true })
    } catch {
      // non-critical sync
    }
  }

  const saveItem = async (slug: string, payload: Record<string, any>, editingId?: string | null) => {
    const col = useMoloDb('directories')[slug]
    if (editingId) {
      await col.update(editingId, payload)
    } else {
      await col.insert(payload)
    }
    invalidate(slug)
    await loadItems(slug, { force: true })
    if (slug === 'departments') {
      await Promise.all([
        loadDepartments({ force: true }),
        loadDefinitions({ force: true })
      ])
    }
  }

  const deleteItem = async (slug: string, itemId: string) => {
    await useMoloDb('directories')[slug].delete(itemId)
    itemsBySlug.value = {
      ...itemsBySlug.value,
      [slug]: (itemsBySlug.value[slug] || []).filter(item => item._id !== itemId)
    }
    invalidate(slug)
    await loadItems(slug, { force: true, background: true })
  }

  const saveDepartment = async (
    data: { key: string; name: string; description: string },
    editingKey?: string | null
  ) => {
    const { key, name, description } = data
    if (editingKey) {
      const oldDept = departments.value.find(d => d.key === editingKey)
      const oldName = oldDept?.name || editingKey

      await useMoloDb('directories').directory_departments.update({ key: editingKey }, { key, name, description })

      if (oldName !== name || editingKey !== key) {
        await useMoloDb('directories').departments.update(
          {
            $or: [
              { 'attributes.department': oldName },
              { 'attributes.departmentKey': editingKey },
              { departmentKey: editingKey }
            ]
          },
          {
            'attributes.department': name,
            'attributes.departmentKey': key,
            department: name,
            departmentKey: key
          },
          { many: true }
        )
      }
    } else {
      await useMoloDb('directories').directory_departments.insert({ key, name, description })
    }

    invalidate('departments')
    await loadDepartments({ force: true })
    await syncDepartmentDefinitionOptions()
    await loadItems('departments', { force: true })
  }

  const deleteDepartment = async (dept: DepartmentItem) => {
    await useMoloDb('directories').directory_departments.delete({ key: dept.key })
    departments.value = departments.value.filter(item => item.key !== dept.key)
    await loadDepartments({ force: true })
    await syncDepartmentDefinitionOptions()
    await loadItems('departments', { force: true })
  }

  const saveDefinition = async (defData: any, editingSlug?: string | null) => {
    if (editingSlug) {
      const existingDef = definitions.value.find(d => d.slug === editingSlug)
      const targetFilter = existingDef?._id ? { _id: existingDef._id } : { slug: editingSlug }
      await useMoloDb('directories').directory_definitions.update(targetFilter, defData, { upsert: true })
    } else {
      await useMoloDb('directories').directory_definitions.insert(defData)
    }

    if (defData.slug === 'departments') {
      const deptField = (defData.fields || []).find((f: any) => f.key === 'department')
      if (deptField?.options?.length) {
        for (const opt of deptField.options) {
          const optName = String(opt.label || '').trim()
          const optKey = normalizeKey(String(opt.value || optName))
          if (!optName || !optKey) continue
          const byName = departments.value.find(d => d.name.trim().toLowerCase() === optName.toLowerCase())
          const byKey = departments.value.find(d => d.key.trim().toLowerCase() === optKey.toLowerCase())
          if (byName && byName.key !== optKey) {
            await useMoloDb('directories').directory_departments.update({ key: byName.key }, { key: optKey, name: optName }).catch(() => {})
            await useMoloDb('directories').departments.update(
              { $or: [{ 'attributes.department': byName.name }, { 'attributes.departmentKey': byName.key }, { departmentKey: byName.key }] },
              { department: optName, departmentKey: optKey, 'attributes.department': optName, 'attributes.departmentKey': optKey },
              { many: true }
            ).catch(() => {})
          } else if (byKey && byKey.name !== optName) {
            await useMoloDb('directories').directory_departments.update({ key: byKey.key }, { name: optName }).catch(() => {})
            await useMoloDb('directories').departments.update(
              { $or: [{ 'attributes.department': byKey.name }, { 'attributes.departmentKey': byKey.key }, { departmentKey: byKey.key }] },
              { department: optName, departmentKey: optKey, 'attributes.department': optName, 'attributes.departmentKey': optKey },
              { many: true }
            ).catch(() => {})
          } else if (!byName && !byKey) {
            await useMoloDb('directories').directory_departments.insert({ key: optKey, name: optName, description: '' }).catch(() => {})
          }
        }
        await loadDepartments({ force: true })
      }
    }

    await loadDefinitions({ force: true })
    invalidate(defData.slug)
  }

  return {
    departments,
    definitions,
    itemsBySlug,
    employees,
    allDepartments,
    departmentOptions,
    allConfigs,
    directoryTypes,
    allSlugs,
    loadingDepartments,
    loadingDefinitions,
    loadingSlugs,
    getItems,
    isSlugLoading,
    getEmployeesByDepartment,
    getDepartmentHeadcount,
    loadDepartments,
    loadDefinitions,
    loadItems,
    ensureLoaded,
    loadAllDirectories,
    refreshAll,
    saveItem,
    deleteItem,
    saveDepartment,
    deleteDepartment,
    saveDefinition,
    invalidate,
    resetState
  }
})
