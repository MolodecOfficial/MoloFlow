import { ref, watch, type Ref } from 'vue'
import type { WindowSnapState } from '~/types/window'

export interface UseWindowDragOptions {
    initialPosition: Ref<{ x: number; y: number }>
    windowSize: Ref<{ width: number; height: number }>
    isSnapped?: Ref<boolean>
    isMaximized?: Ref<boolean>
    onMove: (position: { x: number; y: number }) => void
    onSnapPreview?: (zone: WindowSnapState) => void
    onSnapRelease?: (zone: WindowSnapState) => void
    onRestoreDrag?: (mousePos: { clientX: number; clientY: number }) => void
}

export function useWindowDrag(options: UseWindowDragOptions) {
    const isDragging = ref(false)
    const dragOffset = ref({ x: 0, y: 0 })
    const currentPosition = ref({ ...options.initialPosition.value })
    const currentSnapPreview = ref<WindowSnapState>(null)

    const isInitialSpecialState = ref(false)
    const dragStartPoint = ref({ x: 0, y: 0 })

    // Следим за изменением позиции извне (например, после ресайза или максимизации)
    watch(() => options.initialPosition.value, (newPos) => {
        currentPosition.value = { x: newPos.x, y: newPos.y }
    }, { deep: true })

    const handleDragStart = (e: MouseEvent) => {
        const target = e.target as HTMLElement
        if (target.closest('.window-controls') || target.closest('.resize-handle') || target.closest('.header-logger')) {
            return
        }
        e.preventDefault()
        e.stopPropagation()

        isDragging.value = true
        dragStartPoint.value = { x: e.clientX, y: e.clientY }
        isInitialSpecialState.value = Boolean(options.isSnapped?.value || options.isMaximized?.value)

        dragOffset.value = {
            x: e.clientX - currentPosition.value.x,
            y: e.clientY - currentPosition.value.y
        }
    }

    const handleDrag = (e: MouseEvent) => {
        if (!isDragging.value) return

        if (isInitialSpecialState.value) {
            const dist = Math.hypot(e.clientX - dragStartPoint.value.x, e.clientY - dragStartPoint.value.y)
            if (dist > 6) {
                isInitialSpecialState.value = false
                if (options.onRestoreDrag) {
                    options.onRestoreDrag({ clientX: e.clientX, clientY: e.clientY })
                    const restoredW = options.windowSize.value.width
                    dragOffset.value = {
                        x: Math.min(Math.max(restoredW * 0.5, 40), Math.max(40, restoredW - 40)),
                        y: 20
                    }
                }
            } else {
                return
            }
        }

        const newX = e.clientX - dragOffset.value.x
        const newY = e.clientY - dragOffset.value.y

        const windowWidth = options.windowSize.value.width
        const windowHeight = options.windowSize.value.height

        const maxX = Math.max(0, window.innerWidth - windowWidth)
        const maxY = Math.max(0, window.innerHeight - windowHeight)

        const position = {
            x: Math.max(0, Math.min(newX, maxX)),
            y: Math.max(0, Math.min(newY, maxY))
        }

        currentPosition.value = position
        options.onMove(position)

        // Детекция зон Snap
        const SNAP_THRESHOLD = 22
        let candidateSnap: WindowSnapState = null

        if (e.clientY <= SNAP_THRESHOLD) {
            candidateSnap = 'top'
        } else if (e.clientX <= SNAP_THRESHOLD) {
            candidateSnap = 'left'
        } else if (e.clientX >= window.innerWidth - SNAP_THRESHOLD) {
            candidateSnap = 'right'
        }

        if (currentSnapPreview.value !== candidateSnap) {
            currentSnapPreview.value = candidateSnap
            options.onSnapPreview?.(candidateSnap)
        }
    }

    const handleDragEnd = () => {
        if (!isDragging.value) return
        isDragging.value = false
        isInitialSpecialState.value = false

        const snapZone = currentSnapPreview.value
        currentSnapPreview.value = null
        options.onSnapPreview?.(null)

        if (snapZone) {
            options.onSnapRelease?.(snapZone)
        }
    }

    return {
        isDragging,
        currentPosition,
        currentSnapPreview,
        handleDragStart,
        handleDrag,
        handleDragEnd
    }
}
