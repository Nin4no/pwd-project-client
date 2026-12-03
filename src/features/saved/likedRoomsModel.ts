import type { ShowroomPost } from '../../domain/types';

/** 카드 퇴장 애니메이션 시간 (SavedPage.module.css likedCardExit와 동기화) */
export const LIKED_CARD_EXIT_MS = 260;

/** 형제 카드 FLIP 자리 채움 애니메이션 시간 */
export const LIKED_CARD_FLIP_MS = 240;

/** 마지막 카드 제거 후 빈 상태 등장 시간 (SavedPage.module.css likedEmptyReveal과 동기화) */
export const LIKED_EMPTY_REVEAL_MS = 220;

export interface LikedRoomsState {
  posts: readonly ShowroomPost[];
  removingIds: ReadonlySet<string>;
}

export type LikedReconcileEffect = 'start-exit' | 'cancel-exit' | 'immediate-remove' | 'none';

export interface ReconcileLikedResult {
  posts: ShowroomPost[];
  removingIds: Set<string>;
  effect: LikedReconcileEffect;
}

/** 쇼룸 게시물 변경 이벤트를 좋아요 목록 상태에 반영 */
export function applyLikedPostChange(
  posts: readonly ShowroomPost[],
  id: string,
  next: ShowroomPost | null,
): ShowroomPost[] {
  if (next === null || next.likedByMe === false) {
    return posts.filter((p) => p.id !== id);
  }
  const idx = posts.findIndex((p) => p.id === id);
  if (next.likedByMe === true) {
    if (idx >= 0) {
      return posts.map((p) => (p.id === id ? next : p));
    }
    return [next, ...posts];
  }
  if (idx >= 0) {
    return posts.map((p) => (p.id === id ? { ...p, ...next, likedByMe: true } : p));
  }
  return [...posts];
}

/** 검색어로 좋아요 표시한 방 목록 필터링 (제목 · 작성자 · 설명) */
export function filterLikedPosts(posts: readonly ShowroomPost[], query: string): ShowroomPost[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...posts];
  return posts.filter((p) => `${p.room.title} ${p.author} ${p.description}`.toLowerCase().includes(q));
}

/** 활성 하트 클릭 시 좋아요 취소 확인 모달을 열어야 하는지 판별 */
export function shouldConfirmUnlike(liked: boolean, isRemoving: boolean): boolean {
  return liked && !isRemoving;
}

/** 퇴장 진행 중 ID 집합에 추가 (불변) */
export function markRemovingId(removingIds: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(removingIds);
  next.add(id);
  return next;
}

/** 퇴장 진행 중 ID 집합에서 제거 (불변) */
export function clearRemovingId(removingIds: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(removingIds);
  next.delete(id);
  return next;
}

/** 퇴장 애니메이션 종료 후 게시물과 removingIds를 함께 정리 */
export function finalizeRemovedPost(
  posts: readonly ShowroomPost[],
  removingIds: ReadonlySet<string>,
  id: string,
): { posts: ShowroomPost[]; removingIds: Set<string> } {
  return {
    posts: posts.filter((p) => p.id !== id),
    removingIds: clearRemovingId(removingIds, id),
  };
}

/** 퇴장 중인 카드를 제외한 현재 유효 좋아요 개수 (배지 즉시 반영용) */
export function getVisibleLikedCount(
  posts: readonly ShowroomPost[],
  removingIds: ReadonlySet<string>,
): number {
  let count = 0;
  for (const post of posts) {
    if (!removingIds.has(post.id)) count += 1;
  }
  return count;
}

/**
 * 쇼룸 게시물 변경 이벤트를 퇴장 애니메이션 상태(removingIds)와 함께 조정.
 * - unlike / 삭제(null): reducedMotion이면 즉시 제거, 아니면 카드를 유지하며 removingIds에 등록
 * - 퇴장 중 재좋아요(likedByMe: true): removingIds에서 해제하고 제자리 갱신(cancel-exit)
 */
export function reconcileLikedPostChange(
  state: LikedRoomsState,
  id: string,
  next: ShowroomPost | null,
  options?: { reducedMotion?: boolean },
): ReconcileLikedResult {
  const { posts, removingIds } = state;
  const exists = posts.some((p) => p.id === id);

  if (next === null || next.likedByMe === false) {
    if (!exists) {
      return {
        posts: [...posts],
        removingIds: clearRemovingId(removingIds, id),
        effect: 'none',
      };
    }
    if (options?.reducedMotion) {
      return {
        posts: posts.filter((p) => p.id !== id),
        removingIds: clearRemovingId(removingIds, id),
        effect: 'immediate-remove',
      };
    }
    const alreadyRemoving = removingIds.has(id);
    const updatedPosts =
      next === null
        ? [...posts]
        : posts.map((p) => (p.id === id ? { ...p, ...next } : p));
    return {
      posts: updatedPosts,
      removingIds: markRemovingId(removingIds, id),
      effect: alreadyRemoving ? 'none' : 'start-exit',
    };
  }

  if (next.likedByMe === true) {
    const wasRemoving = removingIds.has(id);
    return {
      posts: applyLikedPostChange(posts, id, next),
      removingIds: clearRemovingId(removingIds, id),
      effect: wasRemoving ? 'cancel-exit' : 'none',
    };
  }

  return {
    posts: applyLikedPostChange(posts, id, next),
    removingIds: new Set(removingIds),
    effect: 'none',
  };
}
