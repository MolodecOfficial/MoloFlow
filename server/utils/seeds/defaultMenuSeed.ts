// server/utils/seeds/defaultMenuSeed.ts
// Меню инициализируется и хранится строго внутри базы предприятия (molo_ent_<id>, коллекция menus).
import { getTenantConnection } from '~~/server/utils/tenant/tenantDb'

const syncedMenuTenants = new Set<string>()

export const DEFAULT_MENU_TREE = [
    {
        id: 'company',
        placeName: 'company',
        title: 'Настройки предприятия',
        order: 1,
        requiredRole: ['Управляющий', 'Администратор'],
        isActive: true,
        type: 'menu',
        items: [
            {
                id: 'enterprise',
                placeName: 'enterprise',
                title: 'Предприятие',
                type: 'item',
                requiredRole: ['Управляющий', 'Администратор'],
                isActive: true,
                items: [
                    {
                        id: 'register',
                        placeName: 'register',
                        title: 'Регистрация предприятия',
                        type: 'item',
                        requiredRole: ['Управляющий', 'Администратор'],
                        isActive: true,
                        componentName: 'Register',
                        componentPath: 'company/enterprise/Register'
                    },
                    {
                        id: 'login',
                        placeName: 'login',
                        title: 'Войти в предприятие',
                        type: 'item',
                        requiredRole: ['Управляющий', 'Администратор'],
                        isActive: true,
                        componentName: 'Login',
                        componentPath: 'company/enterprise/Login'
                    },
                    {
                        id: 'control',
                        placeName: 'control',
                        title: 'Управление предприятием',
                        type: 'item',
                        requiredRole: ['Управляющий', 'Администратор'],
                        isActive: true,
                        componentName: 'Control',
                        componentPath: 'company/enterprise/Control'
                    }
                ]
            },
            {
                id: 'molodb',
                placeName: 'molodb',
                title: 'Базы данных (MoloDB)',
                type: 'item',
                requiredRole: ['Управляющий', 'Администратор'],
                isActive: true,
                componentName: 'MoloDBStudio',
                componentPath: 'company/MoloDBStudio'
            },
            {
                id: 'termsOfUse',
                placeName: 'termsOfUse',
                title: 'Условия пользования',
                type: 'item',
                requiredRole: ['Управляющий', 'Администратор'],
                isActive: false,
                componentName: 'TermsOfUse',
                componentPath: 'company/TermsOfUse'
            }
        ]
    },
    {
        id: 'workspace_group',
        placeName: 'workspace_group',
        title: 'Рабочее пространство',
        order: 2,
        requiredRole: ['Сотрудник', 'Управляющий', 'Администратор'],
        isActive: true,
        type: 'menu',
        items: [
            {
                id: 'workspace',
                placeName: 'workspace',
                title: 'Пространство',
                type: 'item',
                isActive: true,
                componentName: 'Workspace'
            },
            {
                id: 'directory',
                placeName: 'directory',
                title: 'Справочники',
                type: 'item',
                isActive: true,
                componentName: 'Directory'
            }
        ]
    },
    {
        id: 'settings',
        placeName: 'settings',
        title: 'Настройки',
        order: 3,
        requiredRole: ['Сотрудник', 'Управляющий', 'Администратор'],
        isActive: true,
        type: 'menu',
        items: [
            {
                id: 'customisation',
                placeName: 'customisation',
                title: 'Кастомизация',
                type: 'item',
                requiredRole: ['Сотрудник', 'Управляющий', 'Администратор'],
                isActive: true,
                componentName: 'Customisation'
            }
        ]
    },
    {
        id: 'configurator',
        placeName: 'configurator',
        title: 'Конфигуратор MoloFlow',
        order: 4,
        requiredRole: ['Управляющий', 'Администратор'],
        isActive: true,
        type: 'module',
        items: [
            {
                id: 'modules',
                placeName: 'modules',
                title: 'Создание модуля',
                type: 'item',
                requiredRole: ['Управляющий', 'Администратор'],
                isActive: true,
                componentName: 'Creature',
            },
            {
                id: 'plugins',
                placeName: 'plugins',
                title: 'Создание плагина',
                type: 'item',
                requiredRole: ['Управляющий', 'Администратор'],
                isActive: true,
                componentName: 'Plugins',
            },
            {
                id: 'browser',
                placeName: 'browser',
                title: 'Браузер',
                type: 'item',
                requiredRole: ['Управляющий', 'Администратор'],
                isActive: true,
                componentName: 'Browser',
            },
            {
                id: 'preview',
                placeName: 'preview',
                title: 'Предпоказ модуля',
                type: 'item',
                requiredRole: ['Управляющий', 'Администратор'],
                isActive: false,
                componentName: 'Preview',
            }
        ]
    },
]

export async function syncTenantMenu(enterpriseId: string, force = false) {
    if (!force && syncedMenuTenants.has(enterpriseId)) return
    try {
        const conn = getTenantConnection(enterpriseId)
        const col = conn.db?.collection('menus')
        if (!col) return

        const allDocs = await col.find({}).toArray()
        const seenTenantKeys = new Set<string>()
        const tenantDuplicateIds: any[] = []
        for (const doc of allDocs) {
            const key = String(doc.id || doc.placeName || '')
            if (key) {
                if (seenTenantKeys.has(key)) {
                    tenantDuplicateIds.push(doc._id)
                } else {
                    seenTenantKeys.add(key)
                }
            }
        }
        if (tenantDuplicateIds.length > 0) {
            await col.deleteMany({ _id: { $in: tenantDuplicateIds } })
        }

        const count = await col.countDocuments()
        if (count === 0) {
            const now = new Date()
            const docs = DEFAULT_MENU_TREE.map((g) => ({
                ...g,
                enterpriseId,
                createdAt: now,
                updatedAt: now
            }))
            await col.insertMany(docs)
            syncedMenuTenants.add(enterpriseId)
            return
        }

        for (const defGroup of DEFAULT_MENU_TREE) {
            const existing = await col.findOne({
                $or: [{ id: defGroup.id }, { placeName: defGroup.placeName }]
            })

            if (!existing) {
                await col.insertOne({
                    ...defGroup,
                    enterpriseId,
                    createdAt: new Date(),
                    updatedAt: new Date()
                })
            } else {
                let modified = false
                const existingItems = existing.items || []

                for (const defItem of (defGroup.items || [])) {
                    const found = existingItems.some(
                        (it: any) => it.id === defItem.id || it.placeName === defItem.placeName
                    )
                    if (!found) {
                        existingItems.push(defItem)
                        modified = true
                    }
                }

                const updateDoc: any = { $set: { updatedAt: new Date() } }
                if (modified) {
                    updateDoc.$set.items = existingItems
                }
                if (force) {
                    updateDoc.$set.title = defGroup.title
                    updateDoc.$set.order = defGroup.order
                    updateDoc.$set.isActive = defGroup.isActive
                    updateDoc.$set.type = defGroup.type
                }

                if (modified || force) {
                    await col.updateOne({ _id: existing._id }, updateDoc)
                }
            }
        }
        syncedMenuTenants.add(enterpriseId)
    } catch (err: any) {
        console.error('[syncTenantMenu] Ошибка синхронизации меню предприятия:', err?.message || err)
    }
}

export async function syncDefaultMenu(enterpriseId?: string, force = false) {
    if (enterpriseId) {
        await syncTenantMenu(enterpriseId, force)
    }
    return true
}

export async function seedDefaultMenu(enterpriseId?: string) {
    if (enterpriseId) {
        return syncTenantMenu(enterpriseId, false)
    }
    return true
}