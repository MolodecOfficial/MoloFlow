import { defineEventHandler, setResponseStatus } from 'h3'
import { Types } from 'mongoose'
import { tenantModels } from '~~/server/utils/tenant/tenantDb'
import { resolveActor } from '~~/server/utils/moloDb/access'
import { getEnterpriseId, parseName, resolveFolderId, serializeFolder, readJsonBody } from '~~/server/utils/workspace/workspace'

// POST /api/workspace/folders?enterpriseId=   body: { name, parentId?, id? }
export default defineEventHandler(async (event) => {
    const enterpriseId = getEnterpriseId(event)
    await resolveActor(event, enterpriseId, 'data')
    const body = await readJsonBody(event)
    const { WorkspaceFolder } = tenantModels(enterpriseId)

    const rawClientId = body._id ?? body.id
    const clientId = typeof rawClientId === 'string' && Types.ObjectId.isValid(rawClientId) ? rawClientId.toLowerCase() : null
    if (clientId) {
        const existing: any = await WorkspaceFolder.findById(clientId).lean()
        if (existing) {
            setResponseStatus(event, 200)
            return serializeFolder(existing)
        }
    }

    const name = parseName(body.name)
    const parentId = await resolveFolderId(enterpriseId, body.parentId)

    const now = new Date()
    const folder = await WorkspaceFolder.create({
        ...(clientId ? { _id: new Types.ObjectId(clientId) } : {}),
        enterpriseId,
        name,
        parentId,
        createdAt: now,
        updatedAt: now
    })

    setResponseStatus(event, 201)
    return serializeFolder(folder)
})
