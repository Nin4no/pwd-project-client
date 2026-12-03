import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIGHTING_PRESETS, computeSunLighting, type LightingPreset } from '../../src/engine/webgl/lighting';

test('computeSunLighting: daylight·afternoon·night 고정 프리셋의 keyDir·fillDir·색상을 반환한다', () => {
  const daylight = computeSunLighting('daylight');
  assert.deepEqual(daylight.keyDir, [0.55, 1.15, 0.82]);
  assert.deepEqual(daylight.keyDir, LIGHTING_PRESETS.daylight.keyDir);
  assert.deepEqual(daylight.fillDir, [-0.82, 0.45, -0.55]);
  assert.deepEqual(daylight.clearColor, LIGHTING_PRESETS.daylight.clearColor);

  const afternoon = computeSunLighting('afternoon');
  assert.deepEqual(afternoon.keyDir, [-0.85, 0.64, 0.72]);
  assert.deepEqual(afternoon.keyDir, LIGHTING_PRESETS.afternoon.keyDir);
  assert.deepEqual(afternoon.fillDir, [0.82, 0.45, -0.55]);
  assert.deepEqual(afternoon.clearColor, LIGHTING_PRESETS.afternoon.clearColor);

  const night = computeSunLighting('night');
  assert.deepEqual(night.keyDir, [0.25, 1.15, 0.35]);
  assert.deepEqual(night.keyDir, LIGHTING_PRESETS.night.keyDir);
  assert.deepEqual(night.fillDir, [-0.82, 0.45, -0.55]);
  assert.deepEqual(night.clearColor, LIGHTING_PRESETS.night.clearColor);
});

test('computeSunLighting: 모든 프리셋에서 keyDir·fillDir은 새 배열 복사본으로 반환된다', () => {
  const presets: LightingPreset[] = ['daylight', 'afternoon', 'night'];
  for (const preset of presets) {
    const a = computeSunLighting(preset);
    const b = computeSunLighting(preset);
    assert.notEqual(a.keyDir, LIGHTING_PRESETS[preset].keyDir);
    assert.notEqual(a.keyDir, b.keyDir);
    assert.notEqual(a.fillDir, b.fillDir);
    assert.deepEqual(a, b);
  }
});
