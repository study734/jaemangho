import { expect, it, vi } from 'vitest';
import { db } from '../db';
import { recordAwards } from './awards';
import { postWeeklyAwards } from './award-post';
import { recordDailyActivity } from './daily-activity';
import { recordHighlights } from './highlights';
import { syncChat } from './sync';

vi.mock('../db', () => ({ db: vi.fn() }));
vi.mock('./awards', () => ({ recordAwards: vi.fn().mockResolvedValue('2026-11-02') }));
vi.mock('./award-post', () => ({ postWeeklyAwards: vi.fn() }));
vi.mock('./daily-activity', () => ({ recordDailyActivity: vi.fn().mockResolvedValue(undefined) }));
vi.mock('./highlights', () => ({ recordHighlights: vi.fn().mockResolvedValue(undefined) }));

it('completes a chat sync without calculating awards or posting to Discord', async () => {
  vi.mocked(db).mockResolvedValue(vi.fn().mockResolvedValue([]) as Awaited<ReturnType<typeof db>>);
  const fetchFn = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([{ id: 'fixture-channel', name: '⛵잡담', type: 0 }]))
    .mockResolvedValueOnce(Response.json([]));
  expect(await syncChat({ token: 'fixture', guildId: 'fixture', fetchFn })).toMatchObject({ completedChannels: 1, rateLimited: false });
  expect(recordAwards).not.toHaveBeenCalled();
  expect(postWeeklyAwards).not.toHaveBeenCalled();
  expect(fetchFn).toHaveBeenCalledTimes(2);
  expect(recordHighlights).toHaveBeenCalledTimes(1);
  expect(recordDailyActivity).toHaveBeenCalledTimes(1);
});
