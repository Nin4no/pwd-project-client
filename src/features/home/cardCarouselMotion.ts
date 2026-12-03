/**
 * 순수 TypeScript 캐러셀 슬라이드 물리 엔진 및 인터럽트 가능 rAF 스크롤 컨트롤러.
 * - 임계 감쇠 스프링(critically damped spring, ζ = 1.0)의 해석해를 사용해
 *   오버슈트·역행 없이 C1 연속으로 부드럽게 가속·감속한다.
 * - 빠른 연타(>`>`, >`<) 시 현재 위치·속도를 보존해 자연스럽게 리타게팅한다.
 * - 슬라이드 전 구간 동안 scroll-snap을 비활성화하고 정확한 슬롯 경계 도달 및
 *   클론 무음 래핑 직후 다음 rAF에 복원해 Chrome scroll-snap 끝단 튐(end-jerk)을 제거한다.
 */

export interface CriticallyDampedSpringConfig {
  /** Apple 스타일 스프링 응답 시간(초, ω = 2π / responseSeconds). 기본 0.38s → 1카드 약 550~580ms 정착 */
  responseSeconds: number;
  /** 목표 위치 도달 판정 허용 오차(px). 기본 0.35px */
  positionEpsilonPx: number;
  /** 정지 판정 허용 속도(px/s). 기본 12px/s */
  velocityEpsilonPxPerSec: number;
  /** 프레임 델타 상한(초, 탭 전환/GC 스파이크 방어). 기본 0.05s(50ms) */
  maxDtSeconds: number;
  /** 안전 최대 지속 시간(ms, 결정론적 종료 보장). 기본 1200ms */
  maxDurationMs: number;
}

export const DEFAULT_CAROUSEL_SPRING_CONFIG: Readonly<CriticallyDampedSpringConfig> = Object.freeze({
  responseSeconds: 0.38,
  positionEpsilonPx: 0.35,
  velocityEpsilonPxPerSec: 12,
  maxDtSeconds: 0.05,
  maxDurationMs: 1200,
});

export interface SpringState {
  position: number;
  velocity: number;
}

export interface SpringStepResult extends SpringState {
  settled: boolean;
}

export interface ScrollTrackTarget {
  scrollLeft: number;
  style: {
    scrollSnapType: string;
    scrollBehavior: string;
  };
}

export interface MotionScheduler {
  requestAnimationFrame: (callback: (timestamp: number) => void) => number;
  cancelAnimationFrame: (id: number) => void;
  now: () => number;
}

export interface CarouselSmoothScrollerOptions {
  config?: Partial<CriticallyDampedSpringConfig>;
  scheduler?: MotionScheduler;
  /**
   * 프로그래매틱 글라이드가 정확한 목표에 도달한 직후(scroll-snap 복원 전) 호출된다.
   * 숫자를 반환하면 scroll-snap이 아직 꺼진 상태에서 해당 위치로 원자적 무음 래핑을 수행한다.
   */
  onComplete?: (finalScrollLeft: number) => number | null | void;
  /** 수동 입력(wheel/touch/pointer) 또는 dispose로 글라이드가 중단될 때 호출된다. */
  onCancel?: () => void;
}

export interface GlideOptions {
  /** 시작 위치를 명시적으로 지정할 때 사용 (기본: 활성 중이면 내부 position, 정지 중이면 el.scrollLeft) */
  from?: number;
}

/** 응답 시간(초)에서 고유 각진동수 ω(rad/s)를 계산한다. */
export function computeSpringOmega(responseSeconds: number): number {
  const safeResponse =
    Number.isFinite(responseSeconds) && responseSeconds > 0.01
      ? responseSeconds
      : DEFAULT_CAROUSEL_SPRING_CONFIG.responseSeconds;
  return (2 * Math.PI) / safeResponse;
}

/** 원시 프레임 간격(ms)을 [0, maxDtSeconds] 범위의 초 단위로 클램프한다. */
export function clampFrameDeltaSeconds(
  rawDtMs: number,
  maxDtSeconds = DEFAULT_CAROUSEL_SPRING_CONFIG.maxDtSeconds,
): number {
  if (!Number.isFinite(rawDtMs) || rawDtMs <= 0) return 0;
  const safeMax =
    Number.isFinite(maxDtSeconds) && maxDtSeconds > 0
      ? maxDtSeconds
      : DEFAULT_CAROUSEL_SPRING_CONFIG.maxDtSeconds;
  return Math.min(rawDtMs / 1000, safeMax);
}

/**
 * 임계 감쇠 스프링(ζ = 1.0)의 정확한 해석적 1스텝 적분:
 *   x(dt) = (x0 + (v0 + ω·x0)·dt) · e^(-ω·dt)
 *   v(dt) = (v0 - ω·(v0 + ω·x0)·dt) · e^(-ω·dt)
 *   position = target + x(dt)
 */
export function stepCriticallyDampedSpring(
  state: SpringState,
  target: number,
  dtSeconds: number,
  config?: Partial<CriticallyDampedSpringConfig>,
): SpringStepResult {
  const responseSeconds = config?.responseSeconds ?? DEFAULT_CAROUSEL_SPRING_CONFIG.responseSeconds;
  const positionEpsilonPx =
    config?.positionEpsilonPx ?? DEFAULT_CAROUSEL_SPRING_CONFIG.positionEpsilonPx;
  const velocityEpsilonPxPerSec =
    config?.velocityEpsilonPxPerSec ?? DEFAULT_CAROUSEL_SPRING_CONFIG.velocityEpsilonPxPerSec;

  const safeDt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
  const x0 = state.position - target;
  const v0 = state.velocity;

  if (safeDt === 0) {
    const settled =
      Math.abs(x0) <= positionEpsilonPx && Math.abs(v0) <= velocityEpsilonPxPerSec;
    return settled
      ? { position: target, velocity: 0, settled: true }
      : { position: state.position, velocity: v0, settled: false };
  }

  const omega = computeSpringOmega(responseSeconds);
  const exp = Math.exp(-omega * safeDt);
  const coeff = v0 + omega * x0;

  const nextX = (x0 + coeff * safeDt) * exp;
  const nextV = (v0 - omega * coeff * safeDt) * exp;

  if (Math.abs(nextX) <= positionEpsilonPx && Math.abs(nextV) <= velocityEpsilonPxPerSec) {
    return {
      position: target,
      velocity: 0,
      settled: true,
    };
  }

  return {
    position: target + nextX,
    velocity: nextV,
    settled: false,
  };
}

function createBrowserScheduler(): MotionScheduler {
  return {
    requestAnimationFrame: (cb) => window.requestAnimationFrame(cb),
    cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
    now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  };
}

/**
 * 인터럽트 가능한 rAF 기반 가로 부드러운 스크롤 컨트롤러 (SRP).
 * - DOM 요소의 scrollLeft와 scrollSnapType/scrollBehavior 수명주기를 일관되게 관리한다.
 * - 언마운트 시 반드시 dispose()를 호출해 rAF와 인라인 스타일을 정리한다.
 */
export class CarouselSmoothScroller {
  private readonly targetEl: ScrollTrackTarget;
  private readonly config: CriticallyDampedSpringConfig;
  private readonly scheduler: MotionScheduler;
  private readonly onComplete?: (finalScrollLeft: number) => number | null | void;
  private readonly onCancel?: () => void;

  private active = false;
  private disposed = false;
  private snapSuppressed = false;
  private glideRafId: number | null = null;
  private snapRestoreRafId: number | null = null;

  private position = 0;
  private velocity = 0;
  private targetScrollLeft: number | null = null;
  private lastTimestampMs: number | null = null;
  private elapsedMs = 0;

  constructor(targetEl: ScrollTrackTarget, options?: CarouselSmoothScrollerOptions) {
    this.targetEl = targetEl;
    this.config = {
      ...DEFAULT_CAROUSEL_SPRING_CONFIG,
      ...options?.config,
    };
    this.scheduler = options?.scheduler ?? createBrowserScheduler();
    this.onComplete = options?.onComplete;
    this.onCancel = options?.onCancel;
    this.position = targetEl.scrollLeft;
  }

  isActive(): boolean {
    return this.active;
  }

  /** 글라이드 진행 중이거나 완료 직후 snap 복원 rAF 대기 중이면 true */
  isSnapSuppressed(): boolean {
    return this.snapSuppressed;
  }

  /** 활성 글라이드 중이면 서브픽셀 내부 위치, 정지 상태면 DOM scrollLeft 반환 */
  getPosition(): number {
    return this.active ? this.position : this.targetEl.scrollLeft;
  }

  /** 활성 글라이드 중이면 현재 논리 목표 위치, 정지 상태면 null 반환 */
  getTarget(): number | null {
    return this.active ? this.targetScrollLeft : null;
  }

  getVelocity(): number {
    return this.active ? this.velocity : 0;
  }

  /**
   * 클론 경계 사전 정규화(preShift) 시 현재 속도를 보존한 채
   * DOM scrollLeft와 내부 position·target을 동일한 delta만큼 원자적으로 이동한다.
   */
  shiftBy(delta: number): void {
    if (this.disposed || !Number.isFinite(delta) || delta === 0) return;

    this.cancelSnapRestoreRaf();
    this.suppressSnap();

    if (this.active) {
      this.position += delta;
      if (this.targetScrollLeft !== null) {
        this.targetScrollLeft += delta;
      }
      this.targetEl.scrollLeft = this.position;
    } else {
      const next = this.targetEl.scrollLeft + delta;
      this.position = next;
      this.targetEl.scrollLeft = next;
    }
  }

  /**
   * 임계 감쇠 스프링으로 목표 위치까지 부드럽게 글라이드한다.
   * 이미 글라이드가 진행 중이면 현재 위치와 속도를 유지한 채 목표만 갱신(retarget)한다.
   */
  glideTo(target: number, options?: GlideOptions): void {
    if (this.disposed || !Number.isFinite(target)) return;

    this.cancelSnapRestoreRaf();
    this.suppressSnap();

    if (!this.active) {
      this.position =
        options?.from !== undefined && Number.isFinite(options.from)
          ? options.from
          : this.targetEl.scrollLeft;
      this.velocity = 0;
      this.lastTimestampMs = null;
    } else if (options?.from !== undefined && Number.isFinite(options.from)) {
      this.position = options.from;
    }

    this.targetScrollLeft = target;
    this.elapsedMs = 0;

    // 이미 목표에 도달해 있고 속도도 거의 0이면 즉시 정착
    if (
      Math.abs(this.position - target) <= this.config.positionEpsilonPx &&
      Math.abs(this.velocity) <= this.config.velocityEpsilonPxPerSec
    ) {
      this.finishAtTarget(target);
      return;
    }

    this.active = true;
    if (this.glideRafId === null) {
      this.glideRafId = this.scheduler.requestAnimationFrame(this.tick);
    }
  }

  /**
   * 즉시 무음 스냅 (prefers-reduced-motion, 초기 마운트 정렬, 리사이즈 정렬, 수동 스크롤 후 래핑용).
   * scroll-snap을 비활성화한 상태에서 위치를 맞춘 뒤 다음 rAF에 복원한다.
   */
  instantTo(target: number): void {
    if (this.disposed || !Number.isFinite(target)) return;

    this.cancelGlideRaf();
    this.cancelSnapRestoreRaf();

    this.active = false;
    this.velocity = 0;
    this.targetScrollLeft = null;
    this.lastTimestampMs = null;
    this.elapsedMs = 0;
    this.position = target;

    this.suppressSnap();
    this.targetEl.scrollLeft = target;
    this.scheduleSnapRestore();
  }

  /**
   * 수동 제스처(wheel/touchstart/pointerdown) 진입 시 즉시 글라이드를 중단하고
   * scroll-snap을 동기 복원해 네이티브 스크롤이 지연 없이 인계받도록 한다.
   */
  cancel(): void {
    if (this.disposed) return;

    const wasActive = this.active;
    this.cancelGlideRaf();
    this.cancelSnapRestoreRaf();

    this.active = false;
    this.velocity = 0;
    this.targetScrollLeft = null;
    this.lastTimestampMs = null;
    this.elapsedMs = 0;
    this.position = this.targetEl.scrollLeft;

    this.restoreSnapImmediately();

    if (wasActive) {
      this.onCancel?.();
    }
  }

  /** 모든 rAF·상태·인라인 스타일을 정리한다. */
  dispose(): void {
    if (this.disposed) return;
    this.cancelGlideRaf();
    this.cancelSnapRestoreRaf();
    this.active = false;
    this.velocity = 0;
    this.targetScrollLeft = null;
    this.lastTimestampMs = null;
    this.elapsedMs = 0;
    this.restoreSnapImmediately();
    this.disposed = true;
  }

  private readonly tick = (timestamp: number): void => {
    this.glideRafId = null;
    if (this.disposed || !this.active || this.targetScrollLeft === null) return;

    const now = Number.isFinite(timestamp) ? timestamp : this.scheduler.now();
    const rawDtMs = this.lastTimestampMs === null ? 16.6667 : now - this.lastTimestampMs;
    this.lastTimestampMs = now;

    const dtSeconds = clampFrameDeltaSeconds(rawDtMs, this.config.maxDtSeconds);
    this.elapsedMs += dtSeconds * 1000;

    const target = this.targetScrollLeft;
    const stepped = stepCriticallyDampedSpring(
      { position: this.position, velocity: this.velocity },
      target,
      dtSeconds,
      this.config,
    );

    if (stepped.settled || this.elapsedMs >= this.config.maxDurationMs) {
      this.finishAtTarget(target);
      return;
    }

    this.position = stepped.position;
    this.velocity = stepped.velocity;
    this.targetEl.scrollLeft = this.position;

    this.glideRafId = this.scheduler.requestAnimationFrame(this.tick);
  };

  private finishAtTarget(target: number): void {
    this.cancelGlideRaf();
    this.active = false;
    this.velocity = 0;
    this.targetScrollLeft = null;
    this.lastTimestampMs = null;
    this.elapsedMs = 0;
    this.position = target;

    // scrollSnapType === 'none' 유지 상태에서 정확한 슬롯 경계에 안착
    this.targetEl.scrollLeft = target;

    // 클론 경계 무음 래핑이 필요하면 snap이 여전히 꺼진 상태에서 원자적으로 적용
    const wrappedTarget = this.onComplete?.(target);
    if (typeof wrappedTarget === 'number' && Number.isFinite(wrappedTarget)) {
      this.position = wrappedTarget;
      this.targetEl.scrollLeft = wrappedTarget;
    }

    // 다음 rAF에 scroll-snap 복원 (이미 정확한 슬롯 경계이므로 0px 이동 → 끝단 튐 0)
    this.scheduleSnapRestore();
  }

  private suppressSnap(): void {
    this.snapSuppressed = true;
    this.targetEl.style.scrollSnapType = 'none';
    this.targetEl.style.scrollBehavior = 'auto';
  }

  private restoreSnapImmediately(): void {
    if (!this.snapSuppressed) return;
    this.snapSuppressed = false;
    this.targetEl.style.scrollSnapType = '';
    this.targetEl.style.scrollBehavior = '';
  }

  private scheduleSnapRestore(): void {
    this.cancelSnapRestoreRaf();
    this.snapRestoreRafId = this.scheduler.requestAnimationFrame(() => {
      this.snapRestoreRafId = null;
      if (this.disposed || this.active) return;
      this.restoreSnapImmediately();
    });
  }

  private cancelGlideRaf(): void {
    if (this.glideRafId !== null) {
      this.scheduler.cancelAnimationFrame(this.glideRafId);
      this.glideRafId = null;
    }
  }

  private cancelSnapRestoreRaf(): void {
    if (this.snapRestoreRafId !== null) {
      this.scheduler.cancelAnimationFrame(this.snapRestoreRafId);
      this.snapRestoreRafId = null;
    }
  }
}
