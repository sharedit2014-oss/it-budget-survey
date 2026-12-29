import { createHmac } from 'node:crypto';
import { normalizeEmail } from './recovery.mjs';
import { schemaKey, sponsorTicketCount } from './survey.mjs';
import { canCompare, normalizedMobile } from './engine.mjs';

function commonEntries(data) {
  return [...data.common].filter(([id,event]) => data.contact.get(id)?.consent_collect === 'yes'
    && data.configs.get(event.record.revision)?.settings.preview !== 'yes');
}

function duplicateSubmissions(data, common) {
  const firstById = new Map(common.map(([id,event])=>[id,event]));
  for(const [id,request,at] of data.data.common){
    const first=firstById.get(id);
    if(first&&Date.parse(at)<Date.parse(first.at))firstById.set(id,{request,at});
  }
  const contactsByRequest = new Map();
  const firstRequests = new Set([...firstById.values()].map(event=>event.request));
  for(const [,request,,json] of data.data.contacts){
    if(!firstRequests.has(request)||contactsByRequest.has(request)||!json)continue;
    contactsByRequest.set(request,JSON.parse(json));
  }
  const seen = new Set(), duplicates = new Set();
  const ordered = [...firstById].sort(([,a],[,b])=>Date.parse(a.at)-Date.parse(b.at));
  for(const [id,event] of ordered){
    const contact=contactsByRequest.get(event.request);
    const email=normalizeEmail(contact?.email);
    const mobile=normalizedMobile(contact?.mobile);
    if(!email||!mobile)continue;
    const key=JSON.stringify([email,mobile]);
    if(seen.has(key))duplicates.add(id);
    seen.add(key);
  }
  return duplicates;
}

function reviewCounts(rows, eligibleIds) {
  if(!rows)return null;
  const pending=new Set(), reference=new Set();
  for(const [id,,status] of rows){
    if(!eligibleIds.has(id))continue;
    if(status==='검토 중')pending.add(id);
    if(status==='참고')reference.add(id);
  }
  for(const id of pending)reference.delete(id);
  return {pending:pending.size,reference:reference.size};
}

export function surveyCounts(data, reviewRows=null) {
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
  const suspected=data.comparisonExclusions;
  const duplicates=duplicateSubmissions(data,common);
  const suspectExcluded=common.filter(([id])=>suspected.has(id)).length;
  const overlap=[...duplicates].filter(id=>suspected.has(id)).length;
  const excludedTotal=suspectExcluded+duplicates.size-overlap;
  const eligibleIds=new Set(common.map(([id])=>id).filter(id=>!suspected.has(id)&&!duplicates.has(id)));
  const schema=schemaKey(data.latest);
  const benchmarkScope=[...data.common.values()].filter(event=>event.record.schema===schema&&!suspected.has(event.id));
  const benchmark=benchmarkScope.filter(event=>canCompare(event.record));
  return {
    common:common.length,emailCount,sponsorParticipants,sponsors:[...counts.values()],
    quality:{
      suspectExcluded,duplicatesExcluded:duplicates.size,overlap,excludedTotal,valid:eligibleIds.size,
      review:reviewCounts(reviewRows,eligibleIds),
      benchmark:benchmark.length,benchmarkOutOfScope:benchmarkScope.length-benchmark.length,
      benchmarkDuplicates:benchmark.filter(event=>duplicates.has(event.id)).length
    }
  };
}

const csvCell=value=>{
  const raw=String(value??'');
  const safe=/^[\s\uFEFF]*[=+@-]/u.test(raw)||/^[\t\r\n]/u.test(raw)?"'"+raw:raw;
  return '"'+safe.replaceAll('"','""')+'"';
};

const identityColumns=[
  ['company','회사명'],['dept','부서'],['title','직급'],['name','성명'],
  ['mobile','휴대폰 번호'],['phone','일반 전화번호'],['email','이메일']
];
const consentColumns=[
  ['consent_collect','개인정보 수집 및 이용 동의'],
  ['consent_marketing','뉴스레터 및 행사 안내 수신 동의']
];
const consentLabel=value=>value==='yes'?'동의':value==='no'?'미동의':'';
const scoreColumns=[
  ['ax','AX 지수'],['sec','보안 지수'],['confidence','보안 자체 평가 지수'],['readiness','보안 체계 준비도']
];
const sponsorOrder=['digitalrealty','nutanix','tocsg','airquay'];
const timeFormat=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'
});
function localTime(value){
  const timestamp=Date.parse(value);
  return Number.isFinite(timestamp)?timeFormat.format(timestamp):value;
}

function questionColumns(versions){
  const columns=new Map();
  for(const questions of versions){
    for(const q of questions){
      const title=q.title.trim().replace(/\s+/gu,' ');
      if(['allocation','grid','likert'].includes(q.type)){
        for(const option of q.options){
          const key=q.id+'/'+option.id;
          const unit=q.type==='allocation'?' (%)':'';
          if(!columns.has(key))columns.set(key,{id:q.id,part:option.id,title:title+' / '+option.label+unit});
        }
      }else{
        if(!columns.has(q.id))columns.set(q.id,{id:q.id,title});
        const key=q.id+'/other';
        if(q.options.some(option=>option.other)&&!columns.has(key)){
          columns.set(key,{id:q.id,other:true,title:title+' / 기타 직접 입력'});
        }
      }
    }
  }
  return [...columns.values()];
}

function answerCells(columns, questions, answers, other){
  const byId=new Map(questions.map(q=>[q.id,q]));
  return columns.map(column=>{
    const value=answers?.[column.id];
    if(value==null)return '';
    const question=byId.get(column.id);
    if(column.other)return other?.[column.id]??'';
    if(column.part!==undefined){
      const score=value[column.part];
      if(score==null)return '';
      if(question?.type==='allocation')return score;
      return question?.levels?.find(level=>String(level.id)===String(score))?.label??score;
    }
    const optionLabel=key=>question?.options.find(option=>option.id===key)?.label??key;
    if(Array.isArray(value))return value.map(optionLabel).join(' | ');
    return question?.type==='short_text'?value:optionLabel(value);
  });
}

export function surveyCsv(data,secret){
  // Leave historic columns available for older submissions, with current questions first.
  const configs=[data.latest,...[...data.configs.values()].reverse()];
  const commonColumns=questionColumns(configs.map(config=>config.common));
  const profileColumns=questionColumns(configs.map(config=>config.profile));
  const sponsorVersions=new Map();
  for(const config of configs){
    for(const sponsor of config.sponsors){
      if(!sponsorVersions.has(sponsor.id))sponsorVersions.set(sponsor.id,[]);
      sponsorVersions.get(sponsor.id).push(sponsor);
    }
  }
  const sponsorIds=[...new Set([...sponsorOrder.filter(id=>sponsorVersions.has(id)),...sponsorVersions.keys()])];
  const sponsors=sponsorIds.map(id=>{
    const versions=sponsorVersions.get(id);
    return {id,name:versions[0].name,columns:questionColumns(versions.map(version=>version.questions))};
  });
  const header=[
    '응답 ID','공통 설문 제출일시 (한국시간)','공통 문항 버전',
    '스폰서 응모권 수',
    ...sponsors.flatMap(({name})=>[
      '['+name+'] 개인정보 제3자 제공 동의','['+name+'] 경품 발송 위탁 동의','['+name+'] 동의 변경일시 (한국시간)'
    ]),
    ...commonColumns.map(column=>column.title),
    ...scoreColumns.map(([,label])=>label),
    ...sponsors.flatMap(({name,columns})=>[
      '['+name+'] 참여 상태','['+name+'] 제출일시 (한국시간)','['+name+'] 문항 버전',
      ...columns.map(column=>'['+name+'] '+column.title)
    ]),
    ...profileColumns.map(column=>column.title),
    ...identityColumns.map(([,label])=>label),
    ...consentColumns.map(([,label])=>label)
  ];
  const lines=[header.map(csvCell).join(',')];
  const entries=commonEntries(data).sort(([,a],[,b])=>Date.parse(a.at)-Date.parse(b.at));
  for(const [id,event] of entries){
    const record=event.record;
    const config=data.configs.get(record.revision)||data.latest;
    const contact=data.contact.get(id);
    const submissions=data.sponsor.get(id);
    const exportId=createHmac('sha256',secret).update('survey-report:'+id).digest('hex');
    const cells=[
      exportId,localTime(event.at),record.revision,
      sponsorTicketCount(record,submissions,data.latest.settings),
      ...sponsors.flatMap(({id:sponsorId})=>{
        const saved=submissions?.get(sponsorId)?.record;
        return [consentLabel(saved?.consent_share),consentLabel(saved?.consent_delivery),localTime(saved?.consent_updated_at)];
      }),
      ...answerCells(commonColumns,config.common,record.answers,record.other),
      ...scoreColumns.map(([key])=>record.scores?.[key]),
      ...sponsors.flatMap(({id:sponsorId,columns})=>{
        const submission=submissions?.get(sponsorId);
        const answer=submission?.record;
        const sponsorConfig=(data.configs.get(answer?.revision)||config).sponsors.find(s=>s.id===sponsorId);
        return [submission?'완료':'미참여',localTime(submission?.at),answer?.revision,
          ...answerCells(columns,sponsorConfig?.questions||[],answer?.answers,answer?.other)];
      }),
      ...answerCells(profileColumns,config.profile,record.profile,{}),
      ...identityColumns.map(([key])=>contact[key]),
      ...consentColumns.map(([key])=>consentLabel(contact[key]))
    ];
    lines.push(cells.map(csvCell).join(','));
  }
  return '\uFEFF'+lines.join('\r\n');
}
