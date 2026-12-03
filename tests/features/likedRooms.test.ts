import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ShowroomPost } from '../../src/domain/types';
import { createRoom } from '../../src/domain/room';
import { rectWalls } from '../../src/engine/geometry';
import {
  applyLikedPostChange,
  clearRemovingId,
  filterLikedPosts,
  finalizeRemovedPost,
  getVisibleLikedCount,
  markRemovingId,
  reconcileLikedPostChange,
  shouldConfirmUnlike,
} from '../../src/features/saved/likedRoomsModel';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(projectRoot, relPath), 'utf8');
}

function makePost(id: string, title: string, extra: Partial<ShowroomPost> = {}): ShowroomPost {
  return {
    id,
    room: createRoom({ id: `room-${id}`, title, walls: rectWalls(4, 3) }, 10),
    author: '작성자',
    description: '',
    likes: 1,
    remixCount: 0,
    sharedAt: 1,
    likedByMe: true,
    ...extra,
  };
}

test('applyLikedPostChange: unlike 및 삭제(null) 시 목록에서 제거', () => {
  const p1 = makePost('p1', '거실');
  const p2 = makePost('p2', '침실');

  const unliked = applyLikedPostChange([p1, p2], 'p1', { ...p1, likes: 0, likedByMe: false });
  assert.deepEqual(
    unliked.map((p) => p.id),
    ['p2'],
  );

  const deleted = applyLikedPostChange([p1, p2], 'p2', null);
  assert.deepEqual(
    deleted.map((p) => p.id),
    ['p1'],
  );
});

test('applyLikedPostChange: like(true)는 신규면 prepend, 기존이면 교체', () => {
  const p1 = makePost('p1', '거실', { likes: 2 });
  const p2 = makePost('p2', '침실', { likes: 5 });

  const prepended = applyLikedPostChange([p1], 'p2', p2);
  assert.deepEqual(
    prepended.map((p) => p.id),
    ['p2', 'p1'],
  );

  const updated = applyLikedPostChange(prepended, 'p1', { ...p1, likes: 3, likedByMe: true });
  assert.deepEqual(
    updated.map((p) => [p.id, p.likes]),
    [
      ['p2', 5],
      ['p1', 3],
    ],
  );
});

test('applyLikedPostChange: likedByMe가 undefined면 기존 항목만 갱신하며 likedByMe: true 유지', () => {
  const p1 = makePost('p1', '거실', { likes: 2, remixCount: 1 });
  const p2 = makePost('p2', '침실', { likes: 5 });

  const next = applyLikedPostChange([p1], 'p1', { ...p1, remixCount: 2, likedByMe: undefined });
  assert.equal(next.length, 1);
  assert.equal(next[0].remixCount, 2);
  assert.equal(next[0].likedByMe, true);

  const untouched = applyLikedPostChange([p1], 'p2', { ...p2, likedByMe: undefined });
  assert.deepEqual(
    untouched.map((p) => p.id),
    ['p1'],
  );
});

test('filterLikedPosts: 공백 트림·대소문자 무시 및 제목·작성자·설명 검색', () => {
  const posts = [
    makePost('p1', 'Nordic Living', { author: 'Kim', description: '화이트 우드톤' }),
    makePost('p2', '미니멀 원룸', { author: 'Lee Studio', description: 'warm lighting' }),
  ];

  assert.equal(filterLikedPosts(posts, '   ').length, 2);
  assert.deepEqual(
    filterLikedPosts(posts, '  nordic ').map((p) => p.id),
    ['p1'],
  );
  assert.deepEqual(
    filterLikedPosts(posts, 'lee').map((p) => p.id),
    ['p2'],
  );
  assert.deepEqual(
    filterLikedPosts(posts, 'WARM').map((p) => p.id),
    ['p2'],
  );
  assert.deepEqual(filterLikedPosts(posts, '없는검색어'), []);
});

test('소스 배선: PopularPosts 및 HomeCards에서 썸네일 우측 상단 좋아요 배지 제거', () => {
  const popularSrc = readSource('src/features/home/PopularPosts.tsx');
  assert.doesNotMatch(popularSrc, /thumbLike/);
  assert.match(popularSrc, /likePill/);
  assert.match(popularSrc, /<RoomThumb\s+room=\{p\.room\}\s+mode="top"\s*\/>/);

  const cssSrc = readSource('src/features/home/HomeCards.module.css');
  assert.doesNotMatch(cssSrc, /\.thumbLike\b/);
});

test('소스 배선: SavedPage에 LikedRoomsSection 마운트 및 썸네일 모드 유지', () => {
  const savedSrc = readSource('src/features/saved/SavedPage.tsx');
  assert.match(savedSrc, /<LikedRoomsSection\b/);
  assert.match(savedSrc, /<RoomThumb\s+room=\{room\}\s*\/>/);

  const likedSrc = readSource('src/features/saved/LikedRoomsSection.tsx');
  assert.match(likedSrc, /<RoomThumb\s+room=\{post\.room\}\s+mode="top"\s*\/>/);
  assert.doesNotMatch(likedSrc, /thumbLike/);
});

test('shouldConfirmUnlike: liked && !isRemoving일 때만 true 반환', () => {
  assert.equal(shouldConfirmUnlike(true, false), true);
  assert.equal(shouldConfirmUnlike(true, true), false);
  assert.equal(shouldConfirmUnlike(false, false), false);
  assert.equal(shouldConfirmUnlike(false, true), false);
});

test('markRemovingId / clearRemovingId / finalizeRemovedPost / getVisibleLikedCount: 불변 집합 및 유효 개수 관리', () => {
  const initial = new Set<string>(['p1']);
  const marked = markRemovingId(initial, 'p2');
  assert.deepEqual([...initial], ['p1']);
  assert.deepEqual([...marked], ['p1', 'p2']);

  const cleared = clearRemovingId(marked, 'p1');
  assert.deepEqual([...marked], ['p1', 'p2']);
  assert.deepEqual([...cleared], ['p2']);

  const posts = [makePost('p1', '거실'), makePost('p2', '침실'), makePost('p3', '서재')];
  assert.equal(getVisibleLikedCount(posts, marked), 1);

  const finalized = finalizeRemovedPost(posts, marked, 'p2');
  assert.deepEqual(
    finalized.posts.map((p) => p.id),
    ['p1', 'p3'],
  );
  assert.deepEqual([...finalized.removingIds], ['p1']);
  assert.equal(getVisibleLikedCount(finalized.posts, finalized.removingIds), 1);
});

test('reconcileLikedPostChange: unlike/삭제 시 start-exit 후 재좋아요(cancel-exit), reducedMotion 즉시 제거, finalizeRemovedPost 정리', () => {
  const p1 = makePost('p1', '거실', { likes: 3 });
  const p2 = makePost('p2', '침실', { likes: 5 });

  // 1) 일반 모션에서 unlike -> start-exit, posts 유지, removingIds 등록, visibleCount 감소
  const exitByUnlike = reconcileLikedPostChange(
    { posts: [p1, p2], removingIds: new Set() },
    'p1',
    { ...p1, likes: 2, likedByMe: false },
  );
  assert.equal(exitByUnlike.effect, 'start-exit');
  assert.deepEqual(
    exitByUnlike.posts.map((p) => p.id),
    ['p1', 'p2'],
  );
  assert.equal(exitByUnlike.removingIds.has('p1'), true);
  assert.equal(getVisibleLikedCount(exitByUnlike.posts, exitByUnlike.removingIds), 1);

  // 2) 일반 모션에서 삭제(null) -> start-exit
  const exitByDelete = reconcileLikedPostChange(
    { posts: [p1, p2], removingIds: new Set() },
    'p2',
    null,
  );
  assert.equal(exitByDelete.effect, 'start-exit');
  assert.deepEqual(
    exitByDelete.posts.map((p) => p.id),
    ['p1', 'p2'],
  );
  assert.equal(exitByDelete.removingIds.has('p2'), true);
  assert.equal(getVisibleLikedCount(exitByDelete.posts, exitByDelete.removingIds), 1);

  // 3) 퇴장 중 빠른 재좋아요 -> cancel-exit, removingIds 해제, 제자리 갱신
  const reliked = reconcileLikedPostChange(
    { posts: exitByUnlike.posts, removingIds: exitByUnlike.removingIds },
    'p1',
    { ...p1, likes: 4, likedByMe: true },
  );
  assert.equal(reliked.effect, 'cancel-exit');
  assert.equal(reliked.removingIds.has('p1'), false);
  assert.deepEqual(
    reliked.posts.map((p) => [p.id, p.likes, p.likedByMe]),
    [
      ['p1', 4, true],
      ['p2', 5, true],
    ],
  );
  assert.equal(getVisibleLikedCount(reliked.posts, reliked.removingIds), 2);

  // 4) reducedMotion: true에서 unlike / 삭제(null) -> immediate-remove, 즉시 제거 및 removingIds 비어 있음
  const reducedUnlike = reconcileLikedPostChange(
    { posts: [p1, p2], removingIds: new Set() },
    'p1',
    { ...p1, likes: 2, likedByMe: false },
    { reducedMotion: true },
  );
  assert.equal(reducedUnlike.effect, 'immediate-remove');
  assert.deepEqual(
    reducedUnlike.posts.map((p) => p.id),
    ['p2'],
  );
  assert.equal(reducedUnlike.removingIds.size, 0);

  const reducedDelete = reconcileLikedPostChange(
    { posts: [p1, p2], removingIds: new Set() },
    'p2',
    null,
    { reducedMotion: true },
  );
  assert.equal(reducedDelete.effect, 'immediate-remove');
  assert.deepEqual(
    reducedDelete.posts.map((p) => p.id),
    ['p1'],
  );
  assert.equal(reducedDelete.removingIds.size, 0);

  // 5) finalizeRemovedPost -> 퇴장 완료 후 posts와 removingIds에서 함께 제거
  const finalized = finalizeRemovedPost(exitByUnlike.posts, exitByUnlike.removingIds, 'p1');
  assert.deepEqual(
    finalized.posts.map((p) => p.id),
    ['p2'],
  );
  assert.equal(finalized.removingIds.size, 0);
});

test('소스 배선: LikedRoomsSection 확인 모달 및 SavedPage.module.css 퇴장/모션 감소 애니메이션', () => {
  const likedSrc = readSource('src/features/saved/LikedRoomsSection.tsx');
  assert.match(likedSrc, /<Modal\b/);
  assert.match(likedSrc, /좋아요를 취소할까요\?/);
  assert.match(likedSrc, /유지하기/);
  assert.match(likedSrc, /좋아요 취소/);
  assert.match(likedSrc, /data-removing=/);

  const cssSrc = readSource('src/features/saved/SavedPage.module.css');
  assert.match(cssSrc, /data-removing/);
  assert.match(cssSrc, /likedCardExit/);
  assert.match(cssSrc, /prefers-reduced-motion/);
});

test('소스 배선: LikedRoomsSection 개수 표기를 page.sub로 통일하고 Badge 미사용', () => {
  const likedSrc = readSource('src/features/saved/LikedRoomsSection.tsx');
  assert.doesNotMatch(likedSrc, /<Badge\b/);
  assert.match(likedSrc, /<p className=\{page\.sub\}>/);
  assert.match(likedSrc, /'로그인 필요'/);
  assert.match(likedSrc, /'불러오는 중'/);
  assert.match(likedSrc, /좋아요한 방 <b className="num">\{visibleCount\}<\/b>개/);
});
