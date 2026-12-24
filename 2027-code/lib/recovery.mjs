import { createHash,createHmac,randomBytes,timingSafeEqual } from 'node:crypto';

export const recoverySheet={id:2027121704,name:'Vercel 결과 복구',headers:['링크 해시','응답 ID','만료 시각','이메일 해시','접속지 해시','요청 시각']};
export const campaignOrigin='https://survey.sharedit.co.kr';
export const cookieName='__Host-sharedit-survey-result';
const linkLifetime=15*60_000;
const cookieMaxAge=7*24*60*60;
const cooldown=5*60_000;
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const resultIdPattern=/^[a-f0-9]{64}$/;
const digest=token=>createHash('sha256').update(token).digest('hex');
export const normalizeEmail=value=>typeof value==='string'?value.trim().toLowerCase():'';
export const emailIsValid=email=>email.length<=160&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email);

export function recoveryConfig(env=process.env){
  const {RESEND_API_KEY:apiKey,SURVEY_RESULT_FROM:from,SURVEY_RESULT_SECRET:secret}=env;
  const origin=env.SURVEY_RESULT_ORIGIN||'https://it-budget-survey-2027-code.vercel.app';
  if(!apiKey||!from||!secret||Buffer.byteLength(secret)<32)return null;
  try{
    const url=new URL(origin);
    return url.protocol==='https:'&&url.origin===origin?{apiKey,from,secret,origin}:null;
  }catch{return null;}
}

export function createRecovery({store,survey,config,send,now=Date.now,randomToken=()=>randomBytes(32).toString('base64url')}){
  const sign=(purpose,value)=>createHmac('sha256',config.secret).update(purpose+'\0'+value).digest('base64url');
  const allowedEmail=(email,emailKey)=>Boolean(normalizeEmail(email))&&sign('email',normalizeEmail(email))===emailKey;
  const sponsorSession=(id,emailKey)=>sign('sponsor-session',id+'.'+emailKey);
  const withSponsorSession=(result,id,emailKey)=>({...result,sponsorSession:sponsorSession(id,emailKey)});
  function readSession(header=''){
    const value=header.split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1);
    const [id,emailKey,expires,signature,extra]=value?.split('.')||[];
    if(extra!==undefined||!resultIdPattern.test(id||'')||!tokenPattern.test(emailKey||'')||!/^\d{13}$/.test(expires||'')||
      Number(expires)<=now()||!tokenPattern.test(signature||''))return null;
    const expected=sign('result-session',id+'.'+emailKey+'.'+expires);
    return timingSafeEqual(Buffer.from(signature),Buffer.from(expected))?{id,emailKey}:null;
  }
  async function confirmedResult(id,emailKey){
    const found=await survey.recoverResult(id);
    return allowedEmail(found.email,emailKey)?withSponsorSession(found.result,id,emailKey):null;
  }
  async function request(email,ip){
    if(!emailIsValid(email))return;
    const at=now(),emailKey=sign('email',email),ipKey=sign('ip',ip||'unknown');
    const [rows,recipient]=await Promise.all([store.read(),survey.findRecoveryRecipient(email)]);
    const recent=rows.filter(row=>Number(row[5])>at-linkLifetime);
    if(!recipient||recent.some(row=>row[3]===emailKey&&Number(row[5])>at-cooldown)||
      recent.filter(row=>row[4]===ipKey).length>=5||recent.length>=100)return;
    const token=randomToken();
    await store.add([digest(token),recipient.id,at+linkLifetime,emailKey,ipKey,at]);
    await send({
      to:recipient.email,
      link:config.origin+(config.origin===campaignOrigin?'/2027-it-budget':'')+'/result#verify='+token,
      idempotencyKey:'survey-result-'+emailKey+'-'+Math.floor(at/cooldown)
    });
  }
  async function exchange(token){
    if(typeof token!=='string'||!tokenPattern.test(token))return null;
    const hash=digest(token),rows=await store.read();
    const record=rows.find(row=>row[0]===hash);
    if(!record||Number(record[2])<=now()||!resultIdPattern.test(record[1]||''))return null;
    const result=await confirmedResult(record[1],record[3]);
    if(!result||!await store.claim(hash))return null;
    const value=record[1]+'.'+record[3]+'.'+(now()+cookieMaxAge*1000);
    const cookie=cookieName+'='+value+'.'+sign('result-session',value)+'; Path=/; Max-Age='+cookieMaxAge+'; HttpOnly; Secure; SameSite=Lax';
    return {result,cookie};
  }
  return {
    request,exchange,
    async result(header){
      const session=readSession(header);
      return session?confirmedResult(session.id,session.emailKey):null;
    },
    async updateSponsorConsent(header,data){
      const session=readSession(header);
      if(!session)return null;
      const {id,emailKey}=session;
      if(data?.sponsorSession!==sponsorSession(id,emailKey))return null;
      const {result}=await survey.updateRecoveredSponsorConsent(id,data,email=>allowedEmail(email,emailKey));
      return {result:withSponsorSession(result,id,emailKey)};
    },
    async submitSponsor(header,data){
      const session=readSession(header);
      if(!session)return null;
      const {id,emailKey}=session;
      if(data?.sponsorSession!==sponsorSession(id,emailKey))return null;
      const {result}=await survey.submitRecoveredSponsor(id,data,email=>allowedEmail(email,emailKey));
      return {result:withSponsorSession(result,id,emailKey)};
    }
  };
}
