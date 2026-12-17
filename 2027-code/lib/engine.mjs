const questionTypes = ['single', 'multi', 'allocation', 'grid', 'likert', 'short_text'];
const baselineFields = { ax_grid:'grid', sec_controls:'multi', sec_likert:'likert' };
const levels = {
  leader:['AI, 보안 모두 훌륭한 회사','여러 업무에 AI를 활용하고 있고, 보안 체계도 잘 갖춰져 있습니다.'],
  speed:['AI에 먼저 투자한 회사','업무에 AI를 활발히 활용하고 있지만, 보안 체계는 더 보완해야 합니다.'],
  guard:['보안을 먼저 챙긴 회사','보안 체계는 잘 갖춰져 있고, AI 도입은 검증하면서 신중하게 진행하고 있습니다.'],
  basic:['기본 체계를 갖춰나가는 회사','AI 활용과 보안 체계 모두 기본부터 갖춰 나가는 단계입니다.']
};
const budgetValues = {b1:.3,b2:.75,b3:2,b4:4,b5:7.5,b6:20,b7:40,b8:75,b9:150};
const sizeValues = {s1:5,s2:30,s3:75,s4:200,s5:400,s6:750,s7:3000,s8:8000};
const staffValues = {t1:1,t2:3.5,t3:8,t4:20,t5:60,t6:150};
const bands = {
  size:[['s1','s2'],['s3','s4'],['s5','s6'],['s7'],['s8']],
  industry:[['mfg'],['it_si','it_net'],['fin'],['gov','edu','health'],['retail','logistics','media'],['build','npo']]
};
const own = (obj,key) => Object.prototype.hasOwnProperty.call(obj,key);
const mean = xs => xs.length ? xs.reduce((sum,x)=>sum+x,0)/xs.length : null;
function median(xs) {
  const sorted = xs.filter(Number.isFinite).sort((a,b)=>a-b);
  return sorted.length ? (sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)])/2 : null;
}
function visibleQuestion(q, values) {
  if (!q.condition) return true;
  const [source,action,...choices] = q.condition;
  return own(values,source) && (action === 'in' ? choices.includes(values[source]) : !choices.includes(values[source]));
}
function sponsorBranch(questions,base,draft,{includeUnanswered=false}={}){
  const known={...base};
  const possible=new Set();
  return questions.filter(q=>{
    const source=q.condition?.[0];
    const unresolved=includeUnanswered&&source&&!own(known,source)&&possible.has(source);
    if(!visibleQuestion(q,known)&&!unresolved)return false;
    possible.add(q.id);
    if(own(draft,q.id))known[q.id]=draft[q.id];
    return true;
  });
}
function publicSponsorCopy(title){
  return title.replace(/\s*\((?:DR[0-9-]+|NX[0-9]+|AS[0-9]+)(?:가|이|은|는)[^()]*\)\s*$/u,'');
}
function isOnPremCloudQuestion(q, answers){
  return q.id==='cloud' && q.type==='multi' && answers.infra_mode==='0' && q.options.some(option=>option.id==='none');
}
function validateQuestions(questions, input, other, base = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('응답을 확인해 주세요.');
  const answers = {};
  const extras = {};
  const skipped = [];
  for (const q of questions) {
    if (!visibleQuestion(q, {...base,...answers})) { skipped.push(q.id); continue; }
    const fail = () => { throw new Error('문항의 답변을 확인해 주세요. ' + q.title); };
    if (isOnPremCloudQuestion(q,{...base,...answers})) { answers[q.id]=['none']; continue; }
    const answer = input[q.id];
    if(q.optional&&(answer==null||(q.type==='short_text'&&typeof answer==='string'&&!answer.trim())))continue;
    const codes = q.options.map(o=>o.id);
    if (q.type === 'short_text') {
      if (typeof answer !== 'string' || !answer.trim() || [...answer.trim()].length > (q.maxLength||30)) fail();
      answers[q.id]=answer.trim();
      continue;
    }
    if (q.type === 'single') {
      if (!codes.includes(answer)) fail();
      answers[q.id]=answer;
    } else if (q.type === 'multi') {
      const exclusive=[].concat(q.exclusive??[]);
      if (!Array.isArray(answer) || !answer.length || answer.some(a=>!codes.includes(a)) ||
          new Set(answer).size!==answer.length || (q.max && answer.length>q.max) ||
          (answer.length>1 && exclusive.some(code=>answer.includes(code)))) fail();
      answers[q.id]=answer.slice();
    } else {
      if (!answer || typeof answer !== 'object' || Array.isArray(answer)) fail();
      const isAllocation = q.type==='allocation';
      const values = codes.map(code=>answer[code]);
      const validLevels = (q.levels||[]).map(x=>Number(x.id));
      if (values.some(x=>!Number.isInteger(x) || (isAllocation ? x<0 || x>100 || x%10!==0 : !validLevels.includes(x))) ||
          (isAllocation && values.reduce((sum,x)=>sum+x,0)!==100)) fail();
      answers[q.id]=Object.fromEntries(codes.map((code,i)=>[code,values[i]]));
    }
    const selected = Array.isArray(answer) ? answer : [answer];
    if (q.options.some(o=>o.other && selected.includes(o.id))) {
      const note = other && other[q.id];
      if (typeof note!=='string' || !note.trim() || [...note.trim()].length>100) fail();
      extras[q.id]=note.trim();
    }
  }
  return {answers,other:extras,skipped};
}
function indexes(config, answers) {
  const lookup = Object.fromEntries(config.common.map(q=>[q.id,q]));
  if (Object.keys(baselineFields).some(k=>lookup[k]?.type!==baselineFields[k] || !own(answers,k))) return null;
  const readyCount = lookup.sec_controls.options.filter(o=>o.id!=='none').length;
  if (!readyCount) return null;
  const ax=Math.round(mean(Object.values(answers.ax_grid))*25);
  const confidence=Math.round(mean(Object.values(answers.sec_likert))*25);
  const rawReadiness=answers.sec_controls.filter(x=>x!=='none').length/readyCount;
  const readiness=Math.round(rawReadiness*100);
  const sec=Math.round(rawReadiness*70+mean(Object.values(answers.sec_likert))*7.5);
  return {ax,sec,confidence,readiness};
}
function classify(score, cut) {
  if (!score) return null;
  const key=score.ax>=cut.ax ? (score.sec>=cut.sec?'leader':'speed') : (score.sec>=cut.sec?'guard':'basic');
  return {key,name:levels[key][0],description:levels[key][1]};
}
function canCompare(row) {
  return row && row.profile && !['it_vendor','it_dist'].includes(row.profile.industry);
}
function groupEqual(key, one, another) {
  if (!one || !another) return false;
  if (key==='job') return one===another;
  return Boolean(bands[key]?.some(group=>group.includes(one)&&group.includes(another)));
}
function keyword(input) {
  return input.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
}
function safeTopic(input) {
  return typeof input==='string' && !/@|https?:|\d[\d\s.()-]{6}/.test(input) &&
    /^[\p{L}\p{N}\s·,&+()./-]{2,30}$/u.test(input);
}
function terms(rows, id, aliases) {
  const aliasLookup=new Map(Object.entries(aliases).flatMap(([key,values])=>[key,...values].map(x=>[keyword(x),key])));
  const counts=new Map();
  let total=0;
  for (const row of rows) {
    const source=row.answers[id];
    if (!safeTopic(source)) continue;
    const key=keyword(source);
    if (!key) continue;
    const item=counts.get(key)||{label:aliasLookup.get(key)||source.trim(),count:0};
    const normalized=keyword(item.label);
    const previous=counts.get(normalized)||item;
    previous.count++;
    total++;
    counts.set(normalized,previous);
  }
  return [...counts].map(([key,entry])=>({key,...entry,percent:Math.round(1000*entry.count/total)/10}))
    .filter(x=>x.count>=3).sort((a,b)=>b.count-a.count).slice(0,40);
}
function profileCut(rows){
  const reference=rows.filter(x=>x.scores&&canCompare(x));
  return reference.length>=30?{ax:median(reference.map(x=>x.scores.ax)),sec:median(reference.map(x=>x.scores.sec))}:{ax:50,sec:50};
}
function summarize(config, rows, mine) {
  const all = rows.filter(canCompare);
  const cut=profileCut(all);
  const peers=mine ? all.filter(x=>x.id!==mine.id) : all;
  const groupStats = (group, threshold) => {
    const counted=group.filter(row=>row.scores);
    const bucket=new Map();
    if (counted.length>=threshold) for (const row of counted) {
      const ax=Math.round(row.scores.ax/5)*5;
      const sec=Math.round(row.scores.sec/5)*5;
      const key=ax+','+sec;
      bucket.set(key,(bucket.get(key)||0)+1);
    }
    return {count:group.length,points:[...bucket].map(([key,count])=>({ax:Number(key.split(',')[0]),sec:Number(key.split(',')[1]),count}))};
  };
  const groups={all:groupStats(peers,mine ? 5 : 30)};
  const wordCloud=Object.fromEntries(['issue_2026','issue_2027'].map(key=>[key,all.length>=20?terms(peers,key,config.aliases):[]]));
  if (!mine) return {count:all.length,cut,groups,wordCloud};
  const sameSize=peers.filter(x=>groupEqual('size',x.profile.size,mine.profile.size));
  groups.size=groupStats(sameSize,5);
  for(const key of ['industry','job']) groups[key]=groupStats(peers.filter(x=>groupEqual(key,x.profile[key],mine.profile[key])),5);
  const calculate=(items,fn)=>items.length>=5?mean(items.map(fn).filter(Number.isFinite)):null;
  const workerBudget=row=>budgetValues[row.answers.budget_2027]*10000/sizeValues[row.profile.size];
  const staffing=row=>sizeValues[row.profile.size]/staffValues[row.profile.it_staff];
  const rangeMedian=(items,fn)=>{
    const valid=items.map(fn).filter(Number.isFinite);
    return valid.length>=5?median(valid):null;
  };
  const distribution={},distributionLeaders={};
  if (peers.length>=5) for (const q of config.common) {
    if (['allocation','short_text'].includes(q.type)) continue;
    const base=q.id==='sec_controls' && sameSize.length>=5?sameSize:peers;
    const answered=base.filter(row=>own(row.answers,q.id));
    if(answered.length<5) continue;
    const counts=q.options.map(o=>{
      const selected=answered.filter(row=>{
        const value=row.answers[q.id];
        if(q.type==='grid'||q.type==='likert') return value[o.id]>=(q.type==='grid'?2:3);
        return Array.isArray(value)?value.includes(o.id):value===o.id;
      });
      return [o.id,selected.length];
    });
    const highest=Math.max(0,...counts.map(([,count])=>count));
    distribution[q.id]=Object.fromEntries(counts.map(([id,count])=>[id,Math.round(100*count/answered.length)]));
    distributionLeaders[q.id]=highest?counts.filter(([,count])=>count===highest).map(([id])=>id):[];
  }
  const budgetRows=peers.filter(x=>own(x.answers,'budget_change'));
  const alloc=(config.common.find(q=>q.id==='alloc_2027')?.options||[]).map(o=>({
    id:o.id,label:o.label,mine:mine.answers.alloc_2027?.[o.id]??null,
    peer:calculate(sameSize,x=>x.answers.alloc_2027?.[o.id]),
    change:mine.answers.alloc_2027 && mine.answers.alloc_2026 ? mine.answers.alloc_2027[o.id]-mine.answers.alloc_2026[o.id] : null,
    peerChange:calculate(peers,x=>x.answers.alloc_2027?.[o.id]-x.answers.alloc_2026?.[o.id])
  }));
  return {count:all.length,cut,groups,wordCloud,distribution,distributionLeaders,type:classify(mine.scores,cut),alloc,
    budget:{mine:workerBudget(mine),peer:rangeMedian(sameSize,workerBudget),increasing:calculate(budgetRows,x=>Number(x.answers.budget_change)>0?100:0)},
    staffing:{mine:staffing(mine),peer:rangeMedian(sameSize,staffing)}};
}

function normalizedMobile(value) {
  return String(value ?? '').replace(/[^0-9]/g,'').replace(/^82(?=1)/,'0').replace(/^820/,'0').replace(/^1/,'01');
}
function drawWeighted(entries, count, random=Math.random) {
  const pool=entries.slice(), winners=[];
  for(let i=0;i<count && pool.length;i++){
    const total=pool.reduce((sum,row)=>sum+row[5],0);
    let threshold=Math.floor(random()*total);
    const pick=pool.findIndex(row=>(threshold-=row[5])<0);
    winners.push(pool.splice(pick,1)[0]);
  }
  return winners;
}

export { validateQuestions, indexes, profileCut, classify, summarize, canCompare, normalizedMobile, drawWeighted, publicSponsorCopy, sponsorBranch };
