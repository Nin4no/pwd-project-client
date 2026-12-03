import type { Room } from '../../domain/types';

export type RoomThumbMode = 'auto' | 'top';

/**
 * 썸네일 렌더링 방식 결정:
 * - `mode === 'auto'`(기본): 저장된 3D 스냅샷(`room.thumbnail`)이 있으면 이미지를 사용
 * - `mode === 'top'`: 스냅샷 유무와 무관하게 항상 2D 탑뷰 도면 캔버스를 렌더링
 */
export function shouldUseSnapshotThumb(room: Pick<Room, 'thumbnail'>, mode: RoomThumbMode = 'auto'): boolean {
  return mode === 'auto' && Boolean(room.thumbnail);
}
