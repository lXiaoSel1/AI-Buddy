import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup as render} from 'react-dom/server';
import {CostDetails,IdentityDetails} from '../src/cost-ui.mjs';
const h=React.createElement;

test('partial amounts are labeled separately and only missing prices have an edit action',()=>{
 const rate={provider:'google',model:'Gemini Neon (XHigh)',priceModel:'gemini-4-neon',priceRoute:'api',billingRoute:'subscription',currency:'USD',amount:18,requests:2,missing:['cacheWrite']};
 const partial=render(h(CostDetails,{cost:{estimates:[],partials:[rate],unpriced:[],excludedRequests:12}}));
 assert.match(partial,/部分估算/);
 assert.match(partial,/缓存写入/);
 assert.match(partial,/账号订阅/);
 assert.match(partial,/18 USD/);
 assert.doesNotMatch(partial,/去补价格|unknown|暂未覆盖/);
 const missing=render(h(CostDetails,{cost:{unpriced:[{model:'claude',requests:1,reason:'缺少该模型的参考价格',editRate:{model:'claude'}}]}}));
 assert.match(missing,/去补价格/);
});

test('unknown routes do not interrupt usage details or pretend to know the platform',()=>{
 const result={identities:[{tool:'claude',model:'claude-opus-5-5',modelVendor:'anthropic',billingRoute:'unknown',channel:'unknown',serviceProvider:'unknown',usage:{requests:100}}]};
 const html=render(h(IdentityDetails,{result}));
 assert.match(html,/Anthropic/);
 assert.match(html,/<details[^>]*>/);
 assert.doesNotMatch(html,/<details[^>]*open|unknown|待补充|账号订阅/);
});
