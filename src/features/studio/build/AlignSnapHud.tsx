import type { ReactNode } from 'react';
import type { AlignKind } from '../../../engine/layout/alignSnap';
import type { SnapTalkHudStatus } from '../../../engine/layout/snapTalk';
import { ALIGN_GUIDE_STYLE } from '../../../engine/webgl/alignGuideStyle';
import s from './AlignSnapHud.module.css';

export type AlignSnapHudStatus = SnapTalkHudStatus;

export interface AlignSnapHudProps {
  status: SnapTalkHudStatus | null;
}

const ALIGN_KIND_LABELS: Record<AlignKind, string> = {
  flush: '밀착',
  edge: '모서리 정렬',
  center: '중앙 정렬',
};

function renderAxisMatch(key: string, kind: AlignKind, axisLabel?: 'X' | 'Z') {
  const style = ALIGN_GUIDE_STYLE.kinds[kind];
  return (
    <span key={key} className={s.matchBadge}>
      <span
        className={s.dot}
        style={{ backgroundColor: style.hex }}
        aria-hidden="true"
      />
      {axisLabel ? <span className={s.axisTag}>{axisLabel}</span> : null}
      <span className={s.text}>{ALIGN_KIND_LABELS[kind]}</span>
    </span>
  );
}

function renderWallMatch() {
  return (
    <span key="wall" className={s.matchBadge}>
      <span
        className={s.dot}
        style={{ backgroundColor: 'var(--primary)' }}
        aria-hidden="true"
      />
      <span className={s.text}>벽 밀착</span>
    </span>
  );
}

/** 3D 가구 드래그 중 상단 중앙에 표시되는 스냅 톡 / Shift 스마트 정렬 상태 HUD */
export default function AlignSnapHud({ status }: AlignSnapHudProps) {
  if (!status?.dragging) return null;

  const { snapTalkOn, shiftHeld, wallSnapped, kindX, kindZ } = status;
  const dualFurnSnap = kindX !== null && kindZ !== null;

  if (shiftHeld) {
    const hasSnap = kindX !== null || kindZ !== null;
    const rootClass = hasSnap ? `${s.hud} ${s.hudSnapped}` : `${s.hud} ${s.hudArmed}`;

    return (
      <div className={rootClass} role="status" aria-live="polite">
        <kbd className={`${s.kbd} ${s.kbdActive}`}>Shift</kbd>
        {!hasSnap ? (
          <span className={s.text}>스마트 정렬 모드</span>
        ) : (
          <span className={s.matches}>
            {kindX !== null ? renderAxisMatch('x', kindX, dualFurnSnap ? 'X' : undefined) : null}
            {dualFurnSnap ? <span className={s.divider} aria-hidden="true" /> : null}
            {kindZ !== null ? renderAxisMatch('z', kindZ, dualFurnSnap ? 'Z' : undefined) : null}
          </span>
        )}
      </div>
    );
  }

  if (snapTalkOn) {
    const badges: ReactNode[] = [];
    if (wallSnapped) badges.push(renderWallMatch());
    if (kindX !== null) badges.push(renderAxisMatch('x', kindX, dualFurnSnap ? 'X' : undefined));
    if (kindZ !== null) badges.push(renderAxisMatch('z', kindZ, dualFurnSnap ? 'Z' : undefined));

    const hasAnySnap = badges.length > 0;
    const rootClass = hasAnySnap ? `${s.hud} ${s.hudSnapped}` : `${s.hud} ${s.hudArmed}`;

    return (
      <div className={rootClass} role="status" aria-live="polite">
        <span className={hasAnySnap ? `${s.pill} ${s.pillActive}` : s.pill}>스냅 톡</span>
        {!hasAnySnap ? (
          <span className={s.text}>벽·가구에 가까이 대면 톡 붙어요 · Shift 정밀 정렬</span>
        ) : (
          <span className={s.matches}>
            {badges.map((badge, idx) => (
              <span key={idx} className={s.matchGroup}>
                {idx > 0 ? <span className={s.divider} aria-hidden="true" /> : null}
                {badge}
              </span>
            ))}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className={s.hud} role="status" aria-live="polite">
      <kbd className={s.kbd}>Shift</kbd>
      <span className={s.text}>자유 배치 중 · 누른 채 드래그하면 정렬</span>
    </div>
  );
}
