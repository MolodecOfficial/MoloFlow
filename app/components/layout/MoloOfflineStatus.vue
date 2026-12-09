<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useOfflineSync } from '~/utils/offline/syncEngine'

const {
  isOfflineMode,
  isSyncing,
  isHydrating,
  pendingItems,
  failedItems,
  pendingCount,
  failedCount,
  lastSyncAt,
  syncNow,
  retryFailed,
  discardFailed,
  hydrateCache
} = useOfflineSync()

const open = ref(false)
const rootRef = ref<HTMLElement | null>(null)

const statusKind = computed<'syncing' | 'error' | 'offline' | 'pending' | 'online'>(() => {
  if (isSyncing.value) return 'syncing'
  if (failedCount.value > 0) return 'error'
  if (isOfflineMode.value) return 'offline'
  if (pendingCount.value > 0) return 'pending'
  return 'online'
})

const statusLabel = computed(() => {
  if (isSyncing.value) return `Синхронизация (${pendingCount.value})`
  if (failedCount.value > 0) return `Ошибки синхр.: ${failedCount.value}`
  if (isOfflineMode.value) {
    return pendingCount.value > 0 ? `Офлайн · ${pendingCount.value} в очереди` : 'Офлайн (IndexedDB)'
  }
  if (pendingCount.value > 0) return `Ожидают отправки: ${pendingCount.value}`
  return 'Онлайн'
})

const lastSyncText = computed(() => {
  if (!lastSyncAt.value) return 'Ожидает изменений'
  return new Date(lastSyncAt.value).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
})

function formatTime(ts: number) {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}

function handleClickOutside(e: MouseEvent) {
  if (!open.value) return
  if (rootRef.value && !rootRef.value.contains(e.target as Node)) {
    open.value = false
  }
}

onMounted(() => {
  window.addEventListener('click', handleClickOutside)
})

onUnmounted(() => {
  window.removeEventListener('click', handleClickOutside)
})
</script>
<template>
  <div ref="rootRef" class="offline-sync-wrap">
    <UIMoloButton
        type="button"
        class="sync-pill"
        :class="`state-${statusKind}`"
        :title="isOfflineMode ? 'Работа без интернета через локальное хранилище IndexedDB' : 'Статус соединения с базой данных'"
        @click.stop="open = !open"
    >
      <span class="pill-dot"></span>
      <UIMoloSticker
          :name="isSyncing ? 'refresh' : isOfflineMode ? 'database' : 'cloud'"
          :size="13"
          :class="{ spin: isSyncing }"
      />
      <span class="pill-text">{{ statusLabel }}</span>
      <span v-if="pendingCount > 0 && !isSyncing" class="pill-count">{{ pendingCount }}</span>
    </UIMoloButton>

    <transition name="pop">
      <UIMoloSection v-if="open" class="sync-popover" @click.stop>
        <template #header>
          <div class="pop-header">
            <div class="pop-status">
              <span class="pill-dot" :class="`dot-${statusKind}`"></span>
              <div>
                <strong>{{ isOfflineMode ? 'Автономный режим (IndexedDB)' : 'Подключено к основной БД' }}</strong>
                <small>Последняя синхронизация: {{ lastSyncText }}</small>
              </div>
            </div>
          </div>
          <UIMoloButton type="button" class="small transparent pop-close" @click="open = false">
            <UIMoloSticker name="x" :size="14" />
          </UIMoloButton>
        </template>

        <template #main>
          <div class="pop-body">
            <div class="pop-metrics">
              <div class="metric-box">
                <span>В очереди</span>
                <strong>{{ pendingCount }}</strong>
              </div>
              <div class="metric-box" :class="{ warn: failedCount > 0 }">
                <span>Ошибок</span>
                <strong>{{ failedCount }}</strong>
              </div>
              <div class="metric-box">
                <span>Кэш</span>
                <strong>{{ isHydrating ? 'Загрузка…' : 'Готов' }}</strong>
              </div>
            </div>

            <div v-if="pendingItems.length > 0" class="pop-section">
              <div class="section-title">Ожидают синхронизации</div>
              <div class="ops-list">
                <div v-for="item in pendingItems.slice(0, 12)" :key="item.opId" class="op-row">
                  <UIMoloSticker
                      :name="item.status === 'syncing' ? 'refresh' : 'upload'"
                      :size="12"
                      :class="{ spin: item.status === 'syncing' }"
                  />
                  <span class="op-label">{{ item.label }}</span>
                  <small class="op-time">{{ formatTime(item.createdAt) }}</small>
                </div>
                <div v-if="pendingItems.length > 12" class="ops-more">
                  И ещё {{ pendingItems.length - 12 }}…
                </div>
              </div>
            </div>

            <div v-if="failedItems.length > 0" class="pop-section">
              <div class="section-title error">Не удалось отправить</div>
              <div class="ops-list">
                <div v-for="item in failedItems" :key="item.opId" class="op-row err">
                  <div class="op-err-info">
                    <span class="op-label">{{ item.label }}</span>
                    <small class="op-err-msg">{{ item.lastError || 'Ошибка сервера' }}</small>
                  </div>
                  <button
                      type="button"
                      class="op-discard"
                      title="Удалить из очереди"
                      @click="item.seq && discardFailed(item.seq)"
                  >
                    <UIMoloSticker name="trash" :size="12" />
                  </button>
                </div>
              </div>
            </div>

            <div v-if="!pendingItems.length && !failedItems.length" class="pop-empty">
              <UIMoloSticker name="check-circle" :size="18" />
              <span>Все локальные изменения сохранены в основной базе данных</span>
            </div>

            <div class="pop-actions">
              <UIMoloButton
                  class="small confirm"
                  :disabled="isSyncing || isOfflineMode || (pendingCount === 0 && failedCount === 0)"
                  @click="failedCount > 0 ? retryFailed() : syncNow()"
              >
                <UIMoloSticker name="refresh" :size="12" :class="{ spin: isSyncing }" />
                <span>{{ failedCount > 0 ? 'Повторить отправку' : 'Синхронизировать' }}</span>
              </UIMoloButton>

              <UIMoloButton
                  class="small action"
                  :disabled="isOfflineMode || isHydrating"
                  @click="hydrateCache(true)"
              >
                <UIMoloSticker name="download" :size="12" :class="{ spin: isHydrating }" />
                <span>{{ isHydrating ? 'Кэширование…' : 'Обновить офлайн-кэш' }}</span>
              </UIMoloButton>
            </div>
          </div>
        </template>
      </UIMoloSection>
    </transition>
  </div>
</template>

<style scoped>
.offline-sync-wrap {
  position: relative;
}

.pop-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sync-pill {
  display: flex;
  gap: 7px;
  height: 34px;
  padding: 0 12px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(15, 23, 42, 0.65);
  backdrop-filter: blur(14px);
  color: rgba(255, 255, 255, 0.88);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s ease;
}

.sync-pill:hover {
  border-color: rgba(56, 189, 248, 0.5);
  background: rgba(30, 41, 59, 0.85);
}

.pill-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #34d399;
  flex-shrink: 0;
}

.state-online .pill-dot,
.dot-online {
  background: #34d399;
  box-shadow: 0 0 8px rgba(52, 211, 153, 0.6);
}

.state-offline {
  border-color: rgba(251, 191, 36, 0.45);
  background: rgba(251, 191, 36, 0.12);
  color: #fde68a;
}

.state-offline .pill-dot,
.dot-offline {
  background: #fbbf24;
  box-shadow: 0 0 8px rgba(251, 191, 36, 0.65);
}

.state-syncing,
.state-pending {
  border-color: rgba(56, 189, 248, 0.5);
  background: rgba(56, 189, 248, 0.14);
  color: #bae6fd;
}

.state-syncing .pill-dot,
.state-pending .pill-dot,
.dot-syncing,
.dot-pending {
  background: #38bdf8;
  animation: pulse 1.1s ease-in-out infinite;
}

.state-error {
  border-color: rgba(248, 113, 113, 0.55);
  background: rgba(248, 113, 113, 0.15);
  color: #fecaca;
}

.state-error .pill-dot,
.dot-error {
  background: #f87171;
}

.pill-count {
  background: rgba(255, 255, 255, 0.16);
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
}

.sync-popover {
  position: absolute;
  top: calc(100% + 10px);
  right: 150%;
  width: 340px;
  max-width: calc(100vw - 24px);
  padding: 14px;
  backdrop-filter: blur(22px);
  -webkit-backdrop-filter: blur(18px);
  z-index: 500;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pop-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.pop-status {
  display: flex;
  align-items: center;
  gap: 10px;
}

.pop-status strong {
  display: block;
  font-size: 13px;
  color: #fff;
}

.pop-status small {
  display: block;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.55);
  margin-top: 2px;
}

.pop-close {
  background: transparent;
  border: none;
  color: rgba(255, 255, 255, 0.5);
  cursor: pointer;
  padding: 4px;
  border-radius: 6px;
}

.pop-close:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.08);
}

.pop-metrics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.metric-box {
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.metric-box span {
  font-size: 10px;
  color: rgba(255, 255, 255, 0.5);
}

.metric-box strong {
  font-size: 13px;
  color: #fff;
}

.metric-box.warn strong {
  color: #f87171;
}

.pop-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.section-title {
  font-size: 11px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.65);
  text-transform: uppercase;
  letter-spacing: 0.4px;
}

.section-title.error {
  color: #f87171;
}

.ops-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 180px;
  overflow-y: auto;
}

.op-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  font-size: 12px;
}

.op-row.err {
  justify-content: space-between;
  background: rgba(248, 113, 113, 0.1);
  border: 1px solid rgba(248, 113, 113, 0.25);
}

.op-err-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.op-label {
  flex: 1;
  color: rgba(255, 255, 255, 0.9);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.op-time {
  color: rgba(255, 255, 255, 0.45);
  font-size: 10px;
  flex-shrink: 0;
}

.op-err-msg {
  color: #fca5a5;
  font-size: 11px;
}

.op-discard {
  background: transparent;
  border: none;
  color: #fca5a5;
  cursor: pointer;
  padding: 4px;
}

.ops-more {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.5);
  text-align: center;
  padding-top: 2px;
}

.pop-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px;
  border-radius: 10px;
  background: rgba(52, 211, 153, 0.08);
  border: 1px solid rgba(52, 211, 153, 0.2);
  color: #a7f3d0;
  font-size: 12px;
}

.pop-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.pop-actions > * {
  flex: 1;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes pulse {
  0%, 100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(0.85);
  }
}

.pop-enter-active,
.pop-leave-active {
  transition: opacity 0.16s ease, transform 0.16s ease;
}

.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
</style>
