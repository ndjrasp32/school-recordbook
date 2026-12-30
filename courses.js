'use strict';
const {randomUUID,createHash}=require('node:crypto');
const {reject,field}=require('./account-store');
const access=require('./access-control');
const timetable=require('./timetable');
const {structure}=require('./school-store');
const {studentInfo}=require('./report-access');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=(msg)=>reject(409,msg);
const sortIds=a=>[...a].sort();
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Physical classrooms are labels. Only this explicit join grants course membership.
// Never populate homerooms, staff_roles or school_rooms from a time slot.
function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS courses (
      id TEXT PRIMARY KEY, year INTEGER NOT NULL, term INTEGER NOT NULL CHECK(term IN (1,2)),
      grade INTEGER NOT NULL, subject TEXT NOT NULL, code TEXT NOT NULL, location TEXT NOT NULL,
      slots TEXT NOT NULL, teacher TEXT NOT NULL REFERENCES accounts(id), revision INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS courses_by_staff ON courses(year,teacher);
    CREATE TABLE IF NOT EXISTS course_members (
      course TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      student TEXT NOT NULL REFERENCES accounts(id), PRIMARY KEY(course,student)
    );
    CREATE TABLE IF NOT EXISTS course_programs (
      program TEXT PRIMARY KEY REFERENCES programs(id) ON DELETE CASCADE,
      course TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS course_work ON course_programs(course);
    CREATE TABLE IF NOT EXISTS course_notes (
      course TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE, student TEXT NOT NULL REFERENCES accounts(id),
      version INTEGER NOT NULL, body TEXT NOT NULL, editor TEXT NOT NULL REFERENCES accounts(id),
      updated TEXT NOT NULL, PRIMARY KEY(course,student,version)
    );
    CREATE TABLE IF NOT EXISTS course_drafts (
      course TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE, student TEXT NOT NULL REFERENCES accounts(id),
      body TEXT NOT NULL, editor TEXT NOT NULL REFERENCES accounts(id), updated TEXT NOT NULL, PRIMARY KEY(course,student)
    );
    PRAGMA user_version=13;
  `);
}
const current='(SELECT year FROM school_settings)';
function assigned(db,teacher) {
  return !!db.prepare('SELECT 1 FROM courses WHERE year='+current+' AND teacher=? LIMIT 1').get(teacher);
}
function directory(db) {
  const teachers=db.prepare(`SELECT id,name FROM accounts WHERE role='teacher' AND id NOT IN
    (SELECT account FROM account_holds) ORDER BY name,id`).all();
  const students=db.prepare(`SELECT a.id,a.name,r.grade,r.num AS room,p.number
    FROM accounts a JOIN memberships m ON m.account=a.id JOIN school_rooms r ON r.room=m.room
    JOIN student_profiles p ON p.account=a.id WHERE a.role='student' AND p.number IS NOT NULL
    AND a.id NOT IN (SELECT student FROM graduates) AND a.id NOT IN (SELECT account FROM account_holds)
    ORDER BY r.grade,r.num,p.number,a.id`).all();
  return {teachers,students};
}
function list(db,user) {
  const admin=user.role==='admin';
  if(!admin&&user.role!=='teacher')reject(403,'교사 또는 관리자만 사용할 수 있습니다.');
  const classes=db.prepare(`SELECT c.*, (SELECT count(*) FROM course_programs WHERE course=c.id) AS requests,
    (SELECT count(DISTINCT student) FROM course_notes WHERE course=c.id) AS saved,
    (SELECT count(*) FROM course_drafts WHERE course=c.id) AS drafts,
    (SELECT count(*) FROM former_course_members WHERE course=c.id) AS former
    FROM courses c WHERE c.year=${current} AND (? OR teacher=?) ORDER BY term,grade,subject,code,id`).all(+admin,user.id);
  const members=db.prepare(`SELECT m.student id,a.name,r.grade,r.num room,p.number,
    EXISTS(SELECT 1 FROM course_notes n WHERE n.student=m.student AND n.course=m.course) saved,
    EXISTS(SELECT 1 FROM account_holds h WHERE h.account=a.id) paused
    FROM course_members m JOIN accounts a ON a.id=m.student LEFT JOIN memberships x ON x.account=m.student
    LEFT JOIN school_rooms r ON r.room=x.room LEFT JOIN student_profiles p ON p.account=a.id
    WHERE m.course=? ORDER BY r.grade,r.num,p.number,a.id`);
  const requests=db.prepare(`SELECT p.id,p.title,p.day,
    (SELECT count(*) FROM program_steps s JOIN live_reports r ON r.activity=s.activity WHERE s.program=p.id AND r.status='submitted') waiting,
    (SELECT count(*) FROM program_steps s JOIN live_reports r ON r.activity=s.activity WHERE s.program=p.id AND r.status='approved') approved,
    (SELECT max(deadline) FROM program_steps s WHERE s.program=p.id) due
    FROM active_programs p JOIN course_programs x ON p.id=x.program WHERE x.course=? AND p.owner=? ORDER BY p.created DESC`);
  for(const row of classes) {
    const group=members.all(row.id);
    row.suspended=group.filter(r=>r.paused).length;
    row.students=admin?group.map(r=>r.id):group.filter(r=>!r.paused);
    if(!admin)row.saved=row.students.filter(r=>r.saved).length;
    if(!admin)row.work=requests.all(row.id,user.id);
  }
  const fy=structure(db);
  const result={classes,year:fy.year};
  if(admin){
    Object.assign(result,directory(db));
    result.versions=timetable.history(db,fy.year);
    result.token=digest([fy.revision,result]);
  }
  return result;
}
const subjectKey=s=>s.normalize('NFC').replace(/\s/g,'');
const ident=r=>JSON.stringify([r.term,r.grade,subjectKey(r.subject),r.code]);
function match(db,user,parsed) {
  if(user.role!=='admin')reject(403,'관리자만 사용할 수 있습니다.');
  const base=list(db,user);
  if(parsed.year!==base.year)fail('시간표는 '+parsed.year+'학년도입니다. 현재 시스템의 '+base.year+'학년도와 일치해야 합니다.');
  const index=new Map(),byName=new Map();
  const clean=s=>s.normalize('NFC').replace(/\s/g,'');
  for(const t of base.teachers){
    const k=clean(t.name);
    byName.set(k,byName.has(k)?null:t.id);
  }
  for(const a of base.students){
    const k=[a.grade,a.room,a.number,clean(a.name)].join('/');
    index.set(k,index.has(k)?null:a.id);
  }
  const currentClasses=base.classes.filter(x=>x.term===parsed.term);
  const old=new Map(currentClasses.map(x=>[ident(x),x]));
  const seen=new Set();
  const incoming=parsed.classes.map(x=>{
    const {rows,rawTeacher,rawSubject,matched,...c}=x;
    c.term=parsed.term;
    // Distinguish parallel sections even when their file names omit a suffix.
    const suffix=compactSuffix(rawSubject,c.subject);
    if(/^[A-Z]$/.test(c.code)&&suffix)c.code+=suffix;
    const prev=old.get(ident(c));
    if(prev&&!seen.has(prev.id)){
      c.id=prev.id;seen.add(prev.id);
      // An updated workbook may differ only in spacing. Keep the established
      // label (possibly already referenced by reports) for this same subject.
      c.subject=prev.subject;
      // After the initial match the schedule is only evidence of the section,
      // never a source of day-to-day room or period updates.
      c.slots=prev.slots;c.location=prev.location;
    }
    const teacher=matched?byName.get(clean(rawTeacher)):'';
    const students=[],missing=[];
    if(c.homeRoom){
      const home=base.students.filter(a=>a.grade===c.grade&&a.room===c.homeRoom).map(a=>a.id);
      const grouped=c.groups.length>0;
      if(grouped)c.candidate=home;
      else students.push(...home);
      // Keep a manually corrected roster in view, require an explicit
      // decision before replacing it with the current class membership.
      if(prev&&(grouped||!same(sortIds(prev.students),sortIds(home)))){
        c.candidate=home;
        students.splice(0,students.length,...prev.students);
      }
    }
    for(const [room,number,name] of rows){
      const id=index.get([c.grade,room,number,clean(name)].join('/'));
      if(id&&!students.includes(id))students.push(id);
      else missing.push({room,number,name});
    }
    if(c.id&&!c.homeRoom&&!same(sortIds(prev.students),sortIds(students)))c.reviewRoster=true;
    if(c.id&&teacher&&prev.teacher!==teacher)c.reviewTeacher=true;
    return {...c,teacher:teacher||'',students,missing,rawTeacher,rawSubject,matched,source:true};
  });
  return {...base,term:parsed.term,duplicates:parsed.duplicates,skipped:parsed.skipped,incoming:[...incoming,...currentClasses.filter(c=>!seen.has(c.id)).map(c=>({...c,omitted:true}))]};
}
function compactSuffix(raw,sub){
  const r=raw.replace(/\s/g,''),s=sub.replace(/\s/g,'');
  return r.startsWith(s)&&/^\d{1,2}$/.test(r.slice(s.length))?r.slice(s.length):'';
}
function own(db,user,id,student) {
  const row=user.role==='teacher' && db.prepare('SELECT * FROM courses WHERE year='+current+' AND teacher=? AND id=?').get(user.id,field(id,80));
  if(!row || (student!==undefined && !db.prepare('SELECT 1 FROM course_members WHERE course=? AND student=? AND student NOT IN (SELECT account FROM account_holds)').get(row.id,field(student,64))))
    reject(403,'현재 담당 수업반과 수강생만 선택할 수 있습니다.');
  return row;
}
function sync(db,old,next,archiveChanges) {
  if(old.teacher===next.teacher&&same(sortIds(old.students),next.students))return;
  const ids=db.prepare('SELECT program FROM course_programs WHERE course=?').all(old.id);
  const omitted=old.students.filter(id=>!next.students.includes(id));
  const leaving=new Set();
  for(const student of omitted){
    if(db.prepare('SELECT 1 FROM account_holds WHERE account=?').get(student)){
      leaving.add(student);
      require('./school-duty').archiveMember(db,old.id,student);
      continue;
    }
    const data=db.prepare(`SELECT 1 FROM course_notes WHERE course=? AND student=? UNION ALL
      SELECT 1 FROM course_drafts WHERE course=? AND student=? UNION ALL
      SELECT 1 FROM course_programs cp JOIN program_steps ps ON ps.program=cp.program
      WHERE cp.course=? AND (EXISTS(SELECT 1 FROM records WHERE student=? AND activity=ps.activity)
        OR EXISTS(SELECT 1 FROM assignment_files WHERE student=? AND activity=ps.activity)) LIMIT 1`)
      .get(old.id,student,old.id,student,old.id,student,student);
    const copies=require('./work-copy');
    if(data||copies.active(db,'course',old.id,student)||ids.some(({program})=>
      db.prepare('SELECT activity FROM program_steps WHERE program=?').all(program).some(({activity})=>copies.active(db,'report',activity,student))))
    {
      if(!archiveChanges)fail(old.subject+' '+old.code+' 수강생의 기존 자료를 이전 수강생 기록에 보관할지 확인하세요.');
      leaving.add(student);
      require('./school-duty').archiveMember(db,old.id,student);
    }
  }
  for(const {program} of ids){
    db.prepare('UPDATE programs SET owner=?,subject=?,capacity=?,grade=? WHERE id=?').run(next.teacher,next.subject,Math.max(1,next.students.length),next.grade,program);
    db.prepare('UPDATE activities SET owner=?,subject=? WHERE id IN (SELECT activity FROM program_steps WHERE program=?)').run(next.teacher,next.subject,program);
    for(const student of omitted)if(!leaving.has(student))db.prepare('DELETE FROM participants WHERE program=? AND student=?').run(program,student);
    // Enrolment after the request date must not create overdue earlier work.
    db.prepare('UPDATE programs SET capacity=max(1,(SELECT count(*) FROM participants WHERE program=?)) WHERE id=?').run(program,program);
  }
}
function publish(db,user,data){
  if(user.role!=='admin')reject(403,'관리자만 적용할 수 있습니다.');
  return timetable.apply(db,user,data,list,commit);
}
function commit(db,user,data,base,preview){
    const {term,classes}=data,normalized=[];
    if(![1,2].includes(term)||!Array.isArray(classes)||classes.length>2000)reject(400,'수업반과 학기를 확인하세요.');
    if(data.token!==base.token||data.year!==base.year)fail('명단이나 기존 배정이 변경됐습니다. 새로고침 후 다시 대조하세요.');
    if(data.confirm!==true)fail('검토한 수업반을 확인하세요.');
    const before=new Map(base.classes.filter(c=>c.term===term).map(c=>[c.id,c]));
    const staff=new Set(base.teachers.map(x=>x.id)), people=new Map(base.students.map(x=>[x.id,x.grade]));
    const identical=new Map(),stamps=new Set(),keys=new Set(),used=new Set(),counts=structure(db).counts;
    const put=db.prepare('INSERT INTO courses VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET grade=excluded.grade,subject=excluded.subject,code=excluded.code,location=excluded.location,slots=excluded.slots,teacher=excluded.teacher,revision=excluded.revision');
    const insert=db.prepare('INSERT INTO course_members VALUES (?,?)');
    let total=0;
    for(const x of classes){
      if(!x||typeof x!=='object')reject(400,'수업반 내용을 확인하세요.');
      const prev=x.id?before.get(field(x.id,80)):null;
      if(x.id&&(!prev||used.has(x.id)))fail('현재 학기의 수업반을 다시 확인하세요.');
      const c={id:prev?.id||randomUUID(),year:base.year,term,grade:x.grade,subject:field(x.subject,80),
        code:field(x.code,20).toUpperCase(),location:field(x.location??'',60,false),slots:field(x.slots??'',150,false).replace(/[,，\s]+/g,' '),teacher:field(x.teacher,64)};
      // A paused account in an untouched class must not block work in
      // another class. Only an exact carry-over is exempt from re-assignment.
      const fields=['grade','subject','code','location','slots','teacher'];
      if(!Array.isArray(x.students)||(!x.students.length&&!prev)||x.students.length>500||
         x.students.some(a=>typeof a!=='string')||new Set(x.students).size!==x.students.length)
        reject(400,c.subject+' 수강생의 학년, 중복, 계정 상태를 확인하세요.');
      if(!x.students.length&&data.archiveChanges!==true&&prev.students.some(id=>!db.prepare('SELECT 1 FROM account_holds WHERE account=?').get(id)))
        fail(c.subject+' '+c.code+' 수강생 전체 이동과 기존 자료 보관을 확인하세요.');
      c.students=sortIds(x.students);
      const unchanged=prev&&fields.every(k=>c[k]===prev[k])&&same(sortIds(prev.students),c.students);
      if(!Number.isInteger(c.grade)||!counts[c.grade-1]||!/^[A-Z가-힣0-9_-]+$/.test(c.code)||(!unchanged&&!staff.has(c.teacher)))reject(400,'수업반의 학년, 분반 기호, 교사를 확인하세요.');
      if(keys.has(ident(c)))fail(c.subject+' '+c.code+' 수업반이 중복됩니다. 분반 기호를 구분하세요.');
      keys.add(ident(c));used.add(c.id);
      if(!unchanged&&c.students.some(a=>people.get(a)!==c.grade))
        reject(400,c.subject+' '+c.code+' 수강생의 학년과 계정 상태를 확인하세요.');
      const group=JSON.stringify([c.grade,subjectKey(c.subject),c.teacher,c.students]);
      if(c.students.length&&identical.has(group)&&(!unchanged||!identical.get(group)))fail(c.subject+'의 담당 교사와 수강생이 같은 분반이 있습니다. 중복 수업반인지 확인하세요.');
      identical.set(group,!!unchanged);
      if(total+c.students.length>60000)reject(400,'한 학기 수강 배정은 60,000건까지 가능합니다.');
      // A timetable is an intake aid. Period overlap is not an enrolment rule.
      normalized.push(c);
      total+=c.students.length;
      if(unchanged)continue;
      const samePeople=prev&&prev.teacher===c.teacher&&same(sortIds(prev.students),c.students);
      if(samePeople&&prev.grade===c.grade&&prev.code===c.code&&prev.subject===c.subject){
        // Legacy files can still supply room/period metadata. Never rotate
        // edit revisions or rights for metadata alone.
        db.prepare('UPDATE courses SET location=?,slots=? WHERE id=?').run(c.location,c.slots,c.id);
        continue;
      }
      if(prev&&(prev.requests||prev.saved||prev.drafts||prev.former||require('./work-copy').active(db,'course',prev.id))&&(c.grade!==prev.grade||c.subject!==prev.subject))
        fail('수합을 시작한 수업반의 학년·과목은 바꿀 수 없습니다.');
      if(prev) {
        sync(db,prev,c,data.archiveChanges===true);
        const removed=prev.students.filter(id=>!c.students.includes(id));
        if(!preview&&removed.length)access.audit(db,user.id,'수강 명단 변경 · 이전 기록 보존',prev.id,removed.length);
        if(!preview&&prev.teacher!==c.teacher)access.audit(db,user.id,'수업반 정식 인계',JSON.stringify([prev.id,prev.teacher,c.teacher]),c.students.length);
        if(prev.teacher!==c.teacher)stamps.add(prev.teacher);
        const remain=new Set(c.students);
        for(const id of prev.students)if(!remain.has(id))stamps.add(id);
      }
      put.run(c.id,c.year,c.term,c.grade,c.subject,c.code,c.location,c.slots,c.teacher,(prev?.revision||0)+1);
      db.prepare('DELETE FROM course_members WHERE course=?').run(c.id);
      if(prev?.former)db.prepare('DELETE FROM former_course_members WHERE course=? AND student IN (SELECT value FROM json_each(?))').run(c.id,JSON.stringify(c.students));
      for(const id of c.students)insert.run(c.id,id);
      if(!samePeople)stamps.add(c.teacher);
      const existing=new Set(prev?.students);
      for(const id of c.students)if(!existing.has(id))stamps.add(id);
    }
    for(const prev of before.values())if(!used.has(prev.id)){
      if(prev.requests||prev.saved||prev.drafts||prev.former||require('./work-copy').active(db,'course',prev.id))fail('자료 수합 또는 저장 기록이 있는 수업반은 삭제할 수 없습니다.');
      if(!Array.isArray(data.removed)||!data.removed.includes(prev.id))fail('삭제할 수업반을 확인하세요.');
      db.prepare('DELETE FROM courses WHERE id=?').run(prev.id);
      for(const id of [prev.teacher,...prev.students])stamps.add(id);
    }
    for(const id of stamps)access.invalidate(db,id);
    access.audit(db,user.id,'교과 수업반 적용',base.year+'-'+term+' / '+classes.length+'반',total);
    return {classes:classes.length,total,normalized};
}

function request(db,user,data,create) {
  const c=own(db,user,data.course);
  if(data.revision!==c.revision)fail('배정이 변경됐습니다. 내 수업을 새로고침하세요.');
  const students=db.prepare(`SELECT cm.student id, r.grade, h.account paused FROM course_members cm
    LEFT JOIN memberships m ON m.account=cm.student LEFT JOIN school_rooms r ON r.room=m.room
    LEFT JOIN account_holds h ON h.account=cm.student WHERE cm.course=? AND h.account IS NULL`).all(c.id);
  if(!students.length)fail('현재 수강 중인 학생이 없습니다. 수강 명단을 확인하세요.');
  if(students.some(r=>r.grade!==c.grade))fail('수강생의 학년이나 계정 상태가 바뀌었습니다. 관리자에게 명단 확인을 요청하세요.');
  if(data.students!==undefined)reject(400,'수강생은 관리자가 지정한 수업반 명단을 사용합니다.');
  const result=create(db,user,{...data,title:c.subject+' '+c.code+' · '+field(data.title,100),subject:c.subject,
    category:'교과세특',categories:undefined,mode:'direct',grade:c.grade,capacity:students.length,students:students.map(s=>s.id)},true);
  db.prepare('INSERT INTO course_programs VALUES (?,?)').run(result.id,c.id);
  access.audit(db,user.id,'교과세특 수합 요청',c.id,students.length);
  return result;
}
// Return a byte budget only. Never expose another teacher's records.
function writingBudget(db,c,student) {
  const groupOf=s=>s.normalize('NFKC').replace(/\s/g,'').match(/^(공통국어|공통수학|공통영어|통합사회|통합과학|한국사|과학탐구실험)[12]$/)?.[1];
  const group=groupOf(c.subject),paired=!!group&&c.year>=2026&&(c.year>2026||c.grade<=2);
  let used=0;
  if(paired) {
    const others=db.prepare(`SELECT c.subject,length(cast(n.body as blob)) bytes
      FROM course_notes n JOIN courses c ON c.id=n.course
      WHERE n.student=? AND c.year=? AND c.grade=? AND c.id<>?
        AND EXISTS(SELECT 1 FROM course_members m WHERE m.course=c.id AND m.student=n.student)
      AND n.version=(SELECT max(v.version) FROM course_notes v WHERE v.course=n.course AND v.student=n.student)`)
      .all(student,c.year,c.grade,c.id);
    for(const r of others)if(groupOf(r.subject)===group)used+=r.bytes;
  }
  return {limit:Math.max(0,1500-used),used,paired};
}
function evidence(db,user,data) {
  const student=field(data.student,64),c=own(db,user,data.course,student);
  const reports=db.prepare(`SELECT r.*,a.title,a.day,a.subject,ps.program,ps.position,ps.label AS stepLabel,ps.fileMode
    FROM course_programs cp JOIN submission_steps ps ON ps.program=cp.program
    JOIN active_activities a ON a.id=ps.activity JOIN records r ON r.activity=a.id
    JOIN participants p ON p.program=ps.program AND p.student=r.student AND p.state='accepted'
    WHERE cp.course=? AND a.owner=? AND a.category='교과세특' AND r.student=? AND r.status='approved'
    ORDER BY a.day,ps.program,ps.position`).all(c.id,user.id,student);
  require('./report-forms').populate(db,reports);
  require('./assignments').populate(db,reports);
  const history=db.prepare('SELECT version,body,updated FROM course_notes WHERE course=? AND student=? ORDER BY version DESC').all(c.id,student);
  const draft=db.prepare('SELECT body,updated FROM course_drafts WHERE course=? AND student=?').get(c.id,student);
  return {course:c,student:studentInfo(db,student),reports,history,draft,budget:writingBudget(db,c,student)};
}
function save(db,user,data){
  const student=field(data.student,64),c=own(db,user,data.course,student),body=field(data.body,6000).replace(/\r\n?/g,'\n');
  const version=db.prepare('SELECT coalesce(max(version),0) v FROM course_notes WHERE course=? AND student=?').get(c.id,student).v;
  if(version!==data.version||c.revision!==data.revision)fail('수업반이나 저장본이 변경됐습니다. 다시 확인하세요.');
  const budget=writingBudget(db,c,student),bytes=Buffer.byteLength(body);
  if(bytes>budget.limit)reject(400,'교과세특 '+(budget.paired?'공통과목 1·2 합산 ':'')+'한도는 1,500바이트입니다. 현재 수업에서 '+budget.limit+'바이트까지 쓸 수 있습니다. '+(bytes-budget.limit)+'바이트를 줄여 주세요.');
  db.prepare('INSERT INTO course_notes VALUES (?,?,?,?,?,?)').run(c.id,student,version+1,body,user.id,new Date().toISOString());
  db.prepare("DELETE FROM writing_drafts WHERE account=? AND student=? AND kind='course' AND entry=?").run(user.id,student,c.id);
  access.audit(db,user.id,'교과세특 저장',c.id);
  return {version:version+1};
}
function formerWork(db,user,data){
  const c=own(db,user,data.course);
  const students=db.prepare(`SELECT f.student,a.name,f.room,f.number,
    (SELECT body FROM course_notes WHERE course=f.course AND student=f.student ORDER BY version DESC LIMIT 1) body
    FROM former_course_members f JOIN accounts a ON a.id=f.student WHERE f.course=? ORDER BY f.room,f.number`).all(c.id);
  const reports=db.prepare(`SELECT r.student,r.status,r.activity,r.doing,r.learning,r.next,r.feedback,a.title,a.day
    FROM former_course_members f JOIN course_programs cp ON cp.course=f.course
    JOIN submission_steps ps ON ps.program=cp.program JOIN active_activities a ON a.id=ps.activity
    JOIN records r ON r.activity=a.id AND r.student=f.student
    WHERE f.course=? AND a.owner=? AND r.status!='draft' ORDER BY a.day,ps.position`).all(c.id,user.id);
  require('./report-forms').populate(db,reports);
  require('./assignments').populate(db,reports);
  access.audit(db,user.id,'이전 수강생 기록 조회',c.id,students.length);
  return {students:students.map(s=>({...s,reports:reports.filter(r=>r.student===s.student)}))};
}
function exportRows(db,user,data){
  const c=own(db,user,data.course);
  const rows=db.prepare(`SELECT m.room,p.number,a.id,a.name,n.body FROM course_members cm
    JOIN accounts a ON cm.student=a.id LEFT JOIN memberships m ON m.account=a.id LEFT JOIN student_profiles p ON p.account=a.id
    LEFT JOIN course_notes n ON n.course=cm.course AND n.student=cm.student AND n.version=(
      SELECT max(version) FROM course_notes WHERE course=cm.course AND student=cm.student)
    WHERE cm.course=? AND cm.student NOT IN (SELECT account FROM account_holds) ORDER BY m.room,p.number`).all(c.id);
  access.audit(db,user.id,'교과세특 내려받기',c.id,rows.length);
  return {rows:[['학년도','학기','과목','분반','수업 장소','소속 학급','번호','아이디','이름','교과세특'],
    ...rows.map(r=>[c.year,c.term,c.subject,c.code,c.location,r.room,r.number,r.id,r.name,r.body])]};
}
// A generated draft never updates the reviewed record. Keep only the most recent
// draft, and reject late results after a reassignment or academic-year rollover.
function rememberDraft(db,user,job,text){
  const c=own(db,user,job.course,job.student);
  if(c.revision!==job.revision||db.prepare('SELECT 1 FROM account_holds WHERE account=?').get(user.id))
    fail('배정이 변경되어 초안을 저장하지 않았습니다.');
  db.prepare(`INSERT INTO course_drafts VALUES (?,?,?,?,?) ON CONFLICT(course,student)
    DO UPDATE SET body=excluded.body,editor=excluded.editor,updated=excluded.updated`)
    .run(c.id,job.student,text,user.id,new Date().toISOString());
}
function gradeView(db,user,data){
  const student=field(data.student,64);
  const {lead,row}=require('./report-access').staffAccess(db,user.id,student);
  if(user.role!=='teacher'||!lead)reject(403,'담당 학년의 학년부장만 조회할 수 있습니다.');
  const classes=db.prepare(`SELECT c.id,c.term,c.subject,c.code,c.location,t.name AS teacher,m.former,
    n.body,n.updated,d.body AS draft,d.updated AS generated
    FROM (SELECT course,student,0 AS former FROM course_members
      UNION ALL SELECT course,student,1 FROM former_course_members) m
    JOIN courses c ON c.id=m.course JOIN accounts t ON t.id=c.teacher
    LEFT JOIN course_notes n ON n.course=c.id AND n.student=m.student AND n.version=(
      SELECT max(version) FROM course_notes WHERE course=c.id AND student=m.student)
    LEFT JOIN course_drafts d ON d.course=c.id AND d.student=m.student
    WHERE m.student=? AND c.year=${current} AND c.grade=? ORDER BY c.subject,c.term,c.code`).all(student,row.grade);
  // Include earlier subject activities that predate section-based collection.
  const reports=db.prepare(`SELECT r.*,a.title,a.day,a.subject,t.name AS teacher,cp.course,ps.label AS stepLabel,ps.fileMode
    FROM records r JOIN active_activities a ON a.id=r.activity JOIN accounts t ON t.id=a.owner
    LEFT JOIN submission_steps ps ON ps.activity=a.id LEFT JOIN course_programs cp ON cp.program=ps.program
    WHERE r.student=? AND a.category='교과세특' AND r.status!='draft' ORDER BY a.day DESC,ps.position DESC`)
    .all(student).filter(r=>!r.course||classes.some(c=>c.id===r.course));
  require('./report-forms').populate(db,reports);
  require('./assignments').populate(db,reports);
  const tasks=db.prepare(`SELECT p.title,p.day,p.guide,ps.label,ps.deadline,ps.activity
    FROM course_programs cp JOIN active_programs p ON cp.program=p.id JOIN submission_steps ps ON ps.program=p.id
    JOIN participants m ON m.program=p.id AND m.student=? AND m.state='accepted'
    WHERE cp.course=? ORDER BY p.day DESC,p.id,ps.position`);
  for(const c of classes){
    c.reports=reports.filter(r=>r.course===c.id);
    c.tasks=tasks.all(student,c.id).map(t=>({...t,questions:require('./report-forms').questions(db,t.activity).map(q=>q.label)}));
  }
  for(const r of reports.filter(r=>!r.course)){
    let c=classes.find(c=>c.legacy&&c.subject===(r.subject||'과목 미지정')&&c.teacher===r.teacher);
    if(!c)classes.push(c={subject:r.subject||'과목 미지정',teacher:r.teacher,legacy:true,reports:[]});
    c.reports.push(r);
  }
  access.audit(db,user.id,'학년 교과세특 조회',student,reports.length);
  return {classes};
}
module.exports={formerWork,rememberDraft,gradeView,migrate,assigned,list,match,own,publish,request,evidence,save,exportRows};
