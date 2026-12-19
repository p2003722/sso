/**
 * SSOClient 单元测试：使用内存传输适配器模拟后端，验证请求序列、令牌续期与错误映射。
 * 运行：npm test（会先构建 dist）
 */
const test = require('node:test');
const assert = require('node:assert');

const { SSOClient, memoryStorage, SSOError } = require('../dist/cjs/index.js');

const BASE = 'https://sso.example.com';
const CLIENT_ID = 'test-client-id';

/** 构造一个按「METHOD path」路由的模拟传输层，并记录全部请求。 */
function mockTransport(routes) {
  const calls = [];
  const transport = async (req) => {
    calls.push(req);
    const path = req.url.replace(BASE, '');
    const handler = routes[`${req.method} ${path}`] ?? routes[`* ${path}`];
    if (!handler) {
      return { status: 404, body: JSON.stringify({ error: `未预期的请求: ${req.method} ${path}` }) };
    }
    const resolved = typeof handler === 'function' ? handler(req, calls) : handler;
    return {
      status: resolved.status ?? 200,
      body: resolved.body === undefined ? '' : JSON.stringify(resolved.body),
    };
  };
  return { transport, calls };
}

function makeClient(routes, options = {}) {
  const { transport, calls } = mockTransport(routes);
  const storage = options.storage ?? memoryStorage();
  const client = new SSOClient({
    baseUrl: BASE,
    clientId: CLIENT_ID,
    transport,
    storage,
    autoRelogin: false,
    ...options,
  });
  return { client, calls, storage };
}

const USER = {
  id: 'u1',
  username: 'wx_user',
  display_name: '微信用户',
  avatar_url: 'https://sso.example.com/uploads/a.png',
  email: '',
  phone: '',
  role: 'user',
};

const AUTHORIZED_BODY = {
  registered: true,
  authorized: true,
  access_token: 'at-1',
  refresh_token: 'rt-1',
  token_type: 'Bearer',
  expires_in: 900,
  unionid: 'unionid-1',
  user: USER,
};

test('login：已注册已授权 → 保存令牌并归一化结果', async () => {
  const { client, calls, storage } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
  });

  const result = await client.login({ code: 'wx-code' });

  assert.equal(result.status, 'authorized');
  assert.equal(result.accessToken, 'at-1');
  assert.equal(result.unionid, 'unionid-1');
  assert.equal(result.phoneBound, false);
  assert.equal(await client.isAuthenticated(), true);

  // 请求体必须使用后端约定的 snake_case 字段。
  const sent = JSON.parse(calls[0].body);
  assert.deepEqual(sent, { client_id: CLIENT_ID, code: 'wx-code' });
  assert.equal(calls[0].url, `${BASE}/api/miniapp/login`);

  // 令牌已持久化。
  const persisted = JSON.parse(await storage.get(`sso_tokens:${CLIENT_ID}`));
  assert.equal(persisted.accessToken, 'at-1');
  assert.ok(persisted.expiresAt > Date.now());
});

test('login：机密客户端会带上 client_secret', async () => {
  const { client, calls } = makeClient(
    { 'POST /api/miniapp/login': { body: AUTHORIZED_BODY } },
    { clientSecret: 'shhh' },
  );
  await client.login({ code: 'c' });
  assert.equal(JSON.parse(calls[0].body).client_secret, 'shhh');
});

test('login：未注册 → 返回绑定引导，不保存令牌', async () => {
  const { client } = makeClient({
    'POST /api/miniapp/login': {
      body: {
        registered: false,
        authorized: false,
        temp_token: 'tt-1',
        bind_url: 'https://sso.example.com/social-bind?temp_token=tt-1',
      },
    },
  });

  const result = await client.login({ code: 'c' });
  assert.equal(result.status, 'unregistered');
  assert.equal(result.tempToken, 'tt-1');
  assert.match(result.bindUrl, /social-bind/);
  assert.equal(await client.isAuthenticated(), false);
});

test('login：已注册未授权 → 返回授权页地址', async () => {
  const { client } = makeClient({
    'POST /api/miniapp/login': {
      body: {
        registered: true,
        authorized: false,
        user_id: 'u1',
        consent_token: 'ct-1',
        consent_url: 'https://sso.example.com/consent?consent_token=ct-1',
      },
    },
  });

  const result = await client.login({ code: 'c' });
  assert.equal(result.status, 'unauthorized');
  assert.equal(result.consentToken, 'ct-1');
  assert.match(result.consentUrl, /consent/);
});

test('login：携带 phoneCode → 透传 phone_code 并回报绑定结果', async () => {
  const { client, calls } = makeClient({
    'POST /api/miniapp/login': {
      body: { ...AUTHORIZED_BODY, phone_bound: true, phone: '13800001111' },
    },
  });

  const result = await client.login({ code: 'c', phoneCode: 'pc', nickname: '小明' });
  assert.equal(result.phoneBound, true);
  assert.equal(result.phone, '13800001111');

  const sent = JSON.parse(calls[0].body);
  assert.equal(sent.phone_code, 'pc');
  assert.equal(sent.nickname, '小明');
});

test('onLoginState 回调会被触发', async () => {
  const seen = [];
  const { client } = makeClient(
    { 'POST /api/miniapp/login': { body: AUTHORIZED_BODY } },
    { onLoginState: (r) => seen.push(r.status) },
  );
  await client.login({ code: 'c' });
  assert.deepEqual(seen, ['authorized']);
});

test('getProfile / updateProfile：自动附加 Bearer 并做字段映射', async () => {
  const { client, calls } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
    'GET /api/user/profile': { body: USER },
    'PUT /api/user/profile': (req) => {
      const body = JSON.parse(req.body);
      return { body: { ...USER, username: body.username, display_name: body.display_name } };
    },
  });

  await client.login({ code: 'c' });
  const profile = await client.getProfile();
  assert.equal(profile.id, 'u1');
  assert.equal(calls[1].headers.Authorization, 'Bearer at-1');

  const updated = await client.updateProfile({ username: 'new_name', displayName: '新昵称' });
  assert.equal(updated.username, 'new_name');
  const putBody = JSON.parse(calls[2].body);
  assert.deepEqual(putBody, { username: 'new_name', display_name: '新昵称' });

  // 本地缓存的用户资料应同步刷新。
  const cached = await client.getCachedUser();
  assert.equal(cached.username, 'new_name');
});

test('bindPhone：提交 client_id + code，并同步缓存资料', async () => {
  const { client, calls } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
    'POST /api/miniapp/phone-bind': {
      body: { success: true, phone: '13900002222', phone_verified: true, message: '手机号绑定成功' },
    },
  });

  await client.login({ code: 'c' });
  const result = await client.bindPhone('phone-code');

  assert.deepEqual(result, {
    success: true,
    phone: '13900002222',
    phoneVerified: true,
    message: '手机号绑定成功',
  });
  assert.deepEqual(JSON.parse(calls[1].body), { client_id: CLIENT_ID, code: 'phone-code' });
  assert.equal(calls[1].headers.Authorization, 'Bearer at-1');

  const cached = await client.getCachedUser();
  assert.equal(cached.phone, '13900002222');
  assert.equal(cached.phone_verified, true);
});

test('手机号被占用：409 映射为 SSOError', async () => {
  const { client } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
    'POST /api/miniapp/phone-bind': { status: 409, body: { error: '该手机号已被其他账号绑定，无法重复绑定' } },
  });

  await client.login({ code: 'c' });
  await assert.rejects(
    () => client.bindPhone('phone-code'),
    (err) => {
      assert.ok(err instanceof SSOError);
      assert.equal(err.status, 409);
      assert.match(err.message, /已被其他账号绑定/);
      return true;
    },
  );
});

test('令牌过期：请求前自动刷新，且刷新只发生一次', async () => {
  const storage = memoryStorage();
  await storage.set(
    `sso_tokens:${CLIENT_ID}`,
    JSON.stringify({ accessToken: 'old-at', refreshToken: 'rt-1', expiresAt: Date.now() - 1000, user: USER }),
  );

  let refreshCount = 0;
  const { client, calls } = makeClient(
    {
      'GET /api/user/profile': { body: USER },
      'POST /api/oauth/token': () => {
        refreshCount += 1;
        return { body: { access_token: 'new-at', refresh_token: 'rt-2', expires_in: 900 } };
      },
    },
    { storage },
  );

  // 并发两次请求：刷新必须单飞。
  const [a, b] = await Promise.all([client.getProfile(), client.getProfile()]);
  assert.equal(a.id, 'u1');
  assert.equal(b.id, 'u1');
  assert.equal(refreshCount, 1, '并发请求应只触发一次刷新');

  const refreshCall = calls.find((c) => c.url.endsWith('/api/oauth/token'));
  assert.match(refreshCall.headers['Content-Type'], /x-www-form-urlencoded/);
  assert.match(refreshCall.body, /grant_type=refresh_token/);
  assert.match(refreshCall.body, /refresh_token=rt-1/);

  const persisted = JSON.parse(await storage.get(`sso_tokens:${CLIENT_ID}`));
  assert.equal(persisted.accessToken, 'new-at');
  assert.equal(persisted.refreshToken, 'rt-2', 'refresh_token 轮换后必须持久化');
});

test('401：刷新后自动重试一次', async () => {
  let profileHits = 0;
  const { client, calls } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
    'GET /api/user/profile': () => {
      profileHits += 1;
      return profileHits === 1 ? { status: 401, body: { error: 'unauthorized' } } : { body: USER };
    },
    'POST /api/oauth/token': { body: { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 900 } },
  });

  await client.login({ code: 'c' });
  const profile = await client.getProfile();

  assert.equal(profileHits, 2, '应在刷新后重试');
  assert.equal(profile.id, 'u1');
  const authHeaders = calls.filter((c) => c.url.endsWith('/api/user/profile')).map((c) => c.headers.Authorization);
  assert.deepEqual(authHeaders, ['Bearer at-1', 'Bearer at-2']);
});

test('刷新失败：清空本地令牌并抛出 401', async () => {
  const storage = memoryStorage();
  await storage.set(
    `sso_tokens:${CLIENT_ID}`,
    JSON.stringify({ accessToken: 'old-at', refreshToken: 'rt-bad', expiresAt: Date.now() - 1000 }),
  );

  const { client } = makeClient(
    {
      'GET /api/user/profile': { status: 401, body: { error: 'unauthorized' } },
      'POST /api/oauth/token': { status: 400, body: { error: 'invalid_grant', error_description: 'token reuse detected' } },
    },
    { storage },
  );

  await assert.rejects(() => client.getProfile(), (err) => err instanceof SSOError && err.status === 401);
  assert.equal(await storage.get(`sso_tokens:${CLIENT_ID}`), null, '刷新失败必须清空令牌');
  assert.equal(await client.isAuthenticated(), false);
});

test('logout：调用服务端登出并清空本地状态', async () => {
  const { client, calls } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
    'POST /api/auth/logout': { body: { message: 'ok' } },
  });

  await client.login({ code: 'c' });
  await client.logout();

  assert.ok(calls.some((c) => c.url.endsWith('/api/auth/logout')));
  assert.equal(await client.isAuthenticated(), false);
});

test('未登录调用受保护接口 → 抛出 401 而不是静默失败', async () => {
  const { client } = makeClient({
    'GET /api/user/profile': { status: 401, body: { error: 'unauthorized' } },
  });
  await assert.rejects(
    () => client.getProfile(),
    (err) => err instanceof SSOError && err.status === 401,
  );
});

test('uploadAvatar：传输层不支持上传时给出明确错误', async () => {
  const { client } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
  });
  await client.login({ code: 'c' });
  await assert.rejects(() => client.uploadAvatar('/tmp/a.png'), /不支持文件上传/);
});

test('uploadAvatar：支持上传时附带 Bearer 与 avatar 字段名', async () => {
  const uploads = [];
  const { transport, calls } = mockTransport({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
  });
  transport.upload = async (req) => {
    uploads.push(req);
    return { status: 200, body: JSON.stringify({ avatar_url: 'https://sso.example.com/uploads/new.png' }) };
  };

  const client = new SSOClient({
    baseUrl: BASE,
    clientId: CLIENT_ID,
    transport,
    storage: memoryStorage(),
    autoRelogin: false,
  });
  await client.login({ code: 'c' });
  const res = await client.uploadAvatar('/tmp/avatar.png');

  assert.equal(res.avatar_url, 'https://sso.example.com/uploads/new.png');
  assert.equal(uploads[0].name, 'avatar');
  assert.equal(uploads[0].filePath, '/tmp/avatar.png');
  assert.equal(uploads[0].headers.Authorization, 'Bearer at-1');
  const cached = await client.getCachedUser();
  assert.equal(cached.avatar_url, 'https://sso.example.com/uploads/new.png');
  assert.ok(calls.length >= 1);
});

test('getSessions：兼容数组与 { sessions } 两种返回结构', async () => {
  const sessions = [{ id: 's1', ip_address: '1.2.3.4', user_agent: 'wx', created_at: '', last_active_at: '', expires_at: '' }];
  const { client: c1 } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
    'GET /api/user/sessions': { body: { sessions } },
  });
  await c1.login({ code: 'c' });
  assert.deepEqual(await c1.getSessions(), sessions);

  const { client: c2 } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
    'GET /api/user/sessions': { body: sessions },
  });
  await c2.login({ code: 'c' });
  assert.deepEqual(await c2.getSessions(), sessions);
});

test('多应用共存：令牌按 clientId 隔离存储', async () => {
  const storage = memoryStorage();
  const { transport } = mockTransport({ 'POST /api/miniapp/login': { body: AUTHORIZED_BODY } });

  const a = new SSOClient({ baseUrl: BASE, clientId: 'app-a', transport, storage, autoRelogin: false });
  const b = new SSOClient({ baseUrl: BASE, clientId: 'app-b', transport, storage, autoRelogin: false });

  await a.login({ code: 'c' });
  assert.equal(await a.isAuthenticated(), true);
  assert.equal(await b.isAuthenticated(), false);
  assert.notEqual(await storage.get('sso_tokens:app-a'), null);
  assert.equal(await storage.get('sso_tokens:app-b'), null);
});

test('接口安全签名：业务接口调用自动附加 X-Timestamp, X-Nonce, X-Signature', async () => {
  const { client, calls } = makeClient({
    'POST /api/miniapp/login': { body: AUTHORIZED_BODY },
    'PUT /api/user/profile': { body: { ...USER, display_name: '新昵称' } },
  });
  await client.login({ code: 'c' });
  await client.updateProfile({ displayName: '新昵称' });

  const updateCall = calls.find((c) => c.url.includes('/api/user/profile'));
  assert.ok(updateCall, '应发起更新资料请求');
  assert.ok(updateCall.headers['X-Timestamp'], '应包含 X-Timestamp');
  assert.ok(updateCall.headers['X-Nonce'], '应包含 X-Nonce');
  assert.ok(updateCall.headers['X-Signature'], '应包含 X-Signature');
  assert.ok(updateCall.headers['X-Body-Hash'], '应包含 X-Body-Hash');
});

test('原生绑定与授权：bindExist、bindNew、consent 流程', async () => {
  const { client, calls } = makeClient({
    'POST /api/social/bind-exist': {
      body: {
        access_token: 'at-bind-1',
        refresh_token: 'rt-bind-1',
        expires_in: 3600,
        user: { ...USER, username: 'bound_user' },
      },
    },
    'GET /api/oauth/consent?consent_token=ct-1': {
      body: {
        client_id: CLIENT_ID,
        client_name: '城市出行',
        scopes: [{ scope: 'openid', description: '基础身份' }],
      },
    },
    'POST /api/oauth/consent/approve': { body: { success: true } },
  });

  // 测试 bindExist 原生绑定已有账号
  const bindRes = await client.bindExist({
    tempToken: 'tt-1',
    identifier: 'bound_user',
    password: 'password123',
  });
  assert.equal(bindRes.status, 'authorized');
  assert.equal(bindRes.accessToken, 'at-bind-1');
  assert.equal(await client.isAuthenticated(), true);

  // 测试获取授权信息与确认授权
  const consentInfo = await client.getConsentInfo('ct-1');
  assert.equal(consentInfo.client_name, '城市出行');
  await client.approveConsent({ consentToken: 'ct-1' });

  const approveCall = calls.find((c) => c.url.includes('/api/oauth/consent/approve'));
  assert.ok(approveCall, '应发起授权同意请求');
});
