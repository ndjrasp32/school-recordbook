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
// Live snapshots store identifiers only. A private, unconfirmed draft may also
// carry the minimal matching hints needed to finish a review. No workbook bytes.
function draftRow(x){
  const ok=(v,n=100)=>typeof v==='string'&&v.length<=n;
  const list=(v,n,check)=>Array.isArray(v)&&v.length<=n&&v.every(check);
  const id=v=>ok(v,64);
  if(!Number.isInteger(x.grade)||x.grade<1||x.grade>12||
    (x.id&&!id(x.id))||!ok(x.code)||!ok(x.subject)||!id(x.teacher)||
    !list(x.students,500,id)||!ok(x.location||'')||!ok(x.slots||'',1000)||
    !list(x.missing||[],500,m=>m&&Number.isInteger(m.room)&&Number.isInteger(m.number)&&ok(m.name))||
    !list(x.candidate||[],500,id)||!list(x.groups||[],100,g=>ok(g,20)))
      reject(400,'수업반 검토 자료를 확인하세요.');
  const c=row(x);
  if(x.missing?.length)c.missing=x.missing.map(({room,number,name})=>({room,number,name}));
  if(x.candidate){c.candidate=x.candidate;c.groups=x.groups||[];}
  if(Number.isInteger(x.homeRoom))c.homeRoom=x.homeRoom;
  if(ok(x.rawTeacher,300))c.rawTeacher=x.rawTeacher;
  if(ok(x.rawSubject,300))c.rawSubject=x.rawSubject;
  for(const key of ['reviewTeacher','reviewRoster','omitted','needsReview'])if(x[key])c[key]=true;
  return c;
}
function pending(c){
  return c.reviewTeacher||c.reviewRoster||c.missing?.length||c.candidate||c.needsReview;
}
function row({id,grade,code,subject,slots,location,teacher,students}){
  return {id,grade,code,subject,slots,location,teacher,students:[...students].sort()};
}
function record(db,user,year,term,state,classes){
  // Only the latest working copy needs unresolved names. Live history is immutable.
  db.prepare("DELETE FROM timetable_versions WHERE year=? AND term=? AND state='draft'").run(year,term);
  db.prepare(`INSERT INTO timetable_versions(year,term,state,at,actor,size,snapshot)
    VALUES(?,?,?,?,?,?,?)`).run(year,term,state,new Date().toISOString(),user.id,classes.length,JSON.stringify(state==='draft'?classes.map(draftRow):classes.map(row)));
}
function review(db,user,seq,base){
  if(user.role!=='admin')reject(403,'관리자만 사용할 수 있습니다.');
  if(!Number.isSafeInteger(seq))reject(400,'시간표 버전을 선택하세요.');
  const item=db.prepare('SELECT term,state,snapshot FROM timetable_versions WHERE seq=? AND year=?').get(seq,base.year);
  if(!item)reject(409,'현재 학년도의 시간표를 선택하세요.');
  const current=base.classes.filter(c=>c.term===item.term),known=new Map(current.map(c=>[c.id,c]));
  const seen=new Set(),incoming=JSON.parse(item.snapshot).map(c=>{
    const old=known.get(c.id);
    if(old)seen.add(old.id);
    // No fuzzy matching on restore. A deleted course must never capture another course's records.
    return {...c,id:old?.id,term:item.term,source:true,restored:true,
      needsReview:!!c.needsReview||!!(c.id&&!old),
      rawTeacher:c.rawTeacher||'',rawSubject:c.rawSubject||c.subject,
      reviewTeacher:!!c.reviewTeacher||!!old&&old.teacher!==c.teacher,
      reviewRoster:!!c.reviewRoster||!!old&&JSON.stringify([...old.students].sort())!==JSON.stringify(c.students)};
  });
  audit(db,user.id,'시간표 버전 검토',String(seq),incoming.length);
  return {...base,term:item.term,restoring:seq,incoming:[...incoming,...current.filter(c=>!seen.has(c.id))]};
}
function discard(db,user,data,list){
  if(user.role!=='admin')reject(403,'관리자만 사용할 수 있습니다.');
  return db.transaction(()=>{
    const base=list(db,user);
    const v=base.versions.find(x=>x.term===data.term);
    if(!v||data.token!==base.token||v.state!=='draft'||data.seq!==v.seq||data.confirm!==true)
      reject(409,'검토 중인 배정안이 변경됐습니다. 새로고침하세요.');
    db.prepare("DELETE FROM timetable_versions WHERE year=? AND term=? AND state='draft'").run(base.year,data.term);
    audit(db,user.id,'미확정 배정안 삭제',base.year+'-'+data.term,v.size);
    return {ok:true};
  }).immediate();
}
function apply(db,user,data,list,commit){
  if(user.role!=='admin')reject(403,'관리자만 적용할 수 있습니다.');
  return db.transaction(()=>{
    const base=list(db,user),{term,year,classes,token,removed=[],mode='all'}=data;
    if(!['all','draft','partial'].includes(mode)||![1,2].includes(term)||!Array.isArray(classes)||classes.length>2000||
      !Array.isArray(removed)||classes.some(x=>!x||typeof x!=='object'))reject(400,'시간표와 확정 범위를 확인하세요.');
    if(year!==base.year||token!==base.token||data.confirm!==true||require('./year-cycle').waiting(db))reject(409,'명단이나 기존 배정이 변경됐습니다. 다시 대조하세요.');
    const before=base.classes.filter(c=>c.term===term);
    const saved=base.versions.filter(v=>v.term===term);
    const approved=data.handoffs;
    if(mode!=='all'&&removed.length)reject(409,'삭제 예약은 전체 확정에서만 적용할 수 있습니다.');
    // Unresolved rows remain private. Only the selected rows and retained
    // live assignments participate in the commit and its permission checks.
    const stable=new Set(before.map(c=>c.id)),seen=new Set();
    let members=0;
    for(const c of classes){
      if(c.id&&(!stable.has(c.id)||seen.has(c.id)))reject(409,'현재 학기의 수업반을 다시 대조하세요.');
      if(c.id)seen.add(c.id);
      members+=c.students?.length||0;
      if(members>60000)reject(400,'한 학기 수강 배정은 60,000건까지 가능합니다.');
    }
    if(mode!=='all'&&seen.size!==stable.size)reject(409,'기존 수업반은 유지한 채 검토해 주세요.');
    const proposal=mode==='all'?null:classes.map(draftRow);
    if(mode==='draft'){
      record(db,user,year,term,'draft',proposal);
      audit(db,user.id,'수업반 배정안 저장',year+'-'+term,proposal.length);
      return {draft:true,classes:proposal.length};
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
    if(live.some(pending))reject(409,'확인할 수업반은 편집을 마치거나 제외하고 확정하세요.');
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
      if(proposal.some(c=>pending(c)||!c.id||active.get(c.id)!==JSON.stringify(row(c))))
        record(db,user,year,term,'draft',proposal);
    }
    return {...result,confirmed:selected?.size??classes.length};
  }).immediate();
}
module.exports={migrate,history,review,discard,apply};
