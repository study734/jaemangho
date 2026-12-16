import { expect, it } from 'vitest';
import { tick } from './tick.mjs';
import worker, { OperationsRunner, runSummary } from './worker.mjs';
const webhook = 'https://discord.com/api/webhooks/123456789012345678/token';
function requests({ failure = false, databaseFailure = false, domainFailure = false, badSecret = false, notificationFailure = false, recoveryFailure = false, redirectAt } = {}) {
  const calls = [];
  return { calls, fetchFn: async (input, init) => {
    const url = new URL(input); calls.push({ url, init });
    if (init.redirect === 'error') throw new TypeError('Invalid redirect value in workerd');
    expect(init.redirect).toBe('manual');
    if (url.pathname === redirectAt || redirectAt === 'webhook' && url.hostname === 'discord.com') return new Response(null, { status: 302, headers: { Location: 'https://attacker.example/redirect' } });
    if (url.hostname === 'discord.com') return new Response(null, { status: notificationFailure ? 503 : 204 });
    if (url.pathname === '/api/health/live') {
      expect(init.headers.Authorization).toBeUndefined();
      return Response.json({ ok: !failure && !(domainFailure && url.hostname === 'www.jaemangho.shop'), kind: 'liveness' });
    }
    expect(url.hostname).toBe('jaemangho.vercel.app');
    if (url.pathname === '/api/health') { expect(init.headers.Authorization).toBeUndefined(); return Response.json({ ok: !databaseFailure }); }
    expect(init.headers.Authorization).toBe('Bearer test-secret');
    if (badSecret) return new Response(null, { status: 401 });
    if (url.pathname === '/api/cron/recovery') { if (recoveryFailure) throw new Error('timeout'); return Response.json({ recovery: 'waiting' }); }
    return Response.json({ skipped: false, active: 0 });
  } };
}
it('정상 실행과 복구 대기는 조용히 기록한다', async () => {
  const f = requests(); const result = await tick({ secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 1 });
  expect(result.status).toBe('healthy'); expect(result.recovery).toBe('waiting'); expect(f.calls).toHaveLength(5); expect(JSON.stringify(result)).not.toContain('test-secret');
});
it('무료 예산에 의한 복구 중단은 실행기 장애로 오인하지 않는다', async () => {
  const f = requests();
  const fetchFn = (url, init) => new URL(url).pathname === '/api/cron/recovery'
    ? Promise.resolve(Response.json({ recovery: 'budget_paused' })) : f.fetchFn(url, init);
  const result = await tick({ secret: 'test-secret', webhook, fetchFn, now: 1 });
  expect(result.status).toBe('healthy'); expect(result.recovery).toBe('budget_paused');
  expect(f.calls.some(call => call.url.hostname === 'discord.com')).toBe(false);
});
it('10분 지속 장애·중복 방지·정상화 알림을 기록한다', async () => {
  const f = requests({ failure: true }); let state = await tick({ secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 1 });
  expect(f.calls.filter(c => c.url.hostname === 'discord.com')).toHaveLength(0);
  state = await tick({ state, secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 600001 });
  state = await tick({ state, secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 900001 });
  expect(f.calls.filter(c => c.url.hostname === 'discord.com')).toHaveLength(1);
  const normal = requests(); state = await tick({ state, secret: 'test-secret', webhook, fetchFn: normal.fetchFn, now: 1200001 });
  expect(state.notified).toBe('healthy'); expect(normal.calls.filter(c => c.url.hostname === 'discord.com')).toHaveLength(1);
});
it('복구 요청 실패 뒤에도 점검하며 인증 오류는 즉시 개입을 알린다', async () => {
  const f = requests({ recoveryFailure: true }); expect((await tick({ secret: 'test-secret', webhook, fetchFn: f.fetchFn })).status).toBe('execution'); expect(f.calls.at(-1).url.pathname).toBe('/api/cron/ops');
  const auth = requests({ badSecret: true }); expect((await tick({ secret: 'test-secret', webhook, fetchFn: auth.fetchFn })).notified).toBe('configuration');
});
it('외부 웹훅으로 비밀값을 전달하지 않는다', async () => {
  const f = requests(); const result = await tick({ webhook: 'https://attacker.example', fetchFn: f.fetchFn }); expect(result.notificationFailed).toBe(true); expect(f.calls).toHaveLength(2);
  expect(f.calls.every(c => c.init.headers.Authorization === undefined)).toBe(true);
});
it('공개 접근과 동시 실행을 차단한다', async () => {
  expect((await worker.fetch(new Request('https://runner.example'))).status).toBe(404);
  const data = new Map([['lease', Date.now() + 60000]]);
  const storage = { get: async key => data.get(key), put: async (key, value) => data.set(key, value), delete: async key => data.delete(key), transaction: async fn => fn(storage) };
  const runner = new OperationsRunner({ storage }, {});
  expect((await runner.fetch(new Request('https://internal/tick', { method: 'POST' }))).status).toBe(409);
});

it.each([['/api/health/live', 'unavailable'], ['/api/health', 'database_unavailable'], ['/api/cron/recovery', 'execution'], ['/api/cron/ops', 'execution']])('운영 API 리디렉션을 따라가지 않는다: %s', async (redirectAt, status) => {
  const f = requests({ redirectAt });
  const result = await tick({ secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 1 });
  expect(result.status).toBe(status);
  expect(f.calls.every(c => ['jaemangho.vercel.app', 'www.jaemangho.shop'].includes(c.url.hostname))).toBe(true);
  if (redirectAt === '/api/cron/recovery') expect(f.calls.at(-1).url.pathname).toBe('/api/cron/ops');
});

it('5분 실행은 DB를 깨우지 않고 다음 30분 구간에서만 점검·복구한다', async () => {
  const f = requests();
  let state = await tick({ secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 1 });
  for (const now of [300001, 600001, 900001, 1200001, 1500001]) {
    state = await tick({ state, secret: 'test-secret', webhook, fetchFn: f.fetchFn, now });
    expect(state.status).toBe('healthy'); expect(state.operations.checkedAt).toBe(1);
  }
  expect(f.calls.filter(c => c.url.pathname === '/api/health')).toHaveLength(1);
  state = await tick({ state, secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 1800001 });
  expect(state.operations.checkedAt).toBe(1800001);
  expect(f.calls.filter(c => c.url.pathname === '/api/cron/recovery')).toHaveLength(2);
});

it('사용자 도메인만 실패해도 복구 요청은 기본 주소에서 계속 실행하고 별도 알린다', async () => {
  const f = requests({ domainFailure: true });
  let state = await tick({ secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 1 });
  expect(state.status).toBe('domain_unavailable'); expect(state.recovery).toBe('waiting');
  state = await tick({ state, secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 600001 });
  expect(state.notified).toBe('domain_unavailable');
  expect(f.calls.filter(c => c.url.hostname === 'www.jaemangho.shop').every(c => !c.init.headers.Authorization)).toBe(true);
});

it('DB 장애는 5분마다 재확인하고 정상 liveness로 해제하지 않는다', async () => {
  const broken = requests({ databaseFailure: true });
  let state = await tick({ secret: 'test-secret', webhook, fetchFn: broken.fetchFn, now: 1 });
  state = await tick({ state, secret: 'test-secret', webhook, fetchFn: broken.fetchFn, now: 300001 });
  state = await tick({ state, secret: 'test-secret', webhook, fetchFn: broken.fetchFn, now: 600001 });
  expect(state.notified).toBe('database_unavailable');
  expect(broken.calls.filter(c => c.url.pathname === '/api/health')).toHaveLength(3);
  const normal = requests();
  state = await tick({ state, secret: 'test-secret', webhook, fetchFn: normal.fetchFn, now: 900001 });
  expect(state.status).toBe('healthy'); expect(state.notified).toBe('healthy');
});

it('이전 버전 상태와 시계 역행에서도 전체 DB 점검부터 시작한다', async () => {
  const f = requests();
  const migrated = await tick({ state: { status: 'healthy', checkedAt: 100 }, secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 200 });
  const result = await tick({ state: migrated, secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 1 });
  expect(result.operations.checkedAt).toBe(1);
  expect(f.calls.filter(c => c.url.pathname === '/api/health')).toHaveLength(2);
});
it('알림 웹훅 리디렉션은 전달 실패로 남기고 외부로 따라가지 않는다', async () => {
  const f = requests({ failure: true, redirectAt: 'webhook' });
  const state = await tick({ secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 1 });
  const result = await tick({ state, secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 600001 });
  expect(result.notificationFailed).toBe(true); expect(result.notified).toBe('healthy');
  expect(f.calls.some(c => c.url.hostname === 'attacker.example')).toBe(false);
  const notification = f.calls.find(c => c.url.hostname === 'discord.com');
  expect(notification.init.headers.Authorization).toBeUndefined();
});

it('실행 요약 로그는 허용한 상태 필드만 남기고 비밀값·웹훅 주소를 담지 않는다', async () => {
  const f = requests({ badSecret: true });
  const state = await tick({ secret: 'test-secret', webhook, fetchFn: f.fetchFn, now: 1 });
  const line = JSON.stringify(runSummary({ ...state, secret: 'test-secret', webhook }));
  expect(JSON.parse(line)).toMatchObject({ event: 'ops-runner.tick', status: state.status, notificationFailed: false });
  expect(line).not.toContain('test-secret');
  expect(line).not.toContain('discord.com');
});

// Worker가 백업 조회에 쓰는 GitHub 응답만 가짜 데이터로 대체한다.
function backupRequests(modes) {
  const f = requests();
  const start = Date.parse('2026-12-12T18:40:00Z');
  const artifact = (prefix, id) => ({ name: `${prefix}-${id}`, created_at: new Date(start).toISOString(), expired: false, workflow_run: { head_branch: 'main', id } });
  let inspections = 0;
  let mode;
  const fetchFn = async (input, init) => {
    const url = new URL(input);
    if (url.hostname !== 'api.github.com') return f.fetchFn(input, init);
    if (url.pathname.endsWith('/artifacts')) {
      mode = modes[inspections++];
      if (mode === 'error') return new Response(null, { status: 429 });
      return Response.json({ artifacts: mode === 'stale' ? [] : [artifact('production-backup', 1), ...(mode === 'restore-stale' ? [] : [artifact('restore-verification', 2)])] });
    }
    const workflow = url.pathname.endsWith('/1') ? 'production-backup' : 'production-restore-check';
    return Response.json({ path: `.github/workflows/${workflow}.yml`, head_branch: 'main', head_repository: { full_name: 'study734/jaemangho' }, event: 'schedule', conclusion: 'success' });
  };
  return {
    inspect: (minutes, state) => tick({ state, secret: 'test-secret', webhook, fetchFn, now: start + minutes * 60_000, backupEnabled: true }),
    messages: () => f.calls.filter(c => c.url.hostname === 'discord.com').map(c => JSON.parse(c.init.body).content),
    inspections: () => inspections,
  };
}

it('백업 조회가 첫 재시도에 성공하면 경보와 정상화 알림을 모두 생략한다', async () => {
  const f = backupRequests(['error', 'healthy']);
  let state = await f.inspect(0);
  expect(state.status).toBe('backup_inspection_failed');
  for (const minute of [5, 10]) state = await f.inspect(minute, state);
  expect(f.inspections()).toBe(1);
  expect(f.messages()).toEqual([]);
  state = await f.inspect(15, state);
  expect(f.inspections()).toBe(2);
  expect(state.status).toBe('healthy');
  expect(f.messages()).toEqual([]);
});

it('백업 조회가 두 번 실패하고 정상화돼도 로그만 남긴다', async () => {
  const f = backupRequests(['error', 'error', 'healthy']);
  let state = await f.inspect(0);
  state = await f.inspect(10, state);
  expect(f.messages()).toEqual([]);
  state = await f.inspect(15, state);
  expect(f.inspections()).toBe(2);
  expect(runSummary(state)).toMatchObject({ status: 'backup_inspection_failed', backups: 'backup_inspection_failed', notified: 'healthy' });
  state = await f.inspect(20, state);
  expect(f.messages()).toEqual([]);
  state = await f.inspect(30, state);
  expect(state.status).toBe('healthy');
  expect(f.messages()).toEqual([]);
});

it('기존 버전에서 전송한 조회 오류를 불러와도 복구 메시지를 다시 보내지 않는다', async () => {
  const f = backupRequests(['healthy']);
  const state = await f.inspect(0, { status: 'backup_inspection_failed', notified: 'backup_inspection_failed' });
  expect(state).toMatchObject({ status: 'healthy', notified: 'healthy', notificationFailed: false });
  expect(f.messages()).toEqual([]);
});

it('설정되지 않은 웹훅이 정상 상태를 바꾸지 않는다', async () => {
  const f = requests();
  const state = await tick({ secret: 'test-secret', fetchFn: f.fetchFn, now: 1 });
  expect(runSummary(state)).toMatchObject({ status: 'healthy', notificationConfigured: false, notificationFailed: false });
});

it('잘못된 웹훅은 장애를 가리지 않고 실제 통지 시점에만 전송 실패로 남긴다', async () => {
  const f = requests({ failure: true });
  const args = { secret: 'test-secret', webhook: 'invalid', fetchFn: f.fetchFn };
  let state = await tick({ ...args, now: 1 });
  expect(state).toMatchObject({ status: 'unavailable', notificationFailed: false });
  state = await tick({ ...args, state, now: 600001 });
  expect(runSummary(state)).toMatchObject({ status: 'unavailable', notificationConfigured: false, notificationFailed: true });
  expect(state.notified).toBe('healthy');
  expect(f.calls.every(c => c.url.hostname !== 'discord.com')).toBe(true);
});

it.each([['stale', 'backup_stale'], ['restore-stale', 'restore_stale']])('조회로 확인된 %s는 기존 10분 기준으로 한 번 알린다', async (mode, status) => {
  const f = backupRequests([mode]);
  let state = await f.inspect(0);
  expect(state.status).toBe(status);
  expect(f.messages()).toEqual([]);
  state = await f.inspect(10, state);
  await f.inspect(15, state);
  expect(f.messages()).toHaveLength(1);
  expect(f.messages()[0]).toContain(status);
});

it('채팅 복구가 필요 없는 응답에서도 운영 점검을 계속한다', async () => {
  const fixture = requests();
  const fetchFn = (url, init) => new URL(url).pathname === '/api/cron/recovery'
    ? Promise.resolve(Response.json({ recovery: 'not_needed' })) : fixture.fetchFn(url, init);
  const result = await tick({ secret: 'test-secret', webhook, fetchFn, now: 1 });
  expect(result).toMatchObject({ status: 'healthy', recovery: 'not_needed', notificationFailed: false });
  expect(fixture.calls.at(-1).url.pathname).toBe('/api/cron/ops');
  expect(fixture.calls.some(({ url }) => url.hostname === 'discord.com')).toBe(false);
});
