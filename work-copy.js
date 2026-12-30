'use strict';
// A recovery copy belongs only to its author. It never enters a report, export or AI request.
const {randomUUID}=require('node:crypto');
const {reject}=require('./account-store');
const {staffAccess,reportAccess,checkDeadline}=require('./report-access');
const week=7*86400000;
function migrate(db){
  db.exec('CREATE TABLE IF NOT EXISTS writing_drafts ('+
    'account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, year INTEGER NOT NULL,'+
    'kind TEXT NOT NULL, student TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, entry TEXT NOT NULL,'+
    'base INTEGER NOT NULL, token TEXT NOT NULL, updated INTEGER NOT NULL, body TEXT NOT NULL,'+
    'PRIMARY KEY(account,year,kind,student,entry));'+
    'CREATE INDEX IF NOT EXISTS writing_expiry ON writing_drafts(updated);'+
    'CREATE INDEX IF NOT EXISTS writing_target ON writing_drafts(kind,entry,student); PRAGMA user_version=16;');
}
// Suppress whitespace-only recovery copies, including those left by older clients.
function blank(kind,fields){
  return !fields.some(([name,value])=>name!=='basis'&&(kind!=='note'||name==='body')&&value.trim());
}
function expire(db){
  db.prepare('DELETE FROM edit_locks WHERE expires<=?').run(Date.now());
  db.prepare('DELETE FROM writing_drafts WHERE updated<=?').run(Date.now()-week);
}
function clearEmpty(db){
  const remove=db.prepare('DELETE FROM writing_drafts WHERE rowid=? AND token=?');
  let last=0;
  const batch=db.prepare('SELECT rowid,kind,token,body FROM writing_drafts WHERE rowid>? ORDER BY rowid LIMIT 100');
  for(let rows;(rows=batch.all(last)).length;){
    for(const r of rows)if(blank(r.kind,JSON.parse(r.body)))remove.run(r.rowid,r.token);
    last=rows.at(-1).rowid;
  }
}
const names={note:/^(body|day|area)$/,course:/^body$/,section:/^(body|basis)$/,review:/^feedback$/,
  report:/^(doing|learning|next|answer-[a-z0-9_-]{1,80})$/i};
function version(db,user,{kind,student,entry,questions=0}){
  if(kind==='report'||kind==='review'){
    const rights=reportAccess(db,user,entry,student);
    const r=db.prepare('SELECT version,status,reviewer FROM records WHERE activity=? AND student=?').get(entry,student);
    if(kind==='report'&&rights.student&&!['submitted','approved'].includes(r?.status)){
      const revision=db.prepare('SELECT question_version FROM step_revisions WHERE activity=?').get(entry)?.question_version||0;
      if(revision!==questions)reject(409,'보고서 질문이 바뀌었습니다. 활동을 다시 열어 주세요.');
      checkDeadline(rights.task,r);
      return r?.version||0;
    }
    if(kind==='review'&&rights.manage&&r?.status==='submitted')return r.version;
  }else if(user.role==='teacher'){
    if(kind==='revision'){
      const {manage,lead}=reportAccess(db,user,entry,student);
      const row=db.prepare("SELECT version FROM records WHERE activity=? AND student=? AND status!='draft'").get(entry,student);
      if(row&&(manage||lead))return row.version;
    }
    if(kind==='course'){
      require('./courses').own(db,user,entry,student);
      return db.prepare('SELECT coalesce(max(version),0) v FROM course_notes WHERE course=? AND student=?').get(entry,student).v;
    }
    const {home,lead}=staffAccess(db,user.id,student);
    if(kind==='section'&&(home||lead)&&require('./programs').areas.includes(entry))
      return db.prepare('SELECT version FROM student_sections WHERE student=? AND area=?').get(student,entry)?.version||0;
    if(kind==='note'&&home&&entry){
      const row=db.prepare("SELECT version FROM latest_observations WHERE id=? AND student=? AND NOT EXISTS(SELECT 1 FROM closed_entries WHERE kind='observation' AND id=?)").get(entry,student,entry);
      if(row)return row.version;
    }
    if(kind==='note'&&home&&entry==='')
      return db.prepare("SELECT count(*) n FROM observations WHERE student=? AND author=? AND NOT EXISTS(SELECT 1 FROM closed_entries WHERE kind='observation' AND id=observations.id)").get(student,user.id).n;
  }
  reject(403,'현재 작성 권한을 확인해 주세요.');
}
function active(db,kind,entry,student){
  const q='SELECT 1 FROM writing_drafts WHERE kind=? AND entry=? AND updated>?'+(student?' AND student=?':'')+' LIMIT 1';
  return !!db.prepare(q).get(kind,entry,Date.now()-week,...(student?[student]:[]));
}
// Short-lived, per-record editing rights. Only the teacher and the revision
// are shared. No draft text is disclosed, and the version check still applies.
function editing(db,user,{kind,student,entry,token}){
  const year=db.prepare('SELECT year FROM school_settings').pluck().get();
  const rows=db.prepare(`SELECT l.*,a.name FROM edit_locks l JOIN accounts a ON a.id=l.account
    WHERE l.student=? AND l.year=? AND l.expires>?
    AND NOT EXISTS(SELECT 1 FROM account_holds h WHERE h.account=l.account)`).all(student,year,Date.now());
  const result=[];
  for(const row of rows){
    const same=row.kind===kind&&row.entry===entry;
    // An editor in another tab cannot renew this tab's lease.
    const mine=row.account===user.id;
    if(mine&&(!same||row.token===token))continue;
    if(!same){
      // Never advertise observations to grade-only or subject-only staff.
      if(kind!=='section'||!['section','note'].includes(row.kind))continue;
      if(row.kind==='note'&&!staffAccess(db,user.id,student).home)continue;
    }
    try{
      if(version(db,{id:row.account,role:'teacher'},row)!==row.base)continue;
    }catch(e){
      if([403,404].includes(e.status))continue; // The previous teacher lost this student.
      throw e;
    }
    result.push({same,...(mine?{ownTab:true}:{}),name:row.name,label:row.kind==='section'?row.entry:row.kind==='note'?'관찰 기록':'제출 보고서'});
  }
  return result;
}
function guard(db,user,kind,student,entry,editToken,finish=true){
  const other=editing(db,user,{kind,student,entry,token:editToken}).find(r=>r.same);
  if(other?.ownTab)reject(409,'다른 탭이나 창에서 이 항목을 수정 중입니다. 먼저 열었던 화면에서 저장해 주세요.');
  if(other)reject(409,other.name+' 선생님이 수정 중입니다. 편집이 끝난 뒤 다시 시도하세요.');
  if(finish)db.prepare('DELETE FROM edit_locks WHERE student=? AND kind=? AND entry=?').run(student,kind,entry);
}
function edit(db,user,d){
  const {kind,student,entry,token,op}=d;
  if(user.role!=='teacher'||!['section','note','revision'].includes(kind)||!entry||
     typeof token!=='string'||!/^[-a-zA-Z0-9]{16,80}$/.test(token))reject(400,'편집 대상을 확인하세요.');
  if(op==='release'){
    db.prepare('DELETE FROM edit_locks WHERE student=? AND kind=? AND entry=? AND account=? AND token=?')
      .run(student,kind,entry,user.id,token);
    return {ok:true};
  }
  const base=version(db,user,d),others=editing(db,user,d),stale=base!==d.base;
  const locked=op==='lock'&&!stale&&!others.some(r=>r.same);
  if(locked){
    db.prepare(`INSERT INTO edit_locks VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(student,kind,entry)
      DO UPDATE SET account=excluded.account,year=excluded.year,base=excluded.base,token=excluded.token,expires=excluded.expires`)
      .run(kind,student,entry,user.id,d.year,base,token,Date.now()+90000);
  }
  return {locked,others,stale};
}
function handle(db,user,d){
  const lock=['lock','peek','release'].includes(d?.op);
  if(!d||(!lock&&(!Object.hasOwn(names,d.kind)||!['get','put','drop'].includes(d.op)))||
    typeof d.student!=='string'||typeof d.entry!=='string'||d.entry.length>100||d.student.length>64)
    reject(400,'작성 대상을 확인해 주세요.');
  const {year}=require('./school-store').structure(db);
  if(d.year!==year||d.stamp!==require('./access-control').stamp(db,user)||require('./year-cycle').waiting(db))
    reject(409,'배정이 달라졌습니다. 다시 확인해 주세요.');
  if(lock)return edit(db,user,d);
  const base=version(db,user,d);
  if((d.op==='put'||d.op==='drop')&&['section','note','review'].includes(d.kind)&&d.entry)
    guard(db,user,d.kind==='review'?'revision':d.kind,d.student,d.entry,d.editToken,false);
  if(base!==d.base)reject(409,'새 저장본이 있습니다. 다시 열어 확인하세요.');
  const key=[user.id,year,d.kind,d.student,d.entry],now=Date.now();
  const where=' WHERE account=? AND year=? AND kind=? AND student=? AND entry=?';
  // A second teacher's save must not orphan the author's private work.
  // Reports keep their question/version boundary. A blank note is a new entry.
  const recoverPrevious=user.role==='teacher'&&d.entry!==''&&['section','note','course','review'].includes(d.kind);
  const old=db.prepare('SELECT * FROM writing_drafts'+where+' AND (base=? OR ?) AND updated>?').get(...key,base,Number(recoverPrevious),now-week);
  if(d.op==='get')return old?{token:old.token,updated:old.updated,fields:JSON.parse(old.body),stale:old.base!==base}:{token:''};
  if(d.op==='put'&&d.retry===true&&old?.base===base&&old.body===JSON.stringify(d.fields))
    return {token:old.token,updated:old.updated};
  const lostClear=d.op==='put'&&d.retry===true&&!old&&!!d.token;
  if(!lostClear&&d.token!==(old?.token||''))reject(409,'다른 창에서 작성 중인 내용이 있습니다. 다시 열어 확인하세요.');
  if(d.op==='drop'){
    db.prepare('DELETE FROM writing_drafts'+where).run(...key);
    return {token:''};
  }
  if(!Array.isArray(d.fields)||!d.fields.length||d.fields.length>250||
    d.fields.some(x=>!Array.isArray(x)||x.length!==2||x.some(v=>typeof v!=='string')||!names[d.kind].test(x[0]))||
    Buffer.byteLength(JSON.stringify(d.fields))>80*1024)reject(400,'자동 보관할 입력 내용을 확인해 주세요.');
  if(d.kind==='section'){
    const raw=d.fields.find(([name])=>name==='basis')?.[1];
    if(raw){
      try{
        const entries=JSON.parse(raw);
        if(!Array.isArray(entries)||entries.some(v=>!Array.isArray(v)||v.length!==2||typeof v[0]!=='string'||!Number.isSafeInteger(v[1])))throw Error();
      }catch{reject(400,'자동 보관할 근거를 확인하세요.');}
    }
  }
  if(blank(d.kind,d.fields)){
    db.prepare('DELETE FROM writing_drafts'+where).run(...key);
    return {token:'',empty:true};
  }
  if(lostClear)reject(409,'다른 창에서 보관본을 지웠습니다. 다시 열어 확인하세요.');
  const token=randomUUID();
  db.prepare('INSERT INTO writing_drafts VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account,year,kind,student,entry) '+
    'DO UPDATE SET base=excluded.base,token=excluded.token,updated=excluded.updated,body=excluded.body')
    .run(...key,base,token,now,JSON.stringify(d.fields));
  return {token,updated:now};
}
module.exports={guard,migrate,clearEmpty,expire,handle,active};
