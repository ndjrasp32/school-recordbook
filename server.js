const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const identity = require('./identity');

const root = __dirname;
const entryPage=require('./entry-page');
const siteInfo=identity;
const {version:uiVersion}=require('./package.json');
const base = '/recordbook';
const port = Number(process.env.PORT || 4275);
const shared = require('./journal.js').createJournal();
// The optional pilot uses its own encrypted database, never the active roster.
let pilot;
const pilotPath=path.join(process.env.RECORDBOOK_DATA_DIR||path.join(root,'data'),'pilot');
if(shared&&fs.existsSync(path.join(pilotPath,'journal.sqlite'))){
  try {
    pilot=require('./journal.js').createJournal({directory:pilotPath,parent:shared});
    shared.pilot=true;
  }catch{console.error('분리된 시험 공간을 열 수 없습니다. 운영본은 유지됩니다.');}
}
const files = new Map([
  ['/', 'index.html'], ['/start.js','start.js'], ['/ui-common.js', 'ui-common.js'], ['/annual-ui.js','annual-ui.js'], ['/course-ui.js','course-ui.js'], ['/school-ui.js','school-ui.js'], ['/planner-ui.js','planner-ui.js'], ['/year-ui.js','year-ui.js'], ['/placement-ui.js','placement-ui.js'], ['/questions-ui.js','questions-ui.js'], ['/campus.svg','campus.svg'], ['/styles.css', 'styles.css'], ['/entry.js', 'journal-ui.js'],

]);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBytes(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes <= maxBytes) chunks.push(chunk);
      else reject(Object.assign(new Error('요청 내용이 너무 큽니다.'), { status: 413 }));
    });
    req.on('end', () => {
      if (bytes > maxBytes) return;
      resolve(Buffer.concat(chunks, bytes));
    });
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes = 150_000) {
  const bytes = await readBytes(req, maxBytes);
  try {
    const data = JSON.parse(bytes.toString('utf8') || '{}');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw Object.assign(new Error('요청 형식을 확인해 주세요.'), {status:400});
  }
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { return json(res, 400, { error: '경로를 확인해 주세요.' }); }
  if (url.pathname === base) {
    res.writeHead(308, { Location: base + '/' + url.search });
    return res.end();
  }
  if (!url.pathname.startsWith(base + '/')) return json(res, 404, { error: '경로를 찾을 수 없습니다.' });
  url.pathname = url.pathname.slice(base.length);
  const inPilot=url.pathname.startsWith('/trial/');
  if(inPilot){
    if(!pilot)return json(res,404,{error:'열려 있는 시험 공간이 없습니다.'});
    url.pathname=url.pathname.slice('/trial'.length);
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
  if (url.pathname.startsWith('/api/')) {
    res.setHeader('Cache-Control','no-store');
    const part = url.pathname === '/api/files/part';
    const allowedType = part ? /^application\/octet-stream(?:;|$)/i : /^application\/json(?:;|$)/i;
    if (!['GET','POST'].includes(req.method)) return json(res,405,{error:'허용되지 않은 요청 방식입니다.'});
    if (['cross-site','same-site'].includes(req.headers['sec-fetch-site']) ||
        (req.method === 'POST' && !allowedType.test(req.headers['content-type'] || ''))) {
      return json(res, 403, { error: '앱 화면에서 다시 시도해 주세요.' });
    }
    if(inPilot) return pilot.handle(req,res,url,readJsonBody,json,readBytes);
    return shared.handle(req, res, url, readJsonBody, json, readBytes);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405); return res.end('Method Not Allowed');
  }
  if(url.pathname==='/site.js'){
    res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'});
    return res.end('globalThis.recordbookSite='+JSON.stringify(identity)+';document.title=recordbookSite.title;');
  }
  const file = files.get(url.pathname);
  if (!file) return json(res, 404, { error: '경로를 찾을 수 없습니다.' });
  if(file==='index.html') {
    // Cookie presence only chooses the loading screen. The normal workspace
    // API always authenticates it and authorizes every protected operation.
    const hasCookie=/(?:^|;\s*)recordbook_session=[a-f0-9]{64}(?:;|$)/.test(req.headers.cookie||'');
    const html=entryPage.render((inPilot?pilot:shared).entryInfo(),hasCookie,siteInfo);
    res.writeHead(200,{'Content-Type':mime['.html'],'Cache-Control':'no-store'});
    return res.end(req.method==='HEAD'?undefined:html);
  }
  // Only allowlisted, release-specific static resources can be reused. Neither
  // API responses nor per-installation settings pass through this branch.
  const versioned=url.search==='?v='+uiVersion;
  if(url.searchParams.has('v')&&!versioned) {
    return json(res,409,{error:'새 버전이 있습니다. 화면을 새로고침해 주세요.'});
  }
  const cache=versioned?'private, max-age=31536000, immutable':'no-cache';
  const send=data=>{
    res.writeHead(200,{'Content-Type':mime[path.extname(file)],'Cache-Control':cache});
    res.end(req.method==='HEAD'?undefined:data);
  };
  if(file==='styles.css')return send(entryPage.css);
  if(file==='start.js')return send(entryPage.code);
  fs.readFile(path.join(root,file),(err,data)=>{
    if(err)return json(res,404,{error:'파일을 찾을 수 없습니다.'});
    send(data);
  });
});

server.listen(port,'127.0.0.1',()=>console.log(identity.title+'  http://127.0.0.1:'+server.address().port+base+'/'));
