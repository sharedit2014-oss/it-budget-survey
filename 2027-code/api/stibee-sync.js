import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { googleStore } from '../lib/google.mjs';
import { normalizeEmail } from '../lib/recovery.mjs';
import { createSurvey } from '../lib/survey.mjs';

const addressBook = '536213';
const field = 'surveycomplete';
const pageSize = 24;
const survey = createSurvey(googleStore);
const page = "<!doctype html>\n<html lang=\"ko\">\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>설문 완료자 스티비 반영</title>\n<style>\nbody{margin:0;padding:36px 20px;background:#f3f7fb;color:#132942;font:16px/1.6 system-ui,sans-serif}\nmain{max-width:540px;margin:24px auto;background:white;border:1px solid #d8e2ee;border-radius:14px;padding:26px}\nh1{font-size:24px;margin:0 0 12px}\nlabel{display:block;font-weight:650;margin-top:18px}\ninput{width:100%;box-sizing:border-box;padding:10px;border:1px solid #a8b8c9;border-radius:6px;font-size:16px}\nbutton{margin-top:15px;background:#1459a8;color:white;border:0;border-radius:6px;padding:10px 14px;font-size:16px}\nbutton:disabled{opacity:.5}\n#status{white-space:pre-line}\n</style>\n<main>\n<h1>설문 완료자 스티비 반영</h1>\n<p>설문용 주소록 536213에 등록된 공통 설문 완료자를 표시합니다. 반영이 끝나면 스티비에서 미응답 세그먼트를 확인해 주세요.</p>\n<form id=\"sync\">\n<label for=\"secret\">관리자 연동 암호</label>\n<input id=\"secret\" type=\"password\" required autocomplete=\"off\">\n<button type=\"submit\">반영 대상 확인</button>\n<button type=\"button\" id=\"apply\" disabled>스티비에 반영</button>\n</form>\n<p id=\"status\" role=\"status\" aria-live=\"polite\"></p>\n</main>\n<script nonce=\"__NONCE__\">\nconst form = document.getElementById('sync');\nconst secret = document.getElementById('secret');\nconst apply = document.getElementById('apply');\nconst preview = form.querySelector('[type=submit]');\nconst status = document.getElementById('status');\nlet plan = null;\n\nasync function request(body) {\n  const response = await fetch(location.pathname, {\n    method: 'POST',\n    headers: {'Content-Type':'application/json', Authorization:'Bearer '+secret.value},\n    body: JSON.stringify(body)\n  });\n  const data = await response.json();\n  if (!response.ok) throw Error(data.message);\n  return data;\n}\n\nfunction counts() {\n  return '완료자 '+plan.total+'명 중 반영 '+plan.updated+'명, 주소록에 없음 '+plan.missing+'명';\n}\n\nform.addEventListener('submit', async event => {\n  event.preventDefault();\n  plan = null;\n  preview.disabled = apply.disabled = true;\n  status.textContent = '구글 시트에서 완료자를 확인하고 있습니다…';\n  try {\n    const result = await request({action:'preview'});\n    plan = {...result, updated:0, missing:0, cursor:''};\n    status.textContent = '구글 시트의 공통 설문 완료 이메일 '+plan.total+'개를 확인했습니다. 스티비 주소록과의 일치는 반영 단계에서 확인합니다.';\n  } catch (error) {\n    status.textContent = error.message;\n  } finally {\n    preview.disabled = false;\n    apply.disabled = !plan?.total;\n  }\n});\n\napply.addEventListener('click', async () => {\n  preview.disabled = apply.disabled = true;\n  status.textContent = '스티비에 반영하고 있습니다…';\n  try {\n    let result;\n    do {\n      result = await request({action:'apply', cutoff:plan.cutoff, cursor:plan.cursor});\n      plan.updated += result.updated;\n      plan.missing += result.missing;\n      plan.cursor = result.cursor;\n      status.textContent = counts();\n      if (result.more) await new Promise(resolve => setTimeout(resolve, 700));\n    } while (result.more);\n    status.textContent = counts()+'\\n반영이 끝났습니다. 스티비 주소록에서 미응답 세그먼트를 확인해 주세요.';\n    plan = null;\n  } catch (error) {\n    status.textContent = counts()+'\\n'+error.message;\n  } finally {\n    preview.disabled = false;\n    apply.disabled = !plan;\n  }\n});\n</script>";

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
  if (!key || !secret || secret.length < 32 || process.env.VERCEL_ENV === 'preview') {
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
      const emails = completedEmails(await survey.exportData(), now);
      return res.status(200).json({total:emails.length, cutoff:now});
    }
    if (body?.action !== 'apply' || !Number.isSafeInteger(body.cutoff) ||
      body.cutoff > now || body.cutoff < now - 3600_000 ||
      typeof body.cursor !== 'string' || !/^(?:[a-f0-9]{64})?$/u.test(body.cursor)) {
      return res.status(400).json({message:'반영 대상을 다시 확인해 주세요.'});
    }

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
