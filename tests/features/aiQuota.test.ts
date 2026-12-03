import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Blueprint } from '../../src/engine/furniture/blueprint';
import { parseToBlueprint } from '../../src/engine/furniture/parse';
import { createAiApi, type AiFurnitureQuota } from '../../src/services/api/ai.api';
import {
  AiAuthRequiredError,
  AiDailyQuotaExceededError,
  AiServiceError,
  extractQuotaFromError,
} from '../../src/features/studio/ai/aiQuotaError';
import { AiInputRejectedError } from '../../src/features/studio/ai/aiRejection';
import { generateFurniture } from '../../src/features/studio/ai/furnitureGen';
import { extractFurnitureFromPhoto } from '../../src/features/studio/ai/photoFurnitureGen';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');

const SAMPLE_QUOTA: AiFurnitureQuota = {
  authenticated: true,
  limit: 3,
  used: 1,
  remaining: 2,
  resetAt: '2026-12-01T00:00:00+09:00',
  timezone: 'Asia/Seoul',
};

const EXHAUSTED_QUOTA: AiFurnitureQuota = {
  authenticated: true,
  limit: 3,
  used: 3,
  remaining: 0,
  resetAt: '2026-12-01T00:00:00+09:00',
  timezone: 'Asia/Seoul',
};

test('createAiApi: getFurnitureQuota는 GET /api/ai/furniture/quota를 언래핑하고 생성 응답의 quota를 보존한다', async () => {
  const bp = parseToBlueprint('원목 책상 120cm').blueprint;
  const calls: string[] = [];
  const mockClient = {
    async get<T>(url: string) {
      calls.push(`GET ${url}`);
      return { data: { data: SAMPLE_QUOTA } as T };
    },
    async post<T>(url: string) {
      calls.push(`POST ${url}`);
      return {
        data: {
          data: {
            blueprint: bp,
            summary: '원목 책상',
            via: 'llm',
            quota: SAMPLE_QUOTA,
          },
        } as T,
      };
    },
    async put<T>() {
      return { data: {} as T };
    },
    async delete<T>() {
      return { data: {} as T };
    },
  };

  const api = createAiApi({ authApi: mockClient });
  const quota = await api.getFurnitureQuota();
  assert.deepEqual(quota, SAMPLE_QUOTA);

  const textRes = await api.generateFurniture('원목 책상 120cm');
  assert.deepEqual(textRes.quota, SAMPLE_QUOTA);

  const photoRes = await api.generateFurnitureFromPhoto({
    imageDataUrl: 'data:image/jpeg;base64,ZmFrZQ==',
  });
  assert.deepEqual(photoRes.quota, SAMPLE_QUOTA);

  assert.deepEqual(calls, [
    'GET /api/ai/furniture/quota',
    'POST /api/ai/furniture',
    'POST /api/ai/furniture-photo',
  ]);
});

test('generateFurniture & extractFurnitureFromPhoto: 401/403·429 DAILY_QUOTA_EXCEEDED·503·네트워크 오류는 로컬 폴백 없이 타입 오류를 던진다', async () => {
  // 401 AUTH_REQUIRED
  for (const status of [401, 403] as const) {
    const authErr = {
      response: {
        status,
        data: { code: 'AUTH_REQUIRED', message: 'Authentication required' },
      },
    };
    await assert.rejects(
      () => generateFurniture({ generateFurniture: async () => { throw authErr; } }, '원목 책상 120cm'),
      (err: unknown) => {
        assert.ok(err instanceof AiAuthRequiredError);
        assert.equal(err.code, 'AUTH_REQUIRED');
        assert.equal(err.status, status);
        assert.match(err.message, /로그인/);
        return true;
      },
    );
    await assert.rejects(
      () =>
        extractFurnitureFromPhoto(
          { generateFurnitureFromPhoto: async () => { throw authErr; } },
          { imageDataUrl: 'data:image/jpeg;base64,ZmFrZQ==' },
        ),
      (err: unknown) => {
        assert.ok(err instanceof AiAuthRequiredError);
        assert.equal(err.status, status);
        return true;
      },
    );
  }

  // 429 DAILY_QUOTA_EXCEEDED (preserves quota & retryAfterSec)
  const dailyErr = {
    response: {
      status: 429,
      headers: { 'retry-after': '3600' },
      data: {
        code: 'DAILY_QUOTA_EXCEEDED',
        message: '오늘 AI 가구 생성 한도(3회)를 모두 사용했어요. 내일 0시(KST)에 다시 충전돼요.',
        quota: EXHAUSTED_QUOTA,
      },
    },
  };
  await assert.rejects(
    () => generateFurniture({ generateFurniture: async () => { throw dailyErr; } }, '원목 책상 120cm'),
    (err: unknown) => {
      assert.ok(err instanceof AiDailyQuotaExceededError);
      assert.equal(err.code, 'DAILY_QUOTA_EXCEEDED');
      assert.equal(err.status, 429);
      assert.deepEqual(err.quota, EXHAUSTED_QUOTA);
      assert.equal(err.retryAfterSec, 3600);
      assert.deepEqual(extractQuotaFromError(err), EXHAUSTED_QUOTA);
      return true;
    },
  );
  await assert.rejects(
    () =>
      extractFurnitureFromPhoto(
        { generateFurnitureFromPhoto: async () => { throw dailyErr; } },
        { imageDataUrl: 'data:image/jpeg;base64,ZmFrZQ==' },
      ),
    (err: unknown) => {
      assert.ok(err instanceof AiDailyQuotaExceededError);
      assert.deepEqual(err.quota, EXHAUSTED_QUOTA);
      return true;
    },
  );

  // 429 RATE_LIMIT_EXCEEDED, 503, Network Error -> AiServiceError (no local fallback)
  const serviceErrors: unknown[] = [
    { response: { status: 429, data: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests' } } },
    { response: { status: 503 } },
    new Error('Network Error'),
  ];
  for (const errObj of serviceErrors) {
    await assert.rejects(
      () => generateFurniture({ generateFurniture: async () => { throw errObj; } }, '원목 책상 120cm'),
      (err: unknown) => err instanceof AiServiceError,
    );
    await assert.rejects(
      () =>
        extractFurnitureFromPhoto(
          { generateFurnitureFromPhoto: async () => { throw errObj; } },
          { imageDataUrl: 'data:image/jpeg;base64,ZmFrZQ==' },
        ),
      (err: unknown) => err instanceof AiServiceError,
    );
  }
});

test('generateFurniture & extractFurnitureFromPhoto: 200 응답 후 설계도 복구와 422 거부 시 quota를 보존한다', async () => {
  const invalidBp: Blueprint = {
    name: '깨진 가구',
    category: 'storage',
    material: 'white',
    root: {
      type: 'unknown_module' as Blueprint['root']['type'],
      anchor: 'floor',
      w: 0.8,
      d: 0.4,
      h: 0.9,
    },
  };

  const textRecovered = await generateFurniture(
    { generateFurniture: async () => ({ blueprint: invalidBp, summary: '깨진 설계도', quota: SAMPLE_QUOTA }) },
    '원목 책상 120cm',
  );
  assert.equal(textRecovered.via, 'fallback');
  assert.deepEqual(textRecovered.quota, SAMPLE_QUOTA);

  const photoRecovered = await extractFurnitureFromPhoto(
    { generateFurnitureFromPhoto: async () => ({ blueprint: invalidBp, summary: '깨진 설계도', quota: SAMPLE_QUOTA }) },
    { imageDataUrl: 'data:image/jpeg;base64,ZmFrZQ==', hintName: '거실 수납장' },
  );
  assert.equal(photoRecovered.via, 'fallback');
  assert.deepEqual(photoRecovered.quota, SAMPLE_QUOTA);

  // 422 rejection attaches quota from server error envelope
  const rejectWithQuota = {
    response: {
      status: 422,
      data: {
        code: 'AI_UNRELATED_IMAGE',
        message: '가구와 관련이 없는 이미지예요.',
        quota: SAMPLE_QUOTA,
      },
    },
  };
  await assert.rejects(
    () =>
      extractFurnitureFromPhoto(
        { generateFurnitureFromPhoto: async () => { throw rejectWithQuota; } },
        { imageDataUrl: 'data:image/jpeg;base64,ZmFrZQ==' },
      ),
    (err: unknown) => {
      assert.ok(err instanceof AiInputRejectedError);
      assert.deepEqual(extractQuotaFromError(err), SAMPLE_QUOTA);
      return true;
    },
  );
});

test('UI 소스 와이어링: 정책 고지·requireLogin·modal={!authModalOpen}·소진 시 바로 배치 유지 확인', () => {
  const drawerSrc = fs.readFileSync(
    path.join(ROOT, 'src/features/studio/ai/GenerateDrawer.tsx'),
    'utf-8',
  );
  assert.match(drawerSrc, /하루 최대 3회/);
  assert.match(drawerSrc, /0시\(KST\)/);
  assert.match(drawerSrc, /합산/);
  assert.match(drawerSrc, /useSessionStore\(\(st\)\s*=>\s*st\.requireLogin\)/);
  assert.match(drawerSrc, /modal=\{!authModalOpen\}/);
  assert.match(drawerSrc, /오늘 남은 횟수/);
  assert.match(drawerSrc, /로그인 후 AI 가구 만들기를 이용할 수 있어요/);
  assert.match(drawerSrc, /<Button onClick=\{placeNow\}>바로 배치<\/Button>/);

  const photoTabSrc = fs.readFileSync(
    path.join(ROOT, 'src/features/studio/ai/PhotoFurnitureTab.tsx'),
    'utf-8',
  );
  assert.match(photoTabSrc, /onQuotaChange\?\.\(extracted\.quota\)/);
  assert.match(photoTabSrc, /disabled=\{busy \|\| isQuotaExhausted\}/);
  assert.match(photoTabSrc, /<Button variant="primary" onClick=\{placeNow\}>바로 배치<\/Button>/);
});
