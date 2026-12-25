import test from 'node:test';
import assert from 'node:assert/strict';
import {planHumanQueue,googleSeats,bindGoogleTurn,takeGoogleTurn} from '../src/google-group-turn.mjs';
const google={kind:'antigravity',id:'g',model:'gemini-helium',protocol:'antigravity-acp'};
const cards={regular:{},gg:{modelBinding:google},userApi:{modelBinding:{kind:'gemini',protocol:'google-api'}},cc:{modelBinding:{kind:'claude-code'}}};
const provider={captureConnection:p=>p??{kind:'codex'},localAI:{status:()=>({groupInteraction:true})}};
const group={id:'chat',memberIds:['regular','gg','userApi','cc']};
const plan=over=>planHumanQueue({group,cards,provider,queue:['regular','gg','userApi','cc'],body:'test',...over});
test('a real message places a single Google seat before ordinary members regardless of list, pool, mentions or random picks',()=>{
  for(const queue of [['regular','userApi','gg'],['regular','userApi'],['regular','gg','gg','userApi','cc']]){
    assert.deepEqual(plan({queue}).queue,['gg','regular','userApi']);
  }
  assert.deepEqual(plan({queue:[]}).queue,['gg']);
  assert.equal(plan({}).seat.profile.id,'g');
  assert.equal(plan({body:'',forceCharacterId:'gg'}).seat.reason,'advance');
});
test('no user event, ambiguous seats, muted members and stale or disallowed profiles do not start Google',()=>{
  assert.throws(()=>plan({body:''}));
  assert.throws(()=>plan({body:'',forceCharacterId:'regular'}));
  assert.throws(()=>plan({replayed:true}));
  assert.throws(()=>plan({cards:{...cards,userApi:{modelBinding:google}}}));
  assert.throws(()=>plan({provider:{...provider,localAI:{status:()=>({})}}}));
  assert.deepEqual(plan({group:{...group,mutedIds:['gg']},queue:['regular','cc','userApi']}).queue,['regular','userApi']);
  assert.equal(googleSeats(group,cards,provider).length,1);
  assert.deepEqual(plan({cards:{regular:{},gg:{},userApi:{},cc:{}}}).queue,['regular','gg','userApi','cc']);
});
test('the in-memory grant cannot be forged, replayed, restored, moved between rooms or used after the speaker changed',()=>{
  let active=true;
  const scope={connectionId:google.id,characterId:'gg',conversationId:'chat',personaId:'p',lifeId:'life',operationId:'op'};
  const make=()=>bindGoogleTurn({profile:google,scope,requestId:'r',reason:'send',current:()=>active});
  const take=(ticket,patch={})=>takeGoogleTurn(ticket,{profile:google,scope,requestId:'r',...patch});
  const ticket=make();
  assert.throws(()=>take(structuredClone(ticket)));
  const turn=take(ticket);turn.assertCurrent();
  assert.throws(()=>take(ticket));
  for(const patch of [{requestId:'changed'},{profile:{...google,model:'other'}},{profile:{...google,kind:'claude-code'}},
    ...Object.keys(scope).map(key=>({scope:{...scope,[key]:'other'}}))]){
    const moved=make();assert.throws(()=>take(moved,patch));assert.throws(()=>take(moved));
  }
  active=false;assert.throws(()=>turn.assertCurrent());assert.throws(()=>take(make()));
});
