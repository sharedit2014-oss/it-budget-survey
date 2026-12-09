import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { googleStore } from '../lib/google.mjs';
import { CONTACT_FIELDS,createSurvey,prizeEntries } from '../lib/survey.mjs';
import { drawWeighted,normalizedMobile } from '../lib/engine.mjs';

const contains=(obj,key)=>Object.hasOwn(obj,key);
const data=await createSurvey(googleStore).exportData();
const folder='reports';
await mkdir(folder,{mode:0o700,recursive:true});
function csv(rows){
  return '\ufeff'+rows.map(row=>row.map(value=>{
    let entry=value!=null&&typeof value==='object'?JSON.stringify(value):String(value??'');
    if(/^[\s]*[=+@-]/u.test(entry))entry="'"+entry;
    return '"'+entry.replace(/"/g,'""')+'"';
  }).join(',')).join('\r\n');
}
const save=(file,rows)=>writeFile(folder+'/'+file,csv(rows),{mode:0o600});
const names=['회사명','성명','부서','직급','이메일','휴대폰','전화번호'];
const eligible=prizeEntries(data);
const prizeHeader=['응답 ID','성명','이메일','휴대폰','회사명','응모권 수'];
await save('responses.csv',[['응답 ID','제출 시각','버전','응답자 정보','공통 응답','기타 응답','지수','유형'],
  ...[...data.common.values()].map(({id,at,record:r})=>[id,at,r.revision,r.profile,r.answers,r.other,r.scores,r.type])]);
await save('sharedit-newsletter.csv',[['회사명','성명','이메일','휴대폰'],
  ...[...data.contact.values()].filter(c=>c.consent_collect==='yes'&&c.consent_marketing==='yes').map(c=>[c.company,c.name,c.email,c.mobile])]);
await save('eligible.csv',[prizeHeader,...eligible]);
for(const sponsor of data.latest.sponsors){
  const records=[['응답 ID','완료 시각',...names,'응답자 정보','상담 의향','스폰서 응답','공통 응답 발췌']];
  for(const [id,bySponsor] of data.sponsor){
    const event=bySponsor.get(sponsor.id),contact=data.contact.get(id),common=data.common.get(id)?.record;
    if(event?.record.consent_share!=='yes'||contact?.consent_collect!=='yes'||!common)continue;
    const answer=event.record;
    records.push([id,event.at,...CONTACT_FIELDS.map(k=>contact[k]),common.profile,answer.answers[sponsor.inquiry]||'',answer,
      Object.fromEntries(sponsor.export.filter(k=>contains(common.answers,k)).map(k=>[k,common.answers[k]]))]);
  }
  await save(sponsor.id+'.csv',records);
}
if(process.argv.includes('--draw')){
  const count=Number(data.latest.settings.winners);
  if(!Number.isSafeInteger(count)||count<1)throw Error('당첨 인원을 확인해 주세요.');
  const log=folder+'/winner-log.jsonl';
  const previous=(await readFile(log,'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;}))
    .split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const won=new Set(previous.map(row=>row.mobile));
  const remaining=Math.max(0,count-won.size);
  const rng=()=>randomInt(0,2**32)/2**32;
  const drawn=drawWeighted(eligible.filter(row=>!won.has(normalizedMobile(row[3]))),remaining,rng);
  if(drawn.length)await appendFile(log,drawn.map(row=>JSON.stringify({id:row[0],mobile:normalizedMobile(row[3]),pickedAt:new Date().toISOString()})).join('\n')+'\n',{mode:0o600});
  const allWinners=new Set([...won,...drawn.map(row=>normalizedMobile(row[3]))]);
  await save('winners.csv',[prizeHeader,...eligible.filter(row=>allWinners.has(normalizedMobile(row[3])))]);
  console.log('추가 당첨자 '+drawn.length+'명');
}
console.log('CSV 저장 완료');
