'use strict';

const { createHash } = require('node:crypto');
const { reportAccess, checkDeadline } = require('./report-access');
const { once } = require('node:events');
const { reject, field } = require('./account-store');

// 60 KiB of binary fits the existing 96 KiB gateway after Base64/JSON encoding.
const limits = { maxBytes: 25 * 1024 * 1024, chunkBytes: 60 * 1024, partBytes: 2 * 1024 * 1024, maxFiles: 5 };
const stagingLifetime = 24 * 60 * 60 * 1000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const types = new Map(Object.entries({
  jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',heic:'image/heic',heif:'image/heif',
  pdf:'application/pdf',hwp:'application/x-hwp',hwpx:'application/hwp+zip',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', txt:'text/plain',csv:'text/csv',zip:'application/zip'
}));

function writable(db, user, activity) {
  if (user.role !== 'student') reject(403,'학생만 과제물을 첨부할 수 있습니다.');
  const {task} = reportAccess(db,user,activity,user.id);
  const row = db.prepare('SELECT status,reviewer FROM records WHERE activity=? AND student=?').get(activity,user.id) || {};
  checkDeadline(task,row);
  if (task.fileMode==='progress' || task.fileMode==='none') reject(403,'이 회차는 파일을 받지 않습니다. 글로 작성해 주세요.');
  if (row.status === 'approved' || row.status === 'submitted') reject(409,'제출한 과제물은 보완 요청 후 변경할 수 있습니다.');
}

function expire(db) {
  db.prepare('DELETE FROM assignment_files WHERE linked=0 AND touched<?').run(Date.now()-stagingLifetime);
}

const unsafeExtension=/\.(?:exe|com|scr|cpl|msi|msp|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|url|reg|pif|dll|sys|sh|bash|desktop|app|jar|apk|dmg|iso|html?|svg|docm|xlsm|pptm)(?:\.|$)/i;
function checkHeader(name,bytes) {
  const ext=name.toLowerCase().split('.').pop();
  const hex=bytes.subarray(0,16).toString('hex');
  const text=bytes.subarray(0,512).toString('latin1');
  const office=/^504b0304/.test(hex);
  const signatures={pdf:text.startsWith('%PDF-'),png:hex.startsWith('89504e470d0a1a0a'),jpg:hex.startsWith('ffd8ff'),
    jpeg:hex.startsWith('ffd8ff'),gif:/^GIF8[79]a/.test(text),webp:text.startsWith('RIFF')&&text.slice(8,12)==='WEBP',
    hwp:hex.startsWith('d0cf11e0a1b11ae1')||text.startsWith('HWP Document File'),hwpx:office,docx:office,xlsx:office,pptx:office,
    heic:text.slice(4,8)==='ftyp',heif:text.slice(4,8)==='ftyp'};
  if(/^(4d5a|7f454c46|feedface|feedfacf|cffaedfe|2321)/.test(hex)||/^\s*(?:<html|<!doctype html|<script|<svg)/i.test(text))
    reject(400,'실행 가능한 파일은 제출할 수 없습니다.');
  if(signatures[ext]===false) reject(400,'파일 형식이 확장자와 다릅니다. 원본을 다시 저장해 주세요.');
}
function start(db, user, data) {
  const activity = field(data.activity,80);
  writable(db,user,activity);
  const name = data.name;
  if (typeof name !== 'string' || !name.trim() || name.length > 255 || !name.isWellFormed() || /[/\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(name) || name.trim() === '.' || name.trim() === '..') reject(400,'파일 이름을 확인해 주세요.');
  if(unsafeExtension.test(name.trim())||/[.: ]$|:/.test(name)) reject(400,'실행 파일, 스크립트 또는 위험한 형식은 제출할 수 없습니다.');
  if (!Number.isSafeInteger(data.size) || data.size < 1 || data.size > limits.maxBytes) reject(400,'파일은 1바이트 이상 25MB 이하로 선택해 주세요.');
  if (typeof data.id !== 'string' || !uuid.test(data.id)) reject(400,'파일 전송 번호를 확인해 주세요.');
  expire(db);
  const previous = db.prepare('SELECT * FROM assignment_files WHERE id=?').get(data.id);
  if (previous) {
    if (previous.linked || previous.student!==user.id || previous.activity!==activity || previous.name!==name || previous.size!==data.size) reject(409,'파일 정보가 바뀌었습니다. 기록을 새로고침해 주세요.');
    db.prepare('UPDATE assignment_files SET touched=? WHERE id=?').run(Date.now(), previous.id);
    return {offset:previous.received, sha256:previous.sha256};
  }
  // Bound abandoned, unpublished uploads per student. Recently used transfers stay first.
  db.prepare(`DELETE FROM assignment_files WHERE id IN (SELECT id FROM assignment_files WHERE student=? AND linked=0
    ORDER BY touched DESC,rowid DESC LIMIT -1 OFFSET ?)`).run(user.id,2*limits.maxFiles-1);
  const type = types.get(name.split('.').pop().toLowerCase()) || 'application/octet-stream';
  db.prepare('INSERT INTO assignment_files(id,activity,student,name,size,media_type,touched) VALUES (?,?,?,?,?,?,?)')
    .run(data.id,activity,user.id,name,data.size,type,Date.now());
  return {offset:0};
}

function checkPart(db, user, id) {
  if (user.role !== 'student') reject(403, '학생만 과제물을 첨부할 수 있습니다.');
  const file = db.prepare('SELECT * FROM assignment_files WHERE id=? AND student=? AND linked=0').get(field(id,80), user.id);
  if (!file) reject(404, '전송 중인 파일을 찾을 수 없습니다. 저장을 다시 눌러 주세요.');
  writable(db, user, file.activity);
  return file;
}

// Wire parts can span multiple original 60 KiB storage blocks. Keep their alignment
// so existing attachments and earlier server versions use the same download format.
function storeBytes(db, file, offset, bytes) {
  const block = limits.chunkBytes;
  const start = offset - offset % block;
  const read = db.prepare('SELECT content FROM assignment_chunks WHERE file=? AND offset=?');
  const put = db.prepare(`INSERT INTO assignment_chunks(file,offset,content) VALUES (?,?,?)
    ON CONFLICT(file,offset) DO UPDATE SET content=excluded.content`);
  let content = bytes;
  if (start < offset) {
    const tail = read.get(file.id,start);
    if (tail?.content.length !== offset - start) reject(409,'저장된 파일의 위치를 확인해 주세요.');
    content = Buffer.concat([tail.content,bytes]);
  }
  for (let i=0; i<content.length; i+=block) {
    put.run(file.id, start+i, content.subarray(i,i+block));
  }
}

function append(db, user, data, binary = false) {
  const file = checkPart(db, user, data.id);
  const offset = data.offset;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= file.size || offset > file.received)
    reject(409, '파일 전송 순서를 확인해 주세요.');
  const size = Math.min(binary ? limits.partBytes : limits.chunkBytes, file.size-offset);
  let bytes;
  if (binary) {
    bytes = data.content;
    if (!Buffer.isBuffer(bytes) || (bytes.length !== size && bytes.length !== Math.min(limits.chunkBytes, size)))
      reject(400, '파일 조각의 크기가 맞지 않습니다.');
  } else {
    if (offset % limits.chunkBytes !== 0) reject(409, '파일 전송 위치를 확인해 주세요.');
    if (typeof data.content !== 'string' || data.content.length !== 4*Math.ceil(size/3)) reject(400, '파일 조각의 크기가 맞지 않습니다.');
    bytes = Buffer.from(data.content,'base64');
    if (bytes.length !== size || bytes.toString('base64') !== data.content) reject(400, '파일 전송 데이터를 확인해 주세요.');
  }
  const received = offset + bytes.length;
  if (offset < file.received) {
    if (received > file.received) reject(409, '파일 전송 위치가 변경되었습니다.');
    const start = offset - offset % limits.chunkBytes;
    const old = db.prepare('SELECT content FROM assignment_chunks WHERE file=? AND offset>=? AND offset<? ORDER BY offset')
      .all(file.id, start, received);
    const saved = Buffer.concat(old.map(row => row.content)).subarray(offset-start, received-start);
    if (!bytes.equals(saved)) reject(409, '같은 위치에 다른 파일 내용이 전송되었습니다.');
    return {offset:file.received, sha256:file.sha256};
  }
  if(offset===0) checkHeader(file.name,bytes);
  storeBytes(db, file, offset, bytes);
  let sha256 = null;
  if (received === file.size) {
    const hash = createHash('sha256');
    for (const part of db.prepare('SELECT content FROM assignment_chunks WHERE file=? ORDER BY offset').iterate(file.id)) hash.update(part.content);
    sha256 = hash.digest('hex');
  }
  db.prepare('UPDATE assignment_files SET received=?,sha256=?,touched=? WHERE id=?').run(received,sha256,Date.now(),file.id);
  return {offset:received, sha256};
}

// Called inside the same transaction as the student's version-checked record save.
function setRecordFiles(db, activity, student, ids, fileMode) {
  const saved = db.prepare('SELECT id FROM assignment_files WHERE activity=? AND student=? AND linked=1').all(activity,student);
  if (ids === undefined) return saved.length;
  if (!Array.isArray(ids) || ids.length>limits.maxFiles || ids.some(id=>typeof id!=='string' || !uuid.test(id)) || new Set(ids).size!==ids.length)
    reject(400,'과제물은 활동 한 건에 최대 5개까지 첨부할 수 있습니다.');
  // Keep pre-upgrade attachments on revisions, but reject newly linked files.
  if ((fileMode==='progress' || fileMode==='none') && ids.some(id=>!saved.some(f=>f.id===id)))
    reject(403,'이 회차에는 새 파일을 첨부할 수 없습니다.');
  const link = db.prepare(`UPDATE assignment_files SET linked=1 WHERE id=? AND activity=? AND student=? AND received=size
    AND sha256 IS NOT NULL AND (linked=1 OR touched>=?)`);
  for (const id of ids) if (!link.run(id,activity,student,Date.now()-stagingLifetime).changes) reject(409,'완료되지 않았거나 사용할 수 없는 첨부 파일입니다. 다시 저장해 주세요.');
  const remove = db.prepare('DELETE FROM assignment_files WHERE id=?');
  for (const {id} of saved) if (!ids.includes(id)) remove.run(id);
  return ids.length;
}

function populate(db,records) {
  const files = db.prepare(`SELECT id,name,size,media_type AS mediaType,sha256 FROM assignment_files
    WHERE activity=? AND student=? AND linked=1 ORDER BY rowid`);
  for (const record of records) record.attachments = files.all(record.activity,record.student);
}

async function download(db,user,id,res) {
  const f = db.prepare(`SELECT f.id,f.name,f.size,f.student,f.activity FROM assignment_files f
    JOIN active_activities a ON a.id=f.activity JOIN records r ON r.activity=f.activity AND r.student=f.student
    WHERE f.id=? AND f.linked=1 AND (f.student=? OR (?='teacher' AND r.status!='draft'))`).get(id,user.id,user.role);
  // A former student's file is evidence, not a grant to open or edit a report.
  // Resolve the current course owner again on every download, even after handoff.
  const archived=f&&user.role==='teacher'&&db.prepare(`SELECT 1 FROM former_course_members m
    JOIN courses c ON c.id=m.course JOIN course_programs cp ON cp.course=c.id
    JOIN program_steps ps ON ps.program=cp.program JOIN active_activities a ON a.id=ps.activity
    WHERE c.year=(SELECT year FROM school_settings) AND m.student=? AND ps.activity=?
      AND c.teacher=? AND a.owner=c.teacher`).get(f.student,f.activity,user.id);
  if (f && user.id!==f.student&&!archived) {
    const rights=reportAccess(db,user,f.activity,f.student);
    if(rights.gradeRead&&!rights.manage)reject(403,'교과세특 첨부 원본은 담당 교사만 받을 수 있습니다.');
  }
  if (!f) reject(404,'열 수 있는 첨부 파일이 없습니다.');
  return streamFile(db,f,res);
}

// Both callers resolve and authorize the linked file before sending any bytes.
async function streamFile(db,f,res) {
  const id=f.id;
  const filename = encodeURIComponent(f.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
  res.writeHead(200, {'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename=\"assignment\"; filename*=UTF-8''"+filename,
    'Cache-Control':'private, no-store','X-Accel-Buffering':'no','Content-Length':f.size,'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"});
  const read = db.prepare('SELECT content FROM assignment_chunks WHERE file=? AND offset=?');
  const abort = new AbortController();
  res.once('close',()=>abort.abort());
  try {
    for (let offset=0; offset<f.size; offset+=limits.chunkBytes) {
      const part = read.get(id,offset);
      if (!part || res.destroyed) { res.destroy(); return; }
      if (!res.write(part.content)) await once(res,'drain',{signal:abort.signal});
    }
    res.end();
  } catch { res.destroy(); }
}

module.exports = { limits, expire, start, checkPart, append, setRecordFiles, populate, download, streamFile };
