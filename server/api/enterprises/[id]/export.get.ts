// server/api/enterprises/[id]/export.get.ts
// Полный экспорт данных предприятия из его изолированной БД MoloDB в ZIP-архив.
import { defineEventHandler, getRouterParam, createError } from 'h3'
// @ts-ignore
import archiver from 'archiver'
import { PassThrough } from 'stream'
import { Enterprise } from '~~/server/models/enterprise.model'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'

export default defineEventHandler(async (event) => {
    const enterpriseId = getRouterParam(event, 'id') || getRouterParam(event, 'enterpriseId')

    if (!enterpriseId) {
        throw createError({ statusCode: 400, statusMessage: 'Не указан ID предприятия' })
    }

    const enterprise: any = await Enterprise.findById(enterpriseId).lean()
    if (!enterprise) {
        throw createError({ statusCode: 404, statusMessage: 'Предприятие не найдено' })
    }

    const {
        WorkspaceFolder,
        WorkspaceDocument,
        DirectoryItem,
        DirectoryDefinition,
        DynamicModule,
        Plugin,
        Menu
    } = tenantModels(enterpriseId)

    // Параллельный сбор всех сущностей компании из базы данных предприятия (molo_ent_<id>)
    const [folders, documents, directoryDefs, directoryItems, modules, plugins, menus] = await Promise.all([
        WorkspaceFolder.find().lean(),
        WorkspaceDocument.find().lean(),
        DirectoryDefinition.find().lean(),
        DirectoryItem.find().lean(),
        DynamicModule.find().select('-clientBundle').lean(),
        Plugin.find().lean(),
        Menu.find().lean()
    ])

    // Формирование ZIP-архива на лету в потоке
    const archive = archiver('zip', { zlib: { level: 9 } })
    const stream = new PassThrough()

    event.node.res.setHeader('Content-Type', 'application/zip')
    event.node.res.setHeader(
        'Content-Disposition',
        `attachment; filename="enterprise_${enterprise.inn || enterpriseId}_export.zip"`
    )

    archive.pipe(stream)

    // Главный манифест со всеми таблицами и связями
    const exportManifest = {
        exportDate: new Date().toISOString(),
        enterprise: {
            _id: enterprise._id,
            enterpriseName: enterprise.enterpriseName,
            inn: enterprise.inn,
            status: enterprise.status,
            createdAt: enterprise.createdAt
        },
        schema: {
            directoryDefinitions: directoryDefs,
            directories: directoryItems,
            modules,
            plugins,
            menus
        },
        workspace: {
            folders,
            documentsMeta: documents.map(({ content, ...meta }: any) => meta)
        }
    }

    archive.append(JSON.stringify(exportManifest, null, 2), { name: 'manifest.json' })

    // Выгрузка рабочих файлов и документов по папкам
    for (const doc of documents) {
        const ext = doc.type === 'excel' ? 'json' : doc.type === 'word' ? 'html' : 'bin'
        const content = typeof doc.content === 'object' ? JSON.stringify(doc.content, null, 2) : String(doc.content || '')
        archive.append(content, { name: `workspace_files/${doc.name || doc._id}.${ext}` })
    }

    await archive.finalize()
    return stream
})
