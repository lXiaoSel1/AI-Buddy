import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {crc32} from 'node:zlib';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ModelRouter} from '../src/model-router.mjs';
import {imagePart, checkedImagePart} from '../src/model-images.mjs';
import {runR95Model} from '../src/r95-model-request.mjs';
import {stubCodex, fakeCrypto} from './support/mock-model-server.mjs';

for (const [name, declared, expected] of [
  ['Bilibili vision sends the manual output limit for an inline frame', 16384, 8192],
  ['Bilibili vision respects the lower model limit for an inline frame', 4096, 4096],
]) test(name, async t => {
  const root = await mkdtemp(join(tmpdir(), 'bili-output-budget-'));
  const bodies = [];
  let claims = 0;
  const router = new ModelRouter({
    dataRoot: root, crypto: fakeCrypto, codex: stubCodex(), outputLimit: () => 8192,
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return Response.json({content: [{type: 'text', text: '{"seen":true}'}], stop_reason: bodies.length === 1 ? 'end_turn' : 'max_tokens'});
    }
  });
  t.after(async () => {
    try { await router.close(); } finally { await rm(root, {recursive: true, force: true}); }
  });
  await router.ready;
  const model = 'claude-opus-5-5';
  const profile = await router.save({
    kind: 'custom', name: 'fixture', protocol: 'anthropic', baseUrl: 'http://127.0.0.1:3099/v1',
    model, models: [{id: model, maxOutputTokens: declared, inputModalities: ['text', 'image']}], contextTokens: 32768
  });
  await router.activate(profile.id);
  router.setEnabled(true);
  const bytes = await readFile(new URL('../assets/branding/app.png', import.meta.url));
  const frame = imagePart({mimeType: 'image/png', bytes});
  const options = {
    provider: router, card: {id: 'claude', modelBinding: {enabled: true, connectionId: profile.id}},
    scope: {characterId: 'claude'}, input: {kind: 'bilibili-vision'}, system: 'Describe the frame.',
    hostImages: [frame], beforeModelSubmit: () => { claims++; },
    withOrigin: (_scope, _kind, run) => run('bili-output-budget-test')
  };
  assert.deepEqual(await runR95Model(options), {seen: true});
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].max_tokens, expected);
  assert.equal(bodies[0].messages.at(-1).content.at(-1).source.data, frame.data);
  assert.equal(claims, 1);

  await assert.rejects(runR95Model({...options, hostImages: Array(4).fill(frame)}),
    {code: 'MEMORY_CONTEXT_CAPACITY'});
  assert.equal(bodies.length, 1);
  assert.equal(claims, 1);

  await assert.rejects(runR95Model(options), {code: 'MODEL_OUTPUT_TRUNCATED'});
  assert.deepEqual(bodies.map(body => body.max_tokens), [expected, expected]);
  assert.equal(claims, 2, 'each user action submitted once, including the truncated one');
});

test('accepted frame sizes round-trip with strict base64 validation', async () => {
  const png = await readFile(new URL('../assets/branding/app.png', import.meta.url));
  // Insert a valid ancillary text chunk before IEND to reach the upper frame sizes.
  const payload = Buffer.concat([Buffer.from('tEXtComment\0'), Buffer.alloc(3800000, 0x61)]);
  const chunk = Buffer.alloc(payload.length + 8);
  chunk.writeUInt32BE(payload.length - 4);
  payload.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(payload), chunk.length - 4);
  const bytes = Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
  const frame = imagePart({mimeType: 'image/png', bytes});
  assert.equal(checkedImagePart(frame).data === frame.data, true);
  for (const data of [frame.data + '!', frame.data + '\n']) {
    assert.throws(() => checkedImagePart({...frame, data}), {code: 'MODEL_IMAGE_INVALID'});
  }
});
