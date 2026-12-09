// app/utils/directory/helpers.ts
// Типы, базовая конфигурация и чистые вспомогательные функции для работы со справочниками.

export type FieldType = 'text' | 'number' | 'date' | 'boolean' | 'select' | 'file' | 'link'

export interface FieldOption {
  label: string
  value: string | number
}

export interface FieldSchema {
  key: string
  label: string
  placeholder?: string
  required?: boolean
  type?: FieldType
  options?: FieldOption[]
  span?: 1 | 2
}

export interface DirectoryMeta {
  label: string
  value: string
  sticker: string
  codeLabel: string
  codePlaceholder: string
  titleLabel: string
  titlePlaceholder: string
  groupByKey?: string
  fields: FieldSchema[]
  isCustom?: boolean
}

export interface DepartmentItem {
  _id?: string
  key: string
  name: string
  description?: string
}

export interface DirectoryItem {
  _id: string
  code: string
  title: string
  description?: string
  parentId?: string | null
  departmentKey?: string
  attributes: Record<string, any>
  createdAt?: string
  updatedAt?: string
}

export interface DirectoryDefinitionRecord {
  _id?: string
  slug: string
  title: string
  aliases: string[]
  icon?: string
  codeLabel?: string
  titleLabel?: string
  groupByKey?: string
  fields: FieldSchema[]
}

export const SYSTEM_DIRECTORY_SLUGS = [
  'departments',
  'counterparties',
  'bank_accounts',
  'nomenclature',
  'glossary'
] as const

export const FIELD_DICTIONARY: Record<string, string> = {
  title: 'Наименование / ФИО',
  code: 'Код / Артикул / ID',
  inn: 'ИНН',
  kpp: 'КПП',
  ogrn: 'ОГРН',
  phone: 'Телефон',
  email: 'Email',
  legalAddress: 'Юридический адрес',
  address: 'Адрес',
  director: 'Руководитель',
  bankName: 'Банк',
  bik: 'БИК Банка',
  accountNumber: 'Расчётный счёт',
  corrAccount: 'Корр. счёт',
  swift: 'SWIFT',
  currency: 'Валюта',
  basePrice: 'Цена',
  unit: 'Ед. изм.',
  vatRate: 'НДС',
  department: 'Отдел',
  role: 'Должность / Роль',
  birthDate: 'День рождения'
}

export const BASE_DIRECTORY_CONFIG: Record<string, DirectoryMeta> = {
  departments: {
    label: 'Сотрудники',
    value: 'departments',
    sticker: 'departments',
    codeLabel: 'Табельный номер / ID',
    codePlaceholder: 'EMP-001',
    titleLabel: 'ФИО сотрудника',
    titlePlaceholder: 'Иванов Иван Иванович',
    groupByKey: 'department',
    fields: [
      { key: 'avatar', label: 'Фотография', type: 'file' },
      { key: 'department', label: 'Отдел', type: 'select', options: [] },
      { key: 'role', label: 'Должность', placeholder: 'Ведущий инженер' },
      { key: 'phone', label: 'Телефон', placeholder: '+7 (999) 000-00-00' },
      { key: 'birthDate', label: 'Дата рождения', type: 'date' },
      { key: 'isProbation', label: 'Испытательный срок', type: 'boolean' }
    ]
  },
  counterparties: {
    label: 'Контрагенты',
    value: 'counterparties',
    sticker: 'counterparties',
    codeLabel: 'ИНН',
    codePlaceholder: '7701234567',
    titleLabel: 'Наименование / ФИО',
    titlePlaceholder: 'ООО «Компания»',
    fields: [
      { key: 'logo', label: 'Логотип / Документ', type: 'file' },
      { key: 'website', label: 'Веб-сайт', type: 'link', placeholder: 'https://example.com' },
      { key: 'kpp', label: 'КПП', placeholder: '770101001' },
      { key: 'phone', label: 'Телефон', placeholder: '+7...' },
      { key: 'isVerified', label: 'Проверен', type: 'boolean' }
    ]
  },
  bank_accounts: {
    label: 'Банковские счета',
    value: 'bank_accounts',
    sticker: 'bank',
    codeLabel: 'БИК банка',
    codePlaceholder: '044525225',
    titleLabel: 'Наименование банка',
    titlePlaceholder: 'Название банка',
    fields: [
      { key: 'accountNumber', label: 'Расчётный счёт', required: true },
      { key: 'isMain', label: 'Основной счёт', type: 'boolean' }
    ]
  },
  nomenclature: {
    label: 'Номенклатура',
    value: 'nomenclature',
    sticker: 'nomenclature',
    codeLabel: 'Артикул / SKU',
    codePlaceholder: 'ART-001',
    titleLabel: 'Наименование',
    titlePlaceholder: 'Товар или услуга',
    fields: [
      { key: 'photo', label: 'Изображение товара', type: 'file' },
      { key: 'productUrl', label: 'Ссылка на товар', type: 'link', placeholder: 'https://...' },
      { key: 'unit', label: 'Единица измерения', placeholder: 'шт.', required: true },
      { key: 'inStock', label: 'В наличии', type: 'boolean' }
    ]
  },
  glossary: {
    label: 'Глоссарий',
    value: 'glossary',
    sticker: 'glossary',
    codeLabel: 'Аббревиатура',
    codePlaceholder: 'SLA',
    titleLabel: 'Термин',
    titlePlaceholder: 'Service Level Agreement',
    fields: [
      { key: 'sourceUrl', label: 'Источник / Справка', type: 'link', placeholder: 'https://wiki.org/...' }
    ]
  }
}

const CYRILLIC_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd',
  е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch',
  ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya'
}

export function transliterate(value: string): string {
  return value
    .toLowerCase()
    .split('')
    .map(char => CYRILLIC_MAP[char] ?? char)
    .join('')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_')
}

export function normalizeSlug(value: string): string {
  return transliterate(value.trim()).replace(/_+/g, '_')
}

export function normalizeKey(value: string): string {
  return transliterate(value.trim()).replace(/^_+|_+$/g, '')
}

export function errorMessage(error: any, fallback: string): string {
  return (
    error?.data?.message ||
    error?.response?._data?.message ||
    error?.message ||
    fallback
  )
}

export function getInitials(value: string): string {
  const parts = String(value || '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return parts.slice(0, 2).map(part => part[0]!.toUpperCase()).join('')
}

export function formatDate(value: any): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)

  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: 'long',
    year: 'numeric'
  }).format(date)
}

export function isImageValue(val: any): boolean {
  if (typeof val !== 'string') return false
  return val.startsWith('data:image/') || /\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(val) || /^https?:\/\//i.test(val)
}

export function getItemImage(item: DirectoryItem | null | undefined, fields: FieldSchema[] = []): string | null {
  if (!item?.attributes) return null
  const attrs = item.attributes

  const standard = attrs.photo || attrs.avatar || attrs.logo || attrs.image || attrs.cover
  if (isImageValue(standard)) return standard

  for (const field of fields) {
    if (field.type === 'file' && isImageValue(attrs[field.key])) {
      return attrs[field.key]
    }
  }

  for (const val of Object.values(attrs)) {
    if (isImageValue(val)) return String(val)
  }

  return null
}

export function formatUrl(url: any): string {
  if (!url || typeof url !== 'string') return ''
  return url.startsWith('http://') || url.startsWith('https://') ? url : `https://${url}`
}

export function getAttrValue(attrs: Record<string, any> | undefined, key: string): any {
  if (!attrs || !key) return undefined
  if (attrs[key] !== undefined && attrs[key] !== null && attrs[key] !== '') {
    return attrs[key]
  }
  const lower = key.toLowerCase()
  for (const [k, v] of Object.entries(attrs)) {
    if (k.toLowerCase() === lower && v !== undefined && v !== null && v !== '') {
      return v
    }
  }
  return attrs[key]
}

export function displayValue(value: any, field?: FieldSchema): string {
  if (value === null || value === undefined || value === '') return '—'
  if (field?.type === 'boolean') return value ? 'Да' : 'Нет'
  if (field?.type === 'date') return formatDate(value)
  if (field?.type === 'file') {
    if (typeof value === 'string' && value.startsWith('data:')) {
      return 'Прикреплённый файл'
    }
    return String(value)
  }
  if (field?.type === 'link') return String(value)

  if (field?.type === 'select') {
    const option = field.options?.find(
      opt =>
        String(opt.value).toLowerCase() === String(value).toLowerCase() ||
        String(opt.label).toLowerCase() === String(value).toLowerCase()
    )
    return option?.label || String(value)
  }

  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

export function matchesDepartment(employee: DirectoryItem, dept: DepartmentItem): boolean {
  const key = String(dept.key || '').trim().toLowerCase()
  const name = String(dept.name || '').trim().toLowerCase()
  const attrs = employee.attributes || {}
  const empKey = String(attrs.departmentKey || employee.departmentKey || '').trim().toLowerCase()
  const empDept = String(attrs.department || '').trim().toLowerCase()
  return Boolean((empKey && empKey === key) || (empDept && empDept === name))
}
