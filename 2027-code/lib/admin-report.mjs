import { createHmac } from 'node:crypto';
import { normalizeEmail } from './recovery.mjs';

function commonEntries(data) {
  return [...data.common].filter(([id,event]) => data.contact.get(id)?.consent_collect === 'yes'
    && data.configs.get(event.record.revision)?.settings.preview !== 'yes');
}

export function surveyCounts(data) {
  const common=commonEntries(data);
  const emailCount=new Set(common.map(([id])=>normalizeEmail(data.contact.get(id).email)).filter(Boolean)).size;
  const counts=new Map(data.latest.sponsors.map(sponsor=>[sponsor.id,{name:sponsor.name,count:0}]));
  let sponsorParticipants=0;
  for(const [id,entry] of common){
    const sponsors=data.sponsor.get(id);
    if(!sponsors?.size)continue;
    sponsorParticipants++;
    for(const sponsorId of sponsors.keys()){
      if(!counts.has(sponsorId)){
        const name=data.configs.get(entry.record.revision)?.sponsors.find(s=>s.id===sponsorId)?.name||sponsorId;
        counts.set(sponsorId,{name,count:0});
      }
      counts.get(sponsorId).count++;
    }
  }
  return {common:common.length,emailCount,sponsorParticipants,sponsors:[...counts.values()]};
}

const header=['응답 ID','제출 시각','설문','문항 버전','문항 ID','문항','세부 항목','값 ID','응답','기타 입력'];
const csvCell=value=>{
  const raw=String(value??'');
  const safe=/^[\s\uFEFF]*[=+@-]/u.test(raw)||/^[\t\r\n]/u.test(raw)?"'"+raw:raw;
  return '"'+safe.replaceAll('"','""')+'"';
};

function appendAnswers(lines,base,questions,answers,other) {
  const byId=new Map(questions.map(q=>[q.id,q]));
  function push(id,label,part,key,value,detail){
    lines.push([...base,id,label,part,key,value,detail].map(csvCell).join(','));
  }
  for(const [id,value] of Object.entries(answers||{})){
    const q=byId.get(id);
    const options=new Map((q?.options||[]).map(o=>[o.id,o]));
    const label=q?.title||id;
    if(value && !Array.isArray(value) && typeof value==='object'){
      const levels=new Map((q?.levels||[]).map(level=>[String(level.id),level.label]));
      for(const [key,score] of Object.entries(value)){
        const display=q?.type==='allocation'?score+'%':levels.get(String(score))??score;
        push(id,label,options.get(key)?.label||key,key,display,'');
      }
      continue;
    }
    for(const key of Array.isArray(value)?value:[value]){
      const option=options.get(key);
      push(id,label,'',q?.type==='short_text'?'':key,option?.label??key,option?.other?other?.[id]:'');
    }
  }
}

export function surveyCsv(data,secret){
  const lines=[header.map(csvCell).join(',')];
  for(const [id,event] of commonEntries(data)){
    const record=event.record;
    const config=data.configs.get(record.revision)||data.latest;
    const exportId=createHmac('sha256',secret).update('survey-report:'+id).digest('hex');
    const base=[exportId,event.at,'공통',record.revision];
    appendAnswers(lines,base,config.common,record.answers,record.other);
    appendAnswers(lines,base,config.profile,record.profile,{});
    if(record.scores){
      for(const [id,label] of [['ax','AX 지수'],['sec','보안 지수']]){
        lines.push([...base,id,label,'','',record.scores[id],''].map(csvCell).join(','));
      }
    }
    for(const [sponsorId,submission] of data.sponsor.get(id)||[]){
      const record=submission.record;
      const sponsor=(data.configs.get(record.revision)||config).sponsors.find(s=>s.id===sponsorId);
      appendAnswers(lines,[exportId,submission.at,sponsor?.name||sponsorId,record.revision],
        sponsor?.questions||[],record.answers,record.other);
    }
  }
  return '\uFEFF'+lines.join('\r\n');
}
