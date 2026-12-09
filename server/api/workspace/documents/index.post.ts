import { setResponseStatus } from 'h3'
import { Types } from 'mongoose'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'
import { resolveActor } from '~~/server/utils/moloDb/access'
import {
    assertContentSize, contentSize, encodeData, extractSearchText, getEnterpriseId,
    parseName, parseType, resolveFolderId, serializeDocument, readJsonBody
} from '~~/server/utils/workspace/workspace'

export default defineEventHandler(async (event) => {
    const enterpriseId = getEnterpriseId(event)
    await resolveActor(event, enterpriseId, 'data')
    const body = await readJsonBody(event)
    const { WorkspaceDocument } = tenantModels(enterpriseId)

    const rawClientId = body._id ?? body.id
    const clientId = typeof rawClientId === 'string' && Types.ObjectId.isValid(rawClientId) ? rawClientId.toLowerCase() : null
    if (clientId) {
        const existing: any = await WorkspaceDocument.findById(clientId).select('-content').lean()
        if (existing) {
            setResponseStatus(event, 200)
            return serializeDocument(existing)
        }
    }

    const type = parseType(body.type)
    const name = body.name ? parseName(body.name) : (type === 'excel' ? 'Новая таблица' : 'Новый документ')
    const folderId = await resolveFolderId(enterpriseId, body.folderId)
    const content = encodeData(type, body.data)
    assertContentSize(content)

    const now = new Date()
    const doc = await WorkspaceDocument.create({
        ...(clientId ? { _id: new Types.ObjectId(clientId) } : {}),
        enterpriseId,
        folderId,
        name,
        nameLower: name.toLowerCase(),
        type,
        content,
        searchText: extractSearchText(type, content),
        size: contentSize(content),
        createdAt: now,
        updatedAt: now
    })

    setResponseStatus(event, 201)
    return serializeDocument(doc)
})
