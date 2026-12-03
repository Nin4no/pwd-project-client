import type { FurnitureSpec, PlacedFurniture, Point, Wall } from '../../domain/types';
import {
  WALL_THICKNESS,
  dist,
  furnitureOBB,
  isWallSurfaceSpec,
  obbOverlap,
  roomOffset,
  snapToWalls,
  verticalRange,
  wallOBB,
  type OBB,
} from '../geometry';
import {
  AlignSnapEngine,
  type AlignGuideSegment,
  type AlignKind,
} from './alignSnap';

export const WALL_SNAP_THRESHOLD = 0.25;
export const SNAP_TALK_FLUSH_THRESHOLD = 0.14;
export const SNAP_TALK_EDGE_BONUS_THRESHOLD = 0.10;
export const SNAP_TALK_MAX_ORTH_GAP = 0.35;
export const SHIFT_ALIGN_THRESHOLD = 0.12;

const FLOAT_TOL = 1e-9;
const WALL_CONTACT_TOL = 1e-3;
const GUIDE_RECOMPUTE_EPS = 1e-4;

export interface SnapTalkHudStatus {
  dragging: boolean;
  snapTalkOn: boolean;
  shiftHeld: boolean;
  wallSnapped: boolean;
  kindX: AlignKind | null;
  kindZ: AlignKind | null;
}

export interface SnapTalkStepInput {
  dragging: PlacedFurniture;
  rawX: number;
  rawZ: number;
  walls: ReadonlyArray<Wall>;
  items: ReadonlyArray<PlacedFurniture>;
  getSpec: (specId: string) => FurnitureSpec | undefined;
  snapOn: boolean;
  shiftHeld: boolean;
}

export interface SnapTalkStepOutput {
  x: number;
  z: number;
  skipWallSnap: boolean;
  guides: AlignGuideSegment[];
  hud: SnapTalkHudStatus | null;
}

interface WallContactSummary {
  snapped: boolean;
  lockX: boolean;
  lockZ: boolean;
}

type FallbackTier = 'both' | 'x_only' | 'z_only' | 'wall_only' | 'raw';

function projectObbRadius(o: OBB, n: { x: number; z: number }): number {
  const c = Math.cos(o.angle);
  const s = Math.sin(o.angle);
  const axX = c;
  const axZ = -s;
  const azX = s;
  const azZ = c;
  return (
    Math.abs(axX * n.x + axZ * n.z) * o.hw +
    Math.abs(azX * n.x + azZ * n.z) * o.hd
  );
}

function detectWallContacts(
  x: number,
  z: number,
  dragging: PlacedFurniture,
  spec: FurnitureSpec,
  walls: ReadonlyArray<Wall>,
  offset: Point,
  tol = WALL_CONTACT_TOL,
): WallContactSummary {
  let snapped = false;
  let lockX = false;
  let lockZ = false;

  const obb = furnitureOBB({ ...dragging, x, z }, spec);

  for (const w of walls) {
    const a = { x: w.a.x - offset.x, y: w.a.y - offset.y };
    const b = { x: w.b.x - offset.x, y: w.b.y - offset.y };
    const len = dist(a, b);
    if (len < 1e-6) continue;

    const ux = (b.x - a.x) / len;
    const uz = (b.y - a.y) / len;
    const n = { x: -uz, z: ux };

    const along = (x - a.x) * ux + (z - a.y) * uz;
    const alongR = projectObbRadius(obb, { x: ux, z: uz });
    if (along + alongR < -1e-4 || along - alongR > len + 1e-4) continue;

    const signed = (x - a.x) * n.x + (z - a.y) * n.z;
    const r = projectObbRadius(obb, n);
    const gap = Math.abs(signed) - r - WALL_THICKNESS / 2;

    if (gap >= -tol && gap <= tol) {
      snapped = true;
      if (Math.abs(n.x) > 0.5) lockX = true;
      if (Math.abs(n.z) > 0.5) lockZ = true;
    }
  }

  return { snapped, lockX, lockZ };
}

/** HUD 상태 얕은 비교 (60fps 드래그 중 불필요한 React 리렌더 방지) */
export function snapTalkHudEqual(
  a: SnapTalkHudStatus | null,
  b: SnapTalkHudStatus | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.dragging === b.dragging &&
    a.snapTalkOn === b.snapTalkOn &&
    a.shiftHeld === b.shiftHeld &&
    a.wallSnapped === b.wallSnapped &&
    a.kindX === b.kindX &&
    a.kindZ === b.kindZ
  );
}

/** 드래그 시작/이동 전 또는 대기 상태의 스냅 톡 HUD 상태 계산 */
export function resolveSnapTalkIdleHud(
  snapOn: boolean,
  opts?: { wallMounted?: boolean; shiftHeld?: boolean },
): SnapTalkHudStatus | null {
  if (opts?.wallMounted) return null;
  return {
    dragging: true,
    snapTalkOn: snapOn,
    shiftHeld: Boolean(opts?.shiftHeld),
    wallSnapped: false,
    kindX: null,
    kindZ: null,
  };
}

/**
 * 스냅 톡(벽 + 인접 가구 밀착 + 코너 동시 스냅 + SAT 충돌 방어) 통합 솔버.
 * DOM/WebGL 의존성이 전혀 없는 순수 수학 SRP 엔진.
 */
export class SnapTalkEngine {
  private readonly alignEngine: AlignSnapEngine;

  constructor(alignEngine?: AlignSnapEngine) {
    this.alignEngine = alignEngine ?? new AlignSnapEngine();
  }

  resolveStep(input: SnapTalkStepInput): SnapTalkStepOutput {
    const { dragging, rawX, rawZ, walls, items, getSpec, snapOn, shiftHeld } = input;
    const spec = getSpec(dragging.specId);

    // 1. 벽 부착형(창문·문·콘센트 등)은 기존 store.patch 벽 스냅 경로 유지
    if (!spec || spec.wallMounted || isWallSurfaceSpec(spec)) {
      return {
        x: rawX,
        z: rawZ,
        skipWallSnap: false,
        guides: [],
        hud: null,
      };
    }

    // 2. Shift 정밀 정렬 모드 (스냅 톡 ON/OFF 무관하게 방 전체 flush/edge/center 정렬)
    if (shiftHeld) {
      const res = this.alignEngine.snap({
        dragging,
        rawX,
        rawZ,
        items,
        getSpec,
        options: {
          allowedKinds: ['flush', 'edge', 'center'],
          threshold: SHIFT_ALIGN_THRESHOLD,
          maxOrthGap: Infinity,
        },
      });
      return {
        x: res.x,
        z: res.z,
        skipWallSnap: true,
        guides: res.guides,
        hud: {
          dragging: true,
          snapTalkOn: snapOn,
          shiftHeld: true,
          wallSnapped: false,
          kindX: res.matchX?.kind ?? null,
          kindZ: res.matchZ?.kind ?? null,
        },
      };
    }

    // 3. 스냅 톡 OFF && !Shift -> 완전 자유 배치
    if (!snapOn) {
      return {
        x: rawX,
        z: rawZ,
        skipWallSnap: true,
        guides: [],
        hud: {
          dragging: true,
          snapTalkOn: false,
          shiftHeld: false,
          wallSnapped: false,
          kindX: null,
          kindZ: null,
        },
      };
    }

    // 4. 스냅 톡 ON && !Shift -> 4-Step Solver
    const wallsArr = walls as Wall[];
    const offset = roomOffset(wallsArr);

    // Step 1: Wall Snap Pass
    const wallRes = snapToWalls(
      { ...dragging, x: rawX, z: rawZ },
      spec,
      wallsArr,
      offset,
      WALL_SNAP_THRESHOLD,
    );
    const wallX = wallRes.x;
    const wallZ = wallRes.z;
    const wallContacts = detectWallContacts(wallX, wallZ, dragging, spec, wallsArr, offset);
    const wallLockX = wallContacts.lockX;
    const wallLockZ = wallContacts.lockZ;

    // Step 2: Adjacent Furniture Snap Pass (Corner-Aware)
    const flushRes = this.alignEngine.snap({
      dragging,
      rawX: wallX,
      rawZ: wallZ,
      items,
      getSpec,
      options: {
        allowedKinds: ['flush'],
        threshold: SNAP_TALK_FLUSH_THRESHOLD,
        maxOrthGap: SNAP_TALK_MAX_ORTH_GAP,
      },
    });

    const wallDeltaX = Math.abs(wallX - rawX);
    const wallDeltaZ = Math.abs(wallZ - rawZ);

    let candX = wallX;
    let candZ = wallZ;
    let useFurnX = false;
    let useFurnZ = false;
    let chosenKindX: AlignKind | null = null;
    let chosenKindZ: AlignKind | null = null;
    let edgeTargetIdsX: ReadonlySet<string> | undefined;
    let edgeTargetIdsZ: ReadonlySet<string> | undefined;

    if (flushRes.matchX) {
      const furnDeltaX = Math.abs(flushRes.x - rawX);
      if (!wallLockX || furnDeltaX < wallDeltaX - FLOAT_TOL) {
        candX = flushRes.x;
        useFurnX = true;
        chosenKindX = 'flush';
      }
    }

    if (flushRes.matchZ) {
      const furnDeltaZ = Math.abs(flushRes.z - rawZ);
      if (!wallLockZ || furnDeltaZ < wallDeltaZ - FLOAT_TOL) {
        candZ = flushRes.z;
        useFurnZ = true;
        chosenKindZ = 'flush';
      }
    }

    // Co-planar Edge Bonus: 한 축이 이웃 가구와 flush 밀착되었고 직교 축이 벽/가구에 잠기지 않았을 때
    if (useFurnX && flushRes.matchX && !useFurnZ && !wallLockZ) {
      const targets = new Set(flushRes.matchX.targetIds);
      const edgeRes = this.alignEngine.snap({
        dragging,
        rawX: candX,
        rawZ: wallZ,
        items,
        getSpec,
        options: {
          allowedKinds: ['edge'],
          threshold: SNAP_TALK_EDGE_BONUS_THRESHOLD,
          maxOrthGap: SNAP_TALK_MAX_ORTH_GAP,
          targetIds: targets,
        },
      });
      if (edgeRes.matchZ) {
        candZ = edgeRes.z;
        useFurnZ = true;
        chosenKindZ = 'edge';
        edgeTargetIdsZ = targets;
      }
    } else if (useFurnZ && flushRes.matchZ && !useFurnX && !wallLockX) {
      const targets = new Set(flushRes.matchZ.targetIds);
      const edgeRes = this.alignEngine.snap({
        dragging,
        rawX: wallX,
        rawZ: candZ,
        items,
        getSpec,
        options: {
          allowedKinds: ['edge'],
          threshold: SNAP_TALK_EDGE_BONUS_THRESHOLD,
          maxOrthGap: SNAP_TALK_MAX_ORTH_GAP,
          targetIds: targets,
        },
      });
      if (edgeRes.matchX) {
        candX = edgeRes.x;
        useFurnX = true;
        chosenKindX = 'edge';
        edgeTargetIdsX = targets;
      }
    }

    // Step 3: SAT Feasibility Guard (Zero Overlap / Zero Wall Push-Through)
    const wallObbs = wallsArr.map((w) => wallOBB(w, offset));
    const dragRange = verticalRange(spec, dragging);
    const otherFloorObbs: OBB[] = [];
    for (const item of items) {
      if (item.id === dragging.id) continue;
      const otherSpec = getSpec(item.specId);
      if (!otherSpec || otherSpec.wallMounted) continue;
      const otherRange = verticalRange(otherSpec, item);
      if (dragRange[0] >= otherRange[1] - 0.005 || otherRange[0] >= dragRange[1] - 0.005) {
        continue;
      }
      otherFloorObbs.push(furnitureOBB(item, otherSpec));
    }

    const isPoseCollisionFree = (x: number, z: number): boolean => {
      const candObb = furnitureOBB({ ...dragging, x, z }, spec);
      for (const wObb of wallObbs) {
        if (obbOverlap(candObb, wObb, 0.01)) return false;
      }
      for (const otherObb of otherFloorObbs) {
        if (obbOverlap(candObb, otherObb, 0.005)) return false;
      }
      return true;
    };

    const cascade: Array<{ x: number; z: number; tier: FallbackTier }> = [
      { x: candX, z: candZ, tier: 'both' },
      { x: candX, z: wallZ, tier: 'x_only' },
      { x: wallX, z: candZ, tier: 'z_only' },
      { x: wallX, z: wallZ, tier: 'wall_only' },
      { x: rawX, z: rawZ, tier: 'raw' },
    ];

    let finalX = rawX;
    let finalZ = rawZ;
    let winningTier: FallbackTier = 'raw';

    for (const pose of cascade) {
      if (pose.tier === 'raw' || isPoseCollisionFree(pose.x, pose.z)) {
        finalX = pose.x;
        finalZ = pose.z;
        winningTier = pose.tier;
        break;
      }
    }

    // Step 4: 최종 확정 좌표 기준으로 guides / wallSnapped / kindX / kindZ 재계산
    const keptFurnX = useFurnX && (winningTier === 'both' || winningTier === 'x_only');
    const keptFurnZ = useFurnZ && (winningTier === 'both' || winningTier === 'z_only');

    const guides: AlignGuideSegment[] = [];
    let finalKindX: AlignKind | null = null;
    let finalKindZ: AlignKind | null = null;

    if (keptFurnX && chosenKindX) {
      const xCheck = this.alignEngine.snap({
        dragging,
        rawX: finalX,
        rawZ: finalZ,
        items,
        getSpec,
        options: {
          allowedKinds: [chosenKindX],
          threshold: GUIDE_RECOMPUTE_EPS,
          maxOrthGap: SNAP_TALK_MAX_ORTH_GAP,
          targetIds: chosenKindX === 'edge' ? edgeTargetIdsX : undefined,
        },
      });
      if (xCheck.matchX) {
        finalKindX = xCheck.matchX.kind;
        for (const g of xCheck.guides) {
          if (g.axis === 'x') guides.push(g);
        }
      }
    }

    if (keptFurnZ && chosenKindZ) {
      const zCheck = this.alignEngine.snap({
        dragging,
        rawX: finalX,
        rawZ: finalZ,
        items,
        getSpec,
        options: {
          allowedKinds: [chosenKindZ],
          threshold: GUIDE_RECOMPUTE_EPS,
          maxOrthGap: SNAP_TALK_MAX_ORTH_GAP,
          targetIds: chosenKindZ === 'edge' ? edgeTargetIdsZ : undefined,
        },
      });
      if (zCheck.matchZ) {
        finalKindZ = zCheck.matchZ.kind;
        for (const g of zCheck.guides) {
          if (g.axis === 'z') guides.push(g);
        }
      }
    }

    const finalWallContact =
      winningTier === 'raw'
        ? { snapped: false, lockX: false, lockZ: false }
        : detectWallContacts(finalX, finalZ, dragging, spec, wallsArr, offset);

    return {
      x: finalX,
      z: finalZ,
      skipWallSnap: true,
      guides,
      hud: {
        dragging: true,
        snapTalkOn: true,
        shiftHeld: false,
        wallSnapped: finalWallContact.snapped,
        kindX: finalKindX,
        kindZ: finalKindZ,
      },
    };
  }
}

const DEFAULT_SNAP_TALK_ENGINE = new SnapTalkEngine();

export function resolveSnapTalkStep(input: SnapTalkStepInput): SnapTalkStepOutput {
  return DEFAULT_SNAP_TALK_ENGINE.resolveStep(input);
}
