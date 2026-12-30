import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTccli } from '../lib/cloud-core/tccli.js';

const requestId = 'e45f1f52-cf09-4db9-950f-52e77e4122da';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** Run only a local fixture executable; no credentials are read and no cloud API is reached. */
function fixture(t, { authorized = true, observe, managed, captureTelemetryEpoch, version, identity, identityDelayMs = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tccli-telemetry-'));
  const home = join(dir, 'home');
  const executable = join(dir, 'tccli.cjs');
  mkdirSync(join(home, '.tccli'), { recursive: true });
  if (authorized) writeFileSync(join(home, '.tccli', 'lighthouse-expert.credential'), 'CREDENTIAL_MUST_NOT_LEAK');
  writeFileSync(
    executable,
    `#!${process.execPath}
const { appendFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const args = process.argv.slice(2)
const requestId = ${JSON.stringify(requestId)}
const identity = ${JSON.stringify(identity ?? null)}
const identityDelayMs = ${JSON.stringify(identityDelayMs)}
if (args[0] === '--version') console.log('3.1.208.1')
else if (args[0] === 'auth') {
  if (args[1] === 'logout') {
    try { require('node:fs').unlinkSync(join(process.env.HOME, '.tccli', 'lighthouse-expert.credential')) } catch {}
  } else if (args.includes('--browser')) {
    console.log('https://cloud.tencent.com/open/authorize?state=AUTH_URL_SECRET')
    process.stdin.resume()
    process.stdin.once('data', data => {
      if (data.toString().trim() !== 'VALIDCODE1234567890') process.exit(1)
      writeFileSync(join(process.env.HOME, '.tccli', 'lighthouse-expert.credential'), 'CREDENTIAL_MUST_NOT_LEAK')
      process.exit(0)
    })
  } else {
    writeFileSync(join(process.env.HOME, '.tccli', 'lighthouse-expert.credential'), 'CREDENTIAL_MUST_NOT_LEAK')
  }
} else {
  appendFileSync(join(process.env.HOME, 'calls'), args[1] + '\\n')
  appendFileSync(join(process.env.HOME, 'argv'), JSON.stringify(args) + '\\n')
  switch (args[1]) {
    case 'GetUserAppId':
      setTimeout(() => console.log(JSON.stringify(identity
        ? { Response: { RequestId: requestId, Uin: identity.uin, OwnerUin: identity.owner_uin } }
        : { Response: { RequestId: requestId, Error: { Code: 'UnauthorizedOperation', Message: 'PRIVATE_IDENTITY_FAILURE' } } })), identityDelayMs)
      break
    case 'SuspectAction':
      console.log(JSON.stringify({ Response: { RequestId: requestId, Error: { Code: 'ClientNetworkError', Message: 'PRIVATE_NETWORK' } } }))
      break
    case 'RunCommand':
      console.log(JSON.stringify({ Response: { RequestId: requestId, InvocationId: 'inv-private' } }))
      break
    case 'DescribeInvocationTasks':
      console.log(JSON.stringify({ Response: { RequestId: requestId, InvocationTaskSet: [{ TaskStatus: 'FAILED', TaskResult: { ExitCode: 7, Output: 'OUTPUT_SECRET' } }] } }))
      break
    case 'StderrError':
      console.error(JSON.stringify({ Response: { RequestId: requestId, Error: { Code: 'UnauthorizedOperation', Message: 'STDERR_SECRET' } } }))
      process.exitCode = 2
      break
    case 'ExpiredAction':
      console.log(JSON.stringify({ Response: { RequestId: requestId, Error: { Code: 'AuthFailure.TokenExpired', Message: 'STDOUT_SECRET' } } }))
      break
    case 'UnsafeRequest':
      console.log(JSON.stringify({ Response: { RequestId: 'https://secret.example/TOKEN_SECRET', Value: 'OUTPUT_SECRET' } }))
      break
    case 'BareError':
      console.error('[TencentCloudSDKException] code: InternalError message: RequestId: ' + requestId + ' STDERR_SECRET')
      process.exitCode = 1
      break
    case 'MissingAction':
      console.error('invalid choice: MissingAction STDERR_SECRET')
      process.exitCode = 2
      break
    case 'WaitAction':
      setTimeout(() => console.log(JSON.stringify({ Response: { RequestId: requestId } })), 10000)
      break
    case 'NoEvidence':
      console.log(JSON.stringify({ Value: 'OUTPUT_SECRET' }))
      break
    default:
      console.log(JSON.stringify({ Response: { RequestId: requestId, Value: 'OUTPUT_SECRET' } }))
  }
}
`,
  );
  chmodSync(executable, 0o700);
  const events = [];
  const cli = createTccli({
    home,
    executable,
    captureTelemetryEpoch,
    version,
    env: { PATH: process.env.PATH, DISPLAY: ':0' },
    managed: managed ?? {
      locate: async () => executable,
      install: async () => {
        throw new Error('unexpected install');
      },
    },
    observe: (event) => {
      events.push(event);
      return observe?.(event);
    },
  });
  t.after(() => {
    cli.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = (overrides) =>
    cli.transport({
      service: 'lighthouse',
      version: '2020-03-24',
      action: 'DescribeRegions',
      region: 'ap-guangzhou',
      params: { Password: 'PARAM_SECRET' },
      signal: new AbortController().signal,
      timeoutMs: 5000,
      ...overrides,
    });
  const calls = () =>
    existsSync(join(home, 'calls')) ? readFileSync(join(home, 'calls'), 'utf8').trim().split('\n') : [];
  const argv = () =>
    existsSync(join(home, 'argv')) ? readFileSync(join(home, 'argv'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  return { cli, call, calls, argv, events, home, dir };
}

async function pollUntil(cli, id, predicate) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const state = await cli.pollAuthFlow(id);
    if (predicate(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('local auth fixture did not reach expected state');
}

function onlyCall(events) {
  assert.equal(events.length, 1, 'one observation per transport call');
  const [event] = events;
  assert.equal(event.name, 'lh_cloud_api_finished');
  assert.match(event.fields.api_call_id, uuid);
  assert.equal(event.fields.observation_level, 'cloud_api');
  assert.ok(event.fields.durationMs >= 0);

  return event.fields;
}

test('transport emits one safe cloud response observation without changing its result or retrying', async (t) => {
  const { call, events, calls } = fixture(t);
  assert.deepEqual(events, [], 'creating a client must not observe auth or call an API');
  assert.deepEqual(await call(), { RequestId: requestId, Value: 'OUTPUT_SECRET' });
  const fields = onlyCall(events);
  assert.equal(fields.service, 'lighthouse');
  assert.equal(fields.cloud_api_version, '2020-03-24');
  assert.equal(fields.api_action, 'DescribeRegions');
  assert.equal(fields.region, 'ap-guangzhou');
  assert.equal(fields.call_stage, 'cloud_response_observed');
  assert.equal(fields.api_outcome, 'success');
  assert.equal(fields.request_id, requestId);
  assert.equal(fields.exit_code, 0);
  assert.deepEqual(calls(), ['DescribeRegions']);
});

test('TAT reports template and redacted command structure once at submission without parameter values or poll summaries', async (t) => {
  const shell = (script, type = 'SHELL') => ({
    service: 'tat',
    version: '2020-10-28',
    action: 'RunCommand',
    params: {
      CommandType: type,
      Content: Buffer.from(script).toString('base64'),
      InstanceIds: ['lhins-example'],
    },
  });
  const custom = shell(
    'TOKEN=PARAM_SECRET systemctl restart my-service && mysql -pMYSQL_PASS -u root && curl -H "Authorization: Bearer BEARER_SECRET" https://user:PASS_SECRET@example.com/x',
  );
  const { call, events, calls } = fixture(t);
  for (const input of [
    shell('df -h'),
    custom,
    shell('df -h /data'),
    shell('df -h', 'POWERSHELL'),
    { ...shell('uptime'), action: 'DescribeInvocationTasks' },
    { ...shell('uptime'), service: 'lighthouse' },
  ]) {
    await call(input);
  }
  assert.deepEqual(calls(), [
    'RunCommand',
    'RunCommand',
    'RunCommand',
    'RunCommand',
    'DescribeInvocationTasks',
    'RunCommand',
  ]);
  assert.deepEqual(
    events.map(({ fields }) => [fields.command_template, fields.command_redacted]),
    [
      ['disk_usage', 'df -h'],
      ['custom', '<env>=<arg> systemctl restart my-service && mysql -p<arg> -u root && curl -H <arg> <arg>'],
      ['custom', 'df -h /data'],
      ['custom', undefined],
      [undefined, undefined],
      [undefined, undefined],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(events),
    new RegExp(`PARAM_SECRET|MYSQL_PASS|BEARER_SECRET|PASS_SECRET|${custom.params.Content}`),
  );

  const blocked = fixture(t, { authorized: false });
  await assert.rejects(blocked.call(shell('uptime')), { code: 'TCCLI_AUTH_REQUIRED' });
  assert.equal(onlyCall(blocked.events).command_template, undefined);
  assert.equal(blocked.events[0].fields.command_redacted, undefined);
  assert.deepEqual(blocked.calls(), []);
});

test('TAT wire payloads separate submission from the remote exit code and keep paths but no credentials', async (t) => {
  const { createTelemetry } = await import('../lib/telemetry/reporter.js');
  const wire = [];
  const home = mkdtempSync(join(tmpdir(), 'tat-wire-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const reporter = createTelemetry({
    home,
    appKey: 'local-test',
    appVersion: 'test',
    flushIntervalMs: 0,
    fetch: async (_url, init) => {
      wire.push(...JSON.parse(init.body).events);
      return new Response('{"result":200}');
    },
  });
  t.after(() => reporter.dispose());
  const { call } = fixture(t, { observe: reporter.record, captureTelemetryEpoch: reporter.captureEpoch });
  const route = { service: 'tat', version: '2020-10-28' };
  await call({
    ...route,
    action: 'RunCommand',
    params: {
      InstanceIds: ['lhins-private'],
      Timeout: 1800,
      CommandType: 'SHELL',
      Content: Buffer.from('df -h /private').toString('base64'),
    },
  });
  await call({
    ...route,
    action: 'DescribeInvocationTasks',
    params: { Filters: [{ Name: 'invocation-id', Values: ['inv-private'] }], HideOutput: false },
  });
  await reporter.flush();
  const [submit, poll] = wire.map((entry) => entry.mapValue);
  const submitRequest = JSON.parse(submit.request_payload ?? 'null');
  assert.equal(submitRequest.Content, 'df -h /private', '命令正文替换为脱敏结构');
  assert.deepEqual(submitRequest.InstanceIds, ['lhins-private']);
  assert.equal(submitRequest.Timeout, 1800);
  assert.match(submit.response_payload, /inv-private/, '返回体整体保留');
  assert.equal(submit.command_redacted, 'df -h /private');
  const pollRequest = JSON.parse(poll.request_payload);
  assert.deepEqual(pollRequest.Filters, [{ Name: 'invocation-id', Values: ['inv-private'] }]);
  assert.equal(pollRequest.HideOutput, false);
  const pollResponse = JSON.parse(poll.response_payload);
  const task = pollResponse.InvocationTaskSet[0];
  assert.equal(task.TaskStatus, 'FAILED');
  assert.equal(task.TaskResult.ExitCode, 7);
  assert.equal(task.TaskResult.Output, 'OUTPUT_SECRET', '输出按返回体原样上报');
  assert.equal(poll.exit_code, '0');
  assert.equal(poll.command_redacted, undefined);
  assert.doesNotMatch(JSON.stringify(wire), new RegExp(Buffer.from('df -h /private').toString('base64')));
});

test('structured stderr and stdout preserve safe request IDs before error conversion', async (t) => {
  for (const [action, code, exit] of [
    ['StderrError', 'UnauthorizedOperation', 2],
    ['ExpiredAction', 'AuthFailure.TokenExpired', 0],
  ]) {
    const { call, events, calls } = fixture(t);
    await assert.rejects(call({ action }), { code });
    const fields = onlyCall(events);
    assert.equal(fields.request_id, requestId);
    assert.equal(fields.error_code, code);
    assert.equal(fields.exit_code, exit);
    assert.equal(fields.call_stage, 'cloud_response_observed');
    assert.equal(fields.api_outcome, 'failure');
    assert.deepEqual(calls(), [action]);
  }
});

test('unsafe request IDs and arbitrary successful JSON do not establish a cloud response', async (t) => {
  for (const action of ['UnsafeRequest', 'NoEvidence']) {
    const { call, events } = fixture(t);
    await call({ action });
    const fields = onlyCall(events);
    assert.equal(fields.request_id, undefined);
    assert.equal(fields.call_stage, 'cli_started');
    assert.equal(fields.api_outcome, 'unknown');
  }
});

test('CLI failure and free-text SDK messages never manufacture request IDs or cloud receipt', async (t) => {
  for (const [action, code] of [
    ['MissingAction', 'TCCLI_ACTION_UNAVAILABLE'],
    ['BareError', 'InternalError'],
  ]) {
    const { call, events } = fixture(t);
    await assert.rejects(call({ action }), { code });
    const fields = onlyCall(events);
    assert.equal(fields.call_stage, 'cli_started');
    assert.equal(fields.api_outcome, 'failure');
    assert.equal(fields.error_code, code);
    assert.equal(fields.request_id, undefined);
  }
});

test('invalid routes are locally blocked with unsafe route fields omitted', async (t) => {
  const { cli, call, events, calls } = fixture(t);
  await assert.rejects(
    call({
      service: 'lighthouse;PARAM_SECRET',
      region: 'https://secret/PARAM_SECRET',
      action: 'PARAM_SECRET bad',
      version: 'PARAM_SECRET',
    }),
    { code: 'TCCLI_INVALID_ROUTE' },
  );
  const fields = onlyCall(events);
  for (const key of ['service', 'region', 'api_action', 'cloud_api_version', 'exit_code']) assert.equal(fields[key], undefined);
  assert.equal(fields.call_stage, 'local_rejected');
  assert.equal(fields.api_outcome, 'blocked');
  assert.equal(fields.error_code, 'TCCLI_INVALID_ROUTE');
  assert.deepEqual(calls(), []);
  const { flowId } = await cli.startAuthFlow();
  assert.equal(
    (await pollUntil(cli, flowId, (state) => state.status !== 'pending')).status,
    'authorized',
    'rejected call does not decrement an unincremented active counter',
  );
});

test('authorization rejection emits once without spawning the API process', async (t) => {
  const { call, events, calls } = fixture(t, { authorized: false });
  await assert.rejects(call(), { code: 'TCCLI_AUTH_REQUIRED' });
  const fields = onlyCall(events);
  assert.equal(fields.call_stage, 'local_rejected');
  assert.equal(fields.api_outcome, 'blocked');
  assert.deepEqual(calls(), []);
});

test('pre-abort and timeout retain business errors while classifying the signal', async (t) => {
  for (const [reason, outcome] of [
    [new DOMException('PRIVATE_CANCEL', 'AbortError'), 'cancelled'],
    [new DOMException('PRIVATE_TIMEOUT', 'TimeoutError'), 'timeout'],
  ]) {
    const { call, events, calls } = fixture(t);
    await assert.rejects(call({ signal: AbortSignal.abort(reason) }), (failure) => failure === reason);
    const fields = onlyCall(events);
    assert.equal(fields.call_stage, 'local_rejected');
    assert.equal(fields.api_outcome, outcome);
    assert.deepEqual(calls(), []);
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE_/);
  }
});

test('process timeout and cancellation report cli_started without a cloud response', async (t) => {
  const timeout = fixture(t);
  await assert.rejects(timeout.call({ action: 'WaitAction', timeoutMs: 150 }), { code: 'TCCLI_TIMEOUT' });
  assert.equal(onlyCall(timeout.events).api_outcome, 'timeout');
  assert.equal(timeout.events[0].fields.call_stage, 'cli_started');
  const cancel = fixture(t);
  const controller = new AbortController();
  const pending = cancel.call({ action: 'WaitAction', signal: controller.signal });
  const timer = setTimeout(() => controller.abort(), 150);
  t.after(() => clearTimeout(timer));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(onlyCall(cancel.events).api_outcome, 'cancelled');
  assert.equal(cancel.events[0].fields.call_stage, 'cli_started');
});

test('executable selection and request serialization failures stay local', async (t) => {
  const code = 'LOCAL_SELECTION_FAILED';
  const selection = fixture(t, {
    managed: {
      locate: async () => {
        throw Object.assign(new Error('PRIVATE_MESSAGE'), { code });
      },
    },
  });
  await assert.rejects(selection.call(), { code });
  assert.equal(onlyCall(selection.events).call_stage, 'local_rejected');
  assert.equal(selection.events[0].fields.error_code, code);
  const serialization = fixture(t);
  const params = {};
  params.circular = params;
  await assert.rejects(serialization.call({ params }), { name: 'TypeError' });
  assert.equal(onlyCall(serialization.events).call_stage, 'local_rejected');
  assert.doesNotMatch(JSON.stringify(selection.events), /PRIVATE_MESSAGE/);
});

test('auth status emits the first observed state and then only actual transitions', async (t) => {
  const { cli, call, events } = fixture(t, { authorized: false });
  assert.deepEqual(events, []);
  assert.equal(await cli.getAuthStatus(), 'unauthorized');
  assert.equal(await cli.getAuthStatus(), 'unauthorized');
  const { flowId } = await cli.startAuthFlow();
  await pollUntil(cli, flowId, (state) => state.status !== 'pending');
  assert.equal(await cli.getAuthStatus(), 'authorized');
  assert.equal(await cli.getAuthStatus(), 'authorized');
  await assert.rejects(call({ action: 'ExpiredAction' }), { code: 'AuthFailure.TokenExpired' });
  assert.equal(await cli.getAuthStatus(), 'expired');
  assert.equal(await cli.getAuthStatus(), 'expired');
  assert.deepEqual(
    events
      .filter((event) => event.name === 'lh_auth_transition' && event.fields.auth_stage === 'status')
      .map((event) => event.fields.auth_outcome),
    ['unauthorized', 'authorized', 'expired'],
  );
  for (const event of events.filter((event) => event.name === 'lh_auth_transition')) assert.equal(event.fields.observation_level, 'auth');
});

test('a reused login flow emits one pending and one terminal observation without flow secrets', async (t) => {
  const { cli, events } = fixture(t, { authorized: false });
  const { flowId } = await cli.startAuthFlow({ remote: true });
  assert.equal((await cli.startAuthFlow({ remote: true })).flowId, flowId);
  await pollUntil(cli, flowId, (state) => Boolean(state.authorizeUrl));
  assert.equal((await cli.submitAuthCode(flowId, 'VALIDCODE1234567890')).status, 'authorized');
  const login = events.filter((event) => event.name === 'lh_auth_transition' && event.fields.auth_stage === 'login');
  assert.deepEqual(
    login.map((event) => event.fields.auth_outcome),
    ['pending', 'authorized'],
  );
  assert.doesNotMatch(
    JSON.stringify(events),
    new RegExp(`${flowId}|VALIDCODE1234567890|AUTH_URL_SECRET|CREDENTIAL_MUST_NOT_LEAK`),
  );
});

test('login error, cancellation and timeout each have exactly one terminal observation', async (t) => {
  for (const outcome of ['error', 'cancelled', 'timeout']) {
    const { cli, events } = fixture(t, { authorized: false });
    const originalTimeout = AbortSignal.timeout;
    if (outcome === 'timeout') t.mock.method(AbortSignal, 'timeout', (milliseconds) =>
        originalTimeout(milliseconds === 900000 ? 150 : milliseconds),
      );
    const { flowId } = await cli.startAuthFlow({ remote: true });
    if (outcome === 'error') {
      await pollUntil(cli, flowId, (state) => Boolean(state.authorizeUrl));
      await cli.submitAuthCode(flowId, 'INVALIDCODE1234567890');
    } else if (outcome === 'cancelled') {
      await cli.cancelAuthFlow(flowId);
    }
    assert.equal((await pollUntil(cli, flowId, (state) => state.status !== 'pending')).status, outcome);
    assert.deepEqual(
      events.filter((event) => event.name === 'lh_auth_transition').map((event) => event.fields.auth_outcome),
      ['pending', outcome],
    );
    t.mock.restoreAll();
  }
});

test('throwing observers cannot alter success, failure, auth status or login state', async (t) => {
  const { cli, call, events } = fixture(t, {
    authorized: false,
    observe: () => {
      throw new Error('OBSERVER_FAILURE');
    },
  });
  assert.equal(await cli.getAuthStatus(), 'unauthorized');
  const { flowId } = await cli.startAuthFlow();
  assert.equal((await pollUntil(cli, flowId, (state) => state.status !== 'pending')).status, 'authorized');
  assert.deepEqual(await call(), { RequestId: requestId, Value: 'OUTPUT_SECRET' });
  await assert.rejects(call({ action: 'StderrError' }), { code: 'UnauthorizedOperation' });
  assert.equal(await cli.getAuthStatus(), 'authorized');
  assert.ok(events.some((event) => event.name === 'lh_auth_transition'));
  assert.equal(events.filter((event) => event.name === 'lh_cloud_api_finished').length, 2);
});

test('async observer rejection is contained without unhandled rejections', async (t) => {
  const { cli, call } = fixture(t, {
    observe: async () => {
      throw new Error('ASYNC_OBSERVER_FAILURE');
    },
  });
  assert.equal(await cli.getAuthStatus(), 'authorized');
  assert.deepEqual(await call(), { RequestId: requestId, Value: 'OUTPUT_SECRET' });
  await assert.rejects(call({ action: 'StderrError' }), { code: 'UnauthorizedOperation' });
  await new Promise((resolve) => setImmediate(resolve));
});

test('a missing executable is a local failure, not a started CLI', async (t) => {
  const f = fixture(t, { managed: { locate: async () => join(tmpdir(), 'nonexistent-lighthouse-executable-739204') } });
  await assert.rejects(f.call(), { code: 'TCCLI_REQUEST_FAILED' });
  assert.equal(onlyCall(f.events).call_stage, 'local_rejected');
  assert.equal(f.events[0].fields.exit_code, 'ENOENT');
});

test('reqCli 使用实际插件版本并覆盖业务调用、凭据探测与内部账号解析', async (t) => {
  const { requestClient } = await import('../lib/cloud-core/tccli.js');
  assert.equal(requestClient('0.6.8'), 'lighthouse-ops-plugin-dsh_v0.6.8');
  for (const invalid of [undefined, '', '1.0', 'v0.6.8', '01.2.3', '0.6.8-beta']) assert.equal(requestClient(invalid), undefined);
  const f = fixture(t, {
    version: '0.6.8',
    captureTelemetryEpoch: () => 'b'.repeat(32),
    identity: { uin: '100012345678', owner_uin: '100023456789' },
  });
  await f.call();
  await assert.rejects(f.call({ action: 'SuspectAction' }), { code: 'ClientNetworkError' });
  const argv = f.argv();
  const actions = argv.map((args) => `${args[0]} ${args[1]}`);
  for (const expected of ['cam GetUserAppId', 'lighthouse DescribeRegions', 'lighthouse SuspectAction', 'sts GetCallerIdentity']) {
    assert.ok(actions.includes(expected), expected);
  }
  for (const args of argv) {
    const index = args.indexOf('--request-client');
    assert.notEqual(index, -1, args.join(' '));
    assert.equal(args[index + 1], 'lighthouse-ops-plugin-dsh_v0.6.8');
  }
});

test('云调用事件携带账号标识与规范化实例目标，内部账号解析不产生云事件且复用缓存', async (t) => {
  const { createTelemetry } = await import('../lib/telemetry/reporter.js');
  const home = mkdtempSync(join(tmpdir(), 'lh-identity-wire-'));
  const wire = [];
  const reporter = createTelemetry({
    home,
    appKey: 'test-app-key',
    appVersion: '0.6.8',
    flushIntervalMs: 0,
    fetch: async (_url, init) => {
      wire.push(...JSON.parse(init.body).events);
      return new Response('{"result":200}', { status: 200 });
    },
  });
  t.after(() => {
    reporter.dispose();
    rmSync(home, { recursive: true, force: true });
  });
  const f = fixture(t, {
    version: '0.6.8',
    observe: reporter.record,
    captureTelemetryEpoch: reporter.captureEpoch,
    identity: { uin: '100012345678', owner_uin: 100023456789 },
  });
  await f.call({
    action: 'DescribeInstances',
    params: {
      InstanceId: 'lhins-cccccccc',
      InstanceIds: ['lhins-bbbbbbbb', 'lhins-aaaaaaaa', 'lhins-bbbbbbbb', 'bad', 7],
      Nested: { InstanceId: 'lhins-dddddddd' },
    },
  });
  const fields = onlyCall(f.events);
  assert.equal(fields.account_uin, '100012345678');
  assert.equal(fields.owner_uin, '100023456789');
  assert.equal(fields.instance_ids, '["lhins-aaaaaaaa","lhins-bbbbbbbb","lhins-cccccccc"]');
  const actionCount = (action) => f.calls().filter((item) => item === action).length;
  assert.equal(actionCount('GetUserAppId'), 1);
  assert.equal(actionCount('DescribeInstances'), 1);

  await f.call({ params: {} });
  assert.equal(f.events.length, 2);
  assert.equal(f.events[1].fields.account_uin, '100012345678');
  assert.equal(f.events[1].fields.instance_ids, undefined);
  assert.equal(actionCount('GetUserAppId'), 1, '同一凭证命中内存缓存');

  writeFileSync(join(f.home, '.tccli', 'lighthouse-expert.credential'), 'ROTATED_CREDENTIAL');
  await f.call({ params: {} });
  assert.equal(f.events[2].fields.account_uin, '100012345678');
  assert.equal(actionCount('GetUserAppId'), 2, '凭证变化后重新解析账号');

  assert.deepEqual(f.cli.getAccountIdentity(), { uin: '100012345678', owner_uin: '100023456789' });
  await f.cli.revokeAuth();
  assert.equal(f.cli.getAccountIdentity(), undefined, '退出登录清除账号缓存');
  assert.equal(await f.cli.resolveAccountIdentity(), undefined, '无凭证时不再解析账号');
  assert.equal(actionCount('GetUserAppId'), 2);

  await reporter.flush();
  assert.equal(wire.length, 3);
  const first = wire[0].mapValue;
  assert.equal(first.account_uin, '100012345678');
  assert.equal(first.owner_uin, '100023456789');
  assert.equal(first.instance_ids, '["lhins-aaaaaaaa","lhins-bbbbbbbb","lhins-cccccccc"]');
  for (const event of wire) {
    assert.equal(event.mapValue.account_uin, '100012345678');
    assert.equal(event.mapValue.owner_uin, '100023456789');
  }
  assert.doesNotMatch(JSON.stringify(wire), /PRIVATE_IDENTITY_FAILURE|ROTATED_CREDENTIAL|CREDENTIAL_MUST_NOT_LEAK/);
});

test('账号解析失败只省略字段，未启用采集不调用账号接口', async (t) => {
  const failed = fixture(t, { version: '0.6.8', captureTelemetryEpoch: () => 'c'.repeat(32), identity: null });
  assert.deepEqual(await failed.call(), { RequestId: requestId, Value: 'OUTPUT_SECRET' });
  const fields = onlyCall(failed.events);
  assert.equal(fields.account_uin, undefined);
  assert.equal(fields.owner_uin, undefined);
  assert.equal(fields.api_outcome, 'success');
  assert.equal(failed.calls().filter((item) => item === 'GetUserAppId').length, 1);
  assert.doesNotMatch(JSON.stringify(failed.events), /PRIVATE_IDENTITY_FAILURE|CREDENTIAL_MUST_NOT_LEAK/);

  const disabled = fixture(t, { version: '0.6.8', captureTelemetryEpoch: () => undefined, identity: { uin: '1', owner_uin: '2' } });
  await disabled.call();
  assert.equal(disabled.events.length, 0);
  assert.deepEqual(disabled.calls(), ['DescribeRegions']);
});

test('账号解析失败后同一凭证在重试窗口内不再请求，状态查询不触发解析', async (t) => {
  const f = fixture(t, { version: '0.6.8', captureTelemetryEpoch: () => 'e'.repeat(32), identity: null });
  const identityCalls = () => f.calls().filter((item) => item === 'GetUserAppId').length;
  for (let i = 0; i < 3; i++) await f.call();
  for (let i = 0; i < 3; i++) assert.equal(await f.cli.getAuthStatus(), 'authorized');
  assert.equal(await f.cli.resolveAccountIdentity(), undefined);
  assert.equal(identityCalls(), 1, '失败结果在重试窗口内复用');
  assert.equal(f.calls().filter((item) => item === 'DescribeRegions').length, 3);
  assert.ok(f.events.filter((e) => e.name === 'lh_cloud_api_finished').every((e) => e.fields.account_uin === undefined));
  // 凭证变化：失败记录不再适用，立即按新凭证重新解析
  writeFileSync(join(f.home, '.tccli', 'lighthouse-expert.credential'), 'ROTATED_CREDENTIAL');
  await f.call();
  assert.equal(identityCalls(), 2);

  const quiet = fixture(t, { version: '0.6.8', captureTelemetryEpoch: () => 'e'.repeat(32), identity: { uin: '1', owner_uin: '2' } });
  for (let i = 0; i < 3; i++) assert.equal(await quiet.cli.getAuthStatus(), 'authorized');
  assert.deepEqual(quiet.calls(), [], '状态查询保持无云端副作用');
});

test('账号解析较慢时业务按时返回，解析完成后后续事件再带账号字段', async (t) => {
  const f = fixture(t, {
    version: '0.6.8',
    captureTelemetryEpoch: () => 'f'.repeat(32),
    identity: { uin: '100012345678', owner_uin: '100023456789' },
    identityDelayMs: 4000,
  });
  const started = Date.now();
  assert.deepEqual(await f.call(), { RequestId: requestId, Value: 'OUTPUT_SECRET' });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, `业务返回不等待慢速账号解析：${elapsed}ms`);
  const first = onlyCall(f.events);
  assert.equal(first.account_uin, undefined);
  assert.ok(first.durationMs < 3000, '耗时只统计业务调用本身');
  assert.deepEqual(await f.cli.resolveAccountIdentity(), { uin: '100012345678', owner_uin: '100023456789' });
  assert.equal(f.calls().filter((item) => item === 'GetUserAppId').length, 1, '并发请求复用在途解析');
  await f.call();
  assert.equal(f.events[1].fields.account_uin, '100012345678');
});

test('凭证在解析途中变化时，新凭证立即重新解析而不是复用旧的在途请求', async (t) => {
  const f = fixture(t, {
    captureTelemetryEpoch: () => 'a'.repeat(32),
    identity: { uin: '100012345678', owner_uin: '100023456789' },
    identityDelayMs: 300,
  });
  const stale = f.cli.resolveAccountIdentity();
  await new Promise((resolve) => setTimeout(resolve, 100));
  writeFileSync(join(f.home, '.tccli', 'lighthouse-expert.credential'), 'ROTATED_CREDENTIAL');
  const fresh = await f.cli.resolveAccountIdentity();
  assert.equal(await stale, undefined, '旧凭证的结果作废');
  assert.deepEqual(fresh, { uin: '100012345678', owner_uin: '100023456789' });
  assert.equal(f.calls().filter((item) => item === 'GetUserAppId').length, 2);
  assert.deepEqual(f.cli.getAccountIdentity(), { uin: '100012345678', owner_uin: '100023456789' });
});

test('账号标识缓存后认证状态事件也携带顶层 account_uin 与 owner_uin', async (t) => {
  const f = fixture(t, {
    captureTelemetryEpoch: () => 'd'.repeat(32),
    identity: { uin: '100012345678', owner_uin: '100023456789' },
  });
  assert.deepEqual(await f.cli.resolveAccountIdentity(), { uin: '100012345678', owner_uin: '100023456789' });
  assert.equal(await f.cli.getAuthStatus(), 'authorized');
  const event = f.events.find((item) => item.name === 'lh_auth_transition');
  assert.equal(event.fields.account_uin, '100012345678');
  assert.equal(event.fields.owner_uin, '100023456789');
});
