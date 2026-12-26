'use strict';
const {execFile}=require('node:child_process');
const {createHash,randomUUID}=require('node:crypto');
const path=require('node:path');
const {reject,field}=require('./account-store');
const {staffAccess}=require('./report-access');

const pools=new WeakMap();
let running=0;
const inUse=new Set();
const lifespan=20*60*1000;
function forget(pool,key) {
  clearTimeout(pool.get(key)?.timer);
  pool.delete(key);
}
function clear(db) {
  const pool=pools.get(db);
  if (pool) for (const key of pool.keys()) forget(pool,key);
  pools.delete(db);
}
function cache(db) {
  if (!pools.has(db)) pools.set(db,new Map());
  const pool=pools.get(db);
  for (const [id,row] of pool) if (row.expires<=Date.now()) forget(pool,id);
  return pool;
}

function check(db,user,student,id) {
  if (user.role!=='teacher')reject(403,'담당 교사만 사용할 수 있습니다.');
  const f=db.prepare(`SELECT f.id,f.activity,f.student,f.size,f.sha256,f.media_type AS type,r.version
    FROM assignment_files f JOIN active_activities a ON a.id=f.activity
    JOIN records r ON r.activity=f.activity AND r.student=f.student
    LEFT JOIN submission_steps s ON s.activity=f.activity
    WHERE f.id=? AND f.student=? AND f.linked=1 AND f.received=f.size AND r.status='approved'
    AND (s.activity IS NULL OR s.fileMode IN ('optional','required'))`).get(id,student);
  if (!f || !['application/pdf','application/hwp+zip','text/plain'].includes(f.type))
    reject(404,'확정된 최종 보고서의 PDF, HWPX 또는 UTF-8 TXT를 선택하세요.');
  const lesson=db.prepare('SELECT category,owner FROM active_activities WHERE id=?').get(f.activity);
  if(lesson.category==='교과세특'?lesson.owner!==user.id:!staffAccess(db,user.id,student).home)
    reject(403,'담당 범위의 보고서만 사용할 수 있습니다.');
  require('./report-access').reportAccess(db,user,f.activity,student);
  return f;
}

function parse(bytes,kind) {
  return new Promise((resolve,rejectPromise)=>{
    const child=execFile('/usr/bin/python3',['-I','-B',path.join(__dirname,'report-text.py'),kind],
      {cwd:'/',encoding:'utf8',timeout:24000,killSignal:'SIGKILL',maxBuffer:1500000,
       env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',HOME:'/nonexistent',OMP_THREAD_LIMIT:'1'}},(error,out)=>{
        if (error) return rejectPromise(Object.assign(Error('파일 분석 시간이나 처리 한도를 넘었습니다. 보고서를 나누어 제출해 주세요.'),{status:422}));
        try { resolve(JSON.parse(out)); }
        catch { rejectPromise(Object.assign(Error('본문을 읽을 수 없습니다. 파일을 확인하세요.'),{status:422})); }
      });
    child.stdin.on('error',()=>{}); // execFile handles early worker exits.
    child.stdin.end(bytes);
  });
}

// Cache masked sections in this process only. The client selects indices, never
// supplies text for the model. Every reuse requires current access and metadata.
async function read(db,user,data,redact,checkSession) {
  const student=field(data.student,64),id=field(data.id,80);
  const f=check(db,user,student,id),signature=JSON.stringify(f);
  const key=user.id+'/'+id,pool=cache(db),prior=pool.get(key);
  if (prior?.signature===signature) return prior.result;
  if (running>=2 || inUse.has(user.id)) reject(429,'다른 보고서를 읽고 있습니다. 잠시 후 다시 시도하세요.');
  running++;
  inUse.add(user.id);
  try {
    if (f.type==='text/plain' && f.size>480003) reject(422,'12만 자 이내의 UTF-8 텍스트 파일을 제출하세요.');
    const readBlock=db.prepare('SELECT content FROM assignment_chunks WHERE file=? AND offset=?');
    const bytes=Buffer.alloc(f.size);
    for (let offset=0,blocks=0;offset<f.size;blocks++) {
      const part=readBlock.get(id,offset)?.content;
      if (!part?.length || offset+part.length>f.size) reject(409,'첨부파일이 변경되었습니다.');
      bytes.set(part,offset);
      offset+=part.length;
      if (blocks%16===15) await new Promise(done=>setImmediate(done));
    }
    if (createHash('sha256').update(bytes).digest('hex')!==f.sha256) reject(409,'첨부파일을 다시 확인하세요.');
    const parsed=await parse(bytes,f.type==='application/pdf'?'pdf':f.type==='text/plain'?'txt':'hwpx');
    checkSession();
    if (JSON.stringify(check(db,user,student,id))!==signature) reject(409,'보고서가 변경되었습니다. 다시 확인하세요.');
    if (parsed.error) {
      const why={encoding:'텍스트 파일은 UTF-8로 저장하고 제어 문자를 제거한 후 다시 제출하세요.',size:'처리 한도를 넘었습니다. 80쪽 이내 PDF 또는 짧은 HWPX 또는 TXT로 나누어 주세요.',
        empty:'읽을 수 있는 본문이 없습니다. 글자를 선택할 수 있는 PDF, HWPX 또는 UTF-8 TXT를 사용하세요.'};
      reject(422,why[parsed.error]||'파일 형식이나 암호 설정을 확인하세요. PDF, HWPX와 UTF-8 TXT의 본문만 읽을 수 있습니다.');
    }
    const info=staffAccess(db,user.id,student).row;
    const masked=redact(db,info,parsed.chunks.map(c=>c.text).join('\u0000')).split('\u0000');
    if (masked.length!==parsed.chunks.length) reject(422,'본문을 구분할 수 없습니다.');
    const chunks=parsed.chunks.map(({label},i)=>({label,text:masked[i]}));
    const result={id,proof:randomUUID(),chunks,skipped:parsed.skipped};
    forget(pool,key);
    if (pool.size>=96) forget(pool,pool.keys().next().value);
    const timer=setTimeout(forget,lifespan,pool,key).unref();
    pool.set(key,{result,signature,timer,expires:Date.now()+lifespan});
    return result;
  } finally {
    running--;
    inUse.delete(user.id);
  }
}

function selectedText(db,user,student,selected,reports) {
  if (!Array.isArray(selected) || selected.length>100) reject(400,'첨부 근거 목록을 확인하세요.');
  const seen=new Set(),byReport=new Map();
  let length=0;
  for (const choice of selected) {
    const id=field(choice?.id,80);
    if (seen.has(id)) reject(400,'같은 첨부파일을 두 번 선택했습니다.');
    seen.add(id);
    const f=check(db,user,student,id);
    if (!reports.some(r=>r.activity===f.activity)) reject(409,'선택한 보고서의 첨부파일만 사용할 수 있습니다.');
    const entry=cache(db).get(user.id+'/'+id);
    if (!entry || entry.signature!==JSON.stringify(f) || entry.result.proof!==choice.proof)
      reject(409,'첨부 본문 확인 시간이 지났거나 파일이 변경되었습니다. 연간 기록에서 본문을 다시 확인하세요.');
    const {chunks}=entry.result,parts=choice.parts;
    if (!Array.isArray(parts)||!parts.length||parts.some((n,i)=>!Number.isInteger(n)||!chunks[n]||(i&&n<=parts[i-1])))
      reject(400,'사용할 본문 구간을 확인하세요.');
    const body=parts.map(n=>'['+chunks[n].label+'] '+chunks[n].text).join('\n');
    length+=body.length;
    if (length>48000) reject(400,'첨부 본문이 깁니다. 필요한 구간만 선택하세요.');
    if (!byReport.has(f.activity)) byReport.set(f.activity,[]);
    byReport.get(f.activity).push('[최종 보고서 첨부 본문]\n'+body);
  }
  return byReport;
}
module.exports={read,selectedText,clear};
