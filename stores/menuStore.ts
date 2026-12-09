import { defineStore } from 'pinia'
import { ref } from 'vue'
import { useAppStore } from './appStore'
import { buildAuthHeaders, resolveUserId } from '~~/server/utils/auth/authContext'

export const useMenuStore = defineStore('menu', () => {
    const appStore = useAppStore()

    const menuGroups = ref<any[]>([])
    const menuLoaded = ref(false)
    const menuLoading = ref(false)

    const locations = ref<any[]>([])
    const tree = ref<any[]>([])
    const selectedGroupId = ref<string>('')
    const selectedParentId = ref<string | null>(null)

    const buildLocationsFromGroups = (groups: any[]) =>
        (groups || []).map((g: any) => ({
            groupId: g._id || g.id,
            groupTitle: g.title,
            locations: (g.items || []).map((item: any) => ({
                id: item.id || item._id,
                title: item.title,
                placeName: item.placeName,
                type: item.type
            }))
        }))

    const loadMenu = async (role = 'Администратор', force = false) => {
        if (!force && menuLoaded.value) return
        menuLoading.value = true
        try {
            const enterpriseId = appStore.getEnterpriseId()
            const data: any = await $fetch('/api/menu', {
                query: {
                    role,
                    enterpriseId: enterpriseId || undefined,
                    force: force ? 'true' : undefined
                }
            })
            menuGroups.value = data.groups || []
            tree.value = menuGroups.value
            locations.value = buildLocationsFromGroups(menuGroups.value)
            menuLoaded.value = true
        } catch (e) {
            console.error('[MenuStore] Ошибка загрузки меню:', e)
            menuGroups.value = []
        } finally {
            menuLoading.value = false
        }
    }

    const loadLocations = async (enterpriseId?: string, force = false) => {
        const entId = enterpriseId || appStore.getEnterpriseId()
        if (!entId) {
            locations.value = []
            return
        }

        if (!force && menuLoaded.value && menuGroups.value.length > 0) {
            locations.value = buildLocationsFromGroups(menuGroups.value)
            return
        }

        appStore.loadUserFromStorage()
        const currentUserId = resolveUserId(appStore.currentUser?._id)

        try {
            const data: any = await $fetch('/api/menu/location', {
                query: {
                    enterpriseId: entId,
                    userId: currentUserId || undefined
                },
                headers: buildAuthHeaders(currentUserId)
            })
            locations.value = data.locations || []
        } catch (e) {
            console.error('[MenuStore] Ошибка загрузки локаций меню:', e)
            locations.value = []
        }
    }

    const loadTree = async (enterpriseId?: string, force = false) => {
        const entId = enterpriseId || appStore.getEnterpriseId()
        if (!force && menuLoaded.value && menuGroups.value.length > 0) {
            tree.value = menuGroups.value
            return
        }

        try {
            const data: any = await $fetch('/api/menu', {
                query: {
                    enterpriseId: entId || undefined,
                    force: force ? 'true' : undefined
                }
            })
            tree.value = data.groups || []
            if (entId) {
                menuGroups.value = tree.value
                locations.value = buildLocationsFromGroups(tree.value)
                menuLoaded.value = true
            }
        } catch (e) {
            console.error('[MenuStore] Ошибка загрузки дерева меню:', e)
            tree.value = []
        }
    }

    const addModuleToMenu = async (
        module: any,
        groupId: string,
        parentId: string | null,
        enterpriseId: string
    ) => {
        await $fetch('/api/menu/module', {
            method: 'POST',
            headers: buildAuthHeaders(appStore.currentUser?._id),
            body: {
                enterpriseId,
                groupId,
                parentId,
                module: {
                    _id: module._id,
                    name: module.name,
                    fileName: module.fileName,
                    format: module.format,
                    requiredRole: module.requiredRole || []
                }
            }
        })
        await loadMenu(appStore.currentMemberRole || 'Администратор', true)
    }

    const invalidate = () => {
        menuLoaded.value = false
    }

    const syncMenu = async (force = true) => {
        menuLoaded.value = false
        await loadMenu(appStore.currentMemberRole || 'Администратор', force)
    }

    return {
        menuGroups,
        menuLoaded,
        menuLoading,
        locations,
        tree,
        selectedGroupId,
        selectedParentId,
        loadMenu,
        loadLocations,
        loadTree,
        addModuleToMenu,
        syncMenu,
        invalidate
    }
})