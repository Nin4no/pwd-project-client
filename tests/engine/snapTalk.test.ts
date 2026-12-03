import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FurnitureSpec, PlacedFurniture } from '../../src/domain/types';
import { WALL_THICKNESS, computeCollisions, rectWalls, roomOffset } from '../../src/engine/geometry';
import {
  SHIFT_ALIGN_THRESHOLD,
  SNAP_TALK_EDGE_BONUS_THRESHOLD,
  SNAP_TALK_FLUSH_THRESHOLD,
  SNAP_TALK_MAX_ORTH_GAP,
  SnapTalkEngine,
  WALL_SNAP_THRESHOLD,
  resolveSnapTalkIdleHud,
  resolveSnapTalkStep,
  snapTalkHudEqual,
} from '../../src/engine/layout/snapTalk';

const SPECS: Record<string, FurnitureSpec> = {
  desk: { id: 'desk', name: '책상', category: 'desk', size: [1.2, 0.6, 0.75], color: '#ccc' },
  box1: { id: 'box1', name: '박스1', category: 'storage', size: [1.0, 1.0, 0.8], color: '#aaa' },
  boxWide: { id: 'boxWide', name: '넓은장', category: 'storage', size: [1.6, 0.6, 0.8], color: '#bbb' },
  win: {
    id: 'win',
    name: '창문',
    category: 'window',
    size: [1.2, 0.12, 1.0],
    color: '#9cf',
    wallMounted: true,
    wallMountMode: 'opening',
    elevation: 0.9,
  },
  outlet: {
    id: 'outlet',
    name: '콘센트',
    category: 'decor',
    size: [0.12, 0.03, 0.12],
    color: '#eee',
    wallMounted: true,
    wallMountMode: 'surface',
    elevation: 0.3,
  },
};

const getSpec = (id: string) => SPECS[id];

const approx = (actual: number, expected: number, eps = 1e-5, msg?: string) => {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    msg ?? `expected ${actual} ≈ ${expected} (diff=${Math.abs(actual - expected)})`,
  );
};

test('1. 스냅 톡 상수 검증 & 벽 단독 밀착 (threshold 0.25m 이내 및 이미 밀착 상태)', () => {
  assert.equal(WALL_SNAP_THRESHOLD, 0.25);
  assert.equal(SNAP_TALK_FLUSH_THRESHOLD, 0.14);
  assert.equal(SNAP_TALK_EDGE_BONUS_THRESHOLD, 0.10);
  assert.equal(SNAP_TALK_MAX_ORTH_GAP, 0.35);
  assert.equal(SHIFT_ALIGN_THRESHOLD, 0.12);

  // 6m × 6m 방 → 벽 중심선 x=±3, z=±3, 내측면 ±(3 - 0.06) = ±2.94
  const walls = rectWalls(6, 6);
  const innerLimit = 3 - WALL_THICKNESS / 2; // 2.94
  const drag: PlacedFurniture = { id: 'd1', specId: 'desk', x: 0, z: 0, rotation: 0 }; // halfX=0.6, halfZ=0.3
  const expectedZ = -(innerLimit - 0.3); // -2.64

  // 벽에서 0.15m 떨어진 위치 → 벽에 밀착
  const res = resolveSnapTalkStep({
    dragging: drag,
    rawX: 0,
    rawZ: expectedZ + 0.15,
    walls,
    items: [drag],
    getSpec,
    snapOn: true,
    shiftHeld: false,
  });

  assert.equal(res.skipWallSnap, true);
  approx(res.x, 0);
  approx(res.z, expectedZ);
  assert.deepEqual(res.guides, []);
  assert.deepEqual(res.hud, {
    dragging: true,
    snapTalkOn: true,
    shiftHeld: false,
    wallSnapped: true,
    kindX: null,
    kindZ: null,
  });

  // 이미 벽에 딱 붙어있는 상태(rawZ === expectedZ)에서도 wallSnapped=true 유지
  const resExact = resolveSnapTalkStep({
    dragging: drag,
    rawX: 0,
    rawZ: expectedZ,
    walls,
    items: [drag],
    getSpec,
    snapOn: true,
    shiftHeld: false,
  });
  approx(resExact.z, expectedZ);
  assert.equal(resExact.hud?.wallSnapped, true);
});

test('2. 인접 가구 flush 밀착 (좌우 side-by-side & 앞뒤 back-to-back)', () => {
  const walls = rectWalls(8, 8);
  const off = roomOffset(walls);
  const base: PlacedFurniture = { id: 'a', specId: 'box1', x: 0, z: 0, rotation: 0 };
  const drag: PlacedFurniture = { id: 'b', specId: 'box1', x: 1.1, z: 0.25, rotation: 0 };

  // 좌우 X축 flush (delta = -0.10 <= 0.14, orthGap = 0 <= 0.35)
  // rawZ=0.25는 edge bonus 임계(0.10) 초과이므로 X만 flush
  const resX = resolveSnapTalkStep({
    dragging: drag,
    rawX: 1.1,
    rawZ: 0.25,
    walls,
    items: [base, drag],
    getSpec,
    snapOn: true,
    shiftHeld: false,
  });
  approx(resX.x, 1.0);
  approx(resX.z, 0.25);
  assert.equal(resX.hud?.wallSnapped, false);
  assert.equal(resX.hud?.kindX, 'flush');
  assert.equal(resX.hud?.kindZ, null);
  assert.ok(resX.guides.some((g) => g.axis === 'x' && g.kind === 'flush'));
  assert.equal(computeCollisions([base, { ...drag, x: resX.x, z: resX.z }], getSpec, walls, off).size, 0);

  // 앞뒤 Z축 flush (delta = +0.11 <= 0.14)
  const resZ = resolveSnapTalkStep({
    dragging: drag,
    rawX: 0.25,
    rawZ: -1.11,
    walls,
    items: [base, drag],
    getSpec,
    snapOn: true,
    shiftHeld: false,
  });
  approx(resZ.x, 0.25);
  approx(resZ.z, -1.0);
  assert.equal(resZ.hud?.kindX, null);
  assert.equal(resZ.hud?.kindZ, 'flush');
  assert.ok(resZ.guides.some((g) => g.axis === 'z' && g.kind === 'flush'));
  assert.equal(computeCollisions([base, { ...drag, x: resZ.x, z: resZ.z }], getSpec, walls, off).size, 0);
});

test('3. Co-planar Edge Bonus: 옆면 밀착(X flush) 시 앞/뒷면(Z edge)까지 10cm 이내면 자동 정렬', () => {
  const walls = rectWalls(8, 8);
  const off = roomOffset(walls);
  const base: PlacedFurniture = { id: 'a', specId: 'desk', x: 0, z: 0, rotation: 0 }; // 1.2 × 0.6
  const drag: PlacedFurniture = { id: 'b', specId: 'desk', x: 1.28, z: 0.06, rotation: 0 };

  const res = resolveSnapTalkStep({
    dragging: drag,
    rawX: 1.28, // flush at 1.20 (delta=-0.08 <= 0.14)
    rawZ: 0.06, // edge at 0.00 (delta=-0.06 <= 0.10)
    walls,
    items: [base, drag],
    getSpec,
    snapOn: true,
    shiftHeld: false,
  });

  approx(res.x, 1.2);
  approx(res.z, 0.0);
  assert.equal(res.hud?.kindX, 'flush');
  assert.equal(res.hud?.kindZ, 'edge');
  assert.ok(res.guides.some((g) => g.axis === 'x' && g.kind === 'flush'));
  assert.ok(res.guides.some((g) => g.axis === 'z' && g.kind === 'edge'));
  assert.equal(computeCollisions([base, { ...drag, x: res.x, z: res.z }], getSpec, walls, off).size, 0);
});

test('4. 코너 동시 스냅 (벽 Z 밀착 + 이웃 가구 X 밀착 동시 성립, 충돌 0건)', () => {
  const walls = rectWalls(6, 6);
  const off = roomOffset(walls);
  const innerLimit = 3 - WALL_THICKNESS / 2; // 2.94
  const wallZ = -(innerLimit - 0.3); // -2.64 (desk depth 0.6)

  // 이웃 책상이 북쪽 벽에 이미 밀착
  const neighbor: PlacedFurniture = { id: 'n1', specId: 'desk', x: 0, z: wallZ, rotation: 0 };
  const drag: PlacedFurniture = { id: 'd1', specId: 'desk', x: 1.29, z: wallZ + 0.12, rotation: 0 };

  const res = resolveSnapTalkStep({
    dragging: drag,
    rawX: 1.29, // neighbor.maxX(0.6) + 0.6 = 1.20 (delta=-0.09 <= 0.14)
    rawZ: wallZ + 0.12, // wallZ (-2.64) 이내 (0.12 < 0.25)
    walls,
    items: [neighbor, drag],
    getSpec,
    snapOn: true,
    shiftHeld: false,
  });

  approx(res.x, 1.2);
  approx(res.z, wallZ);
  assert.equal(res.hud?.wallSnapped, true);
  assert.equal(res.hud?.kindX, 'flush');
  assert.equal(res.hud?.kindZ, null);
  assert.ok(res.guides.some((g) => g.axis === 'x' && g.kind === 'flush'));
  assert.equal(computeCollisions([neighbor, { ...drag, x: res.x, z: res.z }], getSpec, walls, off).size, 0);
});

test('5. SAT 충돌 방어: 가구 스냅이 벽을 뚫거나 다른 가구와 겹치면 안전 폴백', () => {
  const walls = rectWalls(4, 4); // 내측면 ±1.94
  const off = roomOffset(walls);
  const inner = 2 - WALL_THICKNESS / 2; // 1.94

  // 5a. 벽 바로 옆에 놓인 이웃 가구 때문에 flush 후보가 벽을 침범하는 상황
  // neighbor: box1 (1×1) at x = 1.0 (minX=0.5, maxX=1.5). 오른쪽에 붙이면 x=2.0 → maxX=2.5 (벽 1.94 돌파!)
  const neighborWall: PlacedFurniture = { id: 'nw', specId: 'box1', x: 1.0, z: 0, rotation: 0 };
  const dragWall: PlacedFurniture = { id: 'dw', specId: 'box1', x: 1.92, z: 0, rotation: 0 };
  const resWallGuard = resolveSnapTalkStep({
    dragging: dragWall,
    rawX: 1.92, // flush 후보 x=2.0 (벽 돌파), wallX = 1.94 - 0.5 = 1.44 (neighbor와 겹침)
    rawZ: 0,
    walls,
    items: [neighborWall, dragWall],
    getSpec,
    snapOn: true,
    shiftHeld: false,
  });
  // 벽을 뚫는 x=2.0으로 스냅되지 않아야 함
  assert.notEqual(Math.round(resWallGuard.x * 100), 200);

  // 5b. 두 가구 사이 좁은 틈(0.7m)에 box1(1.0m)을 X flush 시키면 반대쪽 가구와 겹침 → 폴백
  const left: PlacedFurniture = { id: 'l', specId: 'box1', x: -0.85, z: 0, rotation: 0 }; // maxX = -0.35
  const right: PlacedFurniture = { id: 'r', specId: 'box1', x: 0.85, z: 0, rotation: 0 }; // minX = +0.35 (틈=0.7m)
  const dragMid: PlacedFurniture = { id: 'm', specId: 'box1', x: 0, z: 1.1, rotation: 0 };
  // dragMid를 left의 오른쪽(x=0.15) 근처에서 z=0.45로 끌면, left와 X flush(x=0.15 → maxX=0.65) 시 right(minX=0.35)와 겹침!
  // 반면 rawX=0.22, rawZ=1.08이면 Z flush(z=1.0)는 안전, X flush는 충돌 → SAT가 안전 포즈 선택
  const resOverlapGuard = resolveSnapTalkStep({
    dragging: dragMid,
    rawX: 0.22,
    rawZ: 1.08,
    walls,
    items: [left, right, dragMid],
    getSpec,
    snapOn: true,
    shiftHeld: false,
  });
  assert.equal(
    computeCollisions([left, right, { ...dragMid, x: resOverlapGuard.x, z: resOverlapGuard.z }], getSpec, walls, off).size,
    0,
    'SAT 가드 통과 포즈는 충돌이 없어야 함',
  );
});

test('6. 회전 가구(30°/45°/90°) 스냅 톡 밀착 시 충돌 오경보 0건', () => {
  const walls = rectWalls(10, 10);
  const off = roomOffset(walls);

  for (const rot of [30, 45, 90] as const) {
    const a: PlacedFurniture = { id: 'ra', specId: 'desk', x: 0, z: 0, rotation: rot };
    const b: PlacedFurniture = { id: 'rb', specId: 'desk', x: 0, z: 0, rotation: rot };
    const rad = (rot * Math.PI) / 180;
    const halfX = Math.abs(Math.cos(rad)) * 0.6 + Math.abs(Math.sin(rad)) * 0.3;
    const flushX = halfX * 2;

    const res = resolveSnapTalkStep({
      dragging: b,
      rawX: flushX + 0.08,
      rawZ: 0.02,
      walls,
      items: [a, b],
      getSpec,
      snapOn: true,
      shiftHeld: false,
    });
    approx(res.x, flushX);
    assert.equal(res.hud?.kindX, 'flush');
    assert.equal(computeCollisions([a, { ...b, x: res.x, z: res.z }], getSpec, walls, off).size, 0);
  }
});

test('7. 멀리 떨어진 가구(orthGap > 0.35m)는 스냅 톡에서 무시', () => {
  const walls = rectWalls(10, 10);
  const far: PlacedFurniture = { id: 'far', specId: 'box1', x: 0, z: 3.0, rotation: 0 }; // minZ=2.5
  const drag: PlacedFurniture = { id: 'd', specId: 'box1', x: 1.06, z: 0, rotation: 0 }; // maxZ=0.5 → orthGap=2.0 > 0.35

  const res = resolveSnapTalkStep({
    dragging: drag,
    rawX: 1.06,
    rawZ: 0,
    walls,
    items: [far, drag],
    getSpec,
    snapOn: true,
    shiftHeld: false,
  });

  approx(res.x, 1.06);
  approx(res.z, 0);
  assert.deepEqual(res.guides, []);
  assert.equal(res.hud?.kindX, null);
  assert.equal(res.hud?.kindZ, null);
});

test('8. snapOn=false 자유 배치 모드: 벽·가구 모두 무시하고 원시 좌표 반환', () => {
  const walls = rectWalls(6, 6);
  const neighbor: PlacedFurniture = { id: 'n', specId: 'box1', x: 0, z: 0, rotation: 0 };
  const drag: PlacedFurniture = { id: 'd', specId: 'box1', x: 1.05, z: -2.4, rotation: 0 };

  const res = resolveSnapTalkStep({
    dragging: drag,
    rawX: 1.05,
    rawZ: -2.4,
    walls,
    items: [neighbor, drag],
    getSpec,
    snapOn: false,
    shiftHeld: false,
  });

  assert.equal(res.skipWallSnap, true);
  assert.equal(res.x, 1.05);
  assert.equal(res.z, -2.4);
  assert.deepEqual(res.guides, []);
  assert.deepEqual(res.hud, {
    dragging: true,
    snapTalkOn: false,
    shiftHeld: false,
    wallSnapped: false,
    kindX: null,
    kindZ: null,
  });
});

test('9. shiftHeld=true 정밀 정렬 오버라이드: snapOn 무관하게 방 전체 edge/center 정렬 작동', () => {
  const walls = rectWalls(10, 10);
  const far: PlacedFurniture = { id: 'far', specId: 'boxWide', x: 1.5, z: -3.0, rotation: 0 };
  const drag: PlacedFurniture = { id: 'd', specId: 'box1', x: 1.56, z: 2.0, rotation: 0 };

  for (const snapOn of [true, false]) {
    const res = resolveSnapTalkStep({
      dragging: drag,
      rawX: 1.56, // far.cx = 1.5 (delta = -0.06 <= 0.12), orthGap > 4m
      rawZ: 2.0,
      walls,
      items: [far, drag],
      getSpec,
      snapOn,
      shiftHeld: true,
    });
    assert.equal(res.skipWallSnap, true);
    approx(res.x, 1.5);
    assert.equal(res.hud?.shiftHeld, true);
    assert.equal(res.hud?.snapTalkOn, snapOn);
    assert.equal(res.hud?.kindX, 'center');
    assert.equal(res.hud?.wallSnapped, false);
    assert.ok(res.guides.some((g) => g.axis === 'x' && g.kind === 'center'));
  }
});

test('10. wallMounted(창문·벽 콘센트) 제외 및 HUD 헬퍼 동작', () => {
  const walls = rectWalls(6, 6);
  const engine = new SnapTalkEngine();

  for (const specId of ['win', 'outlet'] as const) {
    const item: PlacedFurniture = { id: `w_${specId}`, specId, x: 0.1, z: -2.9, rotation: 0 };
    const res = engine.resolveStep({
      dragging: item,
      rawX: 0.1,
      rawZ: -2.9,
      walls,
      items: [item],
      getSpec,
      snapOn: true,
      shiftHeld: false,
    });
    assert.equal(res.skipWallSnap, false);
    assert.equal(res.x, 0.1);
    assert.equal(res.z, -2.9);
    assert.deepEqual(res.guides, []);
    assert.equal(res.hud, null);
  }

  // Idle HUD & equality helper
  assert.equal(resolveSnapTalkIdleHud(true, { wallMounted: true }), null);
  const idleOn = resolveSnapTalkIdleHud(true);
  const idleOff = resolveSnapTalkIdleHud(false);
  assert.deepEqual(idleOn, {
    dragging: true,
    snapTalkOn: true,
    shiftHeld: false,
    wallSnapped: false,
    kindX: null,
    kindZ: null,
  });
  assert.equal(snapTalkHudEqual(idleOn, { ...idleOn! }), true);
  assert.equal(snapTalkHudEqual(idleOn, idleOff), false);
  assert.equal(snapTalkHudEqual(null, null), true);
  assert.equal(snapTalkHudEqual(idleOn, null), false);
});
