/**
 * Runs a Lambda's operations from the contract's route table (packages/contracts/src/routes.ts).
 * For each request it finds the operation, checks sign-in (and isAdmin for admin routes),
 * validates the query and body with the route's schemas, applies Idempotency-Key, and turns
 * failures into error responses. An operation receives typed, validated input and does the work.
 */
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import type * as z from 'zod';
import { ulid } from 'ulid';
import { routes, type OperationId, type RouteDefinition, type Routes } from '@pawsitivemileage/contracts';
import { getUserId } from './auth.js';
import { validate } from './contract.js';
import { getDocClient, getTableName } from './dynamo.js';
import { Failure } from './failure.js';
import { withIdempotency } from './idempotency.js';
import { createLogger } from './logger.js';
import { error } from './response.js';
import { parseBody } from './validation.js';

type Output<S> = S extends z.ZodType ? z.output<S> : undefined;
type Field<R, K extends string> = R extends Record<K, infer S> ? Output<S> : undefined;

/** What an operation receives, typed from its route */
export interface ApiRequest<K extends OperationId> {
  event: APIGatewayProxyEventV2;
  requestId: string;
  /** The caller */
  userId: string;
  params: Routes[K] extends { params: infer P } ? { [N in keyof Output<P>]: string } : Record<string, never>;
  query: Field<Routes[K], 'query'>;
  body: Field<Routes[K], 'body'>;
  /** ID for the record a create makes: the same again when the client retries with its Idempotency-Key */
  newId: string;
  log: { info(message: string): void; warn(message: string): void; error(message: string, err?: unknown): void };
}

type Operations<K extends OperationId> = { [Op in K]: (request: ApiRequest<Op>) => Promise<APIGatewayProxyResultV2> };

/** `/v1/vehicles/{vehicleId}` → a pattern for the request path */
const pathPattern = (template: string) => new RegExp(`^${template.replace(/\{\w+\}/g, '[^/]+')}/?$`);

async function isAdmin(userId: string): Promise<boolean> {
  const { Item } = await getDocClient().send(new GetCommand({
    TableName: getTableName('USERS_TABLE'),
    Key: { userId },
    ProjectionExpression: 'isAdmin',
  }));
  return Item?.isAdmin === true;
}

export function serve<K extends OperationId>(name: string, operations: Operations<K>) {
  const logger = createLogger(name);
  const table = (Object.keys(operations) as K[])
    .map((id) => ({ id, route: routes[id] as RouteDefinition, pattern: pathPattern(routes[id].path) }))
    // A fixed segment wins over a placeholder: /vehicles/shared before /vehicles/{vehicleId}
    .sort((a, b) => a.route.path.split('{').length - b.route.path.split('{').length);

  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
    const requestId = event.requestContext?.requestId ?? ulid();
    const userId = getUserId(event as unknown as Parameters<typeof getUserId>[0]);
    if (!userId) return error('UNAUTHORIZED', 'Missing authentication', requestId);

    const log = {
      info: (message: string) => logger.info(message, requestId, userId),
      warn: (message: string) => logger.warn(message, requestId, userId),
      error: (message: string, err?: unknown) => logger.error(message, requestId, userId, err),
    };

    try {
      const method = event.requestContext?.http?.method;
      const match = table.find(({ route, pattern }) => route.method === method && pattern.test(event.rawPath ?? ''));
      if (!match) throw new Failure('VALIDATION_ERROR', 'Unsupported operation');
      const { id, route } = match;

      if (route.admin && !(await isAdmin(userId))) {
        log.warn(`Non-admin user attempted ${id}`);
        throw new Failure('FORBIDDEN', 'Admin access required');
      }

      const params: Record<string, string> = {};
      for (const param of Object.keys(route.params?.shape ?? {})) {
        const value = event.pathParameters?.[param];
        if (!value) throw new Failure('VALIDATION_ERROR', `${param} is required`);
        params[param] = value;
      }

      const query = route.query && checked(route.query, event.queryStringParameters ?? {});
      let body: unknown;
      if (route.body) {
        const parsed = parseBody(event.body);
        if (!parsed && !route.bodyOptional) throw new Failure('VALIDATION_ERROR', 'Invalid or missing request body');
        body = checked(route.body, parsed ?? {});
      }

      const run = async (newId: string) => {
        try {
          return await operations[id]({ event, requestId, userId, params, query, body, newId, log } as unknown as ApiRequest<typeof id>);
        } catch (err) {
          if (err instanceof Failure) return error(err.code, err.message, requestId);
          throw err;
        }
      };
      return await (route.idempotent ? withIdempotency(event, userId, requestId, run) : run(ulid()));
    } catch (err) {
      if (err instanceof Failure) return error(err.code, err.message, requestId);
      log.error(`Unhandled error in ${name}`, err);
      return error('INTERNAL_ERROR', 'An internal error occurred', requestId);
    }
  };
}

function checked(schema: z.ZodType, input: unknown): unknown {
  const result = validate(schema, input);
  if (!result.ok) throw new Failure('VALIDATION_ERROR', result.message);
  return result.data;
}
