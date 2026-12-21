import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import ToolsService from '@deepseek-ai/dsh-tools';
import * as plugin from '../lib/index.js';
import { checkUpdate, compareVersions } from '../lib/adapters/dsh/update-check.js';

test('plugin never exposes secret entry routes or reads external credential records, and bundles the setup skill', async () => {
  const ctx = new Context();
  ctx.provide('systemPrompt');
  ctx.set('systemPrompt', { section() {}, register() {}, add() {}, tools() {} });
  ctx.plugin(ToolsService);
  const routes = [],
    skills = [];
  ctx.provide('webServer');
  ctx.set('webServer', {
    register(r) {
      routes.push(r);
    },
  });
  ctx.provide('skills');
  ctx.set('skills', {
    register(s) {
      skills.push(s);
      return () => {};
    },
  });
  let secretReads = 0;
  ctx.provide('credentials');
  ctx.set('credentials', {
    readRecord() {
      secretReads++;
      throw new Error('must not read');
    },
  });
  const fork = ctx.plugin(plugin, { timeoutMs: 100, region: 'ap-guangzhou' });
  await new Promise((r) => setImmediate(r));
  assert.equal(
    routes.some((r) => r.path === '/lighthouse/accounts'),
    false,
  );
  assert.ok(ctx.tools.get('lighthouse_check_update'));
  assert.ok(ctx.tools.get('lighthouse_start_instances'));
  const updateSkill = skills.find((s) => s.name === 'lighthouse-plugin-update');
  assert.match(updateSkill?.content ?? '', /lighthouse_prepare_update/);
  assert.ok(ctx.tools.get('lighthouse_prepare_update'));
  assert.match(updateSkill.content, /同一份/);
  assert.ok(skills.some((s) => s.name === 'lighthouse-tccli-setup' && s.invocation.userInvocable === false));
  assert.equal(secretReads, 0);
  await fork.dispose();
});
const name = 'dsh-lighthouse-expert';
const integrity = `sha512-${Buffer.alloc(64).toString('base64')}`;
const manifest = (version) => ({ name, version, dist: {
  integrity, tarball: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
} });
test('checks only npm latest metadata and never downloads the archive during discovery', async () => {
  const calls = [];
  const newer = await checkUpdate(async (url) => { calls.push(url); return Response.json(manifest('99.0.0')); });
  assert.deepEqual(calls, [`https://registry.npmjs.org/${name}/latest`]);
  assert.equal(newer.status, 'update-available');
  assert.equal(newer.candidate, '99.0.0');
  assert.equal(newer.integrity, integrity);
  for (const version of [newer.current, '0.0.1']) {
    assert.equal((await checkUpdate(async () => Response.json(manifest(version)))).status, 'up-to-date');
  }
});
test('invalid npm metadata, redirects, HTTP failures and offline checks are unavailable', async () => {
  for (const body of [{ ...manifest('99.0.0'), name: 'other' }, manifest('latest'), manifest('01.2.3'),
    { ...manifest('99.0.0'), dist: {} }]) {
    assert.equal((await checkUpdate(async () => Response.json(body))).status, 'unavailable');
  }
  for (const fetcher of [async () => new Response('not json'), async () => Response.redirect('https://example.org'),
    async () => new Response(null, { status: 429 }), async () => { throw new Error('offline'); }]) {
    assert.equal((await checkUpdate(fetcher)).status, 'unavailable');
  }
});
test('version comparison follows semver including prerelease order', () => {
  assert.ok(compareVersions('0.6.0-rc.8', '0.6.0-rc.7') > 0);
  assert.ok(compareVersions('1.0.0', '1.0.0-rc.1') > 0);
  assert.ok(compareVersions('0.2.7', '0.6.0-rc.7') < 0);
  assert.ok(compareVersions('0.6.0', '0.6.0-rc.1') > 0);
  assert.equal(compareVersions('0.2.7', 'v0.2.7'), 0);
});
