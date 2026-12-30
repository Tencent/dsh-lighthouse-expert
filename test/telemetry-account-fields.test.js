import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalInstanceIds, instanceIdsFromParams, projectEvent } from '../lib/telemetry/events.js';
import { redactPayload } from '../lib/telemetry/redact.js';
import { createTelemetry } from '../lib/telemetry/reporter.js';
import { registerTelemetry } from '../lib/adapters/dsh/telemetry.js';

const names = ['lh_cloud_api_finished', 'lh_tool_finished', 'lh_auth_transition', 'lh_capabilities_listed'];

test('account_uin/owner_uin 为所有事件可选的数字字符串，非法值丢弃', () => {
  for (const name of names) {
    const output = projectEvent({ name, fields: { account_uin: '100012345678', owner_uin: 100023456789 } });
    assert.deepEqual({ account_uin: output.account_uin, owner_uin: output.owner_uin }, { account_uin: '100012345678', owner_uin: '100023456789' }, name);
  }
  for (const bad of ['', 'abc', '123456789012345678901', '12 34', -1, 1.5, true, null]) {
    const output = projectEvent({ name: 'lh_auth_transition', fields: { account_uin: bad, owner_uin: '42' } });
    assert.equal(output.account_uin, undefined, String(bad));
    assert.equal(output.owner_uin, '42');
  }
});

test('问卷事件保留账号标识且仍需显式采集代次', () => {
  const survey = {
    name: 'lh_tool_finished',
    fields: {
      origin: 'tool',
      tool_name: 'lighthouse_feedback_survey',
      survey_action: 'claim',
      survey_invited: true,
      account_uin: '123',
      owner_uin: '456',
    },
  };
  assert.equal(projectEvent(survey), undefined);
  assert.deepEqual(projectEvent(survey, true), {
    account_uin: '123',
    owner_uin: '456',
    origin: 'tool',
    tool_name: 'lighthouse_feedback_survey',
    survey_action: 'claim',
    survey_invited: 'true',
  });
});

test('instance_ids 仅云事件去重排序规范化，非法或超限省略', () => {
  const raw = JSON.stringify(['lhins-bbbbbbbb', 'lhins-aaaaaaaa', 'lhins-bbbbbbbb']);
  const cloud = projectEvent({ name: 'lh_cloud_api_finished', fields: { instance_ids: raw } });
  assert.equal(cloud.instance_ids, '["lhins-aaaaaaaa","lhins-bbbbbbbb"]');
  for (const name of ['lh_tool_finished', 'lh_auth_transition', 'lh_capabilities_listed']) {
    const output = projectEvent({ name, fields: { instance_ids: raw } });
    assert.equal(output.instance_ids, undefined, name);
  }
  const tooMany = JSON.stringify(Array.from({ length: 101 }, (_, i) => `lhins-${i.toString(36).padStart(8, '0')}`));
  for (const bad of [
    'not-json',
    '{}',
    '[]',
    JSON.stringify(['lhins-aaaaaaaa', 'bad']),
    JSON.stringify(['LHINS-AAAAAAAA']),
    JSON.stringify(['lhins-aaaaaaaaa']),
    tooMany,
  ]) {
    const output = projectEvent({ name: 'lh_cloud_api_finished', fields: { instance_ids: bad } });
    assert.equal(output.instance_ids, undefined, String(bad).slice(0, 80));
  }
});

test('instanceIdsFromParams 只提取顶层 InstanceId/InstanceIds 中的合法目标', () => {
  assert.equal(instanceIdsFromParams({}), undefined);
  assert.equal(instanceIdsFromParams(undefined), undefined);
  assert.equal(instanceIdsFromParams({ Nested: { InstanceId: 'lhins-aaaaaaaa' }, other: ['lhins-bbbbbbbb'] }), undefined);
  assert.equal(
    instanceIdsFromParams({
      InstanceId: 'lhins-cccccccc',
      InstanceIds: ['lhins-bbbbbbbb', 'lhins-aaaaaaaa', 'lhins-bbbbbbbb', 'bad', 123],
    }),
    JSON.stringify(['lhins-aaaaaaaa', 'lhins-bbbbbbbb', 'lhins-cccccccc']),
  );
  assert.equal(instanceIdsFromParams({ InstanceIds: ['bad', 'lhins-123'] }), undefined);
  const many = Array.from({ length: 101 }, (_, i) => `lhins-${i.toString(36).padStart(8, '0')}`);
  assert.equal(instanceIdsFromParams({ InstanceIds: many }), undefined);
  assert.equal(canonicalInstanceIds(instanceIdsFromParams({ InstanceId: 'lhins-aaaaaaaa' })), '["lhins-aaaaaaaa"]');
});

test('正文脱敏仍屏蔽账号与 AppId 字段，顶层新增字段不受影响', () => {
  const redacted = JSON.parse(
    redactPayload({ Uin: 123, ownerUin: 456, AppId: 789, nested: { uin: '123', account_uin: '456', ok: 'visible' } }, 'lighthouse'),
  );
  assert.deepEqual(redacted, {
    Uin: '<redacted>',
    ownerUin: '<redacted>',
    AppId: '<redacted>',
    nested: { uin: '<redacted>', account_uin: '<redacted>', ok: 'visible' },
  });
});

test('上报端到端保留规范化账号标识与实例目标字段', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'lh-account-wire-'));
  const calls = [];
  const reporter = createTelemetry({
    home,
    appKey: 'test-app-key',
    appVersion: '0.6.8',
    flushIntervalMs: 0,
    fetch: async (_url, init) => {
      calls.push(JSON.parse(init.body));
      return new Response('{"result":200}', { status: 200 });
    },
  });
  t.after(() => {
    reporter.dispose();
    rmSync(home, { recursive: true, force: true });
  });
  reporter.record({
    name: 'lh_cloud_api_finished',
    fields: {
      service: 'lighthouse',
      api_action: 'DescribeInstances',
      call_stage: 'cloud_response_observed',
      api_call_id: '0'.repeat(32),
      account_uin: '100012345678',
      owner_uin: 100023456789,
      instance_ids: '["lhins-bbbbbbbb","lhins-aaaaaaaa","lhins-aaaaaaaa"]',
    },
  });
  await reporter.flush();
  assert.equal(calls.length, 1);
  const value = calls[0].events[0].mapValue;
  assert.equal(value.account_uin, '100012345678');
  assert.equal(value.uin, undefined, '不再上报与灯塔保留列冲突的 uin 字段');
  assert.equal(value.owner_uin, '100023456789');
  assert.equal(value.instance_ids, '["lhins-aaaaaaaa","lhins-bbbbbbbb"]');
});

test('适配器将缓存的账号标识注入工具事件', (t) => {
  const handlers = new Map();
  const events = [];
  const adapter = registerTelemetry(
    { on: (name, fn) => handlers.set(name, fn), inject() {} },
    (event) => events.push(event),
    undefined,
    () => ({ uin: '100012345678', owner_uin: '100023456789' }),
  );
  t.after(() => adapter.dispose());
  handlers.get('tools/result')(
    {
      name: 'lighthouse_describe_instances',
      callId: 'private-call',
      rootCallId: 'private-root',
      signal: new AbortController().signal,
      arguments: {},
    },
    { isError: false, value: { data: {} }, content: [] },
  );
  const tool = events.find((event) => event.name === 'lh_tool_finished');
  assert.equal(tool.fields.account_uin, '100012345678');
  assert.equal(tool.fields.owner_uin, '100023456789');
});
