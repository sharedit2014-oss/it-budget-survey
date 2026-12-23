import { createHmac,createSign } from 'node:crypto';

const scope = 'https://www.googleapis.com/auth/spreadsheets';
const tokenUrl = 'https://oauth2.googleapis.com/token';
const root = 'https://sheets.googleapis.com/v4/spreadsheets';
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
export const sheets = {
  common: {id:2027121701,name:'Vercel 공통응답',headers:['응답 ID','제출 키','제출 시각','공통 응답 JSON']},
  contacts:{id:2027121702,name:'Vercel 연락처',headers:['응답 ID','제출 키','제출 시각','연락처 JSON']},
  sponsor: {id:2027121703,name:'Vercel 스폰서응답',headers:['응답 ID','제출 키','제출 시각','스폰서 JSON']}
};
export const configRange = "'_2027 공개 버전'!A2:H";
let token;
let refreshing;
async function accessToken(){
  if(token?.expires>Date.now()+90_000)return token.value;
  if(refreshing)return refreshing;
  refreshing=(async()=>{
    const email=process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    const key=process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.replace(/\\n/g,'\n');
    if(!email||!key)throw new Error('Google Sheets 서비스 계정 설정이 필요합니다.');
    const now=Math.floor(Date.now()/1000);
    const claims=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iss:email,scope,aud:tokenUrl,iat:now,exp:now+3600});
    const sign=createSign('RSA-SHA256').update(claims).sign(key,'base64url');
    const res=await fetch(tokenUrl,{method:'POST',body:new URLSearchParams({
      grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:claims+'.'+sign
    }),signal:AbortSignal.timeout(6500)});
    if(!res.ok)throw new Error('Google 서비스 계정 인증에 실패했습니다.');
    const result=await res.json();
    token={value:result.access_token,expires:Date.now()+Number(result.expires_in)*1000};
    return token.value;
  })();
  try{return await refreshing;}finally{refreshing=null;}
}
export async function google(path='',options={}){
  const id=process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
  if(!id||!/^[A-Za-z0-9_-]+$/.test(id))throw new Error('Google Sheets ID를 확인해 주세요.');
  const auth=await accessToken();
  const res=await fetch(root+'/'+id+path,{
    method:options.method||'GET',headers:{Authorization:'Bearer '+auth,...(options.body?{'Content-Type':'application/json'}:{})},
    body:options.body,signal:AbortSignal.timeout(10_000)
  });
  if(!res.ok){
    const error=new Error('Google Sheets 요청이 처리되지 않았습니다.');
    error.status=res.status;
    throw error;
  }
  return res.json();
}
export const valuesRange = key => "'"+sheets[key].name+"'!A2:D";
export function cells(row){
  return {values:row.map(value=>({userEnteredValue:{stringValue:String(value??'')}}))};
}
export function makeAppend(items){
  return {requests:items.map(([kind,row])=>({appendCells:{sheetId:sheets[kind].id,fields:'userEnteredValue',rows:[cells(row)]}}))};
}
function submissionClaim(name){
  return {addNamedRange:{namedRange:{
    namedRangeId:name,name,range:{sheetId:sheets.common.id,startRowIndex:0,endRowIndex:1,startColumnIndex:0,endColumnIndex:1}
  }}};
}
export const googleStore={
  async ranges(names){
    const params=new URLSearchParams();
    names.forEach(name=>params.append('ranges',name));
    const r=await google('/values:batchGet?'+params);
    return r.valueRanges.map(v=>v.values||[]);
  },
  async append(items,commonSubmission){
    const batch=makeAppend(items);
    if(commonSubmission){
      const secret=process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.replace(/\\n/g,'\n');
      if(!secret)throw new Error('Google Sheets 서비스 계정 설정이 필요합니다.');
      const participant=createHmac('sha256',secret).update('survey-2027-participant\0'+commonSubmission.participant).digest('hex');
      // Sheets creates both unique claims and appends both rows in one atomic update.
      batch.requests.unshift(submissionClaim('Survey2027Participant_'+participant),submissionClaim('Survey2027Response_'+commonSubmission.id));
    }
    await google(':batchUpdate',{method:'POST',body:JSON.stringify(batch)});
  }
};
