export const ROTATION_PRESETS = [-90, 0, 90, 180] as const;

/**
 * 회전 각도 프리셋 버튼의 활성 상태 판별.
 * normalizeRotation 범위 [-180, 180)에서 180°와 -180°는 동일한 방향이므로 180° 프리셋에 매칭한다.
 */
export function isRotationPresetActive(rotDeg: number, deg: number): boolean {
  return deg === 180 ? Math.abs(rotDeg) === 180 : rotDeg === deg;
}
