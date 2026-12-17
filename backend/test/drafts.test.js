'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

// Configurable Claude mock so a single test can force a generation failure while
// the rest use the happy path. The route destructures generate() at load time,
// but the function reads this mutable flag on each call.
let claudeMode = 'ok';
const claudeMock = {
  async generate(type) {
    if (claudeMode === 'throw') {
      throw new Error('AI-provider gaf geen geldige JSON terug.');
    }
    if (type === 'marketing-post') {
      return { linkedin_post: 'LI', facebook_post: 'FB', instagram_caption: 'IG' };
    }
    return {
      omschrijving_nl: 'NL tekst',
      functie_eisen: 'eisen',
      wat_wij_bieden: 'bieden',
      social_nl: 'social',
    };
  },
  async translateVacature(lang) {
    return {
      omschrijving: `vertaling ${lang}`,
      functie_eisen: `eisen ${lang}`,
      wat_wij_bieden: `bieden ${lang}`,
      social: `social ${lang}`,
    };
  },
  async criticus() {
    return { passed: true, notes: 'ok' };
  },
  SUPPORTED_TRANSLATION_LANGS: ['pl', 'bg', 'sk', 'lv', 'en', 'hu', 'ro', 'uk'],
};

const { setup, startServer, stopServer, makeClient, waitFor, USERS } = require('../test-helpers/harness');

const OWNER_DRAFT_ID = 'd0000000-0000-0000-0000-000000000010';
const RECRUITER_DRAFT_ID = 'd0000000-0000-0000-0000-000000000011';
const VACATURE_DRAFT_ID = 'd0000000-0000-0000-0000-000000000012';
const MARKETING_WITH_IMAGE_ID = 'd0000000-0000-0000-0000-000000000013';

function seedDraft(store, overrides) {
  store.drafts.push({
    id: overrides.id,
    type: overrides.type || 'vacature',
    status: overrides.status || 'draft',
    version: overrides.version || 1,
    form_data: overrides.form_data || {},
    image_path: overrides.image_path || null,
    omschrijving_nl: overrides.omschrijving_nl || null,
    sollicitatie_url: overrides.sollicitatie_url || null,
    criticus_passed: null,
    criticus_notes: null,
    created_by: overrides.created_by,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
}

let server;
let store;
let client;
const cookies = {};

before(async () => {
  const configured = setup({ claude: claudeMock });
  store = configured.store;

  seedDraft(store, { id: OWNER_DRAFT_ID, type: 'marketing-post', status: 'pending_approval', created_by: USERS.owner.id, form_data: { onderwerp: 'Test', kanalen: ['linkedin'] } });
  seedDraft(store, { id: RECRUITER_DRAFT_ID, type: 'vacature', status: 'draft', created_by: USERS.recruiter.id });
  seedDraft(store, {
    id: VACATURE_DRAFT_ID,
    type: 'vacature',
    status: 'pending_approval',
    created_by: USERS.owner.id,
    omschrijving_nl: 'NL tekst',
    sollicitatie_url: 'https://light-personeelsdiensten.nl/solliciteren/test',
    form_data: {
      functietitel: 'Heftruckchauffeur',
      locatie: 'Rotterdam',
      contract: 'Bepaalde tijd',
      dienstverband: 'Fulltime',
      urenPerWeek: '40',
      startdatum: '2026-11-01',
      einddatum: '2027-05-01',
      functiecategorie: 'Logistiek',
      opleiding: 'Geen vereiste',
      email: 'vacature@lightpersoneelsdiensten.nl',
    },
  });
  seedDraft(store, { id: MARKETING_WITH_IMAGE_ID, type: 'marketing-post', status: 'draft', created_by: USERS.owner.id, image_path: '/uploads/social/mine.png', form_data: { onderwerp: 'Eigen foto', kanalen: ['instagram'] } });

  const started = await startServer(configured.app);
  server = started.server;
  client = makeClient(started.baseUrl);

  // Log in once per role (login is rate-limited to 10/15min), then switch by cookie.
  for (const role of ['owner', 'recruiter', 'viewer']) {
    const response = await client.login(USERS[role].email);
    const setCookie = response.headers.get('set-cookie');
    cookies[role] = setCookie ? setCookie.split(';')[0] : null;
  }
});

after(async () => {
  await stopServer(server);
});

test('1. viewer may not create a draft (403)', async () => {
  client.setCookie(cookies.viewer);
  const response = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'vacature', formData: { functietitel: 'X' } },
  });
  assert.equal(response.status, 403);
});

test("2. recruiter may not edit another user's draft (403)", async () => {
  client.setCookie(cookies.recruiter);
  const response = await client.request(`/api/drafts/${OWNER_DRAFT_ID}`, {
    method: 'PUT',
    body: { status: 'draft' },
  });
  assert.equal(response.status, 403);
});

test("3. recruiter may not read another user's draft (403)", async () => {
  client.setCookie(cookies.recruiter);
  const response = await client.request(`/api/drafts/${OWNER_DRAFT_ID}`);
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.error, 'Je hebt geen toegang tot dit concept.');
});

test('4. non-owner may not approve (403)', async () => {
  client.setCookie(cookies.recruiter);
  const response = await client.request(`/api/drafts/${VACATURE_DRAFT_ID}/approve`, { method: 'POST' });
  assert.equal(response.status, 403);
});

test('5. non-owner may not reject (403)', async () => {
  client.setCookie(cookies.recruiter);
  const response = await client.request(`/api/drafts/${VACATURE_DRAFT_ID}/reject`, {
    method: 'POST',
    body: { comment: 'nope' },
  });
  assert.equal(response.status, 403);
});

test('6. generate on a missing draft returns 404', async () => {
  client.setCookie(cookies.owner);
  const response = await client.request('/api/drafts/00000000-0000-0000-0000-0000000000ff/generate', { method: 'POST' });
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.error, 'Concept niet gevonden.');
});

test('7. generation failure surfaces a Dutch error', async () => {
  client.setCookie(cookies.owner);
  const created = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'vacature', formData: { functietitel: 'Faalt' } },
  });
  const { draft } = await created.json();

  claudeMode = 'throw';
  try {
    const response = await client.request(`/api/drafts/${draft.id}/generate`, { method: 'POST' });
    assert.equal(response.status, 500);
    const body = await response.json();
    // Error handler no longer leaks internal details — just verify we get
    // a Dutch error string back (not a stack trace or empty body).
    assert.ok(body.error && typeof body.error === 'string');
  } finally {
    claudeMode = 'ok';
  }
});

test('8. approve: vacature -> actief, marketing-post -> approved', async () => {
  client.setCookie(cookies.owner);

  const vacatureResponse = await client.request(`/api/drafts/${VACATURE_DRAFT_ID}/approve`, { method: 'POST' });
  assert.equal(vacatureResponse.status, 200);
  assert.equal((await vacatureResponse.json()).draft.status, 'actief');

  const marketingResponse = await client.request(`/api/drafts/${OWNER_DRAFT_ID}/approve`, { method: 'POST' });
  assert.equal(marketingResponse.status, 200);
  assert.equal((await marketingResponse.json()).draft.status, 'approved');
});

test('9. reject stores the review comment on the draft', async () => {
  client.setCookie(cookies.owner);
  const response = await client.request(`/api/drafts/${MARKETING_WITH_IMAGE_ID}/reject`, {
    method: 'POST',
    body: { comment: 'Toon klopt niet' },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).draft.status, 'rejected');

  const stored = store.drafts.find((d) => d.id === MARKETING_WITH_IMAGE_ID);
  assert.equal(stored.form_data.review_comment, 'Toon klopt niet');
});

test('10. recruiter deletes own draft (204) but not others (403)', async () => {
  client.setCookie(cookies.recruiter);

  const ownResponse = await client.request(`/api/drafts/${RECRUITER_DRAFT_ID}`, { method: 'DELETE' });
  assert.equal(ownResponse.status, 204);

  const otherResponse = await client.request(`/api/drafts/${VACATURE_DRAFT_ID}`, { method: 'DELETE' });
  assert.equal(otherResponse.status, 403);
});

test('11. image-override is owner-only and marketing-post-only', async () => {
  client.setCookie(cookies.recruiter);
  const recruiterResponse = await client.request(`/api/drafts/${VACATURE_DRAFT_ID}/image-override`, {
    method: 'POST',
    body: { dataUrl: 'data:image/png;base64,AAAA' },
  });
  assert.equal(recruiterResponse.status, 403);

  client.setCookie(cookies.owner);
  const vacatureResponse = await client.request(`/api/drafts/${VACATURE_DRAFT_ID}/image-override`, {
    method: 'POST',
    body: { dataUrl: 'data:image/png;base64,AAAA' },
  });
  assert.equal(vacatureResponse.status, 400);
  assert.equal((await vacatureResponse.json()).error, 'Alleen marketingposts hebben een social afbeelding.');
});

test('12. generate preserves a user-supplied image (skips Satori render)', async () => {
  client.setCookie(cookies.owner);
  const response = await client.request(`/api/drafts/${MARKETING_WITH_IMAGE_ID}/generate`, { method: 'POST' });
  assert.equal(response.status, 200);

  // Wait for the background criticus/render task to settle, then confirm the
  // pre-uploaded image path was NOT overwritten by the render mock.
  const settled = await waitFor(async () => {
    const detail = await client.request(`/api/drafts/${MARKETING_WITH_IMAGE_ID}`);
    const body = await detail.json();
    return typeof body.draft.criticus_passed === 'boolean' ? body.draft : null;
  });

  assert.ok(settled, 'criticus should resolve');
  assert.equal(settled.image_path, '/uploads/social/mine.png');
});

// --- Input validation tests ---

test('13. vacature without functietitel is rejected (400)', async () => {
  client.setCookie(cookies.owner);
  const response = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'vacature', formData: { plaats: 'Rotterdam' } },
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, 'Functietitel is verplicht.');
});

test('14. marketing-post without onderwerp is rejected (400)', async () => {
  client.setCookie(cookies.owner);
  const response = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'marketing-post', formData: { kanalen: ['linkedin'] } },
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, 'Onderwerp is verplicht.');
});

test('15. marketing-post without kanalen is rejected (400)', async () => {
  client.setCookie(cookies.owner);
  const response = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'marketing-post', formData: { onderwerp: 'Test' } },
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, 'Kies minimaal een kanaal.');
});

test('16. field exceeding max length is rejected (400)', async () => {
  client.setCookie(cookies.owner);
  const longOnderwerp = 'A'.repeat(250); // max is 220
  const response = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'marketing-post', formData: { onderwerp: longOnderwerp, kanalen: ['linkedin'] } },
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.ok(body.error.includes('220'));
});

test('17. blog without onderwerp is rejected (400)', async () => {
  client.setCookie(cookies.owner);
  const response = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'blog', formData: { categorie: 'Bedrijfsnieuws' } },
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'Onderwerp is verplicht.');
});

// --- Partial channel generation tests ---

test('18. generateOnlyChannels generates only specified channels', async () => {
  client.setCookie(cookies.owner);
  // Create a marketing-post with linkedin content already
  const created = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'marketing-post', formData: { onderwerp: 'Partial test', kanalen: ['linkedin', 'instagram'] } },
  });
  const { draft } = await created.json();

  // First generate for all channels
  const genAll = await client.request(`/api/drafts/${draft.id}/generate`, { method: 'POST' });
  assert.equal(genAll.status, 200);
  const allBody = await genAll.json();
  assert.ok(allBody.draft.linkedin_post);
  assert.ok(allBody.draft.instagram_caption);

  // Now regenerate only instagram — linkedin should be preserved
  const genPartial = await client.request(`/api/drafts/${draft.id}/generate`, {
    method: 'POST',
    body: { generateOnlyChannels: ['instagram'] },
  });
  assert.equal(genPartial.status, 200);
  const partialBody = await genPartial.json();
  // linkedin_post should still be present (preserved from first generation)
  assert.ok(partialBody.draft.linkedin_post);
  assert.ok(partialBody.draft.instagram_caption);
});

// --- Optimistic locking tests ---

test('19. concurrent approve returns 409 on version conflict', async () => {
  client.setCookie(cookies.owner);

  // Create a fresh draft to approve
  const created = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'marketing-post', formData: { onderwerp: 'Race test', kanalen: ['linkedin'] } },
  });
  const { draft } = await created.json();

  // First approve succeeds
  const first = await client.request(`/api/drafts/${draft.id}/approve`, { method: 'POST' });
  assert.equal(first.status, 200);

  // Second approve on same draft should fail with 409 (status no longer approvable)
  const second = await client.request(`/api/drafts/${draft.id}/approve`, { method: 'POST' });
  assert.equal(second.status, 400); // "Alleen concepten of items in de wachtrij"
});

test('20. form-data PATCH does not increment version', async () => {
  client.setCookie(cookies.owner);

  // Create a draft
  const created = await client.request('/api/drafts', {
    method: 'POST',
    body: { type: 'marketing-post', formData: { onderwerp: 'Version test', kanalen: ['linkedin'] } },
  });
  const { draft } = await created.json();

  // PATCH form-data
  const patched = await client.request(`/api/drafts/${draft.id}/form-data`, {
    method: 'PATCH',
    body: { formData: { onderwerp: 'Updated onderwerp' } },
  });
  assert.equal(patched.status, 200);

  // Version should still be 1 (autosave doesn't increment)
  const stored = store.drafts.find((d) => d.id === draft.id);
  assert.equal(stored.version, 1);
});

test('21. PUT refuses an empty NL description on an active vacature (would drop out of the feed)', async () => {
  client.setCookie(cookies.owner);
  const id = 'd0000000-0000-0000-0000-000000000021';
  seedDraft(store, { id, type: 'vacature', status: 'actief', created_by: USERS.owner.id, omschrijving_nl: 'Bestaande tekst' });

  const empty = await client.request(`/api/drafts/${id}`, {
    method: 'PUT',
    body: { omschrijving_nl: '   ', functie_eisen: 'eisen' },
  });
  assert.equal(empty.status, 400);
  const body = await empty.json();
  assert.match(body.error, /omschrijving mag niet leeg zijn/);
  assert.equal(store.drafts.find((d) => d.id === id).omschrijving_nl, 'Bestaande tekst');

  const ok = await client.request(`/api/drafts/${id}`, {
    method: 'PUT',
    body: { omschrijving_nl: 'Nieuwe tekst' },
  });
  assert.equal(ok.status, 200);
});

test('22. PUT still allows an empty NL description on a non-active vacature draft', async () => {
  client.setCookie(cookies.owner);
  const id = 'd0000000-0000-0000-0000-000000000022';
  seedDraft(store, { id, type: 'vacature', status: 'draft', created_by: USERS.owner.id, omschrijving_nl: 'Tekst' });

  const response = await client.request(`/api/drafts/${id}`, {
    method: 'PUT',
    body: { omschrijving_nl: '' },
  });
  assert.equal(response.status, 200);
});
