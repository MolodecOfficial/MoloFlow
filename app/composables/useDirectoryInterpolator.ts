// app/composables/useDirectoryInterpolator.ts
// Интерполяция {@Справочник.Запрос.Поле} в документах/таблицах поверх общего directoryStore.
import { computed, ref } from 'vue'
import { useAppStore } from '~~/stores/appStore'
import { useDirectoryStore } from '~~/stores/directoryStore'
import { FIELD_DICTIONARY, SYSTEM_DIRECTORY_SLUGS } from '~/utils/directory/helpers'

export interface DirectoryLookupItem {
  id: string
  code: string
  title: string
  directorySlug: string
  role?: string
  department?: string
  phone?: string
  inn?: string
  kpp?: string
  bik?: string
  accountNumber?: string
  address?: string
  director?: string
  price?: number
  unit?: string
  raw: Record<string, any>
  availableFields: Array<{ key: string; label: string; value: string }>
}

export interface CustomDirectoryDefinition {
  slug: string
  title: string
  aliases: string[]
  codeLabel?: string
  titleLabel?: string
  groupByKey?: string
  fields: Array<{
    key: string
    label: string
    type?: string
    required?: boolean
    placeholder?: string
    span?: 1 | 2
    options?: Array<{ label: string; value: any }>
  }>
}

export function useDirectoryInterpolator() {
  const appStore = useAppStore()
  const directoryStore = useDirectoryStore()
  const loading = ref(false)

  const customDefs = computed<CustomDirectoryDefinition[]>(() =>
    directoryStore.definitions.map(d => ({
      slug: d.slug,
      title: d.title,
      aliases: d.aliases || [],
      codeLabel: d.codeLabel,
      titleLabel: d.titleLabel,
      groupByKey: d.groupByKey,
      fields: d.fields || []
    }))
  )

  const fetchDefinitions = async (): Promise<CustomDirectoryDefinition[]> => {
    const enterpriseId = String(appStore.getEnterpriseId() || '')
    if (!enterpriseId) return []
    try {
      await directoryStore.loadDefinitions({ enterpriseId })
      return customDefs.value
    } catch {
      return []
    }
  }

  const normalizeItem = (item: any, slug: string): DirectoryLookupItem => {
    const raw = item.attributes || {}
    const def = customDefs.value.find(d => d.slug === slug)

    const labelMap: Record<string, string> = { ...FIELD_DICTIONARY }
    if (def?.fields) {
      for (const f of def.fields) labelMap[f.key] = f.label
    }

    const fields: Array<{ key: string; label: string; value: string }> = [
      { key: 'title', label: def?.titleLabel || labelMap.title || 'Наименование', value: String(item.title || '') }
    ]

    if (item.code) {
      fields.push({ key: 'code', label: def?.codeLabel || labelMap.code || 'Код', value: String(item.code) })
    }

    for (const [k, v] of Object.entries(raw)) {
      if (v !== null && v !== undefined && String(v).trim() !== '') {
        fields.push({ key: k, label: labelMap[k] || k, value: String(v) })
      }
    }

    return {
      id: String(item._id || ''),
      code: String(item.code || '').trim(),
      title: item.title,
      directorySlug: slug,
      role: raw.role ? String(raw.role) : undefined,
      department: raw.department ? String(raw.department) : undefined,
      phone: raw.phone ? String(raw.phone) : undefined,
      inn: raw.inn ? String(raw.inn) : (slug === 'counterparties' && item.code ? item.code : undefined),
      kpp: raw.kpp ? String(raw.kpp) : undefined,
      bik: raw.bik ? String(raw.bik) : (slug === 'bank_accounts' && item.code ? item.code : undefined),
      accountNumber: raw.accountNumber ? String(raw.accountNumber) : undefined,
      address: raw.legalAddress || raw.address ? String(raw.legalAddress || raw.address) : undefined,
      director: raw.director || raw.headName ? String(raw.director || raw.headName) : undefined,
      price: raw.basePrice !== undefined ? Number(raw.basePrice) : undefined,
      unit: raw.unit ? String(raw.unit) : undefined,
      raw,
      availableFields: fields
    }
  }

  const fetchDirectoryItems = async (slug: string): Promise<DirectoryLookupItem[]> => {
    const enterpriseId = String(appStore.getEnterpriseId() || '')
    if (!enterpriseId) return []
    try {
      const items = await directoryStore.loadItems(slug, { enterpriseId })
      return items.map(i => normalizeItem(i, slug))
    } catch (e) {
      console.error(`[DirectoryInterpolator] Ошибка выборки ${slug}:`, e)
      return []
    }
  }

  const fetchAllDirectories = async (): Promise<DirectoryLookupItem[]> => {
    const enterpriseId = String(appStore.getEnterpriseId() || '')
    if (!enterpriseId) return []
    loading.value = true
    try {
      await directoryStore.loadAllDirectories({ enterpriseId })
      return directoryStore.allSlugs.flatMap(slug =>
        directoryStore.getItems(slug).map(item => normalizeItem(item, slug))
      )
    } finally {
      loading.value = false
    }
  }

  const findEmployeeById = async (searchId: string): Promise<DirectoryLookupItem | null> => {
    const query = searchId.trim().toLowerCase()
    if (!query) return null

    const employees = await fetchDirectoryItems('departments')
    return employees.find(e => e.code.toLowerCase() === query || e.id.toLowerCase() === query) || null
  }

  const resolveSlug = (alias: string): string | null => {
    const clean = alias.toLowerCase().trim()

    if (/^(сотрудник|штат|отдел|персонал|должност)/.test(clean)) return 'departments'
    if (/^(контрагент|клиент|поставщик|подрядчик|партнер)/.test(clean)) return 'counterparties'
    if (/^(банк|счет|бик|расчетн)/.test(clean)) return 'bank_accounts'
    if (/^(товар|номенклатур|материал|услуг|продукц)/.test(clean)) return 'nomenclature'
    if (/^(термин|глоссари|словар)/.test(clean)) return 'glossary'
    if ((SYSTEM_DIRECTORY_SLUGS as readonly string[]).includes(clean)) return clean

    for (const def of customDefs.value) {
      if (def.slug.toLowerCase() === clean) return def.slug
      if (def.title.toLowerCase() === clean) return def.slug
      if (def.aliases?.some(a => a.toLowerCase() === clean)) return def.slug
    }

    return null
  }

  const extractFieldValue = (item: DirectoryLookupItem, propName: string): string | null => {
    const p = propName.toLowerCase().trim()
    if (/^(название|имя|фио|title|наименование)/.test(p)) return item.title
    if (/^(инн|inn)/.test(p)) return item.inn || item.code || null
    if (/^(кпп|kpp)/.test(p)) return item.kpp || null
    if (/^(бик|bik)/.test(p)) return item.bik || null
    if (/^(счет|расчетный|account|р\/с)/.test(p)) return item.accountNumber || null
    if (/^(адрес|address|юр\.?адрес)/.test(p)) return item.address || null
    if (/^(директор|руководитель|director|шеф)/.test(p)) return item.director || null
    if (/^(телефон|тел|phone)/.test(p)) return item.phone || null
    if (/^(цена|стоимость|price)/.test(p)) return item.price !== undefined ? String(item.price) : null
    if (/^(ед|единица|unit)/.test(p)) return item.unit || null
    if (/^(код|артикул|code|sku|id)/.test(p)) return item.code || null

    for (const field of item.availableFields) {
      if (field.key.toLowerCase() === p || field.label.toLowerCase() === p) {
        return field.value
      }
    }

    for (const [k, v] of Object.entries(item.raw)) {
      if (k.toLowerCase() === p && v !== null && v !== undefined) return String(v)
    }
    return null
  }

  const resolveVariable = async (
    expression: string
  ): Promise<{ directValue?: string; candidates?: DirectoryLookupItem[]; item?: DirectoryLookupItem }> => {
    const cleanExpr = expression.replace(/^\{@|\}$/g, '').trim()
    if (!cleanExpr) return {}

    if (customDefs.value.length === 0) {
      await fetchDefinitions()
    }

    const parts = cleanExpr.split('.').map(s => s.trim())
    const [rawSlug, filterText, requestedField] = parts

    const slug = resolveSlug(rawSlug || '')
    if (!slug) {
      const all = await fetchAllDirectories()
      const searchTarget = (rawSlug || '').toLowerCase()
      const matched = all.filter(
        i => i.code.toLowerCase() === searchTarget || i.title.toLowerCase().includes(searchTarget)
      )
      if (matched.length === 1) return { directValue: matched[0]!.title, item: matched[0] }
      if (matched.length > 1) return { candidates: matched }
      return { directValue: `[Не найдено: ${rawSlug}]` }
    }

    const items = await fetchDirectoryItems(slug)
    if (!items.length) return { directValue: `[Справочник пуст: ${rawSlug}]` }

    if (!filterText) {
      return items.length === 1 ? { directValue: items[0]!.title, item: items[0] } : { candidates: items }
    }

    const fTarget = filterText.toLowerCase()
    const matched = items.filter(item => {
      const matchTitle = item.title.toLowerCase().includes(fTarget)
      const matchCode = item.code.toLowerCase().includes(fTarget)
      const matchRaw = Object.values(item.raw).some(v => String(v).toLowerCase().includes(fTarget))
      return matchTitle || matchCode || matchRaw
    })

    if (matched.length === 0) return { directValue: `[${filterText} не найден]` }

    if (matched.length === 1) {
      const targetItem = matched[0]!
      if (requestedField) {
        const val = extractFieldValue(targetItem, requestedField)
        return { directValue: val || `[Поле ${requestedField} не заполнено]`, item: targetItem }
      }
      return { directValue: targetItem.title, item: targetItem }
    }

    return { candidates: matched }
  }

  const invalidateCache = (slug?: string) => {
    directoryStore.invalidate(slug)
  }

  return {
    fetchDirectoryItems,
    fetchAllDirectories,
    fetchDefinitions,
    findEmployeeById,
    resolveVariable,
    extractFieldValue,
    invalidateCache,
    customDefs,
    loading
  }
}
