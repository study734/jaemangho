export const AUTOMATIC_CHAT_SYNC_ENABLED: boolean = false;
export const GAME_RECOMMENDATIONS_ENABLED: boolean = false;
export const WEEKLY_AWARDS_ENABLED: boolean = false;

export const GAME_RECOMMENDATIONS_PAUSED = '게임추천을 중단했어요.';
export const WEEKLY_AWARDS_PAUSED = '새 시상식 계산과 게시를 중단했어요.';

export function recommendationUnavailable() {
  return Response.json({ error: GAME_RECOMMENDATIONS_PAUSED, code: 'game_recommendations_paused' }, {
    status: 503, headers: { 'Cache-Control': 'no-store' },
  });
}
