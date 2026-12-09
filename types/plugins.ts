// types/plugins.ts

export type PluginSlot =
    | 'top-bar'
    | 'bottom-bar'
    | 'floating-bottom-right'
    | 'floating-top-right'
    | 'floating-bottom-left'
    | 'sidebar'
    | 'custom'
    | 'table-toolbar'
    | 'header-actions'
    | 'item-modal-fields'
    | 'item-modal-actions'
    | 'row-actions'
    | 'floating'
    | 'btn-group'
    | 'btn-group-column'
    | 'molo-section'

export interface PluginFile {
    name: string
    path: string
    format: 'vue' | 'js' | 'ts' | 'json' | 'css'
    code: string
    isServerFile?: boolean
}

export interface EnterprisePlugin {
    _id?: string
    enterpriseId: string
    name: string
    title: string
    description: string
    sticker: string
    targetWindow: string
    slot: PluginSlot
    anchorComponent?: string
    format: 'vue' | 'js' | 'ts'
    code: string
    files: PluginFile[]
    dependencies: Record<string, string>
    isEnabled: boolean
    version?: number | string
    config?: Record<string, any>
    createdAt?: string
    updatedAt?: string
}
