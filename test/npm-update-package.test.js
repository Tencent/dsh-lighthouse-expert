import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as updates from '../lib/adapters/dsh/update-check.js';

const name = 'dsh-lighthouse-expert';
const version = '99.0.0';
const base = `https://registry.npmjs.org/${name}`;
const tarball = `${base}/-/${name}-${version}.tgz`;
const archive = Buffer.from('exact release bytes');
const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
const manifest = { name, version, dist: { tarball, integrity } };

async function fixture(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'lighthouse-npm-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    if (url === `${base}/latest`) return Response.json(overrides.latest ?? manifest);
    if (url === `${base}/${version}`) return Response.json(overrides.exact ?? manifest);
    if (url === tarball) return new Response(overrides.bytes ?? archive, { headers: overrides.headers });
    throw new Error('unexpected URL');
  };
  return { dir, calls, prepare: (v = version, sri = integrity) => updates.prepareNpmUpdate(dir, v, sri, fetcher) };
}

test('prepare pins latest then exact metadata and hands off only verified local bytes', async (t) => {
  const f = await fixture(t);
  const result = await f.prepare();
  assert.deepEqual(f.calls, [`${base}/latest`, `${base}/${version}`, tarball]);
  assert.equal(result.version, version);
  assert.equal(result.integrity, integrity);
  assert.deepEqual(await readFile(result.path), archive);
  assert.deepEqual(await readdir(f.dir), [result.path.split('/').pop()]);
});

test('reject stale approval, wrong metadata, foreign tarballs, oversized or altered bytes without publishing files', async (t) => {
  for (const [overrides, count] of [
    [{ latest: { ...manifest, version: '99.1.0' } }, 1],
    [{ exact: { ...manifest, name: 'other' } }, 2],
    [{ exact: { ...manifest, version: '98.0.0' } }, 2],
    [{ exact: { ...manifest, dist: { integrity, tarball: 'https://example.org/file' } } }, 2],
    [{ exact: { ...manifest, dist: { tarball, integrity: `sha512-${Buffer.alloc(64).toString('base64')}` } } }, 2],
    [{ headers: { 'content-length': String(64 * 1024 * 1024 + 1) } }, 3],
    [{ bytes: 'tampered' }, 3],
  ]) {
    const f = await fixture(t, overrides);
    assert.equal(typeof updates.prepareNpmUpdate, 'function');
    await assert.rejects(f.prepare());
    assert.equal(f.calls.length, count);
    assert.deepEqual(await readdir(f.dir), []);
  }
  const f = await fixture(t);
  for (const target of ['latest', '../99', '0.0.1']) await assert.rejects(f.prepare(target));
  await assert.rejects(f.prepare(version, 'sha1-invalid'));
  assert.deepEqual(f.calls, []);
});
