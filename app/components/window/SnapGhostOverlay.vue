<script setup lang="ts">
import { computed } from 'vue'
import type { WindowSnapState } from '~/types/window'

const props = defineProps<{
  zone?: WindowSnapState
}>()

const isVisible = computed(() => Boolean(props.zone))

const overlayStyle = computed(() => {
  if (props.zone === 'left') {
    return {
      left: '8px',
      top: '8px',
      width: 'calc(50vw - 12px)',
      height: 'calc(100vh - 16px)',
      borderRadius: '14px',
    }
  }

  if (props.zone === 'right') {
    return {
      left: 'calc(50vw + 4px)',
      top: '8px',
      width: 'calc(50vw - 12px)',
      height: 'calc(100vh - 16px)',
      borderRadius: '14px',
    }
  }

  if (props.zone === 'top') {
    return {
      left: '8px',
      top: '8px',
      width: 'calc(100vw - 16px)',
      height: 'calc(100vh - 16px)',
      borderRadius: '14px',
    }
  }

  return {}
})

const labelText = computed(() => {
  if (props.zone === 'left') return 'Разместить слева'
  if (props.zone === 'right') return 'Разместить справа'
  if (props.zone === 'top') return 'На весь экран'
  return ''
})

const stickerName = computed(() => {
  if (props.zone === 'left' || props.zone === 'right') return 'sidebar'
  return 'fullscreen'
})
</script>

<template>
  <transition name="snap-ghost-fade">
    <div
        v-if="isVisible"
        class="snap-ghost-overlay"
        :style="overlayStyle"
    >
      <div class="snap-ghost-badge">
        <UIMoloSticker :name="stickerName" :size="20" class="ghost-icon" />
        <span class="ghost-text">{{ labelText }}</span>
      </div>
    </div>
  </transition>
</template>

<style scoped>
.snap-ghost-overlay {
  position: fixed;
  z-index: 99990;
  pointer-events: none;
  background: radial-gradient(ellipse at center, rgba(56, 189, 248, 0.18) 0%, rgba(15, 23, 42, 0.45) 100%);
  border: 2px dotted rgba(56, 189, 248, 0.75);
  box-shadow: 0 0 35px rgba(56, 189, 248, 0.35), inset 0 0 25px rgba(56, 189, 248, 0.15);
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
  display: flex;
  align-items: center;
  justify-content: center;
  transition:
      left 0.2s cubic-bezier(0.16, 1, 0.3, 1),
      top 0.2s cubic-bezier(0.16, 1, 0.3, 1),
      width 0.2s cubic-bezier(0.16, 1, 0.3, 1),
      height 0.2s cubic-bezier(0.16, 1, 0.3, 1),
      opacity 0.18s ease-out,
      transform 0.18s ease-out;
}

.snap-ghost-badge {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 10px 18px;
  border-radius: 999px;
  background: var(--half_opacity_bg);
  border: 1px solid var(--half_opacity_border);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  color: var(--borber-color_main);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.3px;
}

.ghost-icon {
  color: #38bdf8;
}

.snap-ghost-fade-enter-active,
.snap-ghost-fade-leave-active {
  transition: opacity 0.18s ease-out, transform 0.18s ease-out;
}

.snap-ghost-fade-enter-from,
.snap-ghost-fade-leave-to {
  opacity: 0;
  transform: scale(0.97);
}

@keyframes pulseGhost {
  from {
    transform: scale(1);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  }
  to {
    transform: scale(1.04);
    box-shadow: 0 8px 28px rgba(56, 189, 248, 0.35);
  }
}
</style>
