import { google,cells,sheets } from '../lib/google.mjs';
import { recoverySheet } from '../lib/recovery.mjs';
const metadata=await google('?fields=sheets(properties(sheetId,title))');
const existing=new Map((metadata.sheets||[]).map(({properties:p})=>[p.sheetId,p.title]));
const requests=[];
for(const sheet of [...Object.values(sheets),recoverySheet]){
  const current=existing.get(sheet.id);
  if(current&&current!==sheet.name)throw Error('시트 ID가 다른 탭에 사용 중입니다: '+sheet.id);
  if(!current&&[...existing.values()].includes(sheet.name))throw Error('같은 이름의 탭이 다른 ID로 존재합니다: '+sheet.name);
  if(!current)requests.push({addSheet:{properties:{sheetId:sheet.id,title:sheet.name,hidden:sheet===recoverySheet,gridProperties:{rowCount:3000,columnCount:12,frozenRowCount:1}}}});
  requests.push({updateCells:{start:{sheetId:sheet.id,rowIndex:0,columnIndex:0},rows:[cells(sheet.headers)],fields:'userEnteredValue'}});
}
await google(':batchUpdate',{method:'POST',body:JSON.stringify({requests})});
console.log('Vercel 응답 탭 준비 완료');
