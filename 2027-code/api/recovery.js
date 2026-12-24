import { setTimeout as wait } from 'node:timers/promises';
import { cells,google,googleStore } from '../lib/google.mjs';
import { createSurvey,UserError } from '../lib/survey.mjs';
import { campaignOrigin,createRecovery,normalizeEmail,recoveryConfig,recoverySheet } from '../lib/recovery.mjs';

const store={
  async read(){return (await googleStore.ranges(["'"+recoverySheet.name+"'!A2:F"]))[0];},
  async add(row){
    await google(':batchUpdate',{method:'POST',body:JSON.stringify({requests:[{
      appendCells:{sheetId:recoverySheet.id,fields:'userEnteredValue',rows:[cells(row)]}
    }]})});
  },
  async claim(hash){
    const {replies}=await google(':batchUpdate',{method:'POST',body:JSON.stringify({requests:[{
      findReplace:{find:hash,replacement:'used:'+hash,matchCase:true,matchEntireCell:true,
        range:{sheetId:recoverySheet.id,startRowIndex:1,startColumnIndex:0,endColumnIndex:1}}
    }]})});
    return replies[0]?.findReplace?.occurrencesChanged>0;
  }
};
const survey=createSurvey(googleStore);
function sender(config){
  return async ({to,link,idempotencyKey})=>{
    const response=await fetch('https://api.resend.com/emails',{
      method:'POST',
      headers:{Authorization:'Bearer '+config.apiKey,'Content-Type':'application/json','Idempotency-Key':idempotencyKey},
      body:JSON.stringify({from:config.from,to:[to],subject:'[쉐어드IT] 2027 기업 IT 예산 설문 결과 확인',
        text:'안녕하세요. 쉐어드IT입니다.\n아래 링크에서 검증을 마치면 설문 결과와 최신 비교 통계를 볼 수 있습니다.\n링크는 15분 동안 한 번 사용할 수 있습니다.\n\n'+link+'\n\n직접 요청하지 않으셨다면 이 메일을 무시해 주세요.'}),
      signal:AbortSignal.timeout(6000)
    });
    if(!response.ok&&response.status!==409)throw new Error('Result email delivery failed');
  };
}

export default async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store, max-age=0');
  res.setHeader('Referrer-Policy','no-referrer');
  const onCampaignHost=req.headers.host===new URL(campaignOrigin).host;
  const config=recoveryConfig(onCampaignHost?{...process.env,SURVEY_RESULT_ORIGIN:campaignOrigin}:process.env);
  if(!config)return res.status(req.method==='GET'?200:503).json({ok:req.method==='GET',available:false});
  const recovery=createRecovery({store,survey,config,send:sender(config)});
  try{
    if(req.method==='GET'){
      const result=await recovery.result(req.headers.cookie).catch(error=>{if(error instanceof UserError&&error.status===404)return null;throw error;});
      return res.status(200).json({ok:true,available:true,result});
    }
    if(req.method!=='POST')return res.status(405).json({ok:false});
    if(req.headers.origin!==config.origin||!req.headers['content-type']?.startsWith('application/json'))return res.status(403).json({ok:false});
    const length=Number(req.headers['content-length']);
    if(length>30_000)return res.status(413).json({ok:false,message:'응답이 너무 깁니다.'});
    const body=typeof req.body==='string'?JSON.parse(req.body):req.body;
    const limit=body?.action==='submitSponsor'?25_000:2000;
    if((limit===2000&&length>limit)||JSON.stringify(body??null).length>limit)
      return res.status(413).json({ok:false,message:'응답이 너무 깁니다.'});
    if(body?.action==='request'){
      const started=Date.now();
      try{await recovery.request(normalizeEmail(body.email),String(req.headers['x-real-ip']||'').slice(0,64));}
      catch(error){console.error('Survey result email request failed',error.name,error.status||'');}
      await wait(Math.max(0,1200-(Date.now()-started)));
      return res.status(202).json({ok:true});
    }
    if(body?.action==='verify'){
      const verified=await recovery.exchange(body.token);
      if(!verified)return res.status(400).json({ok:false,message:'사용했거나 유효기간이 지난 링크입니다. 인증 메일을 다시 요청해 주세요.'});
      res.setHeader('Set-Cookie',verified.cookie);
      return res.status(200).json({ok:true,result:verified.result});
    }
    if(body?.action==='updateSponsorConsent'||body?.action==='submitSponsor'){
      const updated=await recovery[body.action](req.headers.cookie,body);
      if(!updated)return res.status(401).json({ok:false,message:'설문 결과 확인을 위해 다시 인증해 주세요.'});
      return res.status(200).json({ok:true,result:updated.result});
    }
    return res.status(400).json({ok:false});
  }catch(error){
    if(error instanceof UserError)return res.status(error.status).json({ok:false,message:error.message});
    console.error('Survey result recovery failed',error.name,error.status||'');
    return res.status(503).json({ok:false,message:'지금은 결과를 불러올 수 없습니다. 잠시 후 다시 시도해 주세요.'});
  }
}
