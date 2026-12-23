import { GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { MaintenanceSchema } from '@pawsitivemileage/contracts';
import { getDocClient, getTableName } from '../lib/dynamo.js';
import { Failure } from '../lib/failure.js';
import { success } from '../lib/response.js';
import { serve, type ApiRequest } from '../lib/serve.js';

export const handler = serve('adminSchemas', {
  adminListSchemas, adminCreateSchema, adminUpdateSchema, adminSetSchemaActive,
});

/**
 * GET /v1/admin/schemas
 * List all maintenance schemas. Admins see all; scan is fine for a small table.
 */
async function adminListSchemas({ requestId, log }: ApiRequest<'adminListSchemas'>) {
  const tableName = getTableName('SCHEMAS_TABLE');
  const docClient = getDocClient();

  const result = await docClient.send(
    new ScanCommand({ TableName: tableName }),
  );

  const schemas = (result.Items ?? []) as MaintenanceSchema[];

  log.info(`Listed ${schemas.length} schemas`);
  return success(schemas, requestId);
}

/**
 * POST /v1/admin/schemas
 * Create a new maintenance schema. Required: name, description, category.
 */
async function adminCreateSchema({ body, newId: schemaId, requestId, log }: ApiRequest<'adminCreateSchema'>) {
  const now = new Date().toISOString();

  const schema: MaintenanceSchema = {
    schemaId,
    name: body.name,
    description: body.description,
    defaultMileageInterval: body.defaultMileageInterval ?? null,
    defaultTimeIntervalDays: body.defaultTimeIntervalDays ?? null,
    category: body.category,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };

  const tableName = getTableName('SCHEMAS_TABLE');
  const docClient = getDocClient();

  await docClient.send(
    new PutCommand({
      TableName: tableName,
      Item: schema,
    }),
  );

  log.info(`Created schema ${schemaId}: ${schema.name}`);
  return success(schema, requestId, 201);
}

/**
 * PUT /v1/admin/schemas/{schemaId}
 * Update schema fields: name, description, defaultMileageInterval, defaultTimeIntervalDays, category.
 */
async function adminUpdateSchema({ params: { schemaId }, body, requestId, log }: ApiRequest<'adminUpdateSchema'>) {
  const tableName = getTableName('SCHEMAS_TABLE');
  const docClient = getDocClient();

  // Verify schema exists
  const existing = await docClient.send(
    new GetCommand({
      TableName: tableName,
      Key: { schemaId },
    }),
  );

  if (!existing.Item) {
    throw new Failure('NOT_FOUND', 'Schema not found');
  }

  // Build update expression from allowed fields
  const allowedFields = ['name', 'description', 'defaultMileageInterval', 'defaultTimeIntervalDays', 'category'] as const;

  const updates: string[] = [];
  const expressionNames: Record<string, string> = {};
  const expressionValues: Record<string, unknown> = {};

  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      updates.push(`#${field} = :${field}`);
      expressionNames[`#${field}`] = field;
      expressionValues[`:${field}`] = body[field];
    }
  }

  if (updates.length === 0) {
    throw new Failure('VALIDATION_ERROR', 'No valid fields to update');
  }

  const now = new Date().toISOString();
  updates.push('#updatedAt = :updatedAt');
  expressionNames['#updatedAt'] = 'updatedAt';
  expressionValues[':updatedAt'] = now;

  const result = await docClient.send(
    new UpdateCommand({
      TableName: tableName,
      Key: { schemaId },
      UpdateExpression: `SET ${updates.join(', ')}`,
      ExpressionAttributeNames: expressionNames,
      ExpressionAttributeValues: expressionValues,
      ReturnValues: 'ALL_NEW',
    }),
  );

  log.info(`Updated schema ${schemaId}`);
  return success(result.Attributes as MaintenanceSchema, requestId);
}

/**
 * PATCH /v1/admin/schemas/{schemaId}/active
 * Activate or deactivate a schema. Body: { "isActive": true/false }
 */
async function adminSetSchemaActive({ params: { schemaId }, body, requestId, log }: ApiRequest<'adminSetSchemaActive'>) {
  const tableName = getTableName('SCHEMAS_TABLE');
  const docClient = getDocClient();

  // Verify schema exists
  const existing = await docClient.send(
    new GetCommand({
      TableName: tableName,
      Key: { schemaId },
    }),
  );

  if (!existing.Item) {
    throw new Failure('NOT_FOUND', 'Schema not found');
  }

  const now = new Date().toISOString();

  const result = await docClient.send(
    new UpdateCommand({
      TableName: tableName,
      Key: { schemaId },
      UpdateExpression: 'SET #isActive = :isActive, #updatedAt = :updatedAt',
      ExpressionAttributeNames: {
        '#isActive': 'isActive',
        '#updatedAt': 'updatedAt',
      },
      ExpressionAttributeValues: {
        ':isActive': body.isActive,
        ':updatedAt': now,
      },
      ReturnValues: 'ALL_NEW',
    }),
  );

  const action = body.isActive ? 'Activated' : 'Deactivated';
  log.info(`${action} schema ${schemaId}`);
  return success(result.Attributes as MaintenanceSchema, requestId);
}
