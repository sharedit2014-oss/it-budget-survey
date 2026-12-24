import assert from 'node:assert/strict';
import test from 'node:test';
import { createRecovery,recoveryConfig } from './recovery.mjs';

function harness(){
  const rows=[], emails=[], id='c'.repeat(64);
  let clock=Date.parse('2026-12-20T12:00:00Z'), email='participant@example.test';
  const result={mine:{scores:{ax:25,sec:50}}};
  const store={
    async read(){return rows.map(row=>[...row]);},
    async add(row){rows.push(row);},
    async claim(hash){
      const row=rows.find(row=>row[0]===hash);
      if(!row)return false;
      row[0]='used:'+hash;
      return true;
    }
  };
  const survey={
    async findRecoveryRecipient(address){return address===email?{id,email}:null;},
    async recoverResult(key){assert.equal(key,id);return {result,email};}
  };
  const config={secret:'test-secret'.repeat(4),origin:'https://survey.example.test'};
  const service=createRecovery({store,survey,config,send:async data=>emails.push(data),now:()=>clock});
  return {service,emails,rows,result,advance:ms=>{clock+=ms;},newAddress:address=>{email=address;}};
}

test('requests only mail the registered address and limit repeat requests',async()=>{
  const {service,emails,rows}=harness();
  await service.request('absent@example.test','192.0.2.1');
  await service.request('participant@example.test','192.0.2.1');
  await service.request('participant@example.test','192.0.2.1');
  assert.equal(emails.length,1);
  assert.equal(emails[0].to,'participant@example.test');
  const token=new URL(emails[0].link).hash.slice('#verify='.length);
  assert.equal(token.length,43);
  assert.ok(!JSON.stringify(rows).includes(token));
  assert.ok(!JSON.stringify(rows).includes(emails[0].to));
});

test('result link is single-use even for concurrent exchanges; cookie is limited and signed',async()=>{
  const {service,emails,result,advance}=harness();
  await service.request('participant@example.test','192.0.2.1');
  const token=new URL(emails[0].link).hash.slice('#verify='.length);
  const exchanges=await Promise.all([service.exchange(token),service.exchange(token)]);
  assert.equal(exchanges.filter(Boolean).length,1);
  const {cookie,result:verified}=exchanges.find(Boolean);
  assert.match(cookie,/HttpOnly; Secure; SameSite=Lax/);
  const header=cookie.split(';')[0];
  assert.match(verified.sponsorSession,/^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await service.result(header),{...result,sponsorSession:verified.sponsorSession});
  assert.equal(await service.exchange(token),null);
  assert.equal(await service.result(header.replace(/(=.{5})./,'$1z')),null);
  advance(8*24*3600_000);
  assert.equal(await service.result(header),null);
});

test('expired links and changed email addresses cannot open the result',async()=>{
  const {service,emails,advance,newAddress}=harness();
  await service.request('participant@example.test','192.0.2.1');
  const expired=new URL(emails[0].link).hash.slice('#verify='.length);
  advance(15*60_000);
  assert.equal(await service.exchange(expired),null);
  await service.request('participant@example.test','192.0.2.1');
  const token=new URL(emails[1].link).hash.slice('#verify='.length);
  newAddress('changed@example.test');
  assert.equal(await service.exchange(token),null);
});

test('recovery stays disabled without mail credentials or when origin is insecure',()=>{
  assert.equal(recoveryConfig({}),null);
  assert.equal(recoveryConfig({RESEND_API_KEY:'fake',SURVEY_RESULT_FROM:'a@example.test',SURVEY_RESULT_SECRET:'x'.repeat(32),SURVEY_RESULT_ORIGIN:'http://survey.example.test'}),null);
});
