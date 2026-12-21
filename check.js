'use strict';
const [major,minor]=process.versions.node.split('.').map(Number);
if (major<22 || (major===22 && minor<13)) throw Error('Node.js 22.13 이상이 필요합니다.');
const Database=require('better-sqlite3-multiple-ciphers');
const db=new Database(':memory:');
db.pragma("cipher='sqlcipher'");db.pragma('legacy=4');
if(db.pragma('cipher',{simple:true})!=='sqlcipher'||Number(db.pragma('hmac_use',{simple:true}))!==1)throw Error('암호화 모드를 확인하세요.');
console.log('DB 암호화 모듈 확인 완료 · SQLCipher 4 호환 모드');
console.log('Node.js '+process.versions.node+'   /   SQLite '+db.prepare('SELECT sqlite_version() v').get().v);
db.close();
require('node:child_process').execFileSync('/usr/bin/python3',['-I','-B','-c',
  "import reportlab,olefile; from pathlib import Path; assert all(Path('/usr/share/fonts/truetype/nanum/NanumGothic'+s+'.ttf').is_file() for s in ['','Bold'])"]);
console.log('PDF 생성 환경 확인 완료   /   ReportLab · 나눔고딕');
const fs=require('node:fs');
for (const bin of ['pdftotext','pdftoppm']) fs.accessSync('/usr/bin/'+bin,fs.constants.X_OK);
if (!fs.existsSync('/usr/bin/tesseract')) console.warn('스캔 PDF 문자 인식은 Tesseract와 한국어·영어 데이터가 필요합니다.');
console.log('실행에 필요한 항목이 준비되었습니다.');

