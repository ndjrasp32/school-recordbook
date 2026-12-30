'use strict';
const {reject}=require('./account-store');
const {audit}=require('./access-control');

function migrate(db){
  db.exec(`CREATE TABLE IF NOT EXISTS timetable_versions(
    seq INTEGER PRIMARY KEY AUTOINCREMENT, year INTEGER NOT NULL, term INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('draft','live','before')), at TEXT NOT NULL,
    actor TEXT NOT NULL, size INTEGER NOT NULL, snapshot TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS timetable_scope ON timetable_versions(year,term,seq);
  PRAGMA user_version=15;`);
}
function history(db,year){
  return db.prepare(`SELECT seq,term,state,at,actor,size FROM timetable_versions
    WHERE year=? ORDER BY seq DESC`).all(year);
}
// Save only normalized assignments. Never copy uploads, names, notes, files or reports.
function row({id,grade,code,subject,slots,location,teacher,students}){
  return {id,grade,code,subject,slots,location,teacher,students:[...students].sort()};
}
function record(db,user,year,term,state,classes){
  db.prepare(`INSERT INTO timetable_versions(year,term,state,at,actor,size,snapshot)
    VALUES(?,?,?,?,?,?,?)`).run(year,term,state,new Date().toISOString(),user.id,classes.length,JSON.stringify(classes.map(row)));
}
function review(db,user,seq,base){
  if(user.role!=='admin')reject(403,'관리자만 사용할 수 있습니다.');
  if(!Number.isSafeInteger(seq))reject(400,'시간표 버전을 선택하세요.');
  const item=db.prepare('SELECT term,snapshot FROM timetable_versions WHERE seq=? AND year=?').get(seq,base.year);
  if(!item)reject(409,'현재 학년도의 시간표를 선택하세요.');
  const current=base.classes.filter(c=>c.term===item.term),known=new Map(current.map(c=>[c.id,c]));
  const seen=new Set(),incoming=JSON.parse(item.snapshot).map(c=>{
    const old=known.get(c.id);
    if(old)seen.add(old.id);
    // No fuzzy matching on restore. A deleted course must never capture another course's records.
    return {...c,id:old?.id,term:item.term,source:true,restored:true,
      reviewTeacher:!!old&&old.teacher!==c.teacher,
      reviewRoster:!!old&&JSON.stringify([...old.students].sort())!==JSON.stringify(c.students)};
  });
  audit(db,user.id,'시간표 버전 검토',String(seq),incoming.length);
  return {...base,term:item.term,restoring:seq,incoming:[...incoming,...current.filter(c=>!seen.has(c.id))]};
}
function apply(db,user,data,list,commit){
  if(user.role!=='admin')reject(403,'관리자만 적용할 수 있습니다.');
  return db.transaction(()=>{
    const base=list(db,user),{term,year,classes,token,removed=[],mode='all'}=data;
    if(!['all','draft','partial'].includes(mode)||![1,2].includes(term)||!Array.isArray(classes)||classes.length>500||
      !Array.isArray(removed)||classes.some(x=>!x||typeof x!=='object'))reject(400,'시간표와 확정 범위를 확인하세요.');
    if(year!==base.year||token!==base.token||data.confirm!==true||require('./year-cycle').waiting(db))reject(409,'명단이나 기존 배정이 변경됐습니다. 다시 대조하세요.');
    const before=base.classes.filter(c=>c.term===term);
    const saved=base.versions.filter(v=>v.term===term);
    const approved=data.handoffs;
    if(mode!=='all'&&removed.length)reject(409,'삭제 예약은 전체 확정에서만 적용할 수 있습니다.');
    // Validate a proposed schedule with exactly the same SQL and rules as a
    // live update. The savepoint includes all membership, permission and audit writes.
    let proposal;
    if(mode!=='all'){
      db.exec('SAVEPOINT timetable_check');
      try{
        proposal=commit(db,user,data,base,true).normalized;
      }finally{db.exec('ROLLBACK TO timetable_check; RELEASE timetable_check');}
      for(let i=0;i<proposal.length;i++)if(!classes[i].id)delete proposal[i].id;
      if(mode==='draft'){
        record(db,user,year,term,'draft',proposal);
        audit(db,user.id,'임시 시간표 저장',year+'-'+term,proposal.length);
        return {draft:true,classes:proposal.length};
      }
    }
    let live=classes,selected;
    if(mode==='partial'){
      if(!Array.isArray(data.selected)||!data.selected.length||data.selected.some(i=>!Number.isSafeInteger(i)||!proposal[i]))
        reject(400,'먼저 확정할 수업반을 선택하세요.');
      selected=new Set(data.selected);
      const picked=proposal.filter((_,i)=>selected.has(i));
      const replacing=new Set(picked.map(c=>c.id));
      live=[...picked,...before.filter(c=>!replacing.has(c.id))];
    }
    const {normalized,...result}=commit(db,user,{...data,classes:live},base,false);
    // The new teacher gets access to earlier submissions only after an explicit handoff.
    const old=new Map(before.map(c=>[c.id,c]));
    for(const c of live){
      const prev=old.get(c.id);
      if(prev&&prev.teacher!==c.teacher&&(!Array.isArray(approved)||!approved.includes(c.id)))
        reject(409,'담당 교사 변경은 정식 인계를 확인하세요. 대강·일시 교체는 기존 담당자를 유지하세요.');
    }
    if(!saved.some(v=>v.state==='live')&&before.length)record(db,user,year,term,'before',before);
    record(db,user,year,term,'live',normalized);
    if(selected&&selected.size<proposal.length){
      let j=0;
      for(let i=0;i<proposal.length;i++)if(selected.has(i))proposal[i]=normalized[j++];
      const active=new Map(normalized.map(c=>[c.id,JSON.stringify(row(c))]));
      if(proposal.some(c=>!c.id||active.get(c.id)!==JSON.stringify(row(c))))
        record(db,user,year,term,'draft',proposal);
    }
    return {...result,confirmed:selected?.size??classes.length};
  }).immediate();
}
module.exports={migrate,history,review,apply};
