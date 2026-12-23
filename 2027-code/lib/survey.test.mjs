import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSurvey,prizeEntries } from './survey.mjs';
import { makeAppend } from './google.mjs';
import { drawWeighted,sponsorBranch,summarize } from './engine.mjs';

const page=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const cfg=JSON.parse(page.split('window.startingSurvey=')[1].split(';\n')[0]);
cfg.revision='published-v4';
cfg.flowVersion=3;
const versions=[[cfg.revision,'2026-12-09','1','~'+JSON.stringify(cfg)]];
function memory(){
  const rows={common:[],contacts:[],sponsor:[]};
  const participants=new Set(), responseIds=new Set();
  let writes=0;
  return {rows, get writes(){return writes;},async ranges(){return [versions,rows.common.slice(),rows.contacts.slice(),rows.sponsor.slice()];},
    async append(items,claim){
      if(claim){
        if(participants.has(claim.participant)||responseIds.has(claim.id))throw Object.assign(new Error('Existing claim'),{status:400});
        participants.add(claim.participant);
        responseIds.add(claim.id);
      }
      writes++;
      assert.equal(makeAppend(items).requests.length,2);
      for(const [key,row] of items)rows[key].push(row);
    }};
}
function answer(questions,custom={}){
  return Object.fromEntries(questions.map(q=>{
    const a=q.type==='short_text'?'결제 시스템 개선':q.type==='multi'?[q.options[0].id]:
      q.type==='allocation'?Object.fromEntries(q.options.map((o,i)=>[o.id,i===0?100:0])):
      ['grid','likert'].includes(q.type)?Object.fromEntries(q.options.map(o=>[o.id,3])):q.options[0].id;
    return [q.id,Object.hasOwn(custom,q.id)?custom[q.id]:a];
  }));
}
const profile=answer(cfg.profile);
const commonAnswer=answer(cfg.common,{ai_policy:'allowlist'});
function submit(n,id=randomUUID()){
  return {id,revision:cfg.revision,requestId:randomUUID(),answers:commonAnswer,other:{},profile,
    contact:{company:'QA',name:'QA fixture',dept:'QA',title:'Tester',email:'qa-'+n+'@example.invalid',mobile:'010-'+String(6000+n)+'-1000'},
    consent:{consent_collect:'yes',consent_marketing:'no'}};
}
process.env.SURVEY_PREVIEW='yes';
test('existing contact pairs block new browsers and old redo forms without exposing a result',async()=>{
  const legacy=memory(), form=submit(550);
  await createSurvey(legacy).submitSurvey([form]);
  const store=memory();
  for(const kind of ['common','contacts'])store.rows[kind].push(...legacy.rows[kind]);
  const api=createSurvey(store);
  const duplicate={...submit(550),contact:{...form.contact,email:'  '+form.contact.email.toUpperCase(),mobile:'+82 10 6550 1000'}};
  await assert.rejects(api.submitSurvey([duplicate]),{status:409,code:'duplicate_response'});
  assert.equal((await api.getResults([form.id])).result.mine.revision,cfg.revision);
  await api.submitSurvey([{...form,redo:true,requestId:randomUUID(),answers:{...form.answers,budget_change:'-2'}}]);
  assert.equal((await api.getResults([form.id])).result.mine.answers.budget_change,form.answers.budget_change);
  assert.equal(store.writes,0);
  await api.submitSurvey([{...duplicate,contact:{...duplicate.contact,mobile:'010-9999-8888'}}]);
  assert.equal(store.writes,1);
});

test('two server instances accept only one concurrent submission for the same pair',async()=>{
  const store=memory(), first=submit(551), second=submit(551);
  const results=await Promise.allSettled([createSurvey(store).submitSurvey([first]),createSurvey(store).submitSurvey([second])]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(results.find(result=>result.status==='rejected').reason.code,'duplicate_response');
  assert.equal(store.rows.common.length,1);
  assert.equal(store.rows.contacts.length,1);
});

test('525 responses and 80 sponsored responses, each submission uses one atomic Sheets batch',async()=>{
  const store=memory(), api=createSurvey(store);
  const participants=Array.from({length:525},(_,i)=>submit(i));
  for(let i=0;i<participants.length;i+=25){
    await Promise.all(participants.slice(i,i+25).map(form=>api.submitSurvey([form])));
  }
  const dr=cfg.sponsors.find(s=>s.id==='digitalrealty');
  const nx=cfg.sponsors.find(s=>s.id==='nutanix');
  const drArgs=answer(dr.questions,{dr_ai_stage:'none',dr_expand_when:'none'});
  const nxArgs=answer(nx.questions);
  for(const p of participants.slice(0,40)){
    await api.submitSponsor([{id:p.id,revision:cfg.revision,sponsor:dr.id,answers:drArgs,consent:{consent_share:'yes',consent_delivery:'yes'}}]);
    await api.submitSponsor([{id:p.id,revision:cfg.revision,sponsor:nx.id,answers:nxArgs,consent:{consent_share:'yes',consent_delivery:'yes'}}]);
  }
  const r=await api.exportData();
  assert.equal(r.common.size,525);
  assert.equal(r.contact.size,525);
  assert.equal(r.sponsor.size,40);
  assert.equal(store.writes,605);
  assert.equal(prizeEntries(r).length,40);
  assert.ok(prizeEntries(r).every(row=>row[5]===2));
  const anonymous=await api.loadSurvey([randomUUID(),'']);
  assert.equal(anonymous.restored,null);
  assert.ok(!JSON.stringify(anonymous).includes('example.invalid'));
  assert.equal((await api.getResults([participants[0].id])).result.completed.length,2);
});
test('retry history, deduplication, consent and weighted no-replacement draw',async()=>{
  const store=memory(),api=createSurvey(store), user=submit(800);
  await Promise.all([api.submitSurvey([user]),api.submitSurvey([user])]);
  const dr=cfg.sponsors.find(s=>s.id==='digitalrealty');
  const payload={id:user.id,revision:cfg.revision,sponsor:dr.id,answers:answer(dr.questions,{dr_ai_stage:'none',dr_expand_when:'none'}),consent:{consent_share:'no',consent_delivery:'yes'}};
  await Promise.all([api.submitSponsor([payload]),api.submitSponsor([payload])]);
  const stored=await api.exportData();
  assert.equal(stored.common.size,1);
  assert.equal([...stored.sponsor.values()][0].size,1);
  assert.equal(prizeEntries(stored).length,0);
  const pool=[['one','','','','',1],['four','','','','',4]];
  assert.equal(drawWeighted(pool,1,()=>.19)[0][0],'one');
  assert.equal(drawWeighted(pool,1,()=>.21)[0][0],'four');
  assert.deepEqual(drawWeighted(pool,2,()=>.21).map(x=>x[0]),['four','one']);
  assert.ok(!page.includes('<strong>내 상태</strong>'));
  assert.ok(page.includes('당첨 확률이 높아집니다'));
});

test('sponsor progress counts unanswered branches without showing skipped questions',()=>{
  const {questions}=cfg.sponsors.find(s=>s.id==='digitalrealty');
  const projected={includeUnanswered:true};
  assert.equal(sponsorBranch(questions,{}, {},projected).length,9);
  assert.equal(sponsorBranch(questions,{}, {dr_ai_stage:'poc',dr_ai_workload:'cloud_only',dr_expand_when:'none'},projected).length,6);
  const skipped=sponsorBranch(questions,{}, {dr_ai_stage:'none',dr_expand_when:'none'},projected);
  assert.equal(skipped.length,4);
  assert.ok(!skipped.some(q=>q.id==='dr_rack_density'));
  assert.ok(sponsorBranch(questions,{}, {}).length<questions.length);
});

test('survey keyword suggestions and previous answers share long word cloud labels',()=>{
  const canonical='메모리 가격 급등으로 서버, PC 구매비 상승';
  const rows=Array.from({length:20},(_,i)=>({profile:{industry:'fin'},answers:{issue_2026:i%2?canonical:'메모리 가격'}}));
  assert.deepEqual(summarize(cfg,rows,null).wordCloud.issue_2026.map(x=>[x.label,x.count]),[[canonical,20]]);
});

test('results rank other responses by count and use all valid topics for percentages',()=>{
  const policy=cfg.common.find(q=>q.id==='ai_policy');
  const [one,two]=policy.options;
  const top='AI 에이전트를 실제 업무에 적용';
  const runner='사내 데이터 기반 AI 서비스(RAG) 구축';
  const rows=Array.from({length:201},(_,i)=>({
    id:String(i),profile:{industry:'fin'},
    answers:{ai_policy:i<100?one.id:two.id,issue_2027:i<13?top:i<22?runner:i<24?'고객 분석 시스템 교체':'invalid@example.invalid'}
  }));
  const own={id:'mine',profile:{industry:'fin'},answers:{ai_policy:one.id,issue_2027:runner}};
  const stats=summarize(cfg,[...rows,own],own);
  assert.equal(stats.distribution.ai_policy[one.id],50);
  assert.equal(stats.distribution.ai_policy[two.id],50);
  assert.deepEqual(stats.distributionLeaders.ai_policy,[two.id]);
  assert.deepEqual(stats.wordCloud.issue_2027.map(x=>[x.label,x.count,x.percent]),[[top,13,54.2],[runner,9,37.5]]);
});
