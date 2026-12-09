import { defineNuxtPlugin } from '#app'
import { watch } from 'vue'
import { useAppStore } from '~~/stores/appStore'
import {
    hydrateEnterpriseOfflineCache,
    initOfflineSync,
    setActiveSyncEnterprise,
    syncOutboxNow
} from '~/utils/offline/syncEngine'

export default defineNuxtPlugin(() => {
    const appStore = useAppStore()

    void initOfflineSync()

    const syncEnterpriseContext = (entId?: string | null) => {
        const id = String(entId || appStore.getEnterpriseId() || '').trim()
        setActiveSyncEnterprise(id)
        if (!id) return

        // Defer pre-hydration slightly so initial render & critical path requests complete first
        setTimeout(() => {
            void syncOutboxNow(id).then(() => {
                void hydrateEnterpriseOfflineCache(id)
            })
        }, 1200)
    }

    syncEnterpriseContext(appStore.enterpriseId)

    watch(
        () => appStore.enterpriseId,
        (nextId) => {
            syncEnterpriseContext(nextId)
        }
    )

    if (typeof window !== 'undefined') {
        window.addEventListener('enterprise-login', () => {
            syncEnterpriseContext()
        })
        window.addEventListener('enterprise-updated', () => {
            syncEnterpriseContext()
        })
    }
})
