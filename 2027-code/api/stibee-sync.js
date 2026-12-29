import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { googleStore } from '../lib/google.mjs';
import { normalizeEmail } from '../lib/recovery.mjs';
import { createSurvey } from '../lib/survey.mjs';
import { surveyCounts, surveyCsv } from '../lib/admin-report.mjs';

const addressBook = '536213';
const additionalReviewRange = "'추가 검토'!A2:C";
const field = process.env.STIBEE_COMPLETION_FIELD?.trim() || 'surveycomplete';
const directoryPageSize = 500;
const directoryStatuses = 'subscribed,unsubscribed,archived,ready';
const pageSize = 24;
const survey = createSurvey(googleStore);
const page = String.raw`<!doctype html>
<html lang="ko">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>2027 설문 운영 현황</title>
<style>
body{margin:0;padding:36px 20px;background:#f3f7fb;color:#132942;font:16px/1.6 system-ui,sans-serif}
main{max-width:540px;margin:24px auto;background:white;border:1px solid #d8e2ee;border-radius:14px;padding:26px}
h1{font-size:24px;margin:0 0 12px}
label{display:block;font-weight:650;margin-top:18px}
input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #a8b8c9;border-radius:6px;font-size:16px}
button{margin-top:15px;background:#1459a8;color:white;border:0;border-radius:6px;padding:10px 14px;font-size:16px}
button:disabled{opacity:.5}
#status{white-space:pre-line}
.stat-table{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:16px;margin:12px 0}
.stat-table dt,.stat-table dd{padding:8px 0;margin:0;border-bottom:1px solid #e6edf4}
.stat-table dd{text-align:right;font-variant-numeric:tabular-nums}
.stat-table dt.highlight,.stat-table dd.highlight{font-weight:750;color:#1459a8}
.stat-note{color:#4a6176;font-size:14px}
</style>
<main>
<h1>2027 설문 운영 현황</h1>
<p>공통 설문과 스폰서 설문 참여 현황을 확인하세요. 관리자 암호로 확인한 뒤 응답자 정보와 문항별 응답이 담긴 CSV를 내려받을 수 있습니다.</p>
<form id="sync">
<label for="secret">관리자 연동 암호</label>
<input id="secret" type="password" required autocomplete="off">
<button type="submit">현황 및 반영 대상 확인</button>
<button type="button" id="apply" disabled>스티비에 반영</button>
<button type="button" id="verify" disabled>스티비 반영 결과 확인</button>
<button type="button" id="download" disabled>통합 응답 CSV 다운로드</button>
</form>
<p id="status" role="status" aria-live="polite"></p>
<p>독려 메일 발송 전 <strong>스티비에 반영</strong>을 누르면 주소록의 완료 필드가 갱신됩니다.</p>
<section id="report" hidden>
<h2>참여 현황</h2>
<dl id="counts" class="stat-table"></dl>
<h3>분석 기준 적용</h3>
<dl id="quality" class="stat-table"></dl>
<p id="quality-note" class="stat-note"></p>
<h3>메인 화면의 비교 표본</h3>
<dl id="benchmark" class="stat-table"></dl>
<p id="benchmark-note" class="stat-note"></p>
<h3>스폰서별 완료 건수</h3>
<ul id="sponsors"></ul>
</section>
</main>
<script nonce="__NONCE__">
const form = document.getElementById('sync');
const secret = document.getElementById('secret');
const apply = document.getElementById('apply');
const verify = document.getElementById('verify');
const preview = form.querySelector('[type=submit]');
const status = document.getElementById('status');
const download = document.getElementById('download');
const report = document.getElementById('report');
let plan = null;

function showStats(id, rows) {
  const counts = document.getElementById(id);
  counts.replaceChildren();
  for (const [label, total, highlight] of rows) {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = total;
    if(highlight)term.className=detail.className='highlight';
    counts.append(term, detail);
  }
}

function showReport(stats) {
  showStats('counts',[
    ['공통 설문 완료 (응답 ID 기준)',stats.common+'건'],
    ['공통 설문 완료 이메일 (고유 주소)',stats.emailCount+'개'],
    ['스폰서 설문 1개 이상 완료',stats.sponsorParticipants+'건']
  ]);
  const q=stats.quality;
  showStats('quality',[
    ['기존 의심 목록 적용',q.suspectExcluded+'건'],
    ['동일 이메일·휴대폰 번호의 후속 응답',q.duplicatesExcluded+'건'],
    ['두 제외 기준에 겹치는 응답',q.overlap+'건'],
    ['실제 제외 합계',q.excludedTotal+'건'],
    ['잠정 유효 응답',q.valid+'건',true],
    ['추가 검토 중 (잠정 유효에 포함)',q.review?q.review.pending+'건':'조회 불가'],
    ['참고 관찰 (잠정 유효에 포함)',q.review?q.review.reference+'건':'조회 불가']
  ]);
  document.getElementById('quality-note').textContent='잠정 유효 응답 = 전체 '+stats.common+'건 − 실제 제외 '+q.excludedTotal+'건. 초기 76건은 예산 배분 비중 변화 통계에서만 별도로 적용합니다.';
  showStats('benchmark',[
    ['메인 그래프에 표시되는 표본',q.benchmark+'건',true],
    ['비교 대상 업종 기준으로 빠진 응답',q.benchmarkOutOfScope+'건'],
    ['메인 표본에 남아 있는 기존 중복 후속 응답',q.benchmarkDuplicates+'건']
  ]);
  document.getElementById('benchmark-note').textContent='메인 그래프는 현재 문항 구성에서 기존 의심 목록과 IT 솔루션 벤더·총판·리셀러 응답을 제외한 표본으로 그립니다.';
  const sponsors = document.getElementById('sponsors');
  sponsors.replaceChildren();
  for (const sponsor of stats.sponsors) {
    const item = document.createElement('li');
    item.textContent = sponsor.name+' '+sponsor.count+'건';
    sponsors.append(item);
  }
  report.hidden = false;
  download.disabled = false;
}

download.addEventListener('click', async () => {
  download.disabled = true;
  try {
    const response = await fetch(location.pathname, {
      method: 'POST',
      headers: {'Content-Type':'application/json', Authorization:'Bearer '+secret.value},
      body: JSON.stringify({action:'export'})
    });
    if (!response.ok) throw Error((await response.json()).message);
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'SharedIT_2027_Survey_Responses.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    download.disabled = false;
  }
});

async function request(body) {
  const response = await fetch(location.pathname, {
    method: 'POST',
    headers: {'Content-Type':'application/json', Authorization:'Bearer '+secret.value},
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw Error(data?.message || '서버 응답을 확인하지 못했습니다. 다시 시도해 주세요.');
  return data;
}

function counts() {
  return '대상 '+plan.total+'명, 수정 요청 성공 '+plan.updated+'명, 수정 API에서 주소 없음 '+plan.missing+'명';
}

function setSyncBusy(busy) {
  preview.disabled = busy;
  apply.disabled = busy || !plan?.total || plan.applied;
  verify.disabled = busy || !plan?.total;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  plan = null;
  setSyncBusy(true);
  status.textContent = '구글 시트에서 완료자를 확인하고 있습니다…';
  try {
    const result = await request({action:'preview'});
    showReport(result.stats);
    plan = {...result, updated:0, missing:0, cursor:''};
    status.textContent = '구글 시트의 공통 설문 완료 이메일 '+plan.total+'개를 확인했습니다.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    setSyncBusy(false);
  }
});

async function verifyDirectory() {
  const summary = plan.applied ? counts()+'\n' : '';
  status.textContent = summary+'스티비 주소록에서 이메일과 완료 값을 확인하고 있습니다…';
  let offset = 0;
  let verified = 0;
  let found = 0;
  let result;
  do {
    result = await request({action:'verify', cutoff:plan.cutoff, offset});
    verified += result.verified;
    found += result.found;
    offset = result.nextOffset;
    if (offset !== null && found < plan.total) await new Promise(resolve => setTimeout(resolve, 650));
  } while (offset !== null && found < plan.total);

  status.textContent = summary+'대상 '+plan.total+'명 중 스티비 주소록('+result.addressBook+')에서 이메일 일치 '+found+'명, 완료 값 확인 '+verified+'명';
  if (found < plan.total) {
    status.textContent += '\n이 주소록에서 찾지 못한 설문 이메일 '+(plan.total-found)+'개';
  }
  if (verified < found) {
    status.textContent += '\n주소록에 있지만 완료 값이 확인되지 않은 구독자 '+(found-verified)+'명. 2차 메일 발송 전에 반영 상태를 확인해 주세요.';
  } else if (found) {
    status.textContent += '\n주소록에서 일치한 이메일의 완료 값이 모두 확인됐습니다. 스티비에서 미응답 세그먼트를 확인해 주세요.';
  }
}

verify.addEventListener('click', async () => {
  setSyncBusy(true);
  try {
    await verifyDirectory();
  } catch (error) {
    status.textContent = (plan.applied ? counts()+'\n' : '')+error.message;
  } finally {
    setSyncBusy(false);
  }
});

apply.addEventListener('click', async () => {
  setSyncBusy(true);
  status.textContent = '스티비에 반영하고 있습니다…';
  try {
    let result;
    do {
      result = await request({action:'apply', cutoff:plan.cutoff, cursor:plan.cursor});
      plan.updated += result.updated;
      plan.missing += result.missing;
      plan.cursor = result.cursor;
      status.textContent = counts();
      if (result.more) await new Promise(resolve => setTimeout(resolve, 700));
    } while (result.more);
    plan.applied = true;
    await verifyDirectory();
  } catch (error) {
    status.textContent = counts()+'\n'+error.message;
  } finally {
    setSyncBusy(false);
  }
});
</script>`;

export function completedEmails(data, cutoff) {
  const emails = new Set();
  for (const [id, response] of data.common) {
    const submittedAt = Date.parse(response.at);
    if (!Number.isFinite(submittedAt) || submittedAt > cutoff) continue;
    if (data.configs.get(response.record.revision)?.settings.preview === 'yes') continue;
    const contact = data.contact.get(id);
    const email = normalizeEmail(contact?.email);
    if (contact?.consent_collect === 'yes' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
      emails.add(email);
    }
  }
  return [...emails];
}

class StibeeError extends Error {}

async function stibeeError(response, operation) {
  const error = await response.json().catch(() => null);
  const code = error?.code;
  if (operation === '구독자 수정' && code === 'Errors.List.NotExistEmail') return 'missing';
  if (response.status === 401 || response.status === 403 || code === 'Errors.Authorization.PermissionDenied') {
    throw new StibeeError('스티비 API 키에 주소록 '+addressBook+'의 '+operation+' 권한이 있는지 확인해 주세요.');
  }
  if (response.status === 429) {
    throw new StibeeError('스티비의 요청 한도에 도달했습니다. 잠시 후 다시 반영해 주세요.');
  }
  const reason = typeof code === 'string' && /^Errors(?:\.[A-Za-z0-9]+){2,4}$/u.test(code)
    ? ', '+code
    : '';
  throw new StibeeError('스티비 '+operation+'에 실패했습니다 (HTTP '+response.status+reason+').');
}

async function verifyCompletion(emails,key,offset){
  const params = new URLSearchParams({
    statuses:directoryStatuses, offset:String(offset), limit:String(directoryPageSize)
  });
  const response = await fetch('https://api.stibee.com/v2/lists/'+addressBook+'/subscribers?'+params,{
    headers:{AccessToken:key},signal:AbortSignal.timeout(6500)
  });
  if (!response.ok) await stibeeError(response,'구독자 목록 조회');
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new StibeeError('스티비에서 구독자 목록을 확인할 수 없습니다.');
  const candidates = new Set(emails);
  const matched = rows.filter(record=>candidates.has(normalizeEmail(record.email)));
  return {
    found:matched.length,
    verified:matched.filter(record=>record.fields?.[field]==='완료').length,
    addressBook,
    nextOffset:rows.length===directoryPageSize?offset+rows.length:null
  };
}

async function updateSubscriber(path, key) {
  const response = await fetch(
    'https://api.stibee.com/v2/lists/'+addressBook+'/subscribers/'+path,
    {
      method: 'PUT',
      headers: {AccessToken:key, 'Content-Type':'application/json'},
      body: JSON.stringify({fields:{[field]:'완료'}}),
      signal: AbortSignal.timeout(4000)
    }
  );
  if (response.ok) return 'updated';
  return stibeeError(response,'구독자 수정');
}
async function markComplete(email, key) {
  const encoded=encodeURIComponent(email);
  const addressPath=encoded.replace('%40','@');
  const result=await updateSubscriber(addressPath,key);
  // Some requests resolve the email only when the separator is URL-encoded.
  return result==='missing'&&addressPath!==encoded?updateSubscriber(encoded,key):result;
}

function tokenFor(value, secret) {
  return createHmac('sha256', secret).update(value).digest('hex');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const key = process.env.STIBEE_API_KEY;
  const secret = process.env.STIBEE_SYNC_SECRET;
  if (!secret || secret.length < 32 || process.env.VERCEL_ENV === 'preview') {
    return res.status(503).send('스티비 연동 설정이 필요합니다.');
  }

  if (req.method === 'GET') {
    const nonce = randomBytes(16).toString('base64');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    return res.status(200).send(page.replace('__NONCE__',nonce));
  }

  if (req.method !== 'POST') return res.status(405).end();
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ') ||
      !timingSafeEqual(Buffer.from(tokenFor(auth.slice(7),secret)),Buffer.from(tokenFor(secret,secret)))) {
    return res.status(401).json({message:'관리자 연동 암호를 확인해 주세요.'});
  }
  if (!req.headers['content-type']?.startsWith('application/json') ||
      Number(req.headers['content-length']) > 2048) {
    return res.status(400).json({message:'요청을 확인해 주세요.'});
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const now = Date.now();
    if (body?.action === 'preview') {
      const [data,[reviewRows]] = await Promise.all([
        survey.exportData(),googleStore.ranges([additionalReviewRange]).catch(()=>[null])
      ]);
      const emails = completedEmails(data,now);
      return res.status(200).json({total:emails.length, cutoff:now, stats:surveyCounts(data,reviewRows)});
    }
    if (body?.action === 'export') {
      const csv = surveyCsv(await survey.exportData(),secret);
      res.setHeader('Content-Type','text/csv; charset=utf-8');
      res.setHeader('Content-Disposition','attachment; filename="SharedIT_2027_Survey_Responses.csv"');
      return res.status(200).send(csv);
    }
    const applying=body?.action==='apply';
    const verifying=body?.action==='verify';
    if ((!applying&&!verifying) || !Number.isSafeInteger(body.cutoff) ||
      body.cutoff > now || body.cutoff < now - 3600_000 ||
      (applying&&(typeof body.cursor !== 'string' || !/^(?:[a-f0-9]{64})?$/u.test(body.cursor))) ||
      (verifying&&(!Number.isSafeInteger(body.offset)||body.offset<0||body.offset>100_000))) {
      return res.status(400).json({message:'반영 대상을 다시 확인해 주세요.'});
    }

    if (!key) return res.status(503).json({message:'Vercel에 스티비 API 키를 설정해 주세요.'});
    const emails = completedEmails(await survey.exportData(),body.cutoff);
    if (verifying) return res.status(200).json(await verifyCompletion(emails,key,body.offset));
    const pending = emails.map(email => ({email,index:tokenFor('email:'+email,secret)}))
      .filter(row => row.index > body.cursor)
      .sort((a,b) => a.index < b.index ? -1 : 1);
    const rows = pending.slice(0, pageSize);
    const counts = {updated:0, missing:0};
    for (let index = 0; index < rows.length; index += 8) {
      if (index > 0) await delay(1000);
      const batch = rows.slice(index,index+8);
      const results = await Promise.allSettled(batch.map(row => markComplete(row.email,key)));
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        counts[result.value]++;
      }
    }
    return res.status(200).json({...counts, cursor:rows.at(-1)?.index || body.cursor, more:pending.length > rows.length});
  } catch (error) {
    return res.status(503).json({message:error instanceof StibeeError
      ? error.message
      : '연동을 마치지 못했습니다. 잠시 후 다시 실행해 주세요.'});
  }
}

