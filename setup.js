'use strict';
// Run once per installation or after changing the school's branding.
const fs=require('node:fs'),path=require('node:path');
const [school,title,file]=process.argv.slice(2);
const valid=(s,n)=>s && s===s.trim() && s.length<=n && /^[\p{L}\p{N} ·._()-]+$/u.test(s);
if (!valid(school,40)||!valid(title,20)||process.argv.length>5)
  throw Error('사용법  node setup.js "학교 이름" "서비스 이름" [로고.png]  (학교명 40자, 서비스명 20자 이내)');
let logo='';
if (file) {
  if (!fs.statSync(file).isFile()||fs.statSync(file).size>256*1024) throw Error('256 KiB 이하의 PNG 파일을 선택하세요.');
  const png=fs.readFileSync(file);
  if (png.length<33||png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||png.toString('ascii',12,16)!=='IHDR'||
      [16,20].some(i=>png.readUInt32BE(i)<1||png.readUInt32BE(i)>2048)) throw Error('한 변이 2048픽셀 이하인 PNG 로고가 필요합니다.');
  logo=png.toString('base64');
}
const dir=process.env.RECORDBOOK_DATA_DIR||path.join(__dirname,'data');
fs.mkdirSync(dir,{recursive:true,mode:0o700});
const tmp=path.join(dir,'site.'+process.pid+'.tmp');
fs.writeFileSync(tmp,JSON.stringify({school,title,logo}),{mode:0o600,flag:'wx'});
fs.renameSync(tmp,path.join(dir,'site.json'));
console.log(school+'  /  '+title+'  /  '+(logo?'학교 로고':'기본 로고'));
console.log('학교 설정을 저장했습니다. 서버를 시작하거나 다시 시작해 주세요.');

