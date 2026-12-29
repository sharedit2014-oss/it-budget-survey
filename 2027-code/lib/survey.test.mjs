import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSurvey,prizeEntries,schemaKey } from './survey.mjs';
import { makeAppend } from './google.mjs';
import { surveyCounts,surveyCsv } from './admin-report.mjs';
import { createRecovery } from './recovery.mjs';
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
      assert.equal(makeAppend(items).requests.length,items[0][1][1].startsWith('sponsor-consent/')?1:2);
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
test('admin reconciles confirmed exclusions, pending reviews and the public comparison sample',()=>{
  const rows=[
    ['a','first@example.test','010-1234-5678','mfg'],
    ['b',' FIRST@example.test ','+82 10 1234 5678','mfg'],
    ['c','second@example.test','010-2222-3333','mfg'],
    ['d','second@example.test','010 2222 3333','mfg'],
    ['e','vendor@example.test','010-3333-4444','it_vendor'],
    ['f','first@example.test','010-4444-5555','mfg'],
    ['g','suspect@example.test','010-5555-6666','mfg']
  ];
  const common=new Map(),contact=new Map(),data={common:[],contacts:[]};
  const schema=schemaKey(cfg);
  for(const [index,[id,email,mobile,industry]] of rows.entries()){
    const at=new Date(Date.UTC(2026,11,17,0,index)).toISOString(),request='common/'+id;
    const record={schema,revision:cfg.revision,profile:{industry}};
    const person={email,mobile,consent_collect:'yes'};
    common.set(id,{id,request,at,record});
    contact.set(id,person);
    data.common.push([id,request,at,JSON.stringify(record)]);
    data.contacts.push([id,request,at,JSON.stringify(person)]);
  }
  common.get('a').at='2026-12-17T01:00:00.000Z';
  contact.set('a',{...contact.get('a'),mobile:'010-0000-9999'});
  const result=surveyCounts({
    common,contact,data,latest:cfg,configs:new Map([[cfg.revision,cfg]]),sponsor:new Map(),
    comparisonExclusions:new Set(['d','g'])
  },[['d','','검토 중'],['f','','검토 중'],['f','','참고'],['c','','참고']]);
  assert.equal(result.common,7);
  assert.equal(result.emailCount,4);
  assert.deepEqual(result.quality,{
    suspectExcluded:2,duplicatesExcluded:2,overlap:1,excludedTotal:3,valid:4,
    review:{pending:1,reference:1},benchmark:4,benchmarkOutOfScope:1,benchmarkDuplicates:1
  });
});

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

test('sponsor consent updates preserve each sponsor answer and count a ticket only when both choices are yes',async()=>{
  const store=memory(), api=createSurvey(store), form=submit(562);
  await api.submitSurvey([form]);
  const dr=cfg.sponsors.find(s=>s.id==='digitalrealty');
  const nx=cfg.sponsors.find(s=>s.id==='nutanix');
  const payload=(s,answers,share,delivery)=>({id:form.id,revision:cfg.revision,sponsor:s.id,answers,
    consent:{consent_share:share,consent_delivery:delivery}});
  const drData=payload(dr,answer(dr.questions,{dr_ai_stage:'none',dr_expand_when:'none'}),'no','yes');
  const nxData=payload(nx,answer(nx.questions),'yes','yes');
  await api.submitSponsor([drData]);
  await api.submitSponsor([nxData]);
  const [native,other]=store.rows.sponsor;
  // Historic sponsor JSON lacks delivery. It is retrieved from the matching contact event.
  for(const row of [native,other]){
    const {consent_delivery,...legacy}=JSON.parse(row[3]);
    row[3]=JSON.stringify(legacy);
  }
  const before=(await api.exportData()).sponsor.values().next().value.get(dr.id);
  const resumed=await api.submitSponsor([{...drData,answers:{},consent:{consent_share:'yes',consent_delivery:'yes'}}]);
  assert.equal(resumed.result.consent.entries,2);
  const request={id:form.id,sponsor:nx.id,requestId:randomUUID(),consent:{consent_share:'yes',consent_delivery:'no'}};
  const updated=await api.updateSponsorConsent([request]);
  assert.deepEqual(updated.result.consent.shares,{digitalrealty:'yes',nutanix:'yes'});
  assert.deepEqual(updated.result.consent.deliveryBySponsor,{digitalrealty:'yes',nutanix:'no'});
  assert.equal(updated.result.consent.entries,1);
  await api.updateSponsorConsent([request]);
  const live=await api.exportData();
  const records=live.sponsor.values().next().value;
  assert.equal(store.rows.sponsor.length,4);
  assert.equal(records.size,2);
  assert.equal(records.get(dr.id).at,before.at);
  assert.deepEqual(records.get(dr.id).record.answers,before.record.answers);
  assert.equal(prizeEntries(live)[0][5],1);
  const [header,record]=surveyCsv(live,'csv-fixture').trimStart().split('\r\n').map(line=>line.slice(1,-1).split('","'));
  const cell=(label)=>record[header.indexOf(label)];
  assert.equal(cell('스폰서 응모권 수'),'1');
  assert.equal(cell('['+nx.name+'] 개인정보 제3자 제공 동의'),'동의');
  assert.equal(cell('['+nx.name+'] 경품 발송 위탁 동의'),'미동의');
  assert.match(cell('['+nx.name+'] 동의 변경일시 (한국시간)'),/^\d{4}-\d{2}-\d{2}/);
  assert.equal(cell('['+dr.name+'] 경품 발송 위탁 동의'),'동의');

  const id=live.common.keys().next().value;
  await assert.rejects(api.updateRecoveredSponsorConsent(id,request,()=>false),{status:401});
  await assert.rejects(api.updateSponsorConsent([{...request,sponsor:'tocsg'}]),{status:404});
});

test('a verified result can submit another sponsor to the recovered response only',async()=>{
  const store=memory(), survey=createSurvey(store);
  const participant=submit(563), otherParticipant=submit(564);
  await survey.submitSurvey([participant]);
  await survey.submitSurvey([otherParticipant]);
  const recoveries=[], mail=[];
  const recovery=createRecovery({
    store:{read:async()=>recoveries,add:async row=>recoveries.push(row),claim:async()=>true},
    survey,config:{secret:'test-secret'.repeat(4),origin:'https://survey.example.test'},send:async message=>mail.push(message)
  });
  async function authenticate(form){
    await recovery.request(form.contact.email,'192.0.2.1');
    return recovery.exchange(new URL(mail.at(-1).link).hash.slice('#verify='.length));
  }
  const verified=await authenticate(participant);
  const other=await authenticate(otherParticipant);
  assert.equal(verified.result.consent.entries,0);
  assert.deepEqual(verified.result.completed,[]);
  const dr=cfg.sponsors.find(sponsor=>sponsor.id==='digitalrealty');
  const request={
    id:otherParticipant.id,sponsor:dr.id,sponsorSession:verified.result.sponsorSession,
    revision:cfg.revision,sponsorRevision:dr.revision,contact:otherParticipant.contact,
    answers:answer(dr.questions,{dr_ai_stage:'none',dr_expand_when:'none'}),
    consent:{consent_share:'yes',consent_delivery:'yes'}
  };
  assert.equal(await recovery.submitSponsor(undefined,request),null);
  assert.equal(await recovery.submitSponsor(other.cookie,request),null);
  assert.equal(store.rows.sponsor.length,0);
  const accepted=await recovery.submitSponsor(verified.cookie,request);
  assert.deepEqual(accepted.result.completed,[dr.id]);
  assert.equal(accepted.result.consent.entries,1);
  assert.equal(accepted.result.sponsorSession,verified.result.sponsorSession);
  assert.equal((await recovery.result(verified.cookie)).consent.entries,1);
  assert.deepEqual((await recovery.result(other.cookie)).completed,[]);
  assert.equal((await survey.findRecoveryRecipient(participant.contact.email)).email,participant.contact.email);
  assert.equal((await survey.getResults([participant.id])).result.consent.entries,1);
  await recovery.submitSponsor(verified.cookie,request);
  assert.equal(store.rows.sponsor.length,1);
  const revoke={...request,consent:{consent_share:'no',consent_delivery:'yes'}};
  assert.equal(await recovery.updateSponsorConsent(other.cookie,revoke),null);
  const amended=await recovery.updateSponsorConsent(verified.cookie,revoke);
  assert.equal(amended.result.consent.entries,0);
  assert.equal(amended.result.sponsorSession,verified.result.sponsorSession);

  const contactRow=store.rows.contacts.find(row=>row[1].startsWith('common/')&&JSON.parse(row[3]).email===participant.contact.email);
  contactRow[3]=JSON.stringify({...JSON.parse(contactRow[3]),email:'changed@example.test'});
  await assert.rejects(recovery.submitSponsor(verified.cookie,request),{status:401});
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
