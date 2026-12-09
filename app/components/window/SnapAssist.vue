<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import type { WindowItem } from '~/types/window'

const props = defineProps<{
  zone: 'left' | 'right'
  windows: WindowItem[]
  currentWindowId: string
}>()

const emit = defineEmits<{
  select: [windowId: string]
  close: []
}>()

const candidateWindows = computed(() => {
  return props.windows.filter(w => w.id !== props.currentWindowId && w.snapState !== props.zone)
})

const containerStyle = computed(() => {
  if (props.zone === 'left') {
    return {
      left: '8px',
      top: '8px',
      width: 'calc(50vw - 12px)',
      height: 'calc(100vh - 16px)',
    }
  }
  return {
    left: 'calc(50vw + 4px)',
    top: '8px',
    width: 'calc(50vw - 12px)',
    height: 'calc(100vh - 16px)',
  }
})

const handleKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown)
})
</script>

<template>
  <UIMoloSection class="snap-assist-wrapper" :style="containerStyle">
    <template #header>
        <div class="assist-title-wrap">
          <div class="assist-icon-circle">
            <UIMoloSticker name="sidebar" :size="16" />
          </div>
          <div>
            <div class="assist-title">Разместить рядом</div>
            <div class="assist-subtitle">Выберите окно для второй половины экрана</div>
          </div>
        </div>

        <div class="assist-actions">
          <UIMoloButton class="small transparent" @click="emit('close')" title="Отмена">
            <UIMoloSticker name="x" :size="14" />
          </UIMoloButton>
      </div>
    </template>
    <template #main>
      <!-- Список доступных окон -->
      <div class="assist-body">
        <div v-if="candidateWindows.length === 0" class="assist-empty">
          <UIMoloSticker name="info" :size="24" class="empty-icon" />
          <span>Нет других открытых окон для прикрепления</span>
        </div>

        <div v-else class="assist-grid">
          <UIMoloButton
              v-for="win in candidateWindows"
              :key="win.id"
              class="assist-card"
              :class="{ 'minimized-card': win.isMinimized }"
              @click="emit('select', win.id)"
          >
            <div class="card-topbar">
              <div class="card-icon">
                <UIMoloSticker name="layers" :size="14" />
              </div>
              <span class="card-title" :title="win.title">{{ win.title || win.key }}</span>
              <span v-if="win.isMinimized" class="card-minimized-tag">свернуто</span>
            </div>
          </UIMoloButton>
        </div>
      </div>
    </template>
    <div class="snap-assist-panel">
    </div>
  </UIMoloSection>
</template>

<style scoped>
.snap-assist-wrapper {
  position: fixed;
  z-index: 99980;
  display: flex;
  flex-direction: column;
  animation: assistAppear 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes assistAppear {
  from {
    opacity: 0;
    transform: scale(0.96) translateY(8px);
  }
  to {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}

.snap-assist-panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: rgba(15, 23, 42, 0.78);
  border: 1px dotted rgba(56, 189, 248, 0.35);
  border-radius: 14px;
  backdrop-filter: blur(24px) saturate(160%);
  -webkit-backdrop-filter: blur(24px) saturate(160%);
  box-shadow: 0 20px 45px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.1);
  overflow: hidden;
}

.assist-title-wrap {
  display: flex;
  align-items: center;
  gap: 12px;
}

.assist-icon-circle {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(56, 189, 248, 0.15);
  border: 1px solid rgba(56, 189, 248, 0.4);
  color: #38bdf8;
  display: flex;
  align-items: center;
  justify-content: center;
}

.assist-title {
  font-size: 14px;
  font-weight: 700;
  color: #ffffff;
  letter-spacing: 0.2px;
}

.assist-subtitle {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.55);
  margin-top: 2px;
}

.assist-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.esc-badge {
  font-size: 11px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.6);
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.15);
  border-radius: 6px;
  padding: 3px 8px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.esc-badge:hover {
  background: rgba(255, 255, 255, 0.15);
  color: #ffffff;
}

.assist-close-btn {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.7);
  cursor: pointer;
  transition: all 0.15s ease;
}

.assist-close-btn:hover {
  background: rgba(239, 68, 68, 0.2);
  border-color: rgba(239, 68, 68, 0.5);
  color: #ef4444;
}

.assist-body {
  flex: 1;
  overflow-y: auto;
  padding: 18px;
}

.assist-empty {
  height: 100%;
  min-height: 180px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: rgba(255, 255, 255, 0.45);
  font-size: 13px;
}

.empty-icon {
  color: rgba(56, 189, 248, 0.5);
}

.assist-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 14px;
}

.assist-card {
  display: flex;
  flex-direction: column;
  justify-content: end;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 12px;
  padding: 12px;
  cursor: pointer;
  gap: 10px;
  transition: all 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}

.assist-card:hover {
  background: rgba(56, 189, 248, 0.12);
  border-color: rgba(56, 189, 248, 0.55);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.35), 0 0 16px rgba(56, 189, 248, 0.2);
  transform: translateY(-2px);
}

.card-topbar {
  display: flex;
  align-items: center;
  gap: 8px;
}

.card-icon {
  color: #38bdf8;
  display: flex;
  align-items: center;
}

.card-title {
  flex: 1;
  font-size: 13px;
  font-weight: 600;
  color: #ffffff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.card-minimized-tag {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.5);
}

</style>
