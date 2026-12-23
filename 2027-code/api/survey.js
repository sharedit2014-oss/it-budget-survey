import { createSurvey,UserError } from '../lib/survey.mjs';
import { googleStore } from '../lib/google.mjs';
const survey=createSurvey(googleStore);
const available=['loadSurvey','getResults','getSponsorContact','submitSurvey','submitSponsor','updateSponsorConsent'];
export default async function handler(req,res) {
  res.setHeader('Cache-Control','private, no-store, max-age=0');
  if(req.method!=='POST')return res.status(405).json({ok:false,message:'지원하지 않는 요청입니다.'});
  if(!req.headers['content-type']?.startsWith('application/json'))return res.status(415).json({ok:false,message:'JSON 요청이 필요합니다.'});
  try{
    if(Number(req.headers['content-length'])>30_000)throw new UserError('응답이 너무 깁니다.',413);
    const data=typeof req.body==='string'?JSON.parse(req.body):req.body;
    if(!data||JSON.stringify(data).length>25_000||!available.includes(data.action)||!Array.isArray(data.args))
      throw new UserError('요청 형식을 확인해 주세요.');
    return res.status(200).json({ok:true,...await survey[data.action](data.args)});
  }catch(error){
    if(error instanceof UserError)return res.status(error.status).json({ok:false,message:error.message,code:error.code});
    if(error.status===429||error.status===503){
      res.setHeader('Retry-After','10');
      return res.status(503).json({ok:false,message:'응답이 몰리고 있습니다. 응답 내용은 화면에 남아 있으니 잠시 후 다시 제출해 주세요.'});
    }
    console.error('Survey storage error',error.name,error.status||'');
    return res.status(503).json({ok:false,message:'저장 상태를 확인할 수 없습니다. 입력 내용을 유지한 채 잠시 후 다시 시도해 주세요.'});
  }
}
