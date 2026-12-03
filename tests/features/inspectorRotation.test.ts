import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Room } from '../../src/domain/types';
import { CatalogRegistry } from '../../src/domain/catalog';
import { createRoom, normalizeRotation } from '../../src/domain/room';
import { FURNITURE } from '../../src/data/furniture';
import { rectWalls } from '../../src/engine/geometry';
import type { RoomRepository, SyncStatus } from '../../src/features/rooms/repository/RoomRepository';
import { createStudioStore } from '../../src/features/studio/store';
import { ROTATION_PRESETS, isRotationPresetActive } from '../../src/features/studio/build/rotationPresets';

function fakeRepo(seed: Room[] = []): RoomRepository {
  const rooms = new Map(seed.map((r) => [r.id, r]));
  let draft: Room | null = null;
  return {
    mode: 'local',
    async list() { return [...rooms.values()]; },
    async get(id) { return rooms.get(id) ?? null; },
    async save(room) { const saved = { ...room, updatedAt: 1 }; rooms.set(room.id, saved); return saved; },
    async remove(id) { rooms.delete(id); },
    async clone(src) { const r = { ...src, id: 'clone' }; rooms.set(r.id, r); return r; },
    draft: { get: () => draft, set: (r) => { draft = r; }, clear: () => { draft = null; } },
    syncStatus: (): SyncStatus => 'saved',
    onSyncStatus: () => () => {},
    async flush() {},
  };
}

const catalog = new CatalogRegistry(FURNITURE);
const makeRoom = (id = 'r1') => createRoom({ id, title: '테스트', walls: rectWalls(4, 3) }, 0);

test('ROTATION_PRESETS는 [-90, 0, 90, 180] 순서로 정의된다', () => {
  assert.deepEqual([...ROTATION_PRESETS], [-90, 0, 90, 180]);
});

test('isRotationPresetActive: 180 프리셋은 180과 -180 모두 매칭하고 나머지는 엄격 일치한다', () => {
  assert.equal(isRotationPresetActive(180, 180), true);
  assert.equal(isRotationPresetActive(-180, 180), true);

  for (const rot of [-90, 0, 90, 179, -179]) {
    assert.equal(isRotationPresetActive(rot, 180), false, `rot=${rot} should not activate 180`);
  }

  for (const preset of [-90, 0, 90] as const) {
    assert.equal(isRotationPresetActive(preset, preset), true);
    assert.equal(isRotationPresetActive(-180, preset), false);
    assert.equal(isRotationPresetActive(180, preset), false);
    assert.equal(isRotationPresetActive(preset + 1, preset), false);
  }
});

test('스토어/도메인 연동: 180° 패치 유지, 90+90 정규화(-180)도 180° 활성, 180+90은 -90°로 래핑', async () => {
  const repo = fakeRepo([makeRoom()]);
  const store = createStudioStore({ catalog, rooms: () => repo, draftDelay: 0 });
  await store.getState().load('r1');
  store.getState().setSnap(false);

  const f = store.getState().place('desk-basic', { x: 0, z: 0 })!;
  const placed = () => store.getState().room!.furniture.find((p) => p.id === f.id)!;

  store.getState().patch(f.id, { rotation: 180 });
  assert.equal(placed().rotation, 180);
  assert.equal(isRotationPresetActive(Math.round(placed().rotation), 180), true);

  const after180Plus90 = normalizeRotation(placed().rotation + 90);
  assert.equal(after180Plus90, -90);
  store.getState().patch(f.id, { rotation: after180Plus90 });
  assert.equal(placed().rotation, -90);
  assert.equal(isRotationPresetActive(Math.round(placed().rotation), -90), true);

  store.getState().patch(f.id, { rotation: 90 });
  const after90Plus90 = normalizeRotation(placed().rotation + 90);
  assert.equal(after90Plus90, -180);
  store.getState().patch(f.id, { rotation: after90Plus90 });
  assert.equal(placed().rotation, -180);
  assert.equal(isRotationPresetActive(Math.round(placed().rotation), 180), true);
});
