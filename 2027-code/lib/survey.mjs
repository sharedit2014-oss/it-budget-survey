import { createHash,randomUUID } from 'node:crypto';
import { validateQuestions,indexes,profileCut,classify,summarize,canCompare,normalizedMobile,publicSponsorCopy } from './engine.mjs';
import { configRange,valuesRange } from './google.mjs';
import { normalizeEmail } from './recovery.mjs';

export const CONTACT_FIELDS=['company','name','dept','title','email','mobile','phone'];
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const affirmative=value=>value==='yes'||value==='no';
const privateCacheMs=25_000;
// The review sheet is only used for public benchmark statistics; no response is removed.
const comparisonReviewRange="'가짜 DB'!A2:C";
const comparisonExclusions=rows=>new Set((rows||[])
  .filter(row=>row[2]==='가짜 DB 의심'&&/^[a-f0-9]{64}$/i.test(row[0]||''))
  .map(row=>row[0]));
const dateFmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'});
export class UserError extends Error {
  constructor(message,status=422,code){super(message);this.status=status;this.code=code;}
}
function participantKey(contact){
  const email=normalizeEmail(contact.email);
  const mobile=normalizedMobile(contact.mobile);
  return email&&mobile?email+'\0'+mobile:'';
}
function duplicateResponse(){
  return new UserError('같은 이메일과 휴대폰 번호로 이미 참여하셨습니다. 이메일 인증으로 기존 결과를 확인해 주세요.',409,'duplicate_response');
}
function hash(id){
  if(typeof id!=='string'||!uuid.test(id))throw new UserError('설문 세션을 확인해 주세요.');
  return createHash('sha256').update(id.toLowerCase()).digest('hex');
}
export function dates(cfg){
  const environment=process.env.VERCEL_ENV;
  const preview=environment?environment==='preview':process.env.NODE_ENV!=='production';
  if(process.env.SURVEY_PREVIEW==='yes'&&preview)return 'open';
  const date=dateFmt.format(new Date());
  const {opens,closes,earlyAccessFrom}=cfg.settings;
  if(closes&&date>closes)return 'closed';
  const starts=earlyAccessFrom&&(!opens||earlyAccessFrom<opens)?earlyAccessFrom:opens;
  return starts&&date<starts?'pending':'open';
}
function ensureOpen(latest){
  const status=dates(latest);
  if(status==='closed')throw new UserError('설문이 마감되었습니다. 참여해 주셔서 감사합니다.',409);
  if(status==='pending')throw new UserError('설문이 아직 시작되지 않았습니다.',409);
}
function cleanContact(input){
  const out=Object.fromEntries(CONTACT_FIELDS.map(key=>[key,typeof input?.[key]==='string'?input[key].trim():'']));
  if(CONTACT_FIELDS.slice(0,6).some(key=>!out[key]||out[key].length>160)
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)
    || !/^(?:\+82[-\s]?)?0?1[016789](?:[-\s]?\d){7,8}$/.test(out.mobile)
    || (out.phone&&!/^\+?[\d() -]{7,22}$/.test(out.phone)))throw new UserError('필수 연락처와 이메일·휴대폰 번호를 확인해 주세요.');
  return out;
}
function questionAnswers(def,input,other,base){
  try{return validateQuestions(def,input,other,base);}
  catch(e){throw new UserError(e.message);}
}
function parseEvent(row){
  if(!row?.[3])return null;
  return {id:row[0],request:row[1],at:row[2],record:JSON.parse(row[3])};
}
export function sponsorTicketEligible(record){
  return record?.consent_share==='yes'&&record.consent_delivery==='yes';
}
export function sponsorTicketCount(common,sponsors,settings){
  if(settings.excludeVendors==='yes'&&!canCompare(common))return 0;
  return [...(sponsors?.values()||[])].filter(event=>sponsorTicketEligible(event.record)).length;
}
function assemble(data){
  const common=new Map(), sponsor=new Map(), contact=new Map(), seen=new Set(), consentRequests=new Set();
  for(const row of data.common){
    const event=parseEvent(row);
    if(!event||seen.has(event.request))continue;
    const former=common.get(event.id);
    if(!former||event.record.redo){
      common.set(event.id,event);
      seen.add(event.request);
    }
  }
  const commonRequests=new Set(seen);
  for(const row of data.sponsor){
    const event=parseEvent(row);
    if(!event||!common.has(event.id))continue;
    const key=event.id+'/'+event.record.sponsor;
    if(event.record.kind==='consent'){
      const original=sponsor.get(key);
      if(!original||consentRequests.has(event.request)||!affirmative(event.record.consent_share)||!affirmative(event.record.consent_delivery))continue;
      consentRequests.add(event.request);
      Object.assign(original.record,{consent_share:event.record.consent_share,consent_delivery:event.record.consent_delivery,consent_updated_at:event.at});
      continue;
    }
    if(sponsor.has(key))continue;
    sponsor.set(key,event);
    seen.add(event.request);
  }
  const doneContacts=new Set(), registeredParticipants=new Set(), deliveryByRequest=new Map();
  for(const row of data.contacts){
    const event=parseEvent(row);
    if(!event||!seen.has(event.request)||doneContacts.has(event.request))continue;
    const older=contact.get(event.id)||{};
    contact.set(event.id,{...older,...event.record});
    if(affirmative(event.record.consent_delivery))deliveryByRequest.set(event.request,event.record.consent_delivery);
    if(commonRequests.has(event.request)&&event.record.consent_collect==='yes'){
      const key=participantKey(event.record);
      if(key)registeredParticipants.add(key);
    }
    doneContacts.add(event.request);
  }
  const byId=new Map();
  for(const event of sponsor.values()){
    event.record.consent_delivery??=deliveryByRequest.get(event.request);
    if(!byId.has(event.id))byId.set(event.id,new Map());
    byId.get(event.id).set(event.record.sponsor,event);
  }
  return {common,contact,sponsor:byId,registeredParticipants,consentRequests};
}
const sponsorCopy={
  "nutanix": {
    "description": "Nutanix는 하이브리드 클라우드 리더이자 AI 혁신 기업으로, 기업이 애플리케이션과 데이터, AI를 어디서든 안전하게 운영할 수 있는 통합 인프라 소프트웨어 플랫폼을 제공합니다. 전 세계 고객으로부터 신뢰받고 있는 Nutanix는 글로벌 2000대 기업의 50% 이상이 AI를 통해 더 빠르게 혁신하는 동시에, 인프라를 현대화하고 운영을 간소화하며 비용을 관리할 수 있도록 지원하고 있습니다."
  }
};
const airquayQuestionSettings={
  aq_hci_platform:{exclusive:['none','unknown']},
  aq_hci_budget:{optional:true},
  aq_hci_comments:{optional:true,maxLength:500}
};
const airquaySurveyIntro="상포테크놀로지의 골드 파트너 에어키입니다. 에어키는 고객의 IT 인프라 환경과 비즈니스 요구에 최적화된 솔루션을 제안하고, 컨설팅부터 구축 및 기술지원까지 통합 서비스를 제공합니다.\n귀사의 가상화 인프라 운영 현황과 비용 부담, 향후 전환 계획을 파악하여 보다 효율적인 인프라 운영 방안을 제안해 드리고자 합니다. 설문에 응답해 주시면 비용 절감 분석, 맞춤형 구성 및 견적, 사전 기술검증(PoC) 등 귀사의 환경에 적합한 자료와 전문 상담을 제공해 드립니다.\nSANGFOR aCloud는 서버 가상화부터 Full-Stack HCI까지 지원하는 영구 라이선스를 제공해 라이선스 비용 부담을 줄이고 안정적인 인프라 운영을 지원합니다.";
export function campaignCopy(config){
  const labels={
    infra_mode:{'4':['전면 클라우드','전부 클라우드']},
    sec_controls:{backup:['불변 백업','WORM 스토리지']}
  };
  return {...config,common:config.common.map(question=>{
    if(question.id==='alloc_2027')return {...question,prefill:'',description:"2027년 예상 예산 비중을 분야별로 나눠 주세요."};
    const fields=labels[question.id];
    if(!fields)return question;
    return {...question,options:question.options.map(option=>{
      const rename=fields[option.id];
      return rename ? {...option,label:option.label.replace(rename[0],rename[1])} : option;
    })};
  }),sponsors:config.sponsors.map(sponsor=>{
    const copy={...sponsor,...sponsorCopy[sponsor.id],time:'1'};
    if(sponsor.id!=='airquay'||!sponsor.questions.some(q=>q.id==='aq_hci_platform'))return copy;
    return {...copy,surveyIntro:copy.surveyIntro||airquaySurveyIntro,
      questions:copy.questions.map(q=>airquayQuestionSettings[q.id]?{...q,...airquayQuestionSettings[q.id]}:q)};
  })};
}
function readDefinitions(rows,fallback){
  const configs=new Map();
  if(fallback)configs.set(fallback.revision,campaignCopy(fallback));
  for(const row of rows){
    const length=Number(row[2]);
    if(!length||!row[0])continue;
    const parsed=JSON.parse(row.slice(3,3+length).map(chunk=>chunk.slice(1)).join(''));
    if(parsed.flowVersion!==3)continue;
    parsed.sponsors=parsed.sponsors.map(s=>({...s,questions:s.questions.map(q=>({...q,title:publicSponsorCopy(q.title)}))}));
    configs.set(row[0],campaignCopy({...parsed,revision:row[0]}));
  }
  return {latest:[...configs.values()].at(-1),configs};
}
export function schemaKey(config){
  return JSON.stringify([config.common,config.profile].map(qs=>qs.map(q=>[q.id,q.type,q.options.map(o=>o.id).sort()])));
}
export function createSurvey(store,fallback){
  let bundle,expireAt=0,pending;
  async function load(force=false){
    if(!force&&bundle&&Date.now()<expireAt)return bundle;
    if(pending)return pending;
    pending=store.ranges([configRange,valuesRange('common'),valuesRange('contacts'),valuesRange('sponsor'),comparisonReviewRange])
      .then(([versions,common,contacts,sponsor,review])=>{
        const definitions=readDefinitions(versions,fallback);
        if(!definitions.latest)throw new Error('공개 설문 정의를 찾을 수 없습니다.');
        bundle={...definitions,data:{common,contacts,sponsor},...assemble({common,contacts,sponsor}),comparisonExclusions:comparisonExclusions(review)};
        expireAt=Date.now()+privateCacheMs;
        return bundle;
      });
    try{return await pending;}finally{pending=null;}
  }
  function attach(configSet,events){
    for(const [kind,row] of events)configSet.data[kind].push(row);
    Object.assign(configSet,assemble(configSet.data));
  }
  const choose=(configSet,id)=>configSet.configs.get(id)||configSet.latest;
  function peerRows(configSet,cfg){
    const schema=schemaKey(cfg);
    return [...configSet.common.values()].filter(({id,record})=>record.schema===schema&&!configSet.comparisonExclusions.has(id))
      .map(({id,record})=>({id,answers:record.answers,scores:record.scores,profile:record.profile}));
  }
  function snapshot(configSet,id){
    const response=configSet.common.get(id)?.record, contact=configSet.contact.get(id);
    if(!response||contact?.consent_collect!=='yes')return null;
    const config=choose(configSet,response.revision);
    const latestAirquay=configSet.latest.sponsors.find(item=>item.id==='airquay'&&item.questions.some(q=>q.id==='aq_hci_platform'));
    const resultConfig=latestAirquay?{...config,sponsors:config.sponsors.map(sponsor=>
      sponsor.id==='airquay'?{...latestAirquay,revision:configSet.latest.revision}:sponsor)}:config;
    const sponsors=configSet.sponsor.get(id);
    const shares=Object.fromEntries([...(sponsors||[])].map(([sponsor,event])=>[sponsor,event.record.consent_share]));
    const deliveryBySponsor=Object.fromEntries([...(sponsors||[])].map(([sponsor,event])=>[sponsor,event.record.consent_delivery||'']));
    const {answers,profile,scores,revision}=response;
    return {config:resultConfig,mine:{answers,profile,scores,revision},completed:Object.keys(shares),
      consent:{delivery:contact.consent_delivery||'',shares,deliveryBySponsor,entries:sponsorTicketCount(response,sponsors,configSet.latest.settings)},
      currentSettings:configSet.latest.settings,status:dates(configSet.latest),
      stats:summarize(config,peerRows(configSet,config),{id,answers,profile,scores})};
  }
  async function owner(id,fresh=false,allowEmail){
    let configSet=await load(fresh);
    if(!fresh&&!configSet.common.has(id))configSet=await load(true);
    if(allowEmail&&!allowEmail(configSet.contact.get(id)?.email))throw new UserError('이메일 인증을 다시 진행해 주세요.',401);
    const result=snapshot(configSet,id);
    if(!result)throw new UserError('먼저 공통 설문을 제출해 주세요.',404);
    return {configSet,result};
  }
  function event(id,request,value){
    return [id,request,new Date().toISOString(),JSON.stringify(value)];
  }
  function checkedSponsorConsent(consent){
    if(!affirmative(consent?.consent_share)||!affirmative(consent?.consent_delivery))
      throw new UserError('두 항목의 동의 여부를 선택해 주세요.');
    return {consent_share:consent.consent_share,consent_delivery:consent.consent_delivery};
  }
  async function saveSponsorConsent(id,data,allowEmail){
    const configSet=await load(true);
    const contact=configSet.contact.get(id);
    const result=snapshot(configSet,id);
    if(!result||(allowEmail&&!allowEmail(contact.email)))throw new UserError('설문 결과 확인을 위해 다시 인증해 주세요.',401);
    ensureOpen(configSet.latest);
    const submission=configSet.sponsor.get(id)?.get(data?.sponsor);
    if(!submission)throw new UserError('먼저 해당 스폰서 설문을 제출해 주세요.',404);
    const consent=checkedSponsorConsent(data.consent);
    const request='sponsor-consent/'+id+'/'+data.sponsor+'/'+(uuid.test(data.requestId||'')?data.requestId:randomUUID());
    if(configSet.consentRequests.has(request)||
      (submission.record.consent_share===consent.consent_share&&submission.record.consent_delivery===consent.consent_delivery))return {result};
    const items=[['sponsor',event(id,request,{kind:'consent',sponsor:data.sponsor,...consent})]];
    await store.append(items);
    attach(configSet,items);
    return {result:snapshot(configSet,id)};
  }
  async function saveSponsorSubmission(id,data,allowEmail){
    const {configSet,result}=await owner(id,true,allowEmail);
    ensureOpen(configSet.latest);
    if(result.mine.revision!==data?.revision)throw new UserError('공통 결과를 다시 열어 주세요.',409);
    const activeSponsor=result.config.sponsors.find(item=>item.id===data.sponsor);
    if(!activeSponsor)throw new UserError('스폰서 설문을 확인해 주세요.');
    if(data.sponsorRevision!==activeSponsor.revision)
      throw new UserError('스폰서 설문 문항이 바뀌었습니다. 결과를 다시 열어 주세요.',409);
    const sponsorRevision=data.sponsorRevision||data.revision;
    const sponsor=configSet.configs.get(sponsorRevision)?.sponsors.find(item=>item.id===data.sponsor);
    if(!sponsor)throw new UserError('스폰서 설문을 확인해 주세요.');
    if(result.completed.includes(sponsor.id))return saveSponsorConsent(id,data,allowEmail);
    const consent=checkedSponsorConsent(data.consent);
    const answer=questionAnswers(sponsor.questions,data.answers,data.other,result.mine.answers);
    const contacts=!allowEmail&&data.contact?cleanContact(data.contact):{};
    const request='sponsor/'+id+'/'+sponsor.id;
    const items=[
      ['sponsor',event(id,request,{...answer,sponsor:sponsor.id,revision:sponsorRevision,...consent})],
      ['contacts',event(id,request,{...contacts,consent_delivery:consent.consent_delivery})]
    ];
    await store.append(items);
    attach(configSet,items);
    return {result:snapshot(configSet,id)};
  }
  return {
    async loadSurvey([raw,draft]) {
      const id=hash(raw),data=await load(),draftConfig=choose(data,draft);
      const previousTestConfig=draftConfig!==data.latest&&(
        draftConfig.settings.preview==='yes'||(draftConfig.settings.earlyAccessFrom&&!data.latest.settings.earlyAccessFrom)
      );
      const cfg=previousTestConfig&&data.latest.settings.preview!=='yes'?data.latest:draftConfig;
      return {config:cfg,status:dates(data.latest),overview:summarize(cfg,peerRows(data,cfg),null),restored:snapshot(data,id)};
    },
    async getResults([raw]) {
      return {result:(await owner(hash(raw))).result};
    },
    async findRecoveryRecipient(email) {
      const data=await load(true);
      let recipient=null;
      for(const [id,contact] of data.contact){
        const response=data.common.get(id);
        if(!response||contact.consent_collect!=='yes'||contact.email?.trim().toLowerCase()!==email)continue;
        if(!recipient||response.at>recipient.at)recipient={id,email:contact.email.trim(),at:response.at};
      }
      return recipient;
    },
    async recoverResult(id) {
      const {configSet,result}=await owner(id);
      return {result,email:configSet.contact.get(id).email};
    },
    async updateSponsorConsent([data]) {
      return saveSponsorConsent(hash(data?.id),data);
    },
    async updateRecoveredSponsorConsent(id,data,allowEmail) {
      return saveSponsorConsent(id,data,allowEmail);
    },
    async getSponsorContact([raw]) {
      const id=hash(raw);
      const {configSet}=await owner(id);ensureOpen(configSet.latest);
      const contact=configSet.contact.get(id);
      return {contact:Object.fromEntries(CONTACT_FIELDS.map(k=>[k,contact[k]||''])),delivery:contact.consent_delivery||''};
    },
    async submitSurvey([data]) {
      const id=hash(data?.id),configSet=await load(true);ensureOpen(configSet.latest);
      const revision=configSet.configs.get(data.revision);
      if(!revision)throw new UserError('설문 문항이 바뀌었습니다. 새로고침해 주세요.',409);
      if(configSet.common.has(id))return {result:snapshot(configSet,id)};
      const request='common/'+id+'/'+(uuid.test(data.requestId||'')?data.requestId:id);
      const answer=questionAnswers(revision.common,data.answers,data.other);
      const profile=questionAnswers(revision.profile,data.profile,{}).answers;
      const contact=cleanContact(data.contact);
      if(data.consent?.consent_collect!=='yes'||!affirmative(data.consent.consent_marketing))throw new UserError('필수 개인정보 동의 항목을 확인해 주세요.');
      const participant=participantKey(contact);
      if(configSet.registeredParticipants.has(participant))throw duplicateResponse();
      const scores=indexes(revision,answer.answers);
      const type=classify(scores,profileCut(peerRows(configSet,revision)))?.key||'';
      const items=[
        ['common',event(id,request,{...answer,revision:revision.revision,profile,scores,type,schema:schemaKey(revision),redo:false})],
        ['contacts',event(id,request,{...contact,consent_collect:'yes',consent_marketing:data.consent.consent_marketing})]
      ];
      try{
        await store.append(items,{participant,id});
      }catch(error){
        if(error.status!==400)throw error;
        const fresh=await load(true);
        if(fresh.common.has(id))return {result:snapshot(fresh,id)};
        if(fresh.registeredParticipants.has(participant))throw duplicateResponse();
        throw error;
      }
      attach(configSet,items);
      return {result:snapshot(configSet,id)};
    },
    async submitSponsor([data]) {
      return saveSponsorSubmission(hash(data?.id),data);
    },
    async submitRecoveredSponsor(id,data,allowEmail) {
      return saveSponsorSubmission(id,data,allowEmail);
    },
    async exportData() {return load(true);}
  };
}
export function prizeEntries(data){
  const entries=new Map();
  for(const [id,contact] of data.contact){
    const response=data.common.get(id)?.record;
    if(!response||contact.consent_collect!=='yes')continue;
    const weight=sponsorTicketCount(response,data.sponsor.get(id),data.latest.settings);
    const mobile=normalizedMobile(contact.mobile);
    if(weight&&mobile&&weight>(entries.get(mobile)?.[5]||0))entries.set(mobile,[id,contact.name,contact.email,contact.mobile,contact.company,weight]);
  }
  return [...entries.values()];
}
