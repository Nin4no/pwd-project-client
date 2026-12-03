import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CarouselSmoothScroller,
  DEFAULT_CAROUSEL_SPRING_CONFIG,
  clampFrameDeltaSeconds,
  computeSpringOmega,
  stepCriticallyDampedSpring,
  type MotionScheduler,
  type ScrollTrackTarget,
} from '../../src/features/home/cardCarouselMotion';
import {
  computeCloneCount,
  computeRealContentWidth,
  computeSilentWrap,
  computeStepPlan,
  hasRealOverflow,
  type LoopTrackGeometry,
} from '../../src/features/home/cardCarouselLoop';

/** 테스트용 결정론적 rAF 스케줄러 */
class MockScheduler implements MotionScheduler {
  private currentTimeMs = 0;
  private nextId = 1;
  private queue = new Map<number, (ts: number) => void>();

  requestAnimationFrame = (cb: (timestamp: number) => void): number => {
    const id = this.nextId++;
    this.queue.set(id, cb);
    return id;
  };

  cancelAnimationFrame = (id: number): void => {
    this.queue.delete(id);
  };

  now = (): number => this.currentTimeMs;

  pendingCount(): number {
    return this.queue.size;
  }

  /** 지정 시간(ms)만큼 시계를 전진시키고 현재 대기 중인 rAF 콜백들을 1프레임 실행한다 */
  stepFrame(dtMs = 16.6667): void {
    this.currentTimeMs += dtMs;
    const batch = Array.from(this.queue.entries());
    this.queue.clear();
    for (const [, cb] of batch) {
      cb(this.currentTimeMs);
    }
  }

  /** 활성 큐가 빌 때까지(최대 maxFrames) 프레임을 진행한다 */
  drain(dtMs = 16.6667, maxFrames = 120): number {
    let frames = 0;
    while (this.queue.size > 0 && frames < maxFrames) {
      this.stepFrame(dtMs);
      frames++;
    }
    return frames;
  }
}

function createMockTrack(initialScrollLeft = 0): ScrollTrackTarget {
  return {
    scrollLeft: initialScrollLeft,
    style: {
      scrollSnapType: '',
      scrollBehavior: '',
    },
  };
}

function makeGeometry(itemCount = 6, cardWidth = 300, gap = 20, clientWidth = 940): LoopTrackGeometry {
  const realContentWidth = computeRealContentWidth(itemCount, cardWidth, gap);
  const overflow = hasRealOverflow(itemCount, realContentWidth, clientWidth);
  const cloneCount = computeCloneCount(itemCount, overflow);
  const totalSlots = itemCount + cloneCount * 2;
  const stride = cardWidth + gap;
  const slotOffsets = Array.from({ length: totalSlots }, (_, i) => i * stride);
  const scrollWidth = computeRealContentWidth(totalSlots, cardWidth, gap);
  return {
    itemCount,
    cloneCount,
    slotOffsets,
    maxScroll: Math.max(0, scrollWidth - clientWidth),
  };
}

describe('cardCarouselMotion: critically damped spring physics', () => {
  it('from rest, produces strictly monotonic trajectory with zero overshoot and settles in ~520-620ms', () => {
    const start = 960;
    const target = 1280; // 320px 1-card stride
    const dt = 1 / 60;

    let state = { position: start, velocity: 0 };
    let elapsedMs = 0;
    let prevPos = start;
    let settled = false;

    for (let i = 0; i < 120; i++) {
      const next = stepCriticallyDampedSpring(state, target, dt);
      elapsedMs += dt * 1000;

      // 엄격 단조 증가(역행 0) 및 오버슈트 0
      assert.ok(next.position >= prevPos, `backtrack detected at frame ${i}: ${next.position} < ${prevPos}`);
      assert.ok(next.position <= target, `overshoot detected at frame ${i}: ${next.position} > ${target}`);

      prevPos = next.position;
      state = { position: next.position, velocity: next.velocity };
      if (next.settled) {
        settled = true;
        break;
      }
    }

    assert.equal(settled, true);
    assert.equal(state.position, target);
    assert.equal(state.velocity, 0);
    assert.ok(
      elapsedMs >= 520 && elapsedMs <= 620,
      `expected 1-card settle in 520-620ms, got ${elapsedMs.toFixed(1)}ms`,
    );
  });

  it('clamps raw frame deltas safely for negative, NaN, and large tab-switch spikes', () => {
    assert.equal(clampFrameDeltaSeconds(-10), 0);
    assert.equal(clampFrameDeltaSeconds(0), 0);
    assert.equal(clampFrameDeltaSeconds(Number.NaN), 0);
    assert.equal(clampFrameDeltaSeconds(16), 0.016);
    assert.equal(clampFrameDeltaSeconds(500), DEFAULT_CAROUSEL_SPRING_CONFIG.maxDtSeconds);
    assert.equal(clampFrameDeltaSeconds(500, 0.03), 0.03);
    assert.ok(computeSpringOmega(0.38) > 16 && computeSpringOmega(0.38) < 17);
  });
});

describe('CarouselSmoothScroller: glide, retargeting, clone wrap, cancel, reduced motion', () => {
  it('suppresses scroll-snap throughout glide, lands exactly, applies atomic clone wrap, then restores snap on next rAF', () => {
    const track = createMockTrack(2560);
    const scheduler = new MockScheduler();
    const geometry = makeGeometry();
    let completeCalledWith: number | null = null;
    let snapDuringComplete = '';

    const scroller = new CarouselSmoothScroller(track, {
      scheduler,
      onComplete: (finalLeft) => {
        completeCalledWith = finalLeft;
        snapDuringComplete = track.style.scrollSnapType;
        const wrap = computeSilentWrap(finalLeft, geometry);
        return wrap.needsWrap ? wrap.targetScrollLeft : null;
      },
    });

    scroller.glideTo(2880); // slot 8 -> slot 9 (head clone)
    assert.equal(scroller.isActive(), true);
    assert.equal(track.style.scrollSnapType, 'none');
    assert.equal(track.style.scrollBehavior, 'auto');

    // 글라이드 도중에는 계속 scrollSnapType === 'none' 유지
    for (let i = 0; i < 10; i++) {
      scheduler.stepFrame(16.6667);
      assert.equal(track.style.scrollSnapType, 'none');
      assert.ok(track.scrollLeft > 2560 && track.scrollLeft <= 2880);
    }

    // 완료될 때까지 진행 (snap 복원 rAF는 아직 실행 전 멈추도록 체크)
    while (scroller.isActive()) {
      scheduler.stepFrame(16.6667);
    }

    // onComplete 시점에 정확히 2880에 도달했고, snap이 여전히 'none'인 채로 960으로 원자적 래핑됨
    assert.equal(completeCalledWith, 2880);
    assert.equal(snapDuringComplete, 'none');
    assert.equal(track.scrollLeft, 960);
    assert.equal(track.style.scrollSnapType, 'none');
    assert.equal(scroller.isSnapSuppressed(), true);

    // 다음 rAF에서 scroll-snap 복원
    scheduler.stepFrame(16.6667);
    assert.equal(track.style.scrollSnapType, '');
    assert.equal(track.style.scrollBehavior, '');
    assert.equal(scroller.isSnapSuppressed(), false);
    assert.equal(scheduler.pendingCount(), 0);
  });

  it('preserves velocity and advances 2 slots cleanly on rapid > -> > mid-flight without overshoot', () => {
    const track = createMockTrack(960);
    const scheduler = new MockScheduler();
    const scroller = new CarouselSmoothScroller(track, { scheduler });

    scroller.glideTo(1280);
    for (let i = 0; i < 6; i++) {
      scheduler.stepFrame(16.6667);
    }

    const midPos = scroller.getPosition();
    const midVel = scroller.getVelocity();
    assert.ok(midPos > 960 && midPos < 1280);
    assert.ok(midVel > 500, `expected strong positive velocity mid-flight, got ${midVel}`);

    // 빠른 2번째 우측 클릭 -> 활성 목표(1280)에서 1600으로 리타게팅
    scroller.glideTo(1600);
    assert.equal(scroller.getPosition(), midPos);
    assert.equal(scroller.getVelocity(), midVel);
    assert.equal(scroller.getTarget(), 1600);

    let prev = midPos;
    while (scroller.isActive()) {
      scheduler.stepFrame(16.6667);
      assert.ok(track.scrollLeft >= prev, 'rapid > -> > must stay monotonic');
      assert.ok(track.scrollLeft <= 1600, 'rapid > -> > must not overshoot 1600');
      prev = track.scrollLeft;
    }

    assert.equal(track.scrollLeft, 1600);
    scheduler.drain();
    assert.equal(track.style.scrollSnapType, '');
  });

  it('smoothly brakes and reverses on rapid > -> < mid-flight without position jump', () => {
    const geometry = makeGeometry();
    const track = createMockTrack(960);
    const scheduler = new MockScheduler();
    const scroller = new CarouselSmoothScroller(track, { scheduler });

    // 1) > 클릭: 960 -> 1280
    const step1 = computeStepPlan(1, scroller.getPosition(), geometry, {
      pendingTarget: scroller.getTarget(),
    });
    assert.equal(step1.targetScrollLeft, 1280);
    scroller.glideTo(step1.targetScrollLeft);

    for (let i = 0; i < 6; i++) {
      scheduler.stepFrame(16.6667);
    }

    const posAtReverse = scroller.getPosition();
    const velAtReverse = scroller.getVelocity();
    assert.ok(posAtReverse > 1050 && posAtReverse < 1260);
    assert.ok(velAtReverse > 0);

    // 2) < 클릭: 활성 논리 목표(1280) 기준 이전 슬롯(960)으로 리타게팅
    const step2 = computeStepPlan(-1, scroller.getPosition(), geometry, {
      pendingTarget: scroller.getTarget(),
    });
    assert.equal(step2.shouldScroll, true);
    assert.equal(step2.targetScrollLeft, 960);

    scroller.glideTo(step2.targetScrollLeft);
    // 리타게팅 직후 위치/속도가 끊기지 않고 연속 보존됨
    assert.equal(scroller.getPosition(), posAtReverse);
    assert.equal(scroller.getVelocity(), velAtReverse);

    // 첫 프레임은 양의 관성으로 부드럽게 감속(급격한 역점프 없음)
    scheduler.stepFrame(16.6667);
    assert.ok(
      Math.abs(track.scrollLeft - posAtReverse) < 40,
      'reversal must not cause a sudden position jump',
    );
    assert.ok(scroller.getVelocity() < velAtReverse, 'velocity must immediately start braking');

    // 최종적으로 정확히 960에 정착
    while (scroller.isActive()) {
      scheduler.stepFrame(16.6667);
    }
    assert.equal(track.scrollLeft, 960);
  });

  it('shifts DOM scrollLeft and internal coordinates atomically while preserving velocity across clone boundary', () => {
    const geometry = makeGeometry(); // realStart=960, headStart=2880, span=1920
    const track = createMockTrack(2560);
    const scheduler = new MockScheduler();
    const scroller = new CarouselSmoothScroller(track, { scheduler });

    scroller.glideTo(2880);
    for (let i = 0; i < 5; i++) {
      scheduler.stepFrame(16.6667);
    }

    const beforePos = scroller.getPosition();
    const beforeVel = scroller.getVelocity();
    const plan = computeStepPlan(1, beforePos, geometry, { pendingTarget: scroller.getTarget() });
    assert.equal(plan.shouldScroll, true);
    assert.ok(plan.preShiftScrollLeft !== null);
    assert.equal(plan.targetScrollLeft, 1280);

    const delta = plan.preShiftScrollLeft - beforePos;
    assert.ok(Math.abs(delta + 1920) < 0.001);

    scroller.shiftBy(delta);
    assert.ok(Math.abs(scroller.getPosition() - plan.preShiftScrollLeft) < 0.001);
    assert.ok(Math.abs(track.scrollLeft - plan.preShiftScrollLeft) < 0.001);
    assert.equal(scroller.getVelocity(), beforeVel);

    scroller.glideTo(plan.targetScrollLeft);
    while (scroller.isActive()) {
      scheduler.stepFrame(16.6667);
    }
    assert.equal(track.scrollLeft, 1280);
  });

  it('cancels immediately on manual gesture, restores snap synchronously, and supports instantTo & dispose', () => {
    const track = createMockTrack(960);
    const scheduler = new MockScheduler();
    let cancelCount = 0;

    const scroller = new CarouselSmoothScroller(track, {
      scheduler,
      onCancel: () => {
        cancelCount++;
      },
    });

    scroller.glideTo(1280);
    scheduler.stepFrame(16.6667);
    const interruptedPos = track.scrollLeft;

    // 수동 입력 취소 -> 즉시 rAF 중단 및 snap 동기 복원
    scroller.cancel();
    assert.equal(cancelCount, 1);
    assert.equal(scroller.isActive(), false);
    assert.equal(scroller.isSnapSuppressed(), false);
    assert.equal(track.style.scrollSnapType, '');
    assert.equal(track.style.scrollBehavior, '');
    assert.equal(scheduler.pendingCount(), 0);
    assert.equal(track.scrollLeft, interruptedPos);

    // reduced-motion 즉시 이동 모드 (글라이드 루프 없이 1프레임 후 snap 복원)
    scroller.instantTo(1600);
    assert.equal(scroller.isActive(), false);
    assert.equal(track.scrollLeft, 1600);
    assert.equal(track.style.scrollSnapType, 'none');
    assert.equal(scheduler.pendingCount(), 1);
    scheduler.stepFrame(16.6667);
    assert.equal(track.style.scrollSnapType, '');
    assert.equal(scheduler.pendingCount(), 0);

    // dispose(): 활성 글라이드 정리 + 스타일 복원 + 이후 호출 무시
    scroller.glideTo(1920);
    assert.equal(scroller.isActive(), true);
    scroller.dispose();
    assert.equal(scroller.isActive(), false);
    assert.equal(track.style.scrollSnapType, '');
    assert.equal(scheduler.pendingCount(), 0);
    scroller.glideTo(2240);
    assert.equal(scroller.isActive(), false);
  });
});
