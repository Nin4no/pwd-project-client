import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  armShowcaseLikeBurst,
  cancelShowcaseLikeBurstArm,
  createShowcaseLikeBurstState,
  getShowcaseLikeBurstTrigger,
  syncShowcaseLikeBurstState,
} from '../../src/features/home/showcaseLikeBurst';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('click-to-like fires burst once, unlike does not burst, and re-like increments monotonically', () => {
  let state = createShowcaseLikeBurstState('post-a', false);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 0);

  // Click like on unliked post -> arm -> state transitions false -> true
  state = armShowcaseLikeBurst(state, 'post-a', false, 1);
  assert.equal(state.armedPostId, 'post-a');
  state = syncShowcaseLikeBurstState(state, 'post-a', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 1);
  assert.equal(state.armedPostId, null);
  assert.equal(state.armedAttemptId, null);

  // Click unlike on liked post -> not armed, trigger stays 1 (no change => no burst)
  state = armShowcaseLikeBurst(state, 'post-a', true, null);
  assert.equal(state.armedPostId, null);
  state = syncShowcaseLikeBurstState(state, 'post-a', false);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 1);

  // Click like again on same slide -> monotonic increment 1 -> 2
  state = armShowcaseLikeBurst(state, 'post-a', false, 2);
  state = syncShowcaseLikeBurstState(state, 'post-a', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 2);
  assert.equal(state.armedPostId, null);
});

test('sliding away and returning to a liked post resets trigger to 0 with no replay', () => {
  let state = createShowcaseLikeBurstState('post-b', false);

  // Like post B on Hero showcase
  state = armShowcaseLikeBurst(state, 'post-b', false, 1);
  state = syncShowcaseLikeBurstState(state, 'post-b', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-b'), 1);

  // Even before sync effect runs, first render on slide A sees trigger 0
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 0);

  // Sync slide A (unliked)
  state = syncShowcaseLikeBurstState(state, 'post-a', false);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 0);

  // Return to slide B (already liked) -> stays 0
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-b'), 0);
  state = syncShowcaseLikeBurstState(state, 'post-b', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-b'), 0);
});

test('cycling across multiple slides (next / prev / loop) with multiple liked posts never replays burst', () => {
  const slides = ['post-1', 'post-2', 'post-3'] as const;
  const liked = new Set<string>();
  let state = createShowcaseLikeBurstState(slides[0], false);

  // Like post-1 on slide 0
  state = armShowcaseLikeBurst(state, 'post-1', false, 1);
  liked.add('post-1');
  state = syncShowcaseLikeBurstState(state, 'post-1', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-1'), 1);

  // Next -> post-2, like post-2
  state = syncShowcaseLikeBurstState(state, 'post-2', liked.has('post-2'));
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-2'), 0);
  state = armShowcaseLikeBurst(state, 'post-2', false, 2);
  liked.add('post-2');
  state = syncShowcaseLikeBurstState(state, 'post-2', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-2'), 1);

  // Cycle next -> post-3 -> loop to post-1 -> post-2 -> prev -> post-1 -> prev -> post-3 -> prev -> post-2
  const sequence = ['post-3', 'post-1', 'post-2', 'post-1', 'post-3', 'post-2'] as const;
  for (const id of sequence) {
    assert.equal(getShowcaseLikeBurstTrigger(state, id), 0);
    state = syncShowcaseLikeBurstState(state, id, liked.has(id));
    assert.equal(getShowcaseLikeBurstTrigger(state, id), 0);
  }
});

test('rapid slide away before async like resolves clears arm and prevents burst on return', () => {
  let state = createShowcaseLikeBurstState('post-a', false);

  // Click like on post-a (in flight)
  state = armShowcaseLikeBurst(state, 'post-a', false, 1);
  assert.equal(state.armedPostId, 'post-a');

  // Slide away immediately before toggleLike resolves
  state = syncShowcaseLikeBurstState(state, 'post-b', false);
  assert.equal(state.armedPostId, null);
  assert.equal(state.armedAttemptId, null);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-b'), 0);

  // Later return to post-a after toggleLike updated it in background -> no burst
  state = syncShowcaseLikeBurstState(state, 'post-a', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 0);
});

test('cross-component like while off-slide or on-slide without Hero click produces zero burst', () => {
  let state = createShowcaseLikeBurstState('post-a', false);

  // Case 1: post-a is active, liked externally in PopularPosts -> false -> true without arm
  state = syncShowcaseLikeBurstState(state, 'post-a', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 0);

  // Case 2: post-b was liked externally while off-slide, then slides into Hero
  state = syncShowcaseLikeBurstState(state, 'post-b', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-b'), 0);
});

test('initial async showroom.list() hydration flipping false -> true or swapping active post produces zero burst', () => {
  // Initial render from SAMPLE_POSTS fallback (liked = false)
  let state = createShowcaseLikeBurstState('sample-1', false);

  // Hydration updates same post id to likedByMe: true
  state = syncShowcaseLikeBurstState(state, 'sample-1', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'sample-1'), 0);

  // Hydration replaces active slide with a different server post that is already liked
  state = syncShowcaseLikeBurstState(state, 'server-top-1', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'server-top-1'), 0);
});

test('failed or auth-gated click clears arm so later unrelated events cannot fire burst', () => {
  let state = createShowcaseLikeBurstState('post-a', false);

  // User clicks like, gets auth-gated or network error
  state = armShowcaseLikeBurst(state, 'post-a', false, 1);
  assert.equal(state.armedAttemptId, 1);
  state = cancelShowcaseLikeBurstArm(state, 1);
  assert.equal(state.armedPostId, null);
  assert.equal(state.armedAttemptId, null);

  // Later hydration or external like flips post-a to liked -> must NOT burst
  state = syncShowcaseLikeBurstState(state, 'post-a', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 0);
});

test('cancelling a stale attempt does not clobber a newer click attempt', () => {
  let state = createShowcaseLikeBurstState('post-a', false);

  state = armShowcaseLikeBurst(state, 'post-a', false, 1);
  state = armShowcaseLikeBurst(state, 'post-a', false, 2);
  // Attempt 1 settles with failure after attempt 2 armed
  state = cancelShowcaseLikeBurstArm(state, 1);
  assert.equal(state.armedPostId, 'post-a');
  assert.equal(state.armedAttemptId, 2);

  // Attempt 2 succeeds
  state = syncShowcaseLikeBurstState(state, 'post-a', true);
  assert.equal(getShowcaseLikeBurstTrigger(state, 'post-a'), 1);
});

test('HomePage source keys showcase like button & HeartBurst by activePost.id and avoids persistent per-post burst map', () => {
  const homePagePath = resolve(__dirname, '../../src/features/home/HomePage.tsx');
  const src = readFileSync(homePagePath, 'utf8');

  assert.match(src, /from '\.\/showcaseLikeBurst'/);
  assert.match(src, /armShowcaseLikeBurst/);
  assert.match(src, /cancelShowcaseLikeBurstArm/);
  assert.match(src, /syncShowcaseLikeBurstState/);
  assert.match(src, /getShowcaseLikeBurstTrigger/);

  // Like button and HeartBurst must be keyed by activePost.id
  assert.match(src, /<button\s+key=\{activePost\.id\}[\s\S]*?showcaseLikeBtn/);
  assert.match(src, /<HeartBurst\s+key=\{activePost\.id\}\s+trigger=\{burstTrigger\}\s*\/>/);

  // Old buggy persistent map and passive prevLikedByPostRef must be gone
  assert.doesNotMatch(src, /prevLikedByPostRef/);
  assert.doesNotMatch(src, /bursts\[activePost\.id\]/);
});
