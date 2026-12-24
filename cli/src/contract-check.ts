#!/usr/bin/env npx tsx
/**
 * Live contract conformance check (#16): calls every read endpoint in an environment as each
 * user in the mapping file, by invoking the Lambdas directly, and validates each response
 * against its schema in @pawsitivemileage/contracts. It checks the status and the
 * `{ data, requestId }` envelope.
 *
 * The mapping is `{ users: [{ email, newSub }] }`, by default
 * ~/.pawsitivemileage-migration/<env>-user-map.json (--mapping for another file).
 *
 * Strict about fields: anything the contract doesn't declare is a failure (--allow-undeclared
 * skips that, e.g. for an environment still running a build from before #20).
 *
 * Paginated lists (#26) are also walked page by page (asc and desc, following nextCursor) and
 * compared with the full list.
 *
 * Read-only by default. The CSV export GETs write a file to the exports bucket, so they only
 * run with --include-exports. Admin routes run for users whose profile has isAdmin. Failures
 * list schema paths and messages, never response values.
 *
 * Usage (from cli/):
 *   npx tsx src/contract-check.ts --env staging
 *   npx tsx src/contract-check.ts --env production [--include-exports]
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { pagedEnvelope, routes, successEnvelope, type RouteDefinition } from '@pawsitivemileage/contracts';
import { countPaths, fillPath, parseRouteHandlers, summarizeIssues, undeclaredKeys } from './contract/helpers.js';

const { values: opts } = parseArgs({
  options: {
    env: { type: 'string', default: 'staging' },
    profile: { type: 'string', default: 'pawsitivemileage' },
    prefix: { type: 'string' },
    mapping: { type: 'string' },
    'include-exports': { type: 'boolean', default: false },
    'allow-undeclared': { type: 'boolean', default: false },
  },
});
const env = opts.env!;
const prefix = opts.prefix ?? `pawsitivemileage-app-${env}`;
const mapping = JSON.parse(readFileSync(opts.mapping ?? join(homedir(), '.pawsitivemileage-migration', `${env}-user-map.json`), 'utf8')) as {
  users: Array<{ email: string; newSub: string }>;
};
const handlers = parseRouteHandlers(readFileSync(fileURLToPath(new URL('../../infra/lib/stacks/api-stack.ts', import.meta.url)), 'utf8'));
const lambda = new LambdaClient({ region: 'us-east-1', profile: opts.profile });
const mask = (email: string) => email.replace(/^(.).*(@.*)$/, '$1***$2');

type Caller = { sub: string; email: string };
type OperationId = keyof typeof routes;

let seq = 0;
async function invoke(caller: Caller, route: RouteDefinition, params?: Record<string, string>, query?: Record<string, string>) {
  const fn = handlers.get(`${route.method} ${route.path}`);
  if (!fn) throw new Error(`No handler in api-stack.ts for ${route.method} ${route.path}`);
  const path = fillPath(route.path, params);
  const event = {
    version: '2.0',
    routeKey: `${route.method} ${route.path}`,
    rawPath: path,
    rawQueryString: new URLSearchParams(query ?? {}).toString(),
    headers: {},
    pathParameters: params,
    queryStringParameters: query,
    isBase64Encoded: false,
    requestContext: {
      requestId: `contract-check-${Date.now()}-${seq++}`,
      http: { method: route.method, path, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'contract-check' },
      authorizer: { jwt: { claims: { sub: caller.sub, email: caller.email }, scopes: [] } },
    },
  };
  const out = await lambda.send(new InvokeCommand({ FunctionName: `${prefix}-${fn}`, Payload: Buffer.from(JSON.stringify(event)) }));
  const payload = JSON.parse(Buffer.from(out.Payload ?? []).toString() || '{}');
  if (out.FunctionError) throw new Error(`${prefix}-${fn}: ${out.FunctionError}`);
  return { status: payload.statusCode as number, body: payload.body ? JSON.parse(payload.body) : undefined };
}

const results = { checked: 0, failed: 0, notes: [] as string[] };

/** Call a route and validate status + envelope + data; returns the data when it conforms */
async function check(caller: Caller, id: OperationId, params?: Record<string, string>, query?: Record<string, string>) {
  return (await checkPage(caller, id, params, query))?.data as never;
}

/** check(), also returning the envelope's nextCursor; `quiet` skips the ✔ line */
async function checkPage(caller: Caller, id: OperationId, params?: Record<string, string>, query?: Record<string, string>, quiet = false) {
  const route: RouteDefinition = routes[id];
  const label = `${id}${query ? `?${new URLSearchParams(query)}` : ''}`;
  const { status, body } = await invoke(caller, route, params, query);
  const okStatuses = [route.status, ...(route.alsoReturns ?? [])];
  results.checked++;
  if (!okStatuses.includes(status as 200 | 201)) {
    results.failed++;
    console.log(`  ✖ ${label} → ${status} (expected ${okStatuses.join('/')}) ${body?.code ?? ''}`);
    return undefined;
  }
  const parsed = (route.paginated ? pagedEnvelope(route.response) : successEnvelope(route.response)).safeParse(body);
  if (!parsed.success) {
    results.failed++;
    console.log(`  ✖ ${label} → ${status} does not match the contract:`);
    for (const line of summarizeIssues(parsed.error)) console.log(`      data${line.startsWith('[') ? '' : '.'}${line.replace(/^data\.?/, '')}`);
    return undefined;
  }
  // Response schemas tolerate unknown keys (for clients); the API itself must not return any (#20)
  const extra = opts['allow-undeclared'] ? [] : undeclaredKeys(route.response, body.data);
  if (extra.length) {
    results.failed++;
    console.log(`  ✖ ${label} → ${status} returns fields the contract doesn't declare:`);
    for (const line of countPaths(extra)) console.log(`      ${line}`);
    return undefined;
  }
  const count = Array.isArray(parsed.data.data) ? ` (${parsed.data.data.length})` : '';
  if (!quiet) console.log(`  ✔ ${label} → ${status}${count}`);
  return { data: parsed.data.data as unknown, nextCursor: (parsed.data as { nextCursor?: string }).nextCursor };
}

/**
 * Walk a paginated list in both orders with a small page size and compare with the full list:
 * same items, no duplicates or gaps, desc is asc reversed, and the last page has no cursor.
 */
async function checkPages(caller: Caller, id: 'listFillups' | 'listMaintenance', params: Record<string, string>, full: Array<Record<string, unknown>>) {
  const idField = id === 'listFillups' ? 'fillupId' : 'recordId';
  const expected = full.map((item) => item[idField]);
  const limit = Math.max(1, Math.ceil(expected.length / 3));
  for (const order of ['asc', 'desc'] as const) {
    const label = `${id}?limit=${limit}&order=${order} (walk)`;
    const seen: unknown[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await checkPage(caller, id, params, { limit: String(limit), order, ...(cursor && { cursor }) }, true);
      if (!page) return; // checkPage reported the failure
      const items = page.data as Array<Record<string, unknown>>;
      seen.push(...items.map((item) => item[idField]));
      cursor = page.nextCursor;
      pages++;
      if (items.length > limit || pages > expected.length + 2) {
        results.failed++;
        console.log(`  ✖ ${label}: page ${pages} has ${items.length} items or the walk does not end`);
        return;
      }
    } while (cursor);
    const want = order === 'asc' ? expected : [...expected].reverse();
    if (seen.length !== want.length || seen.some((v, i) => v !== want[i])) {
      results.failed++;
      console.log(`  ✖ ${label}: ${seen.length} items over ${pages} page(s) do not match the full list of ${want.length}`);
    } else {
      console.log(`  ✔ ${label} → ${seen.length} items in ${pages} page(s)`);
    }
  }
}

async function checkUser(caller: Caller): Promise<void> {
  console.log(`\n== ${mask(caller.email)}`);
  const profile = await check(caller, 'getProfile') as { isAdmin?: boolean } | undefined;
  const owned = (await check(caller, 'listVehicles') ?? []) as Array<{ vehicleId: string }>;
  const archived = (await check(caller, 'listVehicles', undefined, { status: 'archived' }) ?? []) as Array<{ vehicleId: string }>;
  await check(caller, 'listVehicles', undefined, { status: 'all' });
  const shared = (await check(caller, 'listSharedVehicles') ?? []) as Array<{ vehicle: { vehicleId: string } }>;

  const vehicles = [
    ...[...owned, ...archived].map((v) => ({ vehicleId: v.vehicleId, owned: true })),
    ...shared.map((s) => ({ vehicleId: s.vehicle.vehicleId, owned: false })),
  ];
  for (const { vehicleId, owned: isOwner } of vehicles) {
    const p = { vehicleId };
    await check(caller, 'getVehicle', p);
    const fillups = (await check(caller, 'listFillups', p) ?? []) as Array<{ fillupId: string }>;
    if (fillups[0]) await check(caller, 'getFillup', { vehicleId, fillupId: fillups[0].fillupId });
    await checkPages(caller, 'listFillups', p, fillups);
    const maintenance = (await check(caller, 'listMaintenance', p) ?? []) as Array<{ recordId: string }>;
    await checkPages(caller, 'listMaintenance', p, maintenance);
    await check(caller, 'listReminders', p);
    await check(caller, 'listVehicleSchemas', p);
    await check(caller, 'getAnalytics', p);
    await check(caller, 'getYearOverYear', p);
    if (isOwner) await check(caller, 'listShares', p);
    if (opts['include-exports']) {
      await check(caller, 'exportFillups', p);
      await check(caller, 'exportMaintenance', p);
    }
  }

  if (profile?.isAdmin) {
    await check(caller, 'adminListUsers');
    await check(caller, 'adminListSchemas');
    await check(caller, 'adminStats');
  }
}

async function main(): Promise<void> {
  console.log(`contract-check — ${env} (${prefix}, ${mapping.users.length} user(s))${opts['include-exports'] ? ' + exports' : ''}`);
  console.log('\n== public');
  await check({ sub: mapping.users[0].newSub, email: mapping.users[0].email }, 'getMeta');
  for (const user of mapping.users) await checkUser({ sub: user.newSub, email: user.email });
  const getRoutes = (Object.keys(routes) as OperationId[]).filter((id) => routes[id].method === 'GET').length;
  console.log(`\n${results.checked} responses checked (the contract has ${getRoutes} GET routes${opts['include-exports'] ? '' : '; the 2 CSV exports are skipped without --include-exports'}).`);
  if (results.failed) {
    console.error(`${results.failed} response(s) do not match the contract.`);
    process.exitCode = 2;
  } else {
    console.log('All responses match the contract.');
  }
}

main().catch((err) => {
  console.error(`\nFailed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
