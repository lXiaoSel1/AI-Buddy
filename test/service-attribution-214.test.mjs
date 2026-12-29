import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ServiceAttribution} from '../src/service-attribution.mjs';
import {resolveIdentity} from '../src/service-identity.mjs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {AttributionSettings} from '../src/attribution-ui.mjs';

const row={tool:'claude',sourceId:'cli',model:'claude-opus-4-6',timestamp:'2026-12-30T12:00:00.000Z'};
const rule={sourceId:'cli',model:row.model,platform:'anthropic',billingRoute:'subscription',
  from:'2026-12-30',to:'2026-12-30',timeZone:'America/New_York'};

test('manual attribution previews only this model, source and local day and can be undone after restart',async t=>{
  const dir=await mkdtempDisposable(join(tmpdir(),'buddy-attribution-'));
  t.after(()=>dir.remove());
  const service=new ServiceAttribution(dir.path);
  await service.ready;
  const rows=[row,{...row,model:'claude-opus-4-6-fast'},{...row,sourceId:'different'},
    {...row,timestamp:'2026-12-31T05:00:00.000Z'},{...row,actualProvider:'bedrock'}];
  const preview=service.preview(rule,rows);
  assert.equal(preview.affected,1);
  assert.equal(preview.confirmed,1);
  await service.save(preview.rule,rows);
  const restored=new ServiceAttribution(dir.path);
  await restored.ready;
  assert.deepEqual(rows.map(r=>restored.resolve(r).serviceProvider),['anthropic','unknown','unknown','unknown','bedrock']);
  assert.equal(restored.resolve(row).billingRoute,'subscription');
  assert.doesNotThrow(()=>restored.preview({...rule,model:'claude-opus-4-6-fast'},rows));
  assert.throws(()=>restored.preview({...rule,model:''},rows),/重叠/);
  await restored.remove(preview.rule.id);
  assert.equal(restored.resolve(row).serviceProvider,'unknown');
});

test('usage details open a scoped attribution dialog with no platform or billing inferred',()=>{
  const html=renderToStaticMarkup(createElement(AttributionSettings,{
    sources:[{id:'other',name:'Other'},{id:'cli',name:'Claude Code'}],
    sourceId:'cli',model:row.model,rawChannel:'unknown',from:rule.from,to:rule.to,timeZone:rule.timeZone
  }));
  assert.match(html,/<dialog\b/);
  assert.match(html,/<option[^>]+value="cli"[^>]*selected/);
  assert.match(html,/<input[^>]+list="attribution-platforms"[^>]*value=""/);
  assert.match(html,/<input[^>]+value="claude-opus-4-6"/);
  assert.equal(html.match(/type="date"[^>]*value="2026-12-30"/g)?.length,2);
  assert.match(html,/<option[^>]+value="unknown"[^>]*selected/);
  assert.match(html,/<button[^>]+disabled[^>]*>保存/);
});

test('a new form cannot create an empty model rule, while older rules still apply across models',async t=>{
  const dir=await mkdtempDisposable(join(tmpdir(),'buddy-legacy-attribution-'));
  t.after(()=>dir.remove());
  const service=new ServiceAttribution(dir.path);
  await service.ready;
  assert.throws(()=>service.preview({...rule,model:'  '},[row]),/模型/);
  const {model,...legacy}=rule;
  await service.save(legacy,[row]);
  const other={...row,model:'claude-sonnet-4-6'};
  assert.equal(service.resolve(other).serviceProvider,'anthropic');
  assert.throws(()=>service.preview(rule,[row]),/重叠/);
  const previous=service.view().rules[0];
  await service.save({...previous,model:rule.model},[row,other]);
  assert.equal(service.resolve(other).serviceProvider,'unknown');
});

test('model vendor follows the actual model across tools without inventing a platform or a plan',()=>{
  for(const [tool,model,vendor] of [
    ['codex','gpt-5.3-codex-spark','openai'],
    ['claude','claude-opus-4-6','anthropic'],
    ['claude','deepseek-chat','deepseek'],
    ['antigravity','Claude Sonnet 4.6 (Thinking)','anthropic'],
    ['antigravity','Gemini 3 Pro (High)','google'],
    ['antigravity','GPT-OSS 120B','openai'],
    ['claude','unknown','unknown']
  ]){
    const identity=resolveIdentity({tool,model});
    assert.equal(identity.modelVendor,vendor,model);
    assert.equal(identity.serviceProvider,'unknown');
    assert.equal(identity.billingRoute,'unknown');
  }
});

test('recorded routing wins over plan-like labels and conflicting manual attribution',async t=>{
  const dir=await mkdtempDisposable(join(tmpdir(),'buddy-routes-'));
  t.after(()=>dir.remove());
  const service=new ServiceAttribution(dir.path);
  await service.ready;
  const routes=[
    {...row,billingRoute:'api'},
    {...row,actualProvider:'kimi-for-coding',connectionIdentity:{servicePlatform:'openrouter',billingRoute:'proxy'}},
    {...row,connectionIdentity:{servicePlatform:'google',billingRoute:'subscription',channel:'antigravity'}}
  ];
  const preview=service.preview(rule,routes);
  assert.equal(preview.affected,0);
  assert.equal(preview.confirmed,3);
  await service.save(preview.rule,routes);
  assert.deepEqual(routes.map(r=>service.resolve(r).billingRoute),['api','proxy','subscription']);
  assert.deepEqual(routes.map(r=>service.resolve(r).serviceProvider),['unknown','openrouter','google']);
  await service.save({...preview.rule,billingRoute:'unknown'},routes);
  assert.equal(service.resolve(routes[0]).serviceProvider,'anthropic');
  assert.equal(service.resolve(routes[0]).billingRoute,'api');
});

test('recorded platform evidence can fill an unknown snapshot but the client name alone cannot',()=>{
  const captured={tool:'codex',model:'gpt-5.3-codex',actualProvider:'openrouter',
    connectionIdentity:{channel:'codex',servicePlatform:'unknown',billingRoute:'unknown'}};
  const resolved=resolveIdentity(captured,{aliasProvider:'openai'});
  assert.equal(resolved.serviceProvider,'openrouter');
  assert.equal(resolved.modelVendor,'openai');
  assert.equal(resolved.billingRoute,'unknown');
  assert.equal(resolved.rawChannel,'codex');
  for(const [tool,reportedProvider] of [['codex','codex'],['claude','claude-code'],['antigravity','antigravity']]){
    const id=resolveIdentity({tool,reportedProvider});
    assert.equal(id.serviceProvider,'unknown');
    assert.equal(id.billingRoute,'unknown');
  }
  const paid=resolveIdentity({...captured,actualProvider:'openai',billingRoute:'subscription'});
  assert.equal(paid.billingRoute,'subscription');
  assert.equal(paid.serviceProvider,'openai');
});
