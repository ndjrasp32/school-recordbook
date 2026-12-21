const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const identity = require('./identity');

const root = __dirname;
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
  ['/', 'index.html'], ['/ui-common.js', 'ui-common.js'], ['/annual-ui.js','annual-ui.js'], ['/course-ui.js','course-ui.js'], ['/school-ui.js','school-ui.js'], ['/planner-ui.js','planner-ui.js'], ['/year-ui.js','year-ui.js'], ['/placement-ui.js','placement-ui.js'], ['/questions-ui.js','questions-ui.js'], ['/campus.svg','campus.svg'], ['/styles.css', 'styles.css'], ['/entry.js', 'journal-ui.js'],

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
  const filename = path.join(root, file);
  fs.readFile(filename, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not Found'); }
    // A tab must load one release of the menu, navigation code and styles.
    if (file==='index.html') {
      data=data.toString('utf8').replace(/((?:src|href)="[\w-]+\.(?:js|css))"/g,'$1?v='+uiVersion+'"');
    }
    const cache=file==='index.html'?'no-store':'no-cache';
    res.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream', 'Cache-Control': cache });
    if (req.method === 'HEAD') return res.end();
    res.end(data);
  });
});

server.listen(port,'127.0.0.1',()=>console.log(identity.title+'  http://127.0.0.1:'+server.address().port+base+'/'));
