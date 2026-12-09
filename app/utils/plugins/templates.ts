import type { EnterprisePlugin } from '~~/types/plugins'

export const PLUGIN_TEMPLATES: Record<string, Partial<EnterprisePlugin>> = {
  google_sheets: {
    name: 'google_sheets_sync',
    title: 'Google Таблицы (Live OAuth)',
    description: 'Прямая двусторонняя синхронизация таблицы MoloTable с Google Таблицами в реальном времени через Google OAuth 2.0 API v4',
    sticker: 'file-text',
    targetWindow: 'workspace',
    slot: 'top-bar',
    anchorComponent: 'btn-group',
    format: 'vue',
    isEnabled: true,
    code: `<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'

const props = defineProps<{
  windowKey?: string
}>()

const isOpen = ref(false)
const busy = ref(false)
const isLiveSyncing = ref(false)
const showSettings = ref(false)

// Авторизация Google
const clientId = ref(typeof localStorage !== 'undefined' ? (localStorage.getItem('molo_gs_client_id') || '') : '')
const accessToken = ref(typeof localStorage !== 'undefined' ? (localStorage.getItem('molo_gs_token') || '') : '')
const manualToken = ref('')
const userInfo = ref<{ name: string; email: string; picture: string } | null>(null)

// Настройки таблицы
const sheetUrl = ref(typeof localStorage !== 'undefined' ? (localStorage.getItem('molo_gs_url') || '') : '')
const sheetTab = ref(typeof localStorage !== 'undefined' ? (localStorage.getItem('molo_gs_tab') || '') : '')
const availableSheets = ref<string[]>([])
const autoSync = ref(true)
const lastSyncTime = ref('')
const stats = ref({ pulled: 0, pushed: 0 })
const lastSyncedMatrix = ref<any[][]>([])

let pollTimer: any = null
let debouncePushTimer: any = null
let isPushing = false
let isPulling = false

function getNotification() {
  try {
    return (window as any).useNotifications ? (window as any).useNotifications('Google Sheets') : {
      addNotification: (_t: string, msg: string) => console.log('[GoogleSheets]', msg)
    }
  } catch {
    return { addNotification: (_t: string, msg: string) => console.log('[GoogleSheets]', msg) }
  }
}

function extractSpreadsheetId(url: string): string | null {
  if (!url) return null
  const m = url.match(/\\/spreadsheets\\/d\\/([a-zA-Z0-9-_]+)/)
  return m ? m[1] : (url.length > 20 && !url.includes('/') ? url.trim() : null)
}

function colToA1(c: number): string {
  let col = ''
  let temp = c
  while (temp >= 0) {
    col = String.fromCharCode((temp % 26) + 65) + col
    temp = Math.floor(temp / 26) - 1
  }
  return col
}

async function loadGisScript(): Promise<void> {
  if (typeof window === 'undefined') return
  if ((window as any).google?.accounts?.oauth2) return

  return new Promise((resolve, reject) => {
    const existing = document.getElementById('google-gis-sdk')
    if (existing) {
      existing.addEventListener('load', () => resolve())
      return
    }
    const script = document.createElement('script')
    script.id = 'google-gis-sdk'
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    script.defer = true
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('Не удалось загрузить Google Identity Services'))
    document.head.appendChild(script)
  })
}

async function fetchGoogleProfile(token: string) {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: \`Bearer \${token}\` }
    })
    if (res.ok) {
      const data = await res.json()
      userInfo.value = {
        name: data.name || data.given_name || 'Пользователь Google',
        email: data.email || '',
        picture: data.picture || ''
      }
      localStorage.setItem('molo_gs_user', JSON.stringify(userInfo.value))
    }
  } catch (e) {
    console.warn('[Google Profile]', e)
  }
}

async function handleGoogleLogin() {
  const { addNotification } = getNotification()
  const cid = clientId.value.trim()
  if (!cid) {
    showSettings.value = true
    addNotification('warning', 'Укажите Google OAuth Client ID в настройках или вставьте Access Token')
    return
  }

  busy.value = true
  try {
    await loadGisScript()
    const google = (window as any).google
    if (!google?.accounts?.oauth2) throw new Error('Google SDK не загрузился')

    const tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: cid,
      scope: 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/userinfo.email',
      callback: async (resp: any) => {
        busy.value = false
        if (resp.error) {
          addNotification('error', \`Ошибка входа Google: \${resp.error}\`)
          return
        }
        accessToken.value = resp.access_token
        localStorage.setItem('molo_gs_token', resp.access_token)
        localStorage.setItem('molo_gs_client_id', cid)
        await fetchGoogleProfile(resp.access_token)
        if (sheetUrl.value) {
          await fetchSheetMetadata(sheetUrl.value)
          await pullData(true)
        }
        addNotification('success', \`Вход выполнен: \${userInfo.value?.email || 'Google Аккаунт'}\`)
      }
    })
    tokenClient.requestAccessToken()
  } catch (err: any) {
    busy.value = false
    addNotification('error', err?.message || 'Не удалось запустить авторизацию Google')
  }
}

function applyManualToken() {
  const { addNotification } = getNotification()
  const tok = manualToken.value.trim()
  if (!tok) return
  accessToken.value = tok
  localStorage.setItem('molo_gs_token', tok)
  manualToken.value = ''
  fetchGoogleProfile(tok)
  if (sheetUrl.value) {
    fetchSheetMetadata(sheetUrl.value).then(() => pullData(true))
  }
  addNotification('success', 'Токен Google сохранен')
}

function handleLogout() {
  accessToken.value = ''
  userInfo.value = null
  availableSheets.value = []
  localStorage.removeItem('molo_gs_token')
  localStorage.removeItem('molo_gs_user')
  getNotification().addNotification('info', 'Вы вышли из Google аккаунта')
}

// ── Получение списка листов из метаданных ──
async function fetchSheetMetadata(rawUrl?: string): Promise<string[]> {
  const urlToParse = rawUrl || sheetUrl.value
  const sId = extractSpreadsheetId(urlToParse)
  if (!sId || !accessToken.value) return []

  try {
    const res = await fetch(\`https://sheets.googleapis.com/v4/spreadsheets/\${sId}?fields=sheets.properties.title\`, {
      headers: { Authorization: \`Bearer \${accessToken.value}\` }
    })
    if (!res.ok) return []
    const data = await res.json()
    const titles: string[] = (data.sheets || []).map((s: any) => s.properties?.title).filter(Boolean)
    if (titles.length) {
      availableSheets.value = titles
      if (!sheetTab.value || !titles.includes(sheetTab.value)) {
        sheetTab.value = titles[0]
        localStorage.setItem('molo_gs_tab', titles[0])
      }
    }
    return titles
  } catch (e) {
    console.warn('[GoogleSheets] Ошибка получения структуры листов:', e)
    return []
  }
}

watch(sheetUrl, (newVal) => {
  if (newVal && accessToken.value) {
    fetchSheetMetadata(newVal).then(() => pullData(true))
  }
})

// ── Чтение данных из Google Sheets ──
async function pullData(silent = false) {
  const { addNotification } = getNotification()
  const sId = extractSpreadsheetId(sheetUrl.value)
  if (!sId || !accessToken.value) {
    if (!silent) addNotification('warning', 'Укажите ссылку на Google Таблицу и авторизуйтесь')
    return
  }

  if (isPushing) return
  isPulling = true
  if (!silent) busy.value = true

  try {
    let names = availableSheets.value
    if (!names.length) names = await fetchSheetMetadata(sheetUrl.value)

    let targetSheet = sheetTab.value.trim()
    if (!targetSheet || (names.length > 0 && !names.includes(targetSheet))) {
      targetSheet = names[0] || 'Sheet1'
      sheetTab.value = targetSheet
      localStorage.setItem('molo_gs_tab', targetSheet)
    }

    const quotedRange = \`'\${targetSheet.replace(/'/g, "''")}'\`
    let url = \`https://sheets.googleapis.com/v4/spreadsheets/\${sId}/values/\${encodeURIComponent(quotedRange)}?valueRenderOption=UNFORMATTED_VALUE\`

    let res = await fetch(url, {
      headers: { Authorization: \`Bearer \${accessToken.value}\` }
    })

    if (!res.ok && res.status === 400) {
      const fallbackUrl = \`https://sheets.googleapis.com/v4/spreadsheets/\${sId}/values/\${encodeURIComponent(targetSheet)}?valueRenderOption=UNFORMATTED_VALUE\`
      const fallbackRes = await fetch(fallbackUrl, {
        headers: { Authorization: \`Bearer \${accessToken.value}\` }
      })
      if (fallbackRes.ok) res = fallbackRes
    }

    if (res.status === 401) {
      accessToken.value = ''
      localStorage.removeItem('molo_gs_token')
      throw new Error('Токен Google истек. Выполните вход повторно.')
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err?.error?.message || \`Ошибка Google API (\${res.status})\`)
    }

    const data = await res.json()
    const remoteValues: any[][] = data.values || []

    const tableAPI = (typeof window !== 'undefined' && (window as any).__moloTableAPI)
    const localValues: any[][] = tableAPI?.getValues?.() || []

    // Если таблица еще не заполнена локально — разворачиваем её полностью
    if (!localValues.length || !lastSyncedMatrix.value.length) {
      lastSyncedMatrix.value = JSON.parse(JSON.stringify(remoteValues))

      const rowCount = Math.max(remoteValues.length + 20, 100)
      const maxCols = Math.max(...remoteValues.map(r => r.length), 10)
      const colCount = Math.max(maxCols + 5, 26)

      const cellData: Record<number, Record<number, any>> = {}
      remoteValues.forEach((row, r) => {
        cellData[r] = {}
        row.forEach((val, c) => {
          if (val !== null && val !== undefined && val !== '') {
            const isNum = typeof val === 'number' || (!isNaN(Number(val)) && val !== '')
            cellData[r][c] = {
              v: isNum ? Number(val) : String(val),
              t: isNum ? 2 : 1
            }
          }
        })
      })

      const payload = {
        id: \`wb_\${Date.now()}\`,
        name: targetSheet,
        sheetOrder: ['sheet_1'],
        sheets: {
          sheet_1: {
            id: 'sheet_1',
            name: targetSheet,
            rowCount,
            columnCount: colCount,
            defaultColumnWidth: 88,
            defaultRowHeight: 24,
            columnData: {},
            rowData: {},
            cellData
          }
        }
      }

      if (tableAPI?.updateData) {
        tableAPI.updateData(payload)
      } else {
        window.dispatchEvent(new CustomEvent('moloflow:import-table', { detail: payload }))
      }
    } else {
      // Иначе в реальном времени применяем только удалённые изменения ячеек
      const base = lastSyncedMatrix.value || []
      const remoteDiffs: Array<{ r: number; c: number; v: any }> = []
      const maxR = Math.max(remoteValues.length, base.length)

      for (let r = 0; r < maxR; r++) {
        const rRow = remoteValues[r] || []
        const bRow = base[r] || []
        const maxC = Math.max(rRow.length, bRow.length)

        for (let c = 0; c < maxC; c++) {
          const rV = rRow[c] !== undefined && rRow[c] !== null ? rRow[c] : ''
          const bV = bRow[c] !== undefined && bRow[c] !== null ? bRow[c] : ''

          if (String(rV) !== String(bV)) {
            remoteDiffs.push({ r, c, v: rV })
          }
        }
      }

      if (remoteDiffs.length > 0 && tableAPI?.setCells) {
        tableAPI.setCells(remoteDiffs)
        lastSyncedMatrix.value = JSON.parse(JSON.stringify(remoteValues))
        stats.value.pulled += remoteDiffs.length
      }
    }

    lastSyncTime.value = new Date().toLocaleTimeString()
    localStorage.setItem('molo_gs_url', sheetUrl.value.trim())
    localStorage.setItem('molo_gs_tab', targetSheet)
    if (!silent) addNotification('success', \`Данные подтянуты из листа "\${targetSheet}" (\${remoteValues.length} строк)\`)
  } catch (err: any) {
    if (!silent) addNotification('error', err?.message || 'Ошибка загрузки из Google Таблиц')
  } finally {
    isPulling = false
    busy.value = false
  }
}

// ── Live-отправка изменений из MoloTable в Google Таблицу ──
async function pushData(silent = false) {
  const { addNotification } = getNotification()
  const sId = extractSpreadsheetId(sheetUrl.value)
  if (!sId || !accessToken.value) return

  const tableAPI = (typeof window !== 'undefined' && (window as any).__moloTableAPI)
  if (!tableAPI || typeof tableAPI.getValues !== 'function') return

  const currentValues: any[][] = tableAPI.getValues() || []
  if (!currentValues.length) return

  if (isPulling) return
  isPushing = true
  isLiveSyncing.value = true
  if (!silent) busy.value = true

  try {
    const sheetName = sheetTab.value.trim() || availableSheets.value[0] || 'Sheet1'
    const base = lastSyncedMatrix.value || []

    const changes: Array<{ r: number; c: number; v: any }> = []
    const maxR = Math.max(currentValues.length, base.length)

    for (let r = 0; r < maxR; r++) {
      const curRow = currentValues[r] || []
      const baseRow = base[r] || []
      const maxC = Math.max(curRow.length, baseRow.length)

      for (let c = 0; c < maxC; c++) {
        const curV = curRow[c] !== undefined && curRow[c] !== null ? curRow[c] : ''
        const baseV = baseRow[c] !== undefined && baseRow[c] !== null ? baseRow[c] : ''
        if (String(curV) !== String(baseV)) {
          changes.push({ r, c, v: curV })
        }
      }
    }

    if (changes.length === 0) {
      if (!silent) addNotification('info', 'Нет новых изменений для отправки в Google')
      return
    }

    const safeSheetName = \`'\${sheetName.replace(/'/g, "''")}'\`
    const updateData = changes.map(ch => ({
      range: \`\${safeSheetName}!\${colToA1(ch.c)}\${ch.r + 1}\`,
      values: [[ch.v]]
    }))

    const res = await fetch(\`https://sheets.googleapis.com/v4/spreadsheets/\${sId}/values:batchUpdate\`, {
      method: 'POST',
      headers: {
        Authorization: \`Bearer \${accessToken.value}\`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: updateData
      })
    })

    if (res.status === 401) {
      accessToken.value = ''
      localStorage.removeItem('molo_gs_token')
      throw new Error('Токен Google истек. Выполните вход повторно.')
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err?.error?.message || \`Ошибка записи в Google (\${res.status})\`)
    }

    lastSyncedMatrix.value = JSON.parse(JSON.stringify(currentValues))
    lastSyncTime.value = new Date().toLocaleTimeString()
    stats.value.pushed += changes.length
    if (!silent) addNotification('success', \`В Google отправлено: \${changes.length} ячеек\`)
  } catch (err: any) {
    if (!silent) addNotification('error', err?.message || 'Ошибка отправки в Google')
  } finally {
    isPushing = false
    isLiveSyncing.value = false
    busy.value = false
  }
}

// ── Обработчик локального изменения ячейки в MoloTable ──
function handleLocalCellChange() {
  if (!accessToken.value || !sheetUrl.value || !autoSync.value) return
  if (debouncePushTimer) clearTimeout(debouncePushTimer)
  isLiveSyncing.value = true
  debouncePushTimer = setTimeout(() => {
    pushData(true)
  }, 1200)
}

// ── Фоновый опрос удалённых изменений из Google Таблиц ──
function setupLivePolling() {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = setInterval(() => {
    if (autoSync.value && accessToken.value && sheetUrl.value && !isPushing && !busy.value) {
      pullData(true)
    }
  }, 5000)
}

watch(autoSync, (val) => {
  if (val) setupLivePolling()
  else if (pollTimer) clearInterval(pollTimer)
})

onMounted(() => {
  if (typeof localStorage !== 'undefined') {
    const savedUser = localStorage.getItem('molo_gs_user')
    if (savedUser) {
      try { userInfo.value = JSON.parse(savedUser) } catch {}
    }
    if (accessToken.value && !userInfo.value) {
      fetchGoogleProfile(accessToken.value)
    }
    if (accessToken.value && sheetUrl.value) {
      fetchSheetMetadata(sheetUrl.value).then(() => {
        pullData(true)
      })
    }
  }

  setupLivePolling()

  if (typeof window !== 'undefined') {
    window.addEventListener('moloflow:table-cell-change', handleLocalCellChange)
  }
})

onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer)
  if (debouncePushTimer) clearTimeout(debouncePushTimer)
  if (typeof window !== 'undefined') {
    window.removeEventListener('moloflow:table-cell-change', handleLocalCellChange)
  }
})
<\/script>

<template>
  <div class="google-sheets-plugin">
    <!-- Кнопка в панели действий шапки с индикатором реального времени -->
    <UIMoloButton
      variant="action"
      class="small gs-trigger-btn"
      :class="{ connected: Boolean(accessToken), live: autoSync && Boolean(accessToken) }"
      @click="isOpen = true"
      title="Google Таблицы (Прямой эфир)"
    >
      <span class="live-pulse-dot" :class="{ active: Boolean(accessToken), busy: isLiveSyncing }"></span>
      <UIMoloSticker name="file-text" :size="14" :color="accessToken ? '#10b981' : '#94a3b8'" />
      <span>Google Таблицы</span>
      <span v-if="accessToken" class="live-badge">{{ isLiveSyncing ? 'Синхронизация...' : 'Live' }}</span>
    </UIMoloButton>

    <!-- Основное модальное окно управления -->
    <UIMoloModal
      :model-value="isOpen"
      title="Google Таблицы: Прямой эфир и синхронизация"
      icon="file-text"
      width="600px"
      @close="isOpen = false"
    >
      <template #body>
        <div class="gs-modal-content">

          <!-- БЛОК АВТОРИЗАЦИИ GOOGLE -->
          <div class="gs-auth-card" :class="{ authorized: Boolean(accessToken) }">
            <div v-if="accessToken" class="auth-logged-in">
              <div class="user-info">
                <img v-if="userInfo?.picture" :src="userInfo.picture" class="user-avatar" />
                <div v-else class="avatar-placeholder">G</div>
                <div class="user-details">
                  <div class="user-name">{{ userInfo?.name || 'Google Аккаунт' }}</div>
                  <div class="user-email">{{ userInfo?.email || 'Авторизован через OAuth 2.0' }}</div>
                </div>
              </div>
              <div class="auth-actions">
                <span class="auth-badge">✓ Подключено</span>
                <UIMoloButton class="small text-danger" @click="handleLogout">Выйти</UIMoloButton>
              </div>
            </div>

            <div v-else class="auth-guest">
              <div class="guest-text">
                <div class="guest-title">Авторизация Google</div>
                <div class="guest-sub">Войдите в Google аккаунт для прямой синхронизации без ошибок 401</div>
              </div>
              <div class="guest-btns">
                <UIMoloButton variant="confirm" class="small" :loading="busy" @click="handleGoogleLogin">
                  <UIMoloSticker name="zap" :size="13" />
                  <span>Войти через Google</span>
                </UIMoloButton>
                <UIMoloButton variant="action" class="small" @click="showSettings = !showSettings">
                  <UIMoloSticker name="settings" :size="13" />
                </UIMoloButton>
              </div>
            </div>

            <!-- Настройки OAuth Client ID / Токен -->
            <div v-if="showSettings || (!accessToken && !clientId)" class="auth-settings-pane">
              <div class="settings-hint">
                Укажите <b>OAuth Client ID</b> из Google Cloud Console (или вставьте готовый токен доступа):
              </div>
              <div class="settings-fields">
                <UIMoloInput
                  v-model="clientId"
                  compact
                  tLabel="Google OAuth Client ID"
                  placeholder="xxxx.apps.googleusercontent.com"
                />
                <div class="manual-token-row">
                  <UIMoloInput
                    v-model="manualToken"
                    compact
                    tLabel="Или Access Token напрямую"
                    placeholder="ya29.a0..."
                  />
                  <UIMoloButton variant="action" class="small" @click="applyManualToken">
                    Сохранить токен
                  </UIMoloButton>
                </div>
              </div>
            </div>
          </div>

          <!-- ССЫЛКА НА GOOGLE ТАБЛИЦУ -->
          <div class="gs-fields-grid">
            <div class="field-item full">
              <UIMoloInput
                v-model="sheetUrl"
                compact
                tLabel="Ссылка на Google Таблицу"
                placeholder="https://docs.google.com/spreadsheets/d/1.../edit"
              />
            </div>
            
            <div class="field-item">
              <div v-if="availableSheets.length > 0" class="custom-select-block">
                <span class="select-label">Вкладка листа:</span>
                <select v-model="sheetTab" class="gs-dropdown-select" @change="pullData(false)">
                  <option v-for="title in availableSheets" :key="title" :value="title">
                    {{ title }}
                  </option>
                </select>
              </div>
              <UIMoloInput
                v-else
                v-model="sheetTab"
                compact
                tLabel="Вкладка (Лист)"
                placeholder="Sheet1 / Операции"
              />
            </div>

            <div class="field-item autosync-toggle">
              <label class="toggle-label">
                <input type="checkbox" v-model="autoSync" :disabled="!accessToken" />
                <span>Прямой эфир (синхронизация на лету)</span>
              </label>
            </div>
          </div>

          <!-- СТАТУС И СТАТИСТИКА -->
          <div class="gs-status-bar">
            <div class="stat-group">
              <span class="stat-label">Последняя синхронизация:</span>
              <span class="stat-value">{{ lastSyncTime || 'Еще не запускалась' }}</span>
            </div>
            <div class="stat-group">
              <span class="stat-badge pull">📥 Принято: {{ stats.pulled }} строк</span>
              <span class="stat-badge push">📤 Отправлено: {{ stats.pushed }} ячеек</span>
            </div>
          </div>

        </div>
      </template>

      <template #footer>
        <div class="modal-footer">
          <UIMoloButton variant="cancel" class="small" @click="isOpen = false">
            Закрыть
          </UIMoloButton>
          <UIMoloButton
            variant="action"
            class="small"
            :loading="busy"
            @click="pullData(false)"
            title="Загрузить данные из Google Таблицы в MoloFlow"
          >
            <UIMoloSticker name="download" :size="13" />
            <span>Подтянуть в MoloTable</span>
          </UIMoloButton>
          <UIMoloButton
            variant="confirm"
            class="small"
            :loading="busy"
            @click="pushData(false)"
            title="Принудительно отправить изменения в Google Таблицу"
          >
            <UIMoloSticker name="upload" :size="13" />
            <span>Отправить в Google</span>
          </UIMoloButton>
        </div>
      </template>
    </UIMoloModal>
  </div>
</template>

<style scoped>
.google-sheets-plugin {
  display: inline-flex;
  align-items: center;
}
.gs-trigger-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  position: relative;
}
.live-pulse-dot {
  width: 7px;
  height: 7px;
  background: #64748b;
  border-radius: 50%;
  display: inline-block;
  transition: all 0.3s;
}
.live-pulse-dot.active {
  background: #10b981;
  box-shadow: 0 0 6px #10b981;
}
.live-pulse-dot.busy {
  background: #f59e0b;
  box-shadow: 0 0 8px #f59e0b;
  animation: pulse 1s infinite;
}
@keyframes pulse {
  0% { transform: scale(0.9); opacity: 0.7; }
  50% { transform: scale(1.3); opacity: 1; }
  100% { transform: scale(0.9); opacity: 0.7; }
}
.live-badge {
  font-size: 10px;
  background: rgba(16, 185, 129, 0.2);
  color: #34d399;
  padding: 1px 5px;
  border-radius: 4px;
  font-weight: 600;
}
.gs-modal-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 8px 0;
}
.gs-auth-card {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.gs-auth-card.authorized {
  border-color: rgba(16, 185, 129, 0.3);
  background: rgba(16, 185, 129, 0.03);
}
.auth-logged-in {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.user-info {
  display: flex;
  align-items: center;
  gap: 12px;
}
.user-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 2px solid #10b981;
}
.avatar-placeholder {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: #10b981;
  color: #fff;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}
.user-name {
  font-size: 13px;
  font-weight: 600;
  color: #f1f5f9;
}
.user-email {
  font-size: 11px;
  color: #94a3b8;
}
.auth-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.auth-badge {
  font-size: 11px;
  color: #10b981;
  background: rgba(16, 185, 129, 0.15);
  padding: 3px 8px;
  border-radius: 4px;
}
.text-danger {
  color: #ef4444 !important;
}
.auth-guest {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.guest-title {
  font-size: 13px;
  font-weight: 600;
  color: #f1f5f9;
}
.guest-sub {
  font-size: 11px;
  color: #94a3b8;
}
.guest-btns {
  display: flex;
  gap: 8px;
  align-items: center;
}
.auth-settings-pane {
  background: rgba(0, 0, 0, 0.25);
  border-radius: 6px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px dashed rgba(255, 255, 255, 0.12);
}
.settings-hint {
  font-size: 11px;
  color: #94a3b8;
  line-height: 1.4;
}
.settings-fields {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.manual-token-row {
  display: flex;
  gap: 8px;
  align-items: flex-end;
}
.gs-fields-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.field-item.full {
  grid-column: 1 / -1;
}
.custom-select-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.select-label {
  font-size: 11px;
  color: #94a3b8;
}
.gs-dropdown-select {
  background: #181822;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 6px;
  color: #fff;
  padding: 6px 10px;
  font-size: 13px;
  outline: none;
}
.autosync-toggle {
  display: flex;
  align-items: center;
}
.toggle-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #cbd5e1;
  cursor: pointer;
  user-select: none;
}
.gs-status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: rgba(255, 255, 255, 0.02);
  border: 1px solid rgba(255, 255, 255, 0.05);
  border-radius: 6px;
  padding: 8px 12px;
}
.stat-group {
  display: flex;
  align-items: center;
  gap: 8px;
}
.stat-label {
  font-size: 11px;
  color: #64748b;
}
.stat-value {
  font-size: 11px;
  color: #38bdf8;
  font-weight: 500;
}
.stat-badge {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
}
.stat-badge.pull {
  background: rgba(56, 189, 248, 0.15);
  color: #38bdf8;
}
.stat-badge.push {
  background: rgba(16, 185, 129, 0.15);
  color: #34d399;
}
.modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}
</style>`
  },
  toolbar_action: {
    name: '',
    title: '',
    description: '',
    sticker: 'zap',
    targetWindow: 'directory',
    slot: 'top-bar',
    anchorComponent: 'btn-group',
    format: 'vue',
    isEnabled: true,
    code: `<script setup lang="ts">
import { ref } from 'vue'

const props = defineProps<{
  windowKey?: string
}>()

const showModal = ref(false)
const busy = ref(false)
const inputText = ref('')

async function handleExecute() {
  busy.value = true
  try {
    const { addNotification } = useNotifications('Плагин')
    addNotification('success', \`Операция выполнена с параметром: "\${inputText.value || 'По умолчанию'}"\`)
    showModal.value = false
  } finally {
    busy.value = false
  }
}
<\/script>

<template>
  <div class="plugin-toolbar-action">
    <UIMoloButton
      variant="action"
      class="small"
      @click="showModal = true"
      title="Открыть панель плагина"
    >
      <UIMoloSticker name="zap" :size="14" color="#f59e0b" />
      <span>Действие</span>
    </UIMoloButton>

    <UIMoloModal
      :model-value="showModal"
      title="Панель плагина"
      icon="zap"
      width="520px"
      @close="showModal = false"
    >
      <template #body>
        <div class="plugin-modal-body">
          <p class="description">Это пользовательское расширение, встроенное в панель окна.</p>
          
          <div class="field-block">
            <UIMoloInput
              v-model="inputText"
              compact
              tLabel="Параметр действия"
              placeholder="Введите значение..."
            />
          </div>
          
          <div class="stats-row">
            <span class="stat-label">Целевое окно:</span>
            <span class="stat-val">{{ windowKey || 'Текущее' }}</span>
          </div>
        </div>
      </template>

      <template #footer>
        <div class="modal-footer-actions">
          <UIMoloButton variant="cancel" class="small" @click="showModal = false">
            Закрыть
          </UIMoloButton>
          <UIMoloButton variant="confirm" class="small" :loading="busy" @click="handleExecute">
            <UIMoloSticker name="play" :size="12" />
            Выполнить
          </UIMoloButton>
        </div>
      </template>
    </UIMoloModal>
  </div>
</template>

<style scoped>
.plugin-toolbar-action {
  display: inline-flex;
  align-items: center;
}
.plugin-modal-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 8px 0;
}
.description {
  font-size: 13px;
  color: #94a3b8;
  margin: 0;
}
.field-block {
  display: flex;
  flex-direction: column;
}
.stats-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: rgba(255, 255, 255, 0.04);
  border-radius: 6px;
  font-size: 12px;
}
.stat-label {
  color: #64748b;
}
.stat-val {
  color: #38bdf8;
  font-weight: 600;
}
.modal-footer-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>`
  },
}
