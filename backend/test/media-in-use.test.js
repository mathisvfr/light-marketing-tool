'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { setup, startServer, stopServer, makeClient, USERS } = require('../test-helpers/harness');

let server;
let client;

function draft(store, id, overrides) {
  store.drafts.push({
    id,
    type: 'vacature',
    status: 'actief',
    version: 1,
    form_data: {},
    image_path: null,
    created_by: USERS.owner.id,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  });
}

before(async () => {
  const configured = setup();
  const { store } = configured;

  draft(store, 'd1000000-0000-0000-0000-000000000001', { image_path: 'https://images.unsplash.com/photo-abc?w=1080' });
  draft(store, 'd1000000-0000-0000-0000-000000000002', { image_path: '/uploads/library/upload-1.jpg' });
  // Same photo on two online vacatures: returned once.
  draft(store, 'd1000000-0000-0000-0000-000000000003', { image_path: '/uploads/library/upload-1.jpg' });
  // Not online: must not hide anything.
  draft(store, 'd1000000-0000-0000-0000-000000000004', { status: 'expired', image_path: '/uploads/library/old.jpg' });
  draft(store, 'd1000000-0000-0000-0000-000000000005', { status: 'draft', image_path: '/uploads/library/concept.jpg' });
  // Marketing post with an image: other track, never counted.
  draft(store, 'd1000000-0000-0000-0000-000000000006', { type: 'marketing-post', image_path: '/uploads/social/post.png' });
  // Online vacature without an image.
  draft(store, 'd1000000-0000-0000-0000-000000000007', {});

  const started = await startServer(configured.app);
  server = started.server;
  client = makeClient(started.baseUrl);
});

after(async () => {
  await stopServer(server);
});

test('GET /api/media/in-use-vacatures vereist inloggen', async () => {
  client.clearCookie();
  const res = await client.request('/api/media/in-use-vacatures');
  assert.equal(res.status, 401);
});

test('GET /api/media/in-use-vacatures geeft alleen foto\'s van actieve vacatures', async () => {
  await client.login(USERS.recruiter.email);
  const res = await client.request('/api/media/in-use-vacatures');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(
    [...body.paths].sort(),
    ['/uploads/library/upload-1.jpg', 'https://images.unsplash.com/photo-abc?w=1080'],
  );
});
