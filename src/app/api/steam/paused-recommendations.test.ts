import { expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { requireUser } from '@/server/viewer';
import { requireSteamUser } from '@/server/steam/consent';
import { getSteamActivitySettings, requestSteamActivity } from '@/server/activity/steam-consent';
import { beginSteamLink, finishSteamLink } from '@/server/activity/steam-openid';
import { findMissions } from '@/server/steam/missions';
import { recommendGames } from '@/server/steam/recommendations';
import { runSteamCollection } from '@/server/activity/steam-collection';
import { after } from 'next/server';
import { GET as recommendations } from './recommendations/route';
import { GET as missions } from './missions/route';
import { GET as start } from './activity/start/route';
import { GET as callback } from './activity/callback/route';
import { GET as activity } from './activity/route';
import { PUT as taste } from './taste/route';

vi.mock('next/server', async original => ({ ...await original<typeof import('next/server')>(), after: vi.fn() }));
vi.mock('@/server/http', () => ({}));
vi.mock('@/server/steam/client', () => ({}));
vi.mock('@/server/steam/tastes', () => ({}));
vi.mock('@/server/steam/roster', () => ({}));
vi.mock('@/server/steam/catalog', () => ({}));
vi.mock('@/domain/steam-personal', () => ({}));
vi.mock('@/server/diagnostics', () => ({}));
vi.mock('@/server/viewer', () => ({ requireUser: vi.fn() }));
vi.mock('@/server/steam/consent', () => ({ requireSteamUser: vi.fn(), hasSteamConsent: vi.fn() }));
vi.mock('@/server/steam/recommendations', () => ({ recommendGames: vi.fn() }));
vi.mock('@/server/steam/missions', () => ({ findMissions: vi.fn() }));
vi.mock('@/server/activity/steam-openid', () => ({ beginSteamLink: vi.fn(), finishSteamLink: vi.fn() }));
vi.mock('@/server/activity/steam-collection', () => ({ runSteamCollection: vi.fn() }));
vi.mock('@/server/activity/steam-consent', () => ({ getSteamActivitySettings: vi.fn(), requestSteamActivity: vi.fn() }));

it('stops old recommendation requests and onboarding before access checks or upstream work', async () => {
  const request = new NextRequest('https://example.test/?from=connect');
  for (const handler of [recommendations, missions, start, callback, taste]) {
    const response = await handler(request);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'game_recommendations_paused' });
  }
  for (const work of [requireUser, requireSteamUser, recommendGames, findMissions, beginSteamLink, finishSteamLink, after]) {
    expect(work).not.toHaveBeenCalled();
  }
});

it('reads activity settings without starting or enrolling a collection', async () => {
  vi.mocked(requireUser).mockResolvedValue({ id: 'fixture', name: 'Fixture', isAdmin: false });
  const settings = { storageCountry: 'fixture', noticeVersion: 'v1',
    accounts: [{ steamId: '76561190000000001' }],
  } as unknown as Awaited<ReturnType<typeof getSteamActivitySettings>>;
  vi.mocked(getSteamActivitySettings).mockResolvedValue(settings);
  expect(await (await activity()).json()).toEqual(settings);
  expect(requestSteamActivity).not.toHaveBeenCalled();
  expect(after).not.toHaveBeenCalled();
  expect(runSteamCollection).not.toHaveBeenCalled();
});
