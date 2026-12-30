'use strict';

const {createHash} = require('node:crypto');
const {structure} = require('./school-store');
const {reject} = require('./account-store');
const {parseCsv, rosterRows, headers, importStudents} = require('./student-roster');

const admission = ['이름','반','번호','연락처'];
const promotion = ['이전학년','이전반','이전번호','이름','새학년','새반','새번호'];
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const collator = new Intl.Collator('ko');
const roomName = (grade,room) => grade+'학년 '+room+'반';
const key = (room,number) => room+'/'+number;
const same = (a,b) => a.normalize()===b.normalize();
const fail = (line,message) => reject(400,line+'행 · '+message);
const verify = (actual,expected) => {
  if (!expected || actual!==expected) reject(409,'명단이나 배정 정보가 달라졌습니다. 새로고침 후 다시 확인하세요.');
};

function readRows(csv,columns) {
  const [header,...rows] = parseCsv(csv);
  const labels = header?.cells.map(x => x.replace(/\s/g,'').replace(/^성명$/,'이름')
    .replace(/^(기존|구|전|현재)(학년|반|번호)$/,'이전$2').replace(/^(신|진급|변경후)(학년|반|번호)$/,'새$2')) || [];
  const required = columns.filter(c=>c!=='연락처');
  if (required.some(c=>!labels.includes(c)) || labels.some(c=>!columns.includes(c)) || new Set(labels).size!==labels.length)
    reject(400,'첫 줄의 열 이름을 확인하세요. '+columns.join(', '));
  if (!rows.length || rows.length>1000) reject(400,'한 파일에 1~1,000명을 넣어 주세요.');
  return rows.map(({cells,line})=>{
    if (cells.length!==labels.length) fail(line,'열 개수가 첫 줄과 다릅니다.');
    const values=columns.map(c=>cells[labels.indexOf(c)]||'');
    if (values.slice(0,required.length).some(x=>!x)) fail(line,'필수 항목이 비었습니다.');
    return {line,values};
  });
}

function numeric(value,max,line,label) {
  const suffix=label.endsWith('학년')?'학년':label.endsWith('반')?'반':'번';
  const v=value.endsWith(suffix)?value.slice(0,-suffix.length).trim():value;
  if (!/^\d{1,3}$/.test(v) || +v<1 || +v>max) fail(line,label+' 값을 확인하세요.');
  return +v;
}

function roster(db) {
  return db.prepare("SELECT a.id,a.name,m.room,c.grade,c.num,p.number FROM accounts a "+
    "LEFT JOIN memberships m ON m.account=a.id LEFT JOIN school_rooms c ON m.room=c.room "+
    "LEFT JOIN student_profiles p ON p.account=a.id WHERE a.role='student' "+
    // A former pupil omitted from the new yearly roster keeps an archived account
    // on hold, without a current room. Do not treat that account as unassigned.
    "AND (m.account IS NOT NULL OR a.id NOT IN (SELECT account FROM account_holds)) "+
    "AND a.id NOT IN (SELECT student FROM graduates) ORDER BY c.grade,c.num,p.number,a.id").all();
}

// Generate the ID only once. Later admissions use the next unused sequence,
// even when the new student's name sorts before previously issued IDs.
function intake(db,csv,next=false) {
  const {year:current,revision,counts}=structure(db),year=current+Number(next);
  const occupied=new Set((next?[]:roster(db)).map(s=>key(s.room,s.number)));
  const {last}=db.prepare("SELECT coalesce(max(CAST(substr(id,5) AS INTEGER)),0) last FROM accounts "+
    "WHERE id GLOB ?").get(year+'[0-9][0-9][0-9]');
  const rows=readRows(csv,admission).map(({line,values:[name,r,n,phone]})=>{
    const room=numeric(r,counts[0],line,'1학년 반'),number=numeric(n,999,line,'번호');
    const position=key(roomName(1,room),number);
    if (occupied.has(position)) fail(line,'1학년 '+room+'반 '+number+'번이 이미 사용 중입니다.');
    occupied.add(position);
    return {line,name:name.normalize(),room,number,phone};
  });
  if (last+rows.length>999) reject(409,'이 입학 연도의 3자리 순번을 모두 사용할 수 없습니다.');
  rows.sort((a,b)=>collator.compare(a.name,b.name)||a.room-b.room||a.number-b.number);
  const quote=text=>'"'+String(text).replaceAll('"','""')+'"';
  const source=[headers.join(','),...rows.map((s,i)=>{
    s.id=year+String(last+i+1).padStart(3,'0');
    return [s.id,s.name,1,s.room,s.number,s.phone].map(quote).join(',');
  })].join('\n');
  // Run the same profile checks as the existing CSV import before issuing passwords.
  try { rosterRows(source,'student'); }
  catch (e) {
    if (e.status===400) e.message=e.message.replace(/^(\d+)행/,(_,index)=>(rows[index-2]?.line||index)+'행');
    throw e;
  }
  if(next)return rows.map(({name,room,number,phone,id})=>({name,grade:1,room,number,phone,id}));
  return {source,token:fingerprint([revision,source]),rows:rows.map(({phone,...s})=>s)};
}

function state(db) {
  const {year,revision,counts}=structure(db);
  const drafts=db.prepare('SELECT * FROM next_placements ORDER BY student').all();
  const saved=new Map(drafts.map(x=>[x.student,x]));
  const rows=roster(db);
  const seen=new Set(),positions=new Map();
  for (const s of rows) {
    const seat=key(s.room,s.number);
    positions.set(seat,(positions.get(seat)||0)+1);
  }
  for (const s of rows) {
    const d=saved.get(s.id);
    if (!s.grade || seen.has(s.id)) s.issue='현재 학급 확인';
    else if (s.grade===counts.length) s.graduating=true;
    else if (!s.number) s.issue='현재 번호 없음';
    else if (positions.get(key(s.room,s.number))>1) s.issue='현재 번호 중복';
    else if (d && (s.room!==d.old_room || s.number!==d.old_number || s.name!==d.name)) s.issue='기존 정보 변경';
    else if (d) { s.newRoom=d.new_room; s.newNumber=d.new_number; }
    else s.issue='미배정';
    if (s.issue && d) { s.reservedRoom=d.new_room; s.reservedNumber=d.new_number; }
    seen.add(s.id);
  }
  const missing=rows.filter(s=>s.issue).length;
  const graduating=rows.filter(s=>s.graduating).length;
  const ready=rows.length-missing-graduating;
  const token=fingerprint([year,revision,counts,rows,drafts]);
  return {year,counts,rows,missing,graduating,ready,saved:drafts.length,token,
    canClose:year<2198 && rows.length>0 && !missing && ready===drafts.length};
}

function propose(current,csv) {
  const {counts,rows}=current;
  const bySeat=new Map();
  for (const s of rows) {
    const position=key(s.room,s.number);
    bySeat.set(position,bySeat.has(position)?null:s);
  }
  const selected=new Map();
  const changes=readRows(csv,promotion).map(({line,values})=>{
    const [oldG,oldR,oldN,name,newG,newR,newN]=values;
    const grade=numeric(oldG,counts.length,line,'이전 학년');
    const room=roomName(grade,numeric(oldR,counts[grade-1],line,'이전 반'));
    const number=numeric(oldN,999,line,'이전 번호');
    const student=bySeat.get(key(room,number));
    if (student===null) fail(line,'기존 번호가 중복됩니다. 계정 관리에서 먼저 정리하세요.');
    if (!student || !same(student.name,name)) fail(line,'이전 학년·반·번호와 이름이 일치하지 않습니다.');
    if (selected.has(student.id)) fail(line,selected.get(student.id)+'행과 같은 학생입니다.');
    selected.set(student.id,line);
    const next=numeric(newG,counts.length,line,'새 학년');
    if (next!==grade+1) fail(line,'바로 다음 학년으로만 배정할 수 있습니다.');
    return {line,id:student.id,name:student.name,room,number,newRoom:roomName(next,numeric(newR,counts[next-1],line,'새 반')),
      newNumber:numeric(newN,999,line,'새 번호')};
  });
  const used=new Set(rows.filter(s=>!selected.has(s.id)&&(s.newRoom||s.reservedRoom))
    .map(s=>key(s.newRoom||s.reservedRoom,s.newNumber||s.reservedNumber)));
  for (const s of changes) {
    const dest=key(s.newRoom,s.newNumber);
    if (used.has(dest)) fail(s.line,s.newRoom+' '+s.newNumber+'번이 다른 배정과 겹칩니다.');
    used.add(dest);
  }
  return {rows:changes,token:fingerprint([current.token,changes])};
}
function closeYear(db,user,current) {
  const {year,counts}=current;
  if (!current.canClose) reject(409,'미배정 학생과 변경된 학생 정보를 모두 확인하세요.');
  db.prepare('INSERT INTO annual_closures VALUES (?,?,?,?)').run(year,JSON.stringify(counts),user.id,new Date().toISOString());
  require('./year-cycle').snapshot(db,year);
  db.prepare(`INSERT INTO class_history SELECT ?,m.account,m.room,p.number FROM memberships m
    LEFT JOIN student_profiles p ON p.account=m.account`).run(year);
  db.prepare('INSERT INTO duty_history SELECT ?,teacher,kind,scope FROM staff_roles').run(year);
  db.prepare(`INSERT INTO graduates SELECT m.account,? FROM memberships m JOIN school_rooms r ON m.room=r.room
    JOIN accounts a ON m.account=a.id WHERE a.role='student' AND r.grade=?`).run(year,counts.length);
  db.prepare(`INSERT INTO archived_sections SELECT ?,student,area,version,body,editor,updated,1 FROM student_sections
    UNION ALL SELECT ?,student,area,version,body,editor,updated,0 FROM section_history`).run(year,year);
  for (const kind of ['program','activity','observation']) {
    const table={program:'current_programs',activity:'current_activities',observation:'observations'}[kind];
    db.prepare(`INSERT INTO closed_entries SELECT ?,e.id,? FROM ${table} e
      WHERE NOT EXISTS (SELECT 1 FROM closed_entries WHERE kind=? AND id=e.id)`).run(kind,year,kind);
  }
  db.prepare("DELETE FROM timetable_versions WHERE year=? AND state='draft'").run(year);
  // All snapshots and the replacement roster are part of one transaction.
  db.exec(`DELETE FROM writing_drafts; DELETE FROM student_sections; DELETE FROM section_history;
    DELETE FROM memberships; DELETE FROM staff_roles;
    INSERT INTO memberships(account,room) SELECT student,new_room FROM next_placements;
    UPDATE student_profiles SET number=(SELECT new_number FROM next_placements WHERE student=account)
      WHERE account IN (SELECT student FROM next_placements);
    DELETE FROM next_placements;
    UPDATE school_settings SET year=year+1,revision=revision+1;
    DELETE FROM sessions;`);
  if (db.prepare("SELECT count(*) n FROM memberships").get().n!==current.ready)
    reject(409,'새 학급 인원을 확인할 수 없습니다.');
  return {year:year+1,placed:current.ready,graduated:current.graduating};
}

function saveDraft(db,rows) {
  const remove=db.prepare('DELETE FROM next_placements WHERE student=?');
  const add=db.prepare('INSERT INTO next_placements VALUES (?,?,?,?,?,?)');
  // Remove all affected destinations before a possible swap.
  for (const s of rows) remove.run(s.id);
  for (const s of rows) add.run(s.id,s.name,s.room,s.number,s.newRoom,s.newNumber);
}

async function processPlacement(db,user,data,checkSession) {
  if (user.role!=='admin') reject(403,'관리자만 사용할 수 있습니다.');
  const {op,csv,token}=data;
  if (op==='status') return state(db);
  if (require('./year-cycle').waiting(db)) reject(409,'학년도 시작에서 전체 명단을 먼저 확정하세요.');
  if (op==='preview-admit'||op==='admit') {
    const batch=intake(db,csv);
    if (op==='preview-admit') return {rows:batch.rows,token:batch.token};
    verify(token,batch.token);
    const issued=await importStudents(db,batch.source,()=>{
      checkSession();
      verify(token,intake(db,csv).token);
    });
    return {issued};
  }
  if (op==='preview') return propose(state(db),csv);
  if (!['save','clear','close'].includes(op)) reject(400,'처리할 작업을 확인하세요.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const current=state(db);
    let result;
    if (op==='save') {
      const batch=propose(current,csv);
      verify(token,batch.token);
      saveDraft(db,batch.rows);
    } else {
      verify(token,current.token);
      if (op==='clear') db.exec('DELETE FROM next_placements');
      else {
        if (data.confirm!==String(current.year+1)) reject(400,'다음 학년도를 정확하게 입력하세요.');
        result=closeYear(db,user,current);
      }
    }
    if (!result) result={...state(db),yearInfo:require('./year-cycle').dashboard(db)};
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
// The old seat, name and destination were already checked by propose/state.
// Bind returning students by account, never by the order of identical names.
function opening(db,csv){
  const current=state(db);
  if(!current.canClose||!current.ready)reject(409,'진급 배정안을 먼저 완성하세요. 졸업생 이외의 미배정 학생을 확인하세요.');
  const held=new Set(db.prepare('SELECT account FROM account_holds').pluck().all());
  const students=current.rows.filter(s=>!s.graduating).map(s=>{
    if(held.has(s.id))reject(409,'진급 대상 중 사용 중지된 계정이 있습니다. 계정 상태를 먼저 확인하세요.');
    const match=/^(\d+)학년 (\d+)반$/.exec(s.newRoom);
    if(!match||Number(match[1])!==s.grade+1||Number(match[2])>current.counts[s.grade])reject(409,'배정안의 새 학급을 다시 확인하세요.');
    return {name:s.name,grade:s.grade+1,room:Number(match[2]),number:s.newNumber,fixed:s.id};
  });
  return {current,students:[...students,...intake(db,csv,true)]};
}
module.exports={processPlacement,closeYear,opening};
