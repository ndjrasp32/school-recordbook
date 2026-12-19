'use strict';
const [major,minor]=process.versions.node.split('.').map(Number);
if (major<22 || (major===22 && minor<13)) throw Error('Node.js 22.13 이상이 필요합니다.');
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');
console.log('Node.js '+process.versions.node+'   /   SQLite '+db.prepare('SELECT sqlite_version() v').get().v);
db.close();
require('node:child_process').execFileSync('/usr/bin/python3',['-I','-B','-c',
  "import reportlab; from pathlib import Path; assert all(Path('/usr/share/fonts/truetype/nanum/NanumGothic'+s+'.ttf').is_file() for s in ['','Bold'])"]);
console.log('PDF 생성 환경 확인 완료   /   ReportLab · 나눔고딕');
console.log('실행에 필요한 항목이 준비되었습니다.');

