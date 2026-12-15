import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { googleStore } from '../lib/google.mjs';
import { normalizeEmail } from '../lib/recovery.mjs';
import { createSurvey } from '../lib/survey.mjs';
import { surveyCounts, surveyCsv } from '../lib/admin-report.mjs';

const addressBook = '536213';
const field = 'surveycomplete';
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
</style>
<main>
<h1>2027 설문 운영 현황</h1>
<p>공통 설문과 스폰서 설문 참여 현황을 확인하세요. 관리자 암호로 확인한 뒤 응답자 정보와 문항별 응답이 담긴 CSV를 내려받을 수 있습니다.</p>
<form id="sync">
<label for="secret">관리자 연동 암호</label>
<input id="secret" type="password" required autocomplete="off">
<button type="submit">현황 및 반영 대상 확인</button>
<button type="button" id="apply" disabled>스티비에 반영</button>
<button type="button" id="download" disabled>통합 응답 CSV 다운로드</button>
</form>
<p id="status" role="status" aria-live="polite"></p>
<p>독려 메일 발송 전 <strong>스티비에 반영</strong>을 누르면 주소록의 완료 필드가 갱신됩니다.</p>
<section id="report" hidden>
<h2>참여 현황</h2>
<dl id="counts"></dl>
<h3>스폰서별 완료 건수</h3>
<ul id="sponsors"></ul>
<p>공통 완료 건수는 저장된 응답 ID 기준입니다. 이메일 수는 같은 주소를 한 번만 셉니다.</p>
</section>
</main>
<script nonce="__NONCE__">
const form = document.getElementById('sync');
const secret = document.getElementById('secret');
const apply = document.getElementById('apply');
const preview = form.querySelector('[type=submit]');
const status = document.getElementById('status');
const download = document.getElementById('download');
const report = document.getElementById('report');
let plan = null;

function showReport(stats) {
  const counts = document.getElementById('counts');
  counts.replaceChildren();
  for (const [label, total] of [
    ['공통 설문 완료', stats.common+'건'],
    ['공통 설문 완료 이메일', stats.emailCount+'개'],
    ['스폰서 설문 1개 이상 완료', stats.sponsorParticipants+'건']
  ]) {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = total;
    counts.append(term, detail);
  }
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
  const data = await response.json();
  if (!response.ok) throw Error(data.message);
  return data;
}

function counts() {
  return '완료자 '+plan.total+'명 중 반영 '+plan.updated+'명, 주소록에 없음 '+plan.missing+'명';
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  plan = null;
  preview.disabled = apply.disabled = true;
  status.textContent = '구글 시트에서 완료자를 확인하고 있습니다…';
  try {
    const result = await request({action:'preview'});
    showReport(result.stats);
    plan = {...result, updated:0, missing:0, cursor:''};
    status.textContent = '구글 시트의 공통 설문 완료 이메일 '+plan.total+'개를 확인했습니다. 스티비 주소록과의 일치는 반영 단계에서 확인합니다.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    preview.disabled = false;
    apply.disabled = !plan?.total;
  }
});

apply.addEventListener('click', async () => {
  preview.disabled = apply.disabled = true;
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
    status.textContent = counts()+'\n반영이 끝났습니다. 스티비 주소록에서 미응답 세그먼트를 확인해 주세요.';
    plan = null;
  } catch (error) {
    status.textContent = counts()+'\n'+error.message;
  } finally {
    preview.disabled = false;
    apply.disabled = !plan;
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

async function markComplete(email, key) {
  const response = await fetch(
    'https://api.stibee.com/v2/lists/'+addressBook+'/subscribers/'+encodeURIComponent(email),
    {
      method: 'PUT',
      headers: {AccessToken:key, 'Content-Type':'application/json'},
      body: JSON.stringify({fields:{[field]:'완료'}}),
      signal: AbortSignal.timeout(4000)
    }
  );
  if (response.ok) return 'updated';
  if (response.status === 400) {
    const error = await response.json().catch(() => null);
    if (error?.code === 'Errors.List.NotExistEmail') return 'missing';
  }
  throw Error('스티비 반영이 중단됐습니다. 연동 설정을 확인한 뒤 다시 실행해 주세요.');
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
      const data = await survey.exportData();
      const emails = completedEmails(data,now);
      return res.status(200).json({total:emails.length, cutoff:now, stats:surveyCounts(data)});
    }
    if (body?.action === 'export') {
      const csv = surveyCsv(await survey.exportData(),secret);
      res.setHeader('Content-Type','text/csv; charset=utf-8');
      res.setHeader('Content-Disposition','attachment; filename="SharedIT_2027_Survey_Responses.csv"');
      return res.status(200).send(csv);
    }
    if (body?.action !== 'apply' || !Number.isSafeInteger(body.cutoff) ||
      body.cutoff > now || body.cutoff < now - 3600_000 ||
      typeof body.cursor !== 'string' || !/^(?:[a-f0-9]{64})?$/u.test(body.cursor)) {
      return res.status(400).json({message:'반영 대상을 다시 확인해 주세요.'});
    }

    if (!key) return res.status(503).json({message:'Vercel에 스티비 API 키를 설정해 주세요.'});
    const emails = completedEmails(await survey.exportData(),body.cutoff);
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
  } catch {
    return res.status(503).json({message:'연동을 마치지 못했습니다. 스티비 API 키와 필드 이름을 확인한 뒤 반영을 다시 실행해 주세요.'});
  }
}
