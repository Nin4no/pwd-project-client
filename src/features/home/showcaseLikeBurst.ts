export interface ShowcaseLikeBurstState {
  readonly activePostId: string | null;
  readonly activeLiked: boolean;
  readonly armedPostId: string | null;
  readonly armedAttemptId: number | null;
  readonly trigger: number;
}

/** 히어로 쇼케이스 좋아요 버스트 상태 생성 */
export function createShowcaseLikeBurstState(
  activePostId: string | null = null,
  activeLiked = false,
): ShowcaseLikeBurstState {
  return {
    activePostId,
    activeLiked,
    armedPostId: null,
    armedAttemptId: null,
    trigger: 0,
  };
}

/**
 * 히어로 쇼케이스 좋아요 버튼 클릭 시 버스트 무장.
 * - 현재 미좋아요(`!isCurrentlyLiked`) 상태일 때만 무장한다.
 * - 이미 좋아요 상태(해제 클릭)이면 기존 무장을 비운다.
 */
export function armShowcaseLikeBurst(
  state: ShowcaseLikeBurstState,
  postId: string,
  isCurrentlyLiked: boolean,
  attemptId: number | null,
): ShowcaseLikeBurstState {
  if (isCurrentlyLiked || attemptId === null) {
    if (state.armedPostId === null && state.armedAttemptId === null) return state;
    return { ...state, armedPostId: null, armedAttemptId: null };
  }

  if (state.activePostId !== postId) {
    return {
      activePostId: postId,
      activeLiked: false,
      armedPostId: postId,
      armedAttemptId: attemptId,
      trigger: 0,
    };
  }

  return {
    ...state,
    armedPostId: postId,
    armedAttemptId: attemptId,
  };
}

/**
 * 좋아요 요청이 로그인 게이트·오류·미반영으로 종료됐을 때 해당 시도의 무장만 해제한다.
 * 더 최신 클릭 시도(`armedAttemptId !== attemptId`)는 건드리지 않는다.
 */
export function cancelShowcaseLikeBurstArm(
  state: ShowcaseLikeBurstState,
  attemptId: number | null,
): ShowcaseLikeBurstState {
  if (attemptId === null || state.armedAttemptId !== attemptId) return state;
  return {
    ...state,
    armedPostId: null,
    armedAttemptId: null,
  };
}

/**
 * 활성 슬라이드·좋아요 상태 변화 동기화:
 * - 슬라이드가 바뀌면 무장과 trigger를 즉시 초기화(0)한다.
 * - 같은 슬라이드에서 `false -> true`로 바뀔 때, 해당 슬라이드가 클릭 무장된 경우에만 trigger를 단조 증가시킨다.
 * - 초기 비동기 목록 하이드레이션·타 컴포넌트 좋아요·이미 좋아요된 슬라이드 진입에서는 버스트를 발생시키지 않는다.
 */
export function syncShowcaseLikeBurstState(
  state: ShowcaseLikeBurstState,
  activePostId: string,
  activeLiked: boolean,
): ShowcaseLikeBurstState {
  if (state.activePostId !== activePostId) {
    return {
      activePostId,
      activeLiked,
      armedPostId: null,
      armedAttemptId: null,
      trigger: 0,
    };
  }

  if (state.activeLiked === activeLiked) {
    return state;
  }

  if (!state.activeLiked && activeLiked) {
    if (state.armedPostId === activePostId) {
      return {
        activePostId,
        activeLiked: true,
        armedPostId: null,
        armedAttemptId: null,
        trigger: state.trigger + 1,
      };
    }
    return {
      ...state,
      activeLiked: true,
    };
  }

  return {
    ...state,
    activeLiked: false,
    armedPostId: null,
    armedAttemptId: null,
  };
}

/** 현재 렌더 중인 슬라이드 기준 유효 trigger 값 반환 (슬라이드 전환 첫 렌더에서도 즉시 0 보장) */
export function getShowcaseLikeBurstTrigger(
  state: ShowcaseLikeBurstState,
  activePostId: string,
): number {
  return state.activePostId === activePostId ? state.trigger : 0;
}
