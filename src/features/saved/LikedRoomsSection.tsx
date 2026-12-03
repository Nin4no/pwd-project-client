import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, EmptyState, Modal, Spinner, useToast } from '../../design/components';
import type { ShowroomPost } from '../../domain/types';
import { useRepositories } from '../../app/providers';
import RoomThumb from '../rooms/RoomThumb';
import { errorText, formatPyeong } from '../rooms/roomMeta';
import { useSessionStore } from '../session/store';
import { LikeButton } from '../showroom/PostCard';
import { subscribeShowroomPostChange } from '../showroom/showroomEvents';
import { usePostActions } from '../showroom/usePostActions';
import page from '../../app/Page.module.css';
import {
  LIKED_CARD_EXIT_MS,
  LIKED_CARD_FLIP_MS,
  filterLikedPosts,
  finalizeRemovedPost,
  getVisibleLikedCount,
  reconcileLikedPostChange,
  shouldConfirmUnlike,
} from './likedRoomsModel';
import s from './SavedPage.module.css';

export interface LikedRoomsSectionProps {
  query?: string;
  onClearQuery?: () => void;
}

interface LikedListState {
  posts: ShowroomPost[] | null;
  removingIds: Set<string>;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/** 저장함 하단: 사용자가 좋아요 표시한 쇼룸 방 모아보기 */
export default function LikedRoomsSection({ query = '', onClearQuery }: LikedRoomsSectionProps) {
  const nav = useNavigate();
  const toast = useToast();
  const { showroom } = useRepositories();
  const user = useSessionStore((st) => st.user);
  const requireLogin = useSessionStore((st) => st.requireLogin);
  const actions = usePostActions();

  const [listState, setListState] = useState<LikedListState>({ posts: null, removingIds: new Set() });
  const listStateRef = useRef<LikedListState>(listState);
  listStateRef.current = listState;

  const [confirmTarget, setConfirmTarget] = useState<ShowroomPost | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const exitTimersRef = useRef<Map<string, number>>(new Map());
  const cardNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const flipRectsRef = useRef<Map<string, DOMRect> | null>(null);
  const flipAnimsRef = useRef<Map<string, Animation>>(new Map());

  const needsLogin = showroom.mode === 'cloud' && !user;

  const clearAllMotion = useCallback(() => {
    for (const timer of exitTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    exitTimersRef.current.clear();
    for (const anim of flipAnimsRef.current.values()) {
      anim.cancel();
    }
    flipAnimsRef.current.clear();
    flipRectsRef.current = null;
  }, []);

  const cancelExitTimer = useCallback((id: string) => {
    const timer = exitTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      exitTimersRef.current.delete(id);
    }
  }, []);

  const snapshotSiblingRects = useCallback((excludeId: string) => {
    if (prefersReducedMotion()) {
      flipRectsRef.current = null;
      return;
    }
    const rects = new Map<string, DOMRect>();
    for (const [id, el] of cardNodesRef.current) {
      if (id !== excludeId && el.isConnected) {
        rects.set(id, el.getBoundingClientRect());
      }
    }
    flipRectsRef.current = rects.size > 0 ? rects : null;
  }, []);

  const scheduleExit = useCallback(
    (id: string) => {
      cancelExitTimer(id);
      const timer = window.setTimeout(() => {
        exitTimersRef.current.delete(id);
        const cur = listStateRef.current;
        if (!cur.posts) return;
        snapshotSiblingRects(id);
        const finalized = finalizeRemovedPost(cur.posts, cur.removingIds, id);
        const nextState: LikedListState = {
          posts: finalized.posts,
          removingIds: finalized.removingIds,
        };
        listStateRef.current = nextState;
        setListState(nextState);
      }, LIKED_CARD_EXIT_MS);
      exitTimersRef.current.set(id, timer);
    },
    [cancelExitTimer, snapshotSiblingRects],
  );

  useEffect(() => {
    clearAllMotion();
    if (needsLogin) {
      const empty: LikedListState = { posts: [], removingIds: new Set() };
      listStateRef.current = empty;
      setListState(empty);
      return;
    }
    let alive = true;
    const loading: LikedListState = { posts: null, removingIds: new Set() };
    listStateRef.current = loading;
    setListState(loading);
    showroom
      .listLiked()
      .then((list) => {
        if (!alive) return;
        const loaded: LikedListState = { posts: list, removingIds: new Set() };
        listStateRef.current = loaded;
        setListState(loaded);
      })
      .catch((err) => {
        if (!alive) return;
        const failed: LikedListState = { posts: [], removingIds: new Set() };
        listStateRef.current = failed;
        setListState(failed);
        toast.show(errorText(err, '좋아요 표시한 방을 불러오지 못했습니다.'), 'error');
      });
    return () => {
      alive = false;
    };
  }, [showroom, needsLogin, toast, clearAllMotion]);

  useEffect(() => {
    return () => {
      clearAllMotion();
    };
  }, [clearAllMotion]);

  useEffect(() => {
    return subscribeShowroomPostChange((id, next) => {
      if (next === null || next.likedByMe === false) {
        setConfirmTarget((cur) => (cur?.id === id ? null : cur));
      }
      const cur = listStateRef.current;
      if (!cur.posts) return;

      const reconciled = reconcileLikedPostChange(
        { posts: cur.posts, removingIds: cur.removingIds },
        id,
        next,
        { reducedMotion: prefersReducedMotion() },
      );

      if (reconciled.effect === 'start-exit') {
        scheduleExit(id);
      } else if (reconciled.effect === 'cancel-exit' || reconciled.effect === 'immediate-remove') {
        cancelExitTimer(id);
      }

      const nextState: LikedListState = {
        posts: reconciled.posts,
        removingIds: reconciled.removingIds,
      };
      listStateRef.current = nextState;
      setListState(nextState);
    });
  }, [scheduleExit, cancelExitTimer]);

  useLayoutEffect(() => {
    const prevRects = flipRectsRef.current;
    if (!prevRects || prevRects.size === 0) return;
    flipRectsRef.current = null;
    if (prefersReducedMotion()) return;

    for (const [id, el] of cardNodesRef.current) {
      const prev = prevRects.get(id);
      if (!prev || !el.isConnected || typeof el.animate !== 'function') continue;
      const next = el.getBoundingClientRect();
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;

      const existing = flipAnimsRef.current.get(id);
      if (existing) {
        existing.cancel();
      }
      const anim = el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: LIKED_CARD_FLIP_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
      flipAnimsRef.current.set(id, anim);
      const cleanup = () => {
        if (flipAnimsRef.current.get(id) === anim) {
          flipAnimsRef.current.delete(id);
        }
      };
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
    }
  }, [listState.posts]);

  const { posts, removingIds } = listState;
  const filtered = useMemo(() => (posts ? filterLikedPosts(posts, query) : []), [posts, query]);
  const visibleCount = useMemo(
    () => (posts ? getVisibleLikedCount(posts, removingIds) : 0),
    [posts, removingIds],
  );

  const closeConfirmModal = useCallback(() => {
    if (submittingRef.current) return;
    setConfirmTarget(null);
  }, []);

  const handleLikeClick = useCallback(
    (post: ShowroomPost) => {
      const isRemoving = listStateRef.current.removingIds.has(post.id);
      if (isRemoving) return;
      if (shouldConfirmUnlike(actions.isLiked(post), isRemoving)) {
        setConfirmTarget(post);
        return;
      }
      void actions.like(post);
    },
    [actions],
  );

  const handleConfirmUnlike = useCallback(async () => {
    const target = confirmTarget;
    if (!target || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await actions.like(target);
      setConfirmTarget((cur) => (cur?.id === target.id ? null : cur));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [actions, confirmTarget]);

  return (
    <section className={s.likedSection} aria-labelledby="liked-rooms-title">
      <div className={s.likedSectionHead}>
        <div className={s.likedTitleGroup}>
          <h2 id="liked-rooms-title" className={page.sectionTitle}>
            좋아요 표시한 방
          </h2>
          <p className={page.sub}>
            {needsLogin ? (
              '로그인 필요'
            ) : posts === null ? (
              '불러오는 중'
            ) : (
              <>
                좋아요한 방 <b className="num">{visibleCount}</b>개
              </>
            )}
          </p>
        </div>
        <Link to="/showroom" className={s.sectionLink}>
          쇼룸 둘러보기 →
        </Link>
      </div>

      {needsLogin ? (
        <EmptyState
          title="로그인하면 좋아요 표시한 방을 모아볼 수 있습니다"
          description="쇼룸에서 마음에 드는 방에 하트를 눌러 언제든 다시 열어보세요."
          action={
            <Button variant="primary" onClick={() => requireLogin('좋아요 표시한 방을 보려면 로그인해 주세요.')}>
              로그인하기
            </Button>
          }
        />
      ) : posts === null ? (
        <div className={page.loading}>
          <Spinner label="좋아요 표시한 방을 불러오는 중" />
        </div>
      ) : posts.length === 0 ? (
        <div className={s.emptyReveal}>
          <EmptyState
            title="아직 좋아요 표시한 방이 없습니다"
            description="쇼룸에서 마음에 드는 방에 하트를 눌러 모아보세요."
            action={
              <Button variant="secondary" onClick={() => nav('/showroom')}>
                쇼룸 둘러보기
              </Button>
            }
          />
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          plain
          title={`"${query}"에 해당하는 좋아요한 방이 없습니다`}
          action={onClearQuery ? <Button onClick={onClearQuery}>검색 초기화</Button> : undefined}
        />
      ) : (
        <div className={page.grid}>
          {filtered.map((post) => {
            const href = `/showroom/${post.id}`;
            const isRemoving = removingIds.has(post.id);
            return (
              <article
                key={post.id}
                ref={(node) => {
                  if (node) cardNodesRef.current.set(post.id, node);
                  else cardNodesRef.current.delete(post.id);
                }}
                className={s.card}
                data-removing={isRemoving ? 'true' : undefined}
                aria-hidden={isRemoving || undefined}
              >
                <Link to={href} className={s.thumb} aria-label={`${post.room.title} 자세히 보기`}>
                  <RoomThumb room={post.room} mode="top" />
                </Link>
                <div className={s.body}>
                  <div className={s.head}>
                    <Link to={href} className={s.title} title={post.room.title}>
                      {post.room.title}
                    </Link>
                    <span className={s.areaBadge}>
                      <span className="num">{formatPyeong(post.room)}</span>평
                    </span>
                  </div>
                  <p className={s.likedMeta} title={post.author}>
                    <span className={s.likedAuthor}>{post.author}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      가구 <span className="num">{post.room.furniture.length}</span>개
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      이어하기 <span className="num">{post.remixCount}</span>회
                    </span>
                  </p>
                  <div className={s.foot}>
                    <LikeButton liked={actions.isLiked(post)} likes={post.likes} onClick={() => handleLikeClick(post)} />
                    <div className={s.cardActions}>
                      <Button variant="ghost" size="sm" onClick={() => nav(href)}>
                        상세
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => void actions.remix(post)} title="이 방을 내 저장함으로 가져와 이어서 꾸미기">
                        이어서 꾸미기
                      </Button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Modal
        open={confirmTarget !== null}
        onClose={closeConfirmModal}
        title="좋아요를 취소할까요?"
        size="sm"
        dismissable={!submitting}
        footer={
          <>
            <Button variant="secondary" data-autofocus="" disabled={submitting} onClick={closeConfirmModal}>
              유지하기
            </Button>
            <Button variant="danger" loading={submitting} disabled={submitting} onClick={() => void handleConfirmUnlike()}>
              좋아요 취소
            </Button>
          </>
        }
      >
        {confirmTarget ? (
          <div className={s.unlikeBody}>
            <div className={s.unlikeRoomCard}>
              <span className={s.unlikeRoomLabel}>선택한 방</span>
              <strong className={s.unlikeRoomTitle} title={confirmTarget.room.title}>
                {confirmTarget.room.title}
              </strong>
            </div>
            <p className={s.unlikeDesc}>
              좋아요를 취소하면 &apos;저장함 &gt; 좋아요 표시한 방&apos; 목록에서 제외됩니다.
            </p>
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
