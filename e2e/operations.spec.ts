import { cleanup, createUser, db, expect, loginAs, test } from './fixtures';
import { mkdir } from 'node:fs/promises';
import type { AutomationEvidence } from '../src/lib/automation-status';

const automationEvidence = (): AutomationEvidence => {
  const at = new Date().toISOString();
  const run = { id: 123, at, status: 'completed', conclusion: 'success' };
  return { checkedAt: at, workflows: {
    backup: { available: true, latest: run, lastSuccess: run, artifactPresent: true },
    restore: { available: true, latest: run, lastSuccess: run, artifactPresent: true },
    smoke: { available: true, latest: run, lastSuccess: run },
  }, artifacts: { available: true, bytes: 76_000_000, complete: true } };
};
test.beforeEach(async ({ page }) => {
  await cleanup();
  // 공급자 사용량은 외부 서비스를 호출하지 않고 정상 샘플로 준비한다.
  const at = new Date().toISOString();
  await db.query(`insert into ops_usage (id, checked_at, sample, error_code, mode) values (1, $1, $2::jsonb, null, 'normal')
    on conflict (id) do update set checked_at = excluded.checked_at, sample = excluded.sample, error_code = null, mode = 'normal'`,
  [at, JSON.stringify({ at, periodStart: at, computeSeconds: 3600, transferBytes: 1000 })]);
  await page.route('**/api/admin/operations?resource=automation', route => route.fulfill({ json: automationEvidence() }));
});
test.afterAll(async () => { await cleanup(); await db.query('delete from ops_usage'); });

test('무료 사용량 보호는 예약 수집 중단과 최신 조회 실패를 구분해 알려준다', async ({ page, context }) => {
  await loginAs(context, await createUser('ops_usage', 'E2E예산보호', 'admin'));
  const snapshot = await (await context.request.get('/api/admin/operations')).json();
  const at = new Date().toISOString();
  await page.route('**/api/admin/operations', route => route.fulfill({ json: { ...snapshot, checkedAt: at, externalCheckedAt: at, alerts: [],
    usage: { checkedAt: at, sample: { at, periodStart: '2026-10-03T00:00:00Z', computeSeconds: 91 * 3600, transferBytes: 21000000 }, errorCode: 'neon_unavailable', stale: false, mode: 'paused' } } }));
  await page.goto('/admin');
  const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: '자동 운영 보호와 무료 용량', exact: true }) });
  await expect(panel).toContainText('예약 수집 중단');
  await expect(panel).toContainText('91.00 / 100 CU-hour');
  await expect(panel).toContainText('최신 사용량 확인 불가');
  await expect(panel).toContainText('수동 수집·백업·장애 감시는 유지');
  await expect(page.getByRole('list', { name: '필요한 운영 조치' })).toContainText('무료 예산 보호로 예약 채팅 수집이 중단');
  await mkdir('output/playwright', { recursive: true });
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await panel.getByRole('heading', { name: 'Neon 예약 수집 예산', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `output/playwright/usage-protection-${width}.png` });
  }
});

test('운영자는 감시 공백과 채팅 중단 원인·다음 조치 및 Steam 세부 원인을 확인한다', async ({ page, context }) => {
  await loginAs(context, await createUser('ops_diagnosis', 'E2E운영진단', 'admin'));
  const snapshot = await (await context.request.get('/api/admin/operations')).json();
  const at = new Date().toISOString();
  const old = new Date(Date.now() - 3 * 3_600_000).toISOString();
  await page.route('**/api/admin/operations', route => route.fulfill({ json: {
    ...snapshot, checkedAt: at, externalCheckedAt: old, chatConfigured: true, alerts: [
      { key: 'chat.failed', title: '채팅 동기화 부분 완료: 수집 시간 예산 소진', severity: 'warning', active: true, firstSeen: at, resolvedAt: null, notificationError: null },
    ], jobs: [{ id: 'diagnosis', source: 'scheduled', status: 'partial', startedAt: old, finishedAt: at, errorCode: null,
      result: { channels: 1, messages: 5188, rateLimited: true, stopReasons: ['time_budget'], pages: 52, completedChannels: 0, durationMs: 50000, budgetMs: 50000, resumedFrom: 'previous', recoveryAttempt: 2, recoveryStartedAt: old, stage: 'complete' } }],
    steam: { ...snapshot.steam, errors: [{ at, endpoint: 'store/appdetails/620', code: 'http_429' }] },
  } }));
  await page.goto('/admin');
  const logs = page.getByRole('list', { name: '운영 로그', exact: true });
  await expect(logs).toContainText('사이트 장애를 뜻하지 않습니다');
  await expect(logs).toContainText('자동 채팅 복구 중단');
  await expect(page.getByRole('link', { name: '외부 점검 실행 기록' })).toHaveAttribute('href', /ops-monitor.yml$/);
  await mkdir('output/playwright', { recursive: true });
  await page.screenshot({ path: 'output/playwright/operations-overview.png', fullPage: true });
  await page.getByRole('button', { name: '연동 상태와 실행 기록 보기' }).click();
  await expect(page.getByRole('cell', { name: '자동 이어받기', exact: true })).toBeVisible();
  await expect(page.getByText('복구 상태:', { exact: true }).locator('..')).toContainText('자동 복구 2/6회');
  await expect(page.getByText('실행 ID: diagnosis', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('cell').filter({ hasText: '5188개 메시지' })).toContainText('수집 시간 예산 소진');
  await expect(page.getByRole('cell').filter({ hasText: '5188개 메시지' })).toContainText('완료 채널 0/1');
  await page.getByText('최근 Steam 오류', { exact: true }).click();
  await expect(page.getByText('Steam 호출 제한(429). 호출을 줄이고 잠시 후 재시도하세요.', { exact: true })).toBeVisible();
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('section').filter({ has: page.getByRole('heading', { name: '채팅 동기화', exact: true }) })
      .screenshot({ path: `output/playwright/chat-diagnosis-${width}.png` });
    await page.screenshot({ path: `output/playwright/operations-diagnosis-${width}.png`, fullPage: true });
  }
});

test('운영 로그는 오류·경고·복구를 구분하고 수준별로 필터링한다', async ({ page, context }) => {
  await loginAs(context, await createUser('ops_levels', 'E2E운영로그', 'admin'));
  const snapshot = await (await context.request.get('/api/admin/operations')).json();
  const at = new Date().toISOString();
  const alert = { firstSeen: at, resolvedAt: null, notificationError: null, active: true };
  await page.route('**/api/admin/operations', (route) => route.fulfill({ json: {
    ...snapshot, checkedAt: at, externalCheckedAt: at, alerts: [
      { ...alert, key: 'riot.key', title: 'Riot 인증 오류', severity: 'critical' },
      { ...alert, key: 'chat.failed', title: '채팅 동기화 부분 완료', severity: 'warning' },
      { ...alert, key: 'chat.stale', title: '채팅 동기화 지연', severity: 'warning', active: false, resolvedAt: at },
    ],
  } }));
  await page.goto('/admin');
  const logs = page.getByRole('list', { name: '운영 로그', exact: true });
  await expect(logs.getByRole('listitem')).toHaveCount(3);
  await expect(logs.getByRole('listitem').nth(0)).toContainText('Error · 오류');
  await expect(logs.getByRole('listitem').nth(2)).toContainText('Info · 정보');
  await expect(logs).toContainText('이전 경고가 해소');
  await page.getByRole('button', { name: 'Warning · 경고 1', exact: true }).click();
  await expect(logs.getByRole('listitem')).toHaveCount(1);
  await expect(logs).toContainText('채팅 동기화 부분 완료');
  await page.getByRole('button', { name: 'Info · 정보 1', exact: true }).click();
  await expect(logs).toContainText('복구');
  await page.getByRole('button', { name: '전체 3', exact: true }).click();
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(logs).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('운영 API는 관리자만 조회·조작할 수 있다', async ({ context }) => {
  expect((await context.request.get('/api/admin/operations')).status()).toBe(401);
  expect((await context.request.get('/api/admin/operations?resource=automation')).status()).toBe(401);
  await loginAs(context, await createUser('ops_user', 'E2E일반사용자'));
  expect((await context.request.get('/api/admin/operations')).status()).toBe(403);
  expect((await context.request.get('/api/admin/operations?resource=automation')).status()).toBe(403);
  expect((await context.request.post('/api/admin/operations?action=check')).status()).toBe(403);
});

test('개요에서 자동 보호의 실제 증거·실패·확인 불가와 비용 보호의 한계를 구분한다', async ({ page, context }) => {
  await loginAs(context, await createUser('ops_automation', 'E2E자동보호', 'admin'));
  const evidence = automationEvidence();
  evidence.workflows.backup.latest = { ...evidence.workflows.backup.latest!, conclusion: 'failure' };
  evidence.workflows.restore.available = false;
  evidence.workflows.restore.lastSuccess = null;
  evidence.artifacts.complete = false;
  evidence.artifacts.bytes = 410_000_000;
  await page.route('**/api/admin/operations?resource=automation', route => route.fulfill({ json: evidence }));
  await page.goto('/admin');
  const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: '자동 운영 보호와 무료 용량', exact: true }) });
  await expect(panel).toContainText('최근 실행 확인 필요');
  await expect(panel).toContainText('확인 불가');
  await expect(panel).toContainText('410.0 MB 이상');
  const actions = page.getByRole('list', { name: '필요한 운영 조치' });
  await expect(actions).toContainText('암호화 백업 · 최근 실행 확인 필요');
  await expect(actions).toContainText('보관 백업 복원 검증 · 확인 불가');
  await expect(actions).toContainText('저장소 보관량이 400MB 예산에 도달했습니다.');
  await expect(panel).toContainText('전체 인프라의 무료 한도를 보장하는 기능은 아닙니다.');
  await expect(panel.getByRole('link', { name: '암호화 백업 실행 확인' })).toHaveAttribute('href', /actions\/runs\/123$/);
  await expect(page.getByText('현재 DB 크기 (참고)', { exact: true })).toBeVisible();
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await panel.screenshot({ path: `output/playwright/automation-dashboard-${width}.png` });
    await page.screenshot({ path: `output/playwright/operations-dashboard-${width}.png`, fullPage: true });
  }
});

test('숨겨진 관리자 화면은 운영 폴링을 멈추고 다시 보이면 즉시 갱신한다', async ({ page, context }) => {
  await loginAs(context, await createUser('ops_visibility', 'E2E조회절약', 'admin'));
  const snapshot = await (await context.request.get('/api/admin/operations')).json();
  let count = 0;
  await page.route('**/api/admin/operations', route => { count++; return route.fulfill({ json: snapshot }); });
  await page.clock.install();
  await page.goto('/admin');
  await expect.poll(() => count).toBe(1);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.clock.fastForward(180_000);
  expect(count).toBe(1);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect.poll(() => count).toBe(2);
});

test('작업 결과는 건너뜀·실패·부분 완료·성공을 구분한다', async ({ page, context }) => {
  await loginAs(context, await createUser('ops_notices', 'E2E작업결과', 'admin'));
  const snapshot = await (await context.request.get('/api/admin/operations')).json();
  let reply = { status: 200, json: {} as Record<string, unknown> };
  await page.route('**/api/admin/operations**', route => route.fulfill(route.request().method() === 'POST'
    ? reply : { json: { ...snapshot, chatConfigured: true, jobs: [] } }));
  await page.goto('/admin');
  reply.json = { skipped: true };
  await page.getByRole('button', { name: '지금 점검' }).click();
  await expect(page.getByRole('status').filter({ hasText: '이번 요청은 실행하지 않았습니다.' })).toContainText('Warning · 경고');
  reply = { status: 500, json: { error: '점검 요청 실패' } };
  await page.getByRole('button', { name: '지금 점검' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '점검 요청 실패' })).toContainText('Error · 오류');
  await page.getByRole('button', { name: '연동 상태와 실행 기록 보기' }).click();
  await expect(page.getByRole('tab', { name: '연동', exact: true })).toHaveAttribute('aria-selected', 'true');
  page.on('dialog', dialog => dialog.accept());
  reply = { status: 200, json: { status: 'partial' } };
  await page.getByRole('button', { name: '동기화 재실행' }).click();
  await expect(page.getByRole('status').filter({ hasText: '일부만 완료되었습니다.' })).toContainText('Warning · 경고');
  reply.json = { status: 'success' };
  await page.getByRole('button', { name: '동기화 재실행' }).click();
  await expect(page.getByRole('status').filter({ hasText: '작업을 완료했습니다.' })).toContainText('Info · 정보');
});

test('상단 새로고침은 운영 현황을 갱신하고 설정 경고를 중복 집계하지 않는다', async ({ page, context }) => {
  await loginAs(context, await createUser('ops_refresh', 'E2E새로고침', 'admin'));
  const status = await (await context.request.get('/api/admin?resource=status')).json();
  const snapshot = await (await context.request.get('/api/admin/operations')).json();
  const at = new Date().toISOString();
  let delayed = false;
  await page.route('**/api/admin?resource=status', route => route.fulfill({ json: {
    ...status, envProblems: ['RIOT_API_KEY: 설정되지 않았습니다', 'DISCORD_GUILD_ID: 설정되지 않았습니다'],
  } }));
  await page.route('**/api/admin/operations', route => route.fulfill({ json: {
    ...snapshot, checkedAt: delayed ? null : at, externalCheckedAt: at, alerts: [{
      key: 'configuration', title: '환경변수 설정을 확인하세요.', severity: 'warning', active: true,
      firstSeen: at, resolvedAt: null, notificationError: null,
    }],
  } }));
  await page.goto('/admin');
  await expect(page.getByRole('tab', { name: '개요 · 확인 1건', exact: true })).toBeVisible();
  await expect(page.getByText('현황 조회:', { exact: false })).toContainText('한국 시간');
  delayed = true;
  await page.getByRole('button', { name: '새로고침', exact: true }).click();
  await expect(page.getByRole('tab', { name: '개요 · 확인 2건', exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: '운영 로그', exact: true })).toContainText('운영 점검 기록이 없습니다.');
  await page.getByRole('tab', { name: '사용자', exact: true }).click();
  await expect(page.getByText('로그인 이력 기준', { exact: false })).toBeVisible();
  await expect(page.getByText('등록된 소환사가 없습니다.', { exact: true })).toBeVisible();
});

test('운영 화면에서 점검·캐시 초기화·기간 선택·현황 내보내기와 작업 이력을 사용한다', async ({ page, context }) => {
  await loginAs(context, await createUser('ops_admin', 'E2E운영자', 'admin'));
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '운영 상태와 알림' })).toBeVisible();
  await page.getByRole('button', { name: '지금 점검' }).click();
  await expect(page.getByRole('status').filter({ hasText: '작업을 완료했습니다.' })).toBeVisible();

  await page.getByRole('tab', { name: '연동' }).click();
  await expect(page.getByRole('button', { name: '동기화 재실행' })).toBeDisabled();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Steam 캐시 비우기' }).click();

  await page.getByRole('tab', { name: '기록' }).click();
  await expect(page.getByRole('cell', { name: '운영 상태 점검', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Steam 캐시 비우기', exact: true }).first()).toBeVisible();

  await page.getByLabel('열람 통계 기간').selectOption('30');
  await expect(page.getByRole('heading', { name: '화면별 열람 (최근 30일)' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '통계를 불러오는 중입니다.' })).toHaveCount(0);
  expect((await context.request.get('/api/admin/operations?resource=views&days=8')).status()).toBe(400);
  expect((await context.request.get('/api/admin/operations?resource=views&end=2026-02-31')).status()).toBe(400);
  expect((await context.request.post('/api/admin/operations?action=sync')).status()).toBe(503);

  const exported = await context.request.get('/api/admin/operations?resource=export');
  expect(exported.status()).toBe(200);
  expect(exported.headers()['content-disposition']).toContain('attachment');
  const snapshot = await exported.json();
  expect(snapshot.operations.audit.some((a: { action: string }) => a.action === 'monitor.check')).toBe(true);
  expect(JSON.stringify(snapshot)).not.toContain('e2e_tok_ops_admin');
  expect((await db.query(`select result from ops_audit where actor_id = 'e2e_ops_admin' and action = 'snapshot.export' order by id desc limit 1`)).rows[0].result).toBe('success');
});

test('수동 동기화 성공 뒤 점검 실패는 복구 결과를 뒤집지 않고 확인 필요를 표시한다', async ({ page, context }) => {
  await loginAs(context, await createUser('ops_followup', 'E2E복구검증', 'admin'));
  const snapshot = await (await context.request.get('/api/admin/operations')).json();
  const calls: string[] = [];
  await page.route('**/api/admin/operations**', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { ...snapshot, chatConfigured: true, jobs: [] } });
    const action = new URL(route.request().url()).searchParams.get('action')!;
    calls.push(action);
    return route.fulfill(action === 'sync' ? { json: { status: 'success' } } : { status: 503, json: { error: '점검 실패' } });
  });
  await page.goto('/admin');
  await page.getByRole('button', { name: '연동 상태와 실행 기록 보기' }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: '동기화 재실행' }).click();
  const notice = page.getByRole('status').filter({ hasText: '동기화 결과는 저장됐지만' });
  await expect(notice).toContainText('Warning · 경고');
  expect(calls).toEqual(['sync', 'check']);
});
