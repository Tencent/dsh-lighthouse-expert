import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../lib/index.js';

/** 模拟宿主 ctx：register 时记录整条 route，便于断言 auth 字段。 */
function createCtx(connection) {
  const routes = new Map();
  const ctx = {
    tools: { register() {}, guard() {} },
    on() {},
    effect(fn) {
      return fn();
    },
    get(name) {
      return name === 'connection' ? connection : undefined;
    },
    inject(keys, fn) {
      if (keys.includes('webServer')) {
        fn({
          webServer: {
            register(route) {
              routes.set(route.path, route);
            },
          },
        });
      }
    },
  };
  return { ctx, routes };
}

const invoke = (route, req) => new Promise((resolve) => {
  route.handler(req, {
    writeHead(code) {
      this.code = code;
      return this;
    },
    end() {
      resolve(this.code);
    },
  });
});

test('web route declares required auth and falls back to connection.requestRejection on 0.2.x', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'lh-route-auth-'));
  const oldHome = process.env.DSH_HOME;
  const oldFetch = globalThis.fetch;
  process.env.DSH_HOME = home;
  globalThis.fetch = async () => { throw new Error('Unexpected network'); };
  t.after(() => {
    if (oldHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = oldHome;
    globalThis.fetch = oldFetch;
    rmSync(home, { recursive: true, force: true });
  });

  // 0.4 宿主：没有 connection 服务（get 返回 undefined），路由仅靠 auth: 'required' 由宿主鉴权。
  const modern = createCtx(undefined);
  apply(modern.ctx, { timeoutMs: 1000, region: 'ap-guangzhou', backgroundUpdateCheck: false });
  const modernRoute = modern.routes.get('/lighthouse');
  assert.equal(modernRoute.auth, 'required');
  const served = await invoke(modernRoute, { method: 'GET', url: '/lighthouse?action=intro&lang=zh' });
  assert.equal(served, 200, '无 connection 时请求应直达路由（鉴权由宿主完成）');

  // 0.2.2 宿主：connection.requestRejection 仍存在，插件继续兜底拒绝未授权请求。
  const legacy = createCtx({ requestRejection: () => 401 });
  apply(legacy.ctx, { timeoutMs: 1000, region: 'ap-guangzhou', backgroundUpdateCheck: false });
  const legacyRoute = legacy.routes.get('/lighthouse');
  assert.equal(legacyRoute.auth, 'required');
  const denied = await invoke(legacyRoute, { method: 'GET', url: '/lighthouse?action=intro&lang=zh' });
  assert.equal(denied, 401);
});
