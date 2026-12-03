import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shouldUseSnapshotThumb } from '../../src/features/rooms/roomThumbMode';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(projectRoot, relPath), 'utf8');
}

test('shouldUseSnapshotThumb: mode="auto"(기본)는 room.thumbnail 유무에 따라 결정된다', () => {
  assert.equal(shouldUseSnapshotThumb({}), false);
  assert.equal(shouldUseSnapshotThumb({ thumbnail: undefined }), false);
  assert.equal(shouldUseSnapshotThumb({ thumbnail: '' }), false);
  assert.equal(shouldUseSnapshotThumb({ thumbnail: 'data:image/jpeg;base64,/9j/4AAQ' }), true);
  assert.equal(shouldUseSnapshotThumb({ thumbnail: 'https://cdn.example.com/thumb.jpg' }, 'auto'), true);
});

test('shouldUseSnapshotThumb: mode="top"은 truthy room.thumbnail이 있어도 항상 false를 반환한다', () => {
  assert.equal(shouldUseSnapshotThumb({}, 'top'), false);
  assert.equal(shouldUseSnapshotThumb({ thumbnail: 'data:image/jpeg;base64,/9j/4AAQ' }, 'top'), false);
  assert.equal(shouldUseSnapshotThumb({ thumbnail: 'https://cdn.example.com/thumb.jpg' }, 'top'), false);
});

test('소스 배선: RoomThumb는 shouldUseSnapshotThumb를 useEffect와 렌더 분기 양쪽에 사용하고 re-export한다', () => {
  const src = readSource('src/features/rooms/RoomThumb.tsx');
  assert.match(src, /export\s*\{\s*shouldUseSnapshotThumb,\s*type\s+RoomThumbMode\s*\}/);
  assert.match(src, /mode\s*=\s*'auto'/);
  assert.match(src, /const\s+useSnapshot\s*=\s*shouldUseSnapshotThumb\(room,\s*mode\)/);
  assert.match(src, /if\s*\(useSnapshot\)\s*return;/);
  assert.match(src, /\[\s*room,\s*catalog,\s*useSnapshot\s*\]/);
  assert.match(src, /if\s*\(useSnapshot\)\s*return\s*<img\b/);
});

test('소스 배선: PopularPosts와 PostCard는 mode="top"을 전달해 2D 탑뷰로 통일한다', () => {
  const popularSrc = readSource('src/features/home/PopularPosts.tsx');
  assert.match(popularSrc, /<RoomThumb\s+room=\{p\.room\}\s+mode="top"\s*\/>/);

  const postCardSrc = readSource('src/features/showroom/PostCard.tsx');
  assert.match(postCardSrc, /<RoomThumb\s+room=\{post\.room\}\s+mode="top"\s*\/>/);
});

test('소스 배선: RecentRooms와 SavedPage는 기본 auto 모드를 유지한다', () => {
  const recentSrc = readSource('src/features/home/RecentRooms.tsx');
  assert.match(recentSrc, /<RoomThumb\s+room=\{r\}\s*\/>/);

  const savedSrc = readSource('src/features/saved/SavedPage.tsx');
  assert.match(savedSrc, /<RoomThumb\s+room=\{room\}\s*\/>/);
});
