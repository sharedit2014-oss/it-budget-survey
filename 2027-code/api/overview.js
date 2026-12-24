import { createSurvey } from '../lib/survey.mjs';
import { googleStore, configRange, valuesRange } from '../lib/google.mjs';
import { summarize } from '../lib/engine.mjs';
import { schemaKey, dates, campaignCopy } from '../lib/survey.mjs';

export default async function handler(req,res){
  if(req.method!=='GET')return res.status(405).end();
  try{
    const [versions,common,review]=await googleStore.ranges([configRange,valuesRange('common'),"'가짜 DB'!A2:C"]);
    const comparisonExclusions=new Set((review||[]).filter(row=>row[2]==='가짜 DB 의심'&&/^[a-f0-9]{64}$/i.test(row[0]||'')).map(row=>row[0]));
    const latest=versions.at(-1);
    if(!latest)throw Error('Missing survey definition');
    const cfg=campaignCopy({...JSON.parse(latest.slice(3,3+Number(latest[2])).map(chunk=>chunk.slice(1)).join('')),revision:latest[0]});
    const schema=schemaKey(cfg), records=new Map(), seen=new Set();
    for(const row of common){
      if(seen.has(row[1])||!row[3])continue;
      const record=JSON.parse(row[3]);
      if(!records.has(row[0])||record.redo)records.set(row[0],{...record,id:row[0]});
      seen.add(row[1]);
    }
    const rows=[...records.values()].filter(row=>row.schema===schema&&!comparisonExclusions.has(row.id));
    res.setHeader('Cache-Control','public, max-age=0, s-maxage=30, stale-while-revalidate=60');
    return res.status(200).json({ok:true,config:cfg,status:dates(cfg),overview:summarize(cfg,rows,null),restored:null});
  }catch{
    res.setHeader('Cache-Control','no-store');
    return res.status(503).json({ok:false,message:'설문을 불러오는 데 시간이 걸리고 있습니다. 잠시 후 다시 시도해 주세요.'});
  }
}
