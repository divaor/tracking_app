import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseDocument } from '../app/js/model.js';
import { createServerFromEnv } from '../mcp/server.js';
import { MAX_READ_CHARS } from '../mcp/tracker.js';
import { createFakeGitHub } from './helpers/fake-github.js';

const ENV = {
  GITHUB_TOKEN: 'good-token',
  TRACKER_REPO: 'me/data',
  TRACKER_APP_URL: 'https://me.github.io/tracking_app/',
  TRACKER_DEVICE: 'Claude Code',
  MCP_SECRET: 'a-long-enough-secret-value',
};

function setup(env = {}) {
  const github = createFakeGitHub();
  const { handle, config, http } = createServerFromEnv({ ...ENV, ...env }, { fetchImpl: github.fetch, defer: (p) => p });
  let id = 0;
  const rpc = (method, params) => handle({ jsonrpc: '2.0', id: ++id, method, params });
  const call = async (name, args = {}) => {
    const res = await rpc('tools/call', { name, arguments: args });
    const text = res.result.content[0].text;
    return { isError: Boolean(res.result.isError), text, data: res.result.isError ? null : JSON.parse(text) };
  };
  const items = () => parseDocument(github.read('tracker.json') ?? '{"items":[]}').filter((i) => !i.deleted);
  return { github, handle, config, http, rpc, call, items };
}

test('initialize, tools/list and prompts follow the MCP shape', async () => {
  const { rpc, handle } = setup();
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'tracker');
  assert.ok(init.result.capabilities.tools);
  assert.match(init.result.instructions, /send_document/);
  assert.ok(init.result.instructions.length < 4096, 'Claude Code truncates instructions at 4096 characters');
  assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');

  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual((await rpc('ping')).result, {});

  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'add_items',
    'attach_file',
    'comment_editor_file',
    'delete_items',
    'export_board',
    'get_board',
    'get_board_records',
    'get_item',
    'get_overview',
    'get_plans',
    'import_board',
    'list_editor_files',
    'list_items',
    'list_projects',
    'read_editor_file',
    'read_file',
    'save_editor_file',
    'save_plan',
    'save_project',
    'search_editor_files',
    'send_document',
    'set_session',
    'update_board',
    'update_items',
  ]);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    assert.equal(typeof tool.annotations.readOnlyHint, 'boolean', tool.name);
    assert.equal(typeof tool.annotations.destructiveHint, 'boolean', tool.name);
  }

  const { prompts } = (await rpc('prompts/list')).result;
  assert.ok(prompts.some((p) => p.name === 'send_proposal'));
  const prompt = await rpc('prompts/get', { name: 'send_proposal', arguments: { topic: 'caching' } });
  assert.match(prompt.result.messages[0].content.text, /proposal about caching/);

  assert.equal((await rpc('nope/method')).error.code, -32601);
  assert.equal((await rpc('tools/call', { name: 'missing_tool' })).error.code, -32602);
});

test('send_document stores the file and files a doc for review', async () => {
  const { call, github, items } = setup();
  const proposal = '# Offline sync\n\nUse a JSON file in GitHub.\n\n- [ ] Decide on conflict handling\n\nÜnïcødé ✓';
  const sent = await call('send_document', {
    title: 'Offline sync proposal',
    kind: 'proposal',
    content: proposal,
    summary: 'Proposes syncing through GitHub. **Decide** whether to approve.',
    project: 'tracking_app',
    url: 'https://claude.ai/code/session_123',
    tags: ['sync'],
  });
  assert.equal(sent.isError, false, sent.text);
  assert.equal(sent.data.created, true);
  assert.match(sent.data.file.path, /^files\/\d{4}-\d{2}-\d{2}-offline-sync-proposal-[0-9a-f]{6}\/proposal\.md$/);
  assert.equal(github.read(sent.data.file.path), proposal);
  assert.equal(sent.data.item.link, `https://me.github.io/tracking_app/#/item/${sent.data.item.id}`);

  const [doc] = items();
  assert.equal(doc.type, 'doc');
  assert.equal(doc.kind, 'proposal');
  assert.equal(doc.status, 'pending');
  assert.equal(doc.project, 'tracking_app');
  assert.equal(doc.files[0].path, sent.data.file.path);
  assert.equal(doc.files[0].size, Buffer.byteLength(proposal));
  assert.match(doc.notes, /Proposes syncing/);
  assert.deepEqual(github.commits.map((c) => c.message), [
    `Tracker: add ${sent.data.file.path} (via Claude Code)`,
    'Tracker: add proposal “Offline sync proposal” (via Claude Code)',
  ]);

  const overview = await call('get_overview');
  assert.equal(overview.data.awaitingReview[0].id, doc.id);
  assert.equal(overview.data.counts.doc.pending, 1);

  const read = await call('read_file', { path: sent.data.file.path });
  assert.equal(read.data.content, proposal);
  assert.equal((await call('read_file', { path: 'tracker.json' })).isError, true, 'only files/ can be read');
  assert.equal((await call('read_file', { path: 'files/../tracker.json' })).isError, true);
});

test('review loop: the user decides, Claude reads feedback and sends a new version', async () => {
  const { call, items, github } = setup();
  const first = await call('send_document', { title: 'API design', kind: 'proposal', content: 'v1', filename: 'design.md' });
  const id = first.data.item.id;

  // The user reviews in the app (simulated through update_items).
  await call('update_items', { updates: [{ id, decision: 'changes', feedback: 'Add error codes.', status: 'done' }] });
  const pending = await call('list_items', { status: 'all', decision: 'changes' });
  assert.deepEqual(pending.data.items.map((i) => i.id), [id]);
  const detail = await call('get_item', { id, include_file_contents: true });
  assert.equal(detail.data.feedback, 'Add error codes.');
  assert.equal(detail.data.files[0].content, 'v1');

  const second = await call('send_document', { item_id: id, title: 'API design', kind: 'proposal', content: 'v2 with error codes', filename: 'design.md', summary: 'Added error codes.' });
  assert.equal(second.isError, false, second.text);
  assert.equal(second.data.created, false);
  assert.equal(second.data.replacedFile, true);
  assert.equal(second.data.file.path, first.data.file.path);
  assert.equal(github.read(first.data.file.path), 'v2 with error codes');
  const [doc] = items();
  assert.equal(doc.status, 'pending', 'back in the review queue');
  assert.equal(doc.decision, '');
  assert.equal(doc.feedback, 'Add error codes.');
  assert.equal(doc.files.length, 1);
  assert.match(doc.notes, /\*\*Update \d{4}-\d{2}-\d{2}:\*\* Added error codes\./);

  const extra = await call('send_document', { item_id: id, title: '', kind: 'artifact', content: '<h1>Mock</h1>', filename: 'mock.html' });
  assert.equal(extra.isError, false, extra.text);
  assert.deepEqual(items()[0].files.map((f) => f.name), ['design.md', 'mock.html']);
});

test('add, update and delete items in batches with validation', async () => {
  const { call, items, github } = setup();
  const added = await call('add_items', {
    items: [
      { title: 'Write tests', tags: ['work'], due: '2026-11-01' },
      { title: 'Refactor sync', type: 'claude', kind: 'pr', url: 'https://github.com/me/app/pull/7', status: 'in_progress' },
      { title: 'Voice capture', type: 'idea' },
    ],
  });
  assert.equal(added.data.added.length, 3);
  assert.equal(github.commits.length, 1, 'one commit for the batch');

  const [task, pr] = added.data.added;
  const updated = await call('update_items', {
    updates: [
      { id: task.id, status: 'done', append_notes: 'Done in session X.', add_tags: ['q4'], remove_tags: ['work'] },
      { id: 'Refactor sync', priority: 'high', due: '' },
    ],
  });
  assert.equal(updated.isError, false, updated.text);
  const now = items();
  const doneTask = now.find((i) => i.id === task.id);
  assert.equal(doneTask.status, 'done');
  assert.ok(doneTask.completedAt);
  assert.deepEqual(doneTask.tags, ['q4']);
  assert.equal(doneTask.notes, 'Done in session X.');
  assert.equal(now.find((i) => i.id === pr.id).priority, 'high');

  const open = await call('list_items', {});
  assert.deepEqual(open.data.items.map((i) => i.title).sort(), ['Refactor sync', 'Voice capture']);
  assert.equal((await call('list_items', { status: 'done', type: 'task' })).data.total, 1);
  assert.equal((await call('list_items', { query: 'session x', status: 'all' })).data.items[0].id, task.id);

  for (const bad of [{ id: task.id, status: 'finished' }, { id: task.id, priority: 'max' }, { id: task.id, due: 'tomorrow' }, { id: task.id, kind: 'pr' }, { id: 'missing' }]) {
    const res = await call('update_items', { updates: [bad] });
    assert.equal(res.isError, true, JSON.stringify(bad));
  }
  assert.equal((await call('add_items', { items: [{ title: '' }] })).isError, true);
  assert.equal((await call('add_items', { items: [{ title: 'x', type: 'meeting' }] })).isError, true);

  const commitsBefore = github.commits.length;
  const removed = await call('delete_items', { ids: [pr.id] });
  assert.deepEqual(removed.data.deleted.map((d) => d.title), ['Refactor sync']);
  assert.equal(github.commits.length, commitsBefore + 1);
  assert.equal(items().some((i) => i.id === pr.id), false);
});

test('retries when the app writes tracker.json at the same time', async () => {
  const { call, github, items } = setup();
  await call('add_items', { items: [{ title: 'first' }] });
  // Simulate the phone saving between our read and our write.
  github.failNextPut('tracker.json', 409, () => {
    const doc = JSON.parse(github.read('tracker.json'));
    doc.items.push({ id: 'phone-1', type: 'task', title: 'from phone', createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z' });
    github.write('tracker.json', JSON.stringify(doc));
  });
  const res = await call('add_items', { items: [{ title: 'second' }] });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(items().map((i) => i.title).sort(), ['first', 'from phone', 'second']);
});

test('long files are paged to stay within tool output limits', async () => {
  const { call } = setup();
  const big = 'x'.repeat(MAX_READ_CHARS + 500);
  const sent = await call('send_document', { title: 'Big', kind: 'report', content: big, filename: 'big.txt' });
  const page1 = await call('read_file', { path: sent.data.file.path });
  assert.equal(page1.data.content.length, MAX_READ_CHARS);
  assert.equal(page1.data.nextOffset, MAX_READ_CHARS);
  const page2 = await call('read_file', { path: sent.data.file.path, offset: page1.data.nextOffset });
  assert.equal(page2.data.content.length, 500);
  assert.equal(page2.data.nextOffset, undefined);
  const detail = await call('get_item', { id: sent.data.item.id, include_file_contents: true });
  assert.match(detail.data.files[0].truncated, /read_file with offset/);
});

test('read_file works with deleted items in the data (tombstones have no files)', async () => {
  const { call } = setup();
  const gone = await call('add_items', { items: [{ title: 'Gone soon' }] });
  await call('delete_items', { ids: [gone.data.added[0].id] });
  const sent = await call('send_document', { title: 'Notes', kind: 'report', content: '# Hello', filename: 'notes.md' });
  const read = await call('read_file', { path: sent.data.file.path });
  assert.equal(read.isError, false, read.text);
  assert.equal(read.data.content, '# Hello');
});

test('uses the configured branch, creating it on first write', async () => {
  const { call, github } = setup({ TRACKER_BRANCH: 'tracker' });
  const sent = await call('send_document', { title: 'On a branch', kind: 'other', content: 'hello' });
  assert.equal(sent.isError, false, sent.text);
  assert.ok(github.branches.has('tracker'));
  assert.equal(github.read('tracker.json', 'tracker') !== undefined, true);
  assert.equal(github.read('tracker.json'), undefined, 'default branch untouched');
});

test('explains missing configuration instead of failing silently', async () => {
  const { call } = setup({ GITHUB_TOKEN: '', TRACKER_REPO: '' });
  const res = await call('get_overview');
  assert.equal(res.isError, true);
  assert.match(res.text, /GITHUB_TOKEN is not set; TRACKER_REPO must be "owner\/repo"/);

  const badToken = setup({ GITHUB_TOKEN: 'wrong' });
  assert.match((await badToken.call('list_items')).text, /rejected the token/);
});

test('server-side GitHub requests send a User-Agent and no browser cache mode', async () => {
  const { call, github } = setup();
  await call('get_overview');
  assert.match(github.requests[0].headers['user-agent'], /^tracker-mcp\//);
});

test('HTTP transport: secret path or bearer token, JSON responses, 202 for notifications', async () => {
  const { http, config } = setup();
  const post = (path, body, headers = {}) =>
    http(new Request(`https://mcp.example${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) }));
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } };

  const viaPath = await post(`/mcp/${config.secret}`, init);
  assert.equal(viaPath.status, 200);
  assert.equal(viaPath.headers.get('content-type'), 'application/json');
  assert.equal((await viaPath.json()).result.serverInfo.name, 'tracker');

  assert.equal((await post('/mcp', init, { authorization: `Bearer ${config.secret}` })).status, 200);
  const challenge = await post('/mcp', init);
  assert.equal(challenge.status, 401);
  assert.match(challenge.headers.get('www-authenticate'), /^Bearer resource_metadata="https:\/\/mcp\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
  const wrong = await post('/mcp', init, { authorization: 'Bearer wrong' });
  assert.equal(wrong.status, 401);
  assert.match(wrong.headers.get('www-authenticate'), /error="invalid_token"/);
  assert.equal((await post('/mcp/wrong-secret-of-some-length', init)).status, 404);
  assert.equal((await post('/mcp/%E0%A4%A', init)).status, 404);
  assert.equal((await post('/other', init)).status, 404);

  assert.equal((await post(`/mcp/${config.secret}`, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const batch = await post(`/mcp/${config.secret}`, [init, { jsonrpc: '2.0', id: 2, method: 'ping' }]);
  assert.deepEqual((await batch.json()).map((r) => r.id), [1, 2]);

  assert.equal((await post(`/mcp/${config.secret}`, init, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(`/mcp/${config.secret}`, init, { origin: 'https://claude.ai' })).status, 200);

  const get = await http(new Request(`https://mcp.example/mcp/${config.secret}`));
  assert.equal(get.status, 405);
  const bad = await http(new Request(`https://mcp.example/mcp/${config.secret}`, { method: 'POST', body: '{nope' }));
  assert.equal((await bad.json()).error.code, -32700);
  const unconfigured = await setup({ MCP_SECRET: '' }).http(new Request(`https://mcp.example/mcp/x`, { method: 'POST', body: '{}' }));
  assert.equal(unconfigured.status, 500);
});

test('stdio server works end to end against a GitHub API over HTTP', async () => {
  const github = createFakeGitHub();
  const api = await github.listen();
  const child = spawn(process.execPath, [fileURLToPath(new URL('../mcp/stdio.js', import.meta.url))], {
    env: { ...process.env, GITHUB_TOKEN: 'good-token', TRACKER_REPO: 'me/data', GITHUB_API_URL: api.url },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const responses = new Map();
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      responses.get(msg.id)?.(msg);
    }
  });
  const request = (id, method, params) =>
    new Promise((resolve) => {
      responses.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  try {
    const init = await request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'tracker');
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const sent = await request(2, 'tools/call', { name: 'send_document', arguments: { title: 'Via stdio', kind: 'artifact', content: '<p>hi</p>', filename: 'page.html' } });
    assert.equal(sent.result.isError, undefined, sent.result.content[0].text);
    const path = JSON.parse(sent.result.content[0].text).file.path;
    assert.equal(github.read(path), '<p>hi</p>');
    assert.equal(parseDocument(github.read('tracker.json'))[0].files[0].name, 'page.html');
  } finally {
    child.kill();
    api.close();
  }
});

test('projects and tags: Claude files work under a project and tags repos', async () => {
  const { call, rpc, items, github } = setup();
  assert.deepEqual((await call('list_projects')).data, { projects: [], tags: [] });

  const created = await call('save_project', { name: 'Platform', area: 'work', description: 'Backend platform' });
  assert.deepEqual(created.data.project, { name: 'Platform', area: 'work', description: 'Backend platform' });
  assert.equal((await call('save_project', { name: 'x', area: 'hobby' })).isError, true);

  await call('add_items', { items: [{ title: 'Add rate limiting', project: 'platform', tags: ['api-gateway'] }] });
  const sent = await call('send_document', { title: 'Auth redesign', kind: 'proposal', content: '# Auth', project: 'PLATFORM', tags: ['api', 'web'] });
  assert.equal(sent.data.item.project, 'Platform', 'project spelling normalized');
  await call('add_items', { items: [{ title: 'Plant tomatoes', project: 'Garden' }] });
  await call('save_project', { name: 'garden', area: 'personal' });

  const listed = await call('list_projects');
  assert.deepEqual(listed.data.projects.map((p) => [p.name, p.area, p.open]), [['Platform', 'work', 2], ['Garden', 'personal', 1]]);
  assert.deepEqual(listed.data.tags.map((t) => t.tag).sort(), ['api', 'api-gateway', 'web']);

  assert.equal((await call('list_items', { area: 'work' })).data.total, 2);
  assert.equal((await call('list_items', { area: 'personal' })).data.total, 1);
  assert.equal((await call('list_items', { project: 'garden' })).data.total, 1);
  assert.equal((await call('list_items', { projects: ['Garden', 'Platform'] })).data.total, 3);
  assert.equal((await call('list_items', { tag: 'web' })).data.items[0].title, 'Auth redesign');

  const updated = await call('update_items', { updates: [{ id: 'Plant tomatoes', project: 'platform', add_tags: ['infra'] }] });
  assert.equal(updated.data.updated[0].project, 'Platform');

  const renamed = await call('save_project', { name: 'platform', rename_to: 'Core Platform' });
  assert.equal(renamed.data.itemsMoved, 3);
  assert.ok(items().every((i) => i.project === 'Core Platform'));
  const doc = JSON.parse(github.read('tracker.json'));
  assert.deepEqual(doc.projects.filter((p) => !p.deleted).map((p) => [p.name, p.area]).sort(), [['Core Platform', 'work'], ['Garden', 'personal']]);

  await call('save_project', { name: 'core platform', delete: true });
  assert.ok(items().every((i) => i.project === ''));

  const prompt = await rpc('prompts/get', { name: 'use_project', arguments: { project: 'Platform', area: 'work' } });
  assert.match(prompt.result.messages[0].content.text, /project "Platform"/);
  assert.match(prompt.result.messages[0].content.text, /tag each item with the repositories/);
});

test('pin and unpin items: on top of the lists and the overview, whatever their status', async () => {
  const { call, items } = setup();
  const added = await call('add_items', {
    items: [
      { title: 'Release checklist', project: 'Tracker App', status: 'done' },
      { title: 'Plain task', project: 'Tracker App' },
      { title: 'Pinned from the start', pinned: true },
    ],
  });
  const [checklist, plain, early] = added.data.added;
  assert.equal(early.pinned, true);
  const pinned = await call('update_items', { updates: [{ id: checklist.id, pinned: true }] });
  assert.equal(pinned.isError, false, pinned.text);
  assert.equal(pinned.data.updated[0].pinned, true);
  assert.equal(items().find((i) => i.id === checklist.id).pinned, true);

  // Asking for the pinned ones includes a done item; open lists put pinned items first.
  const list = await call('list_items', { pinned: true });
  assert.deepEqual(list.data.items.map((i) => i.title), ['Release checklist', 'Pinned from the start']);
  assert.deepEqual((await call('list_items', { pinned: true, status: 'open' })).data.items.map((i) => i.title), ['Pinned from the start']);
  assert.deepEqual((await call('list_items', { pinned: false })).data.items.map((i) => i.title), ['Plain task']);
  assert.equal((await call('list_items', {})).data.items[0].title, 'Pinned from the start');
  const overview = await call('get_overview', {});
  assert.deepEqual(overview.data.pinned.map((i) => i.title), ['Release checklist', 'Pinned from the start']);

  // Unpinning leaves no trace in the data file; anything but true/false is refused.
  await call('update_items', { updates: [{ id: checklist.id, pinned: false }] });
  assert.equal('pinned' in items().find((i) => i.id === checklist.id), false);
  assert.equal((await call('update_items', { updates: [{ id: plain.id, pinned: 'yes' }] })).isError, true);
  // The tool says how.
  const tools = await call('list_items', { pinned: true });
  assert.equal(tools.data.total, 1);
});

test('comments on any item: Claude reads the unanswered ones and replies', async () => {
  const { call, items, github } = setup();
  const added = await call('add_items', { items: [{ title: 'Fix login', status: 'done' }, { title: 'Quiet task' }] });
  const [login, quiet] = added.data.added;

  // The user comments in the app (written to the data file as the app does).
  const doc = JSON.parse(github.read('tracker.json'));
  const target = doc.items.find((i) => i.id === login.id);
  target.comments = [{ id: 'c1', by: 'Work PC', at: '2026-10-25T10:00:00.000Z', text: 'Also handle **SSO** logins.' }];
  target.updatedAt = '2026-10-25T10:00:00.000Z';
  github.write('tracker.json', JSON.stringify(doc));

  // Waiting for a reply: in the overview, in list_items (any status) and in get_item.
  const overview = await call('get_overview', {});
  assert.deepEqual(overview.data.commentsAwaiting.map((i) => [i.title, i.lastComment.by, i.lastComment.device, i.lastComment.text]), [['Fix login', 'user', 'Work PC', 'Also handle **SSO** logins.']]);
  const unanswered = await call('list_items', { comments: 'unanswered' });
  assert.deepEqual(unanswered.data.items.map((i) => [i.title, i.comments, i.awaitingReply]), [['Fix login', 1, true]]);
  assert.equal((await call('list_items', { query: 'sso', status: 'all' })).data.items[0].id, login.id, 'search reads comments');
  const detail = await call('get_item', { id: login.id });
  assert.deepEqual(detail.data.comments, [{ by: 'user', device: 'Work PC', at: '2026-10-25T10:00:00.000Z', text: 'Also handle **SSO** logins.' }]);
  assert.equal(detail.data.awaitingReply, true);

  // Claude replies (with another change in the same update); the reply is Claude's, the notes stay.
  const reply = await call('update_items', { updates: [{ id: login.id, comment: 'Done: SSO users now land on the dashboard.', status: 'done' }] });
  assert.equal(reply.isError, false, reply.text);
  const saved = items().find((i) => i.id === login.id);
  assert.deepEqual(saved.comments.map((c) => [c.by, c.text]), [['Work PC', 'Also handle **SSO** logins.'], ['Claude', 'Done: SSO users now land on the dashboard.']]);
  assert.equal(saved.notes, '');
  assert.equal((await call('list_items', { comments: 'unanswered' })).data.total, 0);
  assert.equal((await call('list_items', { comments: 'any' })).data.total, 1);
  assert.equal((await call('get_item', { id: login.id })).data.awaitingReply, undefined);
  assert.deepEqual((await call('get_overview', {})).data.commentsAwaiting, []);

  // Two comments in one call on the same item both stay; empty or odd ones are refused.
  await call('update_items', { updates: [{ id: quiet.id, comment: 'First note.' }, { id: quiet.id, comment: 'Second note.' }] });
  assert.deepEqual(items().find((i) => i.id === quiet.id).comments.map((c) => c.text), ['First note.', 'Second note.']);
  assert.equal((await call('update_items', { updates: [{ id: quiet.id, comment: '  ' }] })).isError, true);
  assert.equal((await call('list_items', { comments: 'mine' })).isError, true);
  // Comments cannot be overwritten through update_items.
  await call('update_items', { updates: [{ id: quiet.id, comments: [] }] });
  assert.equal(items().find((i) => i.id === quiet.id).comments.length, 2);
});

test('pictures on an item come to Claude as pictures; other files that are not text are described', async () => {
  const { call, rpc, github } = setup();
  const added = await call('add_items', { items: [{ title: 'Broken layout', type: 'task' }] });
  const id = added.data.added[0].id;
  // A picture and a PDF attached in the app (their records in tracker.json, their bytes in the repo).
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const pdf = Buffer.from('%PDF-1.7\nâãÏÓ\n', 'latin1');
  const folder = `files/2026-10-30-broken-layout-${id.slice(-6)}`;
  const pngSha = github.writeBytes(`${folder}/screen.png`, png);
  const pdfSha = github.writeBytes(`${folder}/report.pdf`, pdf);
  const doc = JSON.parse(github.read('tracker.json'));
  const item = doc.items.find((i) => i.id === id);
  item.files = [
    { path: `${folder}/screen.png`, name: 'screen.png', size: png.length, sha: pngSha, addedAt: '2026-10-30T10:00:00.000Z', type: 'image/png' },
    { path: `${folder}/report.pdf`, name: 'report.pdf', size: pdf.length, sha: pdfSha, addedAt: '2026-10-30T10:00:00.000Z' },
  ];
  github.write('tracker.json', JSON.stringify(doc));

  const picture = await rpc('tools/call', { name: 'read_file', arguments: { path: `${folder}/screen.png` } });
  const [about, image] = picture.result.content;
  assert.equal(JSON.parse(about.text).kind, 'image');
  assert.equal(image.type, 'image');
  assert.equal(image.mimeType, 'image/png');
  assert.equal(Buffer.from(image.data, 'base64').toString('hex'), png.toString('hex'));

  const report = await call('read_file', { path: `${folder}/report.pdf` });
  assert.equal(report.data.kind, 'pdf');
  assert.match(report.data.note, /PDF/);
  assert.equal(report.data.content, undefined);

  const full = await call('get_item', { id, include_file_contents: true });
  assert.deepEqual(full.data.files.map((f) => [f.name, f.kind, f.content]), [['screen.png', 'image', undefined], ['report.pdf', 'pdf', undefined]]);
  assert.match(full.data.files[0].note, /read_file shows it/);
  const plain = await call('get_item', { id });
  assert.deepEqual(plain.data.files.map((f) => f.kind), ['image', 'pdf']);
});

test('an item is found by its link or part of its id too', async () => {
  const { call } = setup();
  const added = await call('add_items', { items: [{ title: 'Fix the boiler' }, { title: 'Call the plumber' }] });
  const [{ id }] = added.data.added;
  assert.equal((await call('get_item', { id: id.slice(-10) })).data.id, id, 'part of its id');
  assert.equal((await call('get_item', { id: `https://me.github.io/tracking_app/#/item/${id}` })).data.id, id, 'its link');
  assert.equal((await call('get_item', { id: 'zzzzzz9' })).isError, true);
});

test('plans: save_plan keeps versions, the overview shows the latest, get_plans looks back by day', async () => {
  const { call, github } = setup();
  await call('add_items', { items: [{ title: 'Ship the parser', status: 'done' }, { title: 'Write the docs' }] });
  const { localDate } = await import('../app/js/model.js');
  const today = localDate();
  const path = `plans/${today.slice(0, 7)}/${today}.json`;
  assert.equal((await call('get_overview')).data.latestPlan, undefined);

  const first = await call('save_plan', { text: '- First **the parser**' });
  assert.equal(first.isError, false, first.text);
  assert.equal(first.data.saved.date, today);
  assert.equal(first.data.saved.kind, 'day');
  const kept = JSON.parse(github.read(path));
  assert.equal(kept.day.by, 'Claude');
  assert.match(kept.day.text, /First/);
  assert.match((await call('get_overview')).data.latestPlan.text, /First/);

  // The app saved a version meanwhile (another device): kept under the next one.
  const { serializePlans, withPlan } = await import('../app/js/plans.js');
  const fromApp = withPlan({ ...kept, versions: undefined }, 'day', { text: '- From the app', at: new Date(Date.now() + 1000).toISOString(), by: 'Test PC', model: 'm' });
  github.write(path, serializePlans(fromApp));
  // Versions are told apart by their time: a fast machine saved both of Claude's in one millisecond.
  await new Promise((resolve) => setTimeout(resolve, 5));
  await call('save_plan', { text: '- Then the docs' });
  const one = (await call('get_plans', { days: 1 })).data.days;
  assert.equal(one.length, 1);
  assert.match(one[0].plan.text, /Then the docs/);
  assert.deepEqual(one[0].plan.earlierVersions.map((v) => v.by), ['Test PC', 'Claude']);
  assert.deepEqual(one[0].done.map((i) => i.title), ['Ship the parser']);
  assert.equal(one[0].added, 2);

  await call('save_plan', { kind: 'week', text: 'A good week: the parser shipped.' });
  const week = (await call('get_plans', {})).data.days;
  assert.equal(week.length, 7);
  assert.equal(week[0].weekReview.text, 'A good week: the parser shipped.');
  assert.equal(week[0].plan.earlierVersions, 2, 'several days: the versions counted');
  assert.equal(week[1].plan, undefined);
  assert.equal(week[1].date < today, true);

  // A plan for another day; bad input.
  await call('save_plan', { date: '2026-01-05', text: 'Old day' });
  assert.match((await call('get_plans', { date: '2026-01-05', days: 1 })).data.days[0].plan.text, /Old day/);
  assert.equal((await call('get_plans', { days: 99 })).data.days.length, 14);
  assert.equal((await call('save_plan', { kind: 'month', text: 'x' })).isError, true);
  assert.equal((await call('save_plan', { text: '  ' })).isError, true);
  assert.equal((await call('save_plan', { text: 'x', date: 'tomorrow' })).isError, true);
  assert.equal((await call('get_plans', { date: '30/10/2026' })).isError, true);
  // An unreadable plans file is never overwritten.
  github.write(path, '{ not json');
  await call('get_plans', { days: 1 });
  assert.equal(github.read(path), '{ not json');
});
