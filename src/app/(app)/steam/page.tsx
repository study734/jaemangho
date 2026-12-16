import { GAME_RECOMMENDATIONS_ENABLED, GAME_RECOMMENDATIONS_PAUSED } from '@/lib/friend-features';
import { SteamGames } from '@/features/steam';

export default async function SteamPage({ searchParams }: { searchParams: Promise<{ q?: string; 'steam-link'?: string }> }) {
  const { q, 'steam-link': linkResult } = await searchParams;
  return <SteamGames recommendationNotice={GAME_RECOMMENDATIONS_ENABLED ? undefined : GAME_RECOMMENDATIONS_PAUSED} key={q ?? ''} initialQuery={typeof q === 'string' ? q.slice(0, 120) : ''}
    linkResult={typeof linkResult === 'string' ? linkResult : undefined} />;
}
