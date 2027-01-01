'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { reject, field, subjectsOf } = require('./account-store');
const { structure, writeRooms, roles, yearSpan } = require('./school-store');
const { studentInfo, staffAccess, reportAccess, kstMinute } = require('./report-access');
const assignments = require('./assignments');
const forms = require('./report-forms');

const areas = ['자율활동','진로활동','행동특성 및 종합의견'];
const categories = [...areas,'기타','교과세특'];
// The existing category column is also printed on rosters and exported to CSV.
// Only fixed labels in canonical order can be combined. No parsing of free text.
const separator=' · ';
function categoryOf(data,allowed=categories) {
  const chosen=data.categories===undefined?[data.category]:data.categories;
  if (!Array.isArray(chosen)||!chosen.length||chosen.length>areas.length||
      new Set(chosen).size!==chosen.length||chosen.some(v=>!allowed.includes(v))||
      (chosen.length>1&&chosen.some(v=>!areas.includes(v)))) reject(400,'학생부 영역을 선택하세요. 기타와 교과세특은 각각 단독으로 선택합니다.');
  return categories.filter(a=>chosen.includes(a)).join(separator);
}

// Register a year only after checking its high school handbook. A later
// edition must never silently become the rule for an earlier school year.
const handbooks=[
  {year:2026,page:208,limits:{'자율활동':1500,'진로활동':1500,'행동특성 및 종합의견':900}}
];
function recordRulesFor(schoolYear) {
  const edition=handbooks.findLast(row=>row.year<=schoolYear)||handbooks[0];
  return {...edition,schoolYear,provisional:edition.year!==schoolYear};
}
function activeRules(db) {
  return recordRulesFor(db.prepare('SELECT year FROM school_settings').get().year);
}
function sectionBody(db,value,area) {
  const text=field(value,6000).replace(/\r\n?/g,'\n');
  const max=activeRules(db).limits[area],used=Buffer.byteLength(text,'utf8');
  if (used>max) reject(400,area+'의 한도는 '+max+'바이트입니다. '+(used-max)+'바이트를 줄여 주세요.');
  return text;
}

function requireRole(user, role) {
  if (user.role!==role) reject(403,'이 작업을 수행할 권한이 없습니다.');
}

function checkDate(day, from, until) {
  if (typeof day!=='string' || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0,10)!==day || day<from || day>=until)
    reject(400,'해당 학년도 안의 날짜를 선택하세요.');
}

function deadline(value) {
  if (typeof value!=='string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))
    reject(400,'마감 일시를 확인하세요.');
  checkDate(value.slice(0,10),'2000-01-01','2200-01-01');
  return value;
}

function configure(db, data) {
  const {counts,year} = data;
  if (!Array.isArray(counts) || counts.length<1 || counts.length>12 ||
      counts.some(n=>!Number.isInteger(n)||n<1||n>99) || !Number.isInteger(year) || year<2000 || year>2198)
    reject(400,'학년도와 학년별 학급 수를 확인하세요.');
  const old=structure(db);
  if (data.revision!==old.revision) reject(409,'다른 화면에서 학급 구성이 변경되었습니다.');
  if (db.prepare('SELECT 1 FROM next_placements LIMIT 1').get())
    reject(409,'저장한 반배정안을 먼저 확정하거나 비워 주세요.');
  if (year!==old.year && db.prepare('SELECT 1 FROM annual_closures LIMIT 1').get())
    reject(409,'입학·진급 메뉴에서 다음 학년도로 전환하세요.');
  if (year!==old.year && db.prepare(`SELECT 1 FROM activities UNION ALL SELECT 1 FROM observations
    UNION ALL SELECT 1 FROM student_sections UNION ALL SELECT 1 FROM courses LIMIT 1`).get()) reject(409,'활동이나 학생부가 있는 학년도는 변경할 수 없습니다.');
  const used = db.prepare(`SELECT room FROM memberships UNION SELECT scope FROM staff_roles WHERE kind='home'
    UNION SELECT room FROM current_activities`).all();
  const next=new Set(counts.flatMap((n,g)=>Array.from({length:n},(_,i)=>(g+1)+'학년 '+(i+1)+'반')));
  const prior=new Set(old.rooms.map(r=>r.room));
  if (used.some(r=>prior.has(r.room) && !next.has(r.room)) ||
    db.prepare("SELECT 1 FROM staff_roles WHERE kind='lead' AND CAST(scope AS INTEGER)>?").get(counts.length) ||
    db.prepare('SELECT 1 FROM current_programs WHERE grade>?').get(counts.length))
    reject(409,'사용 중인 학급이나 학년은 줄일 수 없습니다. 배정과 활동을 먼저 확인하세요.');
  writeRooms(db,counts);
  db.prepare('UPDATE school_settings SET year=?,revision=revision+1').run(year);
}

function assign(db, data) {
  const id=field(data.teacher,64);
  if (!db.prepare("SELECT 1 FROM accounts WHERE id=? AND role='teacher'").get(id)) reject(404,'교사 계정을 선택하세요.');
  const current=roles(db,id);
  if (!data.previous || ['home','lead'].some(k=>JSON.stringify(data.previous[k])!==JSON.stringify(current[k])))
    reject(409,'권한이 변경되었습니다. 새로고침해 주세요.');
  const school=structure(db);
  if (!Array.isArray(data.home) || !Array.isArray(data.lead) ||
    data.home.some(s=>!school.rooms.some(r=>r.room===s)) || data.lead.some(g=>!Number.isInteger(g)||g<1||g>school.counts.length))
    reject(400,'지정할 학년과 학급을 확인하세요.');
  if (db.prepare('SELECT 1 FROM account_holds WHERE account=?').get(id)) reject(409,'사용 중인 교사만 배정할 수 있습니다.');
  for (const room of new Set(data.home)) {
    if (current.home.includes(room)) continue;
    const previous=db.prepare("SELECT teacher FROM staff_roles WHERE kind='home' AND scope=? ORDER BY teacher").all(room).map(r=>r.teacher);
    const choice=data.overlap?.[room];
    if(!previous.length && !choice) continue;
    if(!['share','replace'].includes(choice?.mode)||JSON.stringify(previous)!==JSON.stringify(choice.previous))
      reject(409,'현재 담임과 교체 또는 공동 배정 여부를 확인하세요.');
    if(choice.mode==='replace')for(const prior of previous)require('./school-duty').remove(db,prior,'home',room);
  }
  for(const kind of ['home','lead'])for(const scope of current[kind])if(!data[kind].includes(scope))
    require('./school-duty').remove(db,id,kind,String(scope));
  db.prepare('DELETE FROM staff_roles WHERE teacher=?').run(id);
  const put=db.prepare('INSERT INTO staff_roles VALUES (?,?,?)');
  for (const kind of ['home','lead']) for (const scope of new Set(data[kind])) put.run(id,kind,String(scope));
}

function gradeRoster(db,grade){
  if(!Number.isInteger(grade)||grade<1||grade>structure(db).counts.length)reject(400,'대상 학년을 지정하세요.');
  const rows=db.prepare(`SELECT a.id,a.name,m.room,p.number,c.grade FROM school_rooms c
    JOIN memberships m ON m.room=c.room JOIN accounts a ON a.id=m.account
    LEFT JOIN student_profiles p ON p.account=a.id WHERE c.grade=? AND a.role='student'
    AND NOT EXISTS(SELECT 1 FROM account_holds h WHERE h.account=a.id)
    ORDER BY c.num,p.number,a.id LIMIT 10001`).all(grade);
  if(rows.length>10000)reject(400,'한 활동의 최대 인원은 10,000명입니다. 활동을 나눠 개설하세요.');
  return rows;
}
// The HTTP handlers already hold BEGIN IMMEDIATE. A receipt and all of its
// activity, roster, form and audit writes must commit (or roll back) together.
// This optional index is created on first use. No older records are rewritten.
function createOnce(db,user,kind,data,createEntry) {
  if(data.requestId===undefined)return createEntry(); // Older clients.
  if(typeof data.requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.requestId))
    reject(400,'개설 요청을 확인할 수 없습니다. 화면을 다시 열어 주세요.');
  const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const key=digest([user.id,kind,data.requestId]);
  const fingerprint=digest(data);
  db.exec(`CREATE TABLE IF NOT EXISTS creation_receipts(
    request TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
    program TEXT REFERENCES programs(id) ON DELETE CASCADE,
    activity TEXT REFERENCES activities(id) ON DELETE CASCADE,
    CHECK ((program IS NULL) != (activity IS NULL))
  ) WITHOUT ROWID`);
  const receipt=db.prepare('SELECT * FROM creation_receipts WHERE request=?').get(key);
  if(receipt){
    if(receipt.fingerprint!==fingerprint)
      reject(409,'이 화면에서 이미 개설한 활동이 있습니다. 활동 목록에서 확인한 뒤 수정하세요.');
    const id=receipt.program||receipt.activity;
    const active=receipt.program
      ?db.prepare('SELECT 1 FROM active_programs WHERE id=? AND owner=?').get(id,user.id)
      :db.prepare(`SELECT 1 FROM active_activities a JOIN memberships m ON m.account=a.owner AND m.room=a.room
          WHERE a.id=? AND a.owner=?`).get(id,user.id);
    if(!active)reject(409,'이미 처리한 활동입니다. 담당 변경 여부와 활동 휴지통을 확인하세요.');
    if(kind==='course-request'&&!db.prepare(`SELECT 1 FROM course_programs cp JOIN courses c ON c.id=cp.course
        WHERE cp.program=? AND c.id=? AND c.teacher=? AND c.revision=?`).get(id,data.course,user.id,data.revision))
      reject(409,'수업반 배정이 변경됐습니다. 내 수업을 새로고침하세요.');
    return {ok:true,id,replayed:true};
  }
  const result=createEntry(),classwork=kind==='classwork';
  db.prepare('INSERT INTO creation_receipts(request,fingerprint,program,activity) VALUES (?,?,?,?)')
    .run(key,fingerprint,classwork?null:result.id,classwork?result.id:null);
  return result;
}

function create(db, user, data, course=false) {
  const {grade,mode,capacity,day,steps}=data;
  const category=categoryOf(data);
  if(!course&&category==='교과세특')reject(403,'내 수업 · 교과세특에서 배정된 수업반을 선택하세요.');
  const school=structure(db);
  const title=field(data.title,160), guide=field(data.guide,4000), subject=field(data.subject??'',80,false);
  checkDate(day,school.from,school.until);
  if (!course && subject && !subjectsOf(db,user.id).includes(subject)) reject(400,'기록 영역 또는 담당 교과목을 확인하세요.');
  if (!Number.isInteger(grade)||grade<0||grade>school.counts.length||!['direct','first','select'].includes(mode))
    reject(400,'참여 대상과 모집 방식을 확인하세요.');
  if (!Number.isInteger(capacity)||capacity<1||capacity>10000) reject(400,'정원은 1~10,000명입니다.');
  if(data.wholeGrade===true){
    const ids=new Set(Array.isArray(data.students)?data.students:[]);
    const rows=gradeRoster(db,grade);
    if(course||mode!=='direct'||!rows.length||ids.size!==rows.length||rows.some(r=>!ids.has(r.id)))
      reject(409,'학년 명단이 바뀌었습니다. 참여자 모집에서 학년 전체를 다시 선택하세요.');
  }
  const closes=mode==='direct'?'':deadline(data.closes);
  if (closes && (closes<kstMinute()||closes.slice(0,10)>=school.until)) reject(400,'신청 마감을 현재 이후로 지정하세요.');
  if (!Array.isArray(steps)||steps.length<1||steps.length>21) reject(400,'중간 보고는 0~20회, 최종 보고는 1회입니다.');
  const fileMode=data.fileMode===undefined?'optional':data.fileMode;
  if (!['none','optional','required'].includes(fileMode)) reject(400,'최종 보고서 첨부 방식을 확인하세요.');
  const questions=forms.normalize(data.questions,steps.length);
  const id=randomUUID();
  db.prepare('INSERT INTO programs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id,user.id,title,category,subject,day,guide,grade,mode,capacity,closes,new Date().toISOString());
  if (mode!=='direct') db.prepare('INSERT INTO recruitments(program) VALUES(?)').run(id);
  const add=db.prepare('INSERT INTO activities(id,owner,room,title,category,day,guide,subject) VALUES (?,?,?,?,?,?,?,?)');
  const step=db.prepare('INSERT INTO program_steps VALUES (?,?,?,?,?)');
  let prior=closes;
  steps.forEach((s,i)=>{
    const due=deadline(s?.deadline);
    if (due<kstMinute() || due<=prior || due.slice(0,10)<day || due.slice(0,10)>=school.until)
      reject(400,'보고 기한은 활동일 이후, 신청 마감과 이전 회차보다 늦게 학년도 안에서 설정하세요.');
    prior=due;
    const label=i===steps.length-1?'최종 보고':'중간 보고 '+(i+1)+'차';
    const uuid=randomUUID();
    add.run(uuid,user.id,grade?grade+'학년':'전교',title+' · '+label,category,day,guide,subject);
    step.run(uuid,id,i+1,label,due);
    if (i===steps.length-1 && fileMode!=='optional')
      db.prepare('INSERT INTO final_file_rules VALUES (?,?)').run(uuid,fileMode);
    forms.install(db,uuid,questions,i+1,steps.length);
  });
  if (data.students?.length) {
    if (mode!=='direct') reject(400,'신청 모집은 신청 명단에서 참여자를 확정하세요.');
    enroll(db, user, {program:id,students:data.students,action:'add'});
  }
  return {id};
}

function ownProgram(db,user,id) {
  const row=db.prepare('SELECT *, (SELECT course FROM course_programs WHERE program=active_programs.id) AS course FROM active_programs WHERE id=? AND owner=?').get(field(id,80),user.id);
  if (!row) reject(404,'운영 중인 활동을 찾을 수 없습니다.');
  return row;
}

function enrollee(db,p,id) {
  const student=studentInfo(db,id);
  if (!student || (p.grade && p.grade!==student.grade)) reject(400,'참여 대상에 맞는 학생을 선택하세요.');
  if (db.prepare('SELECT 1 FROM account_holds WHERE account=?').get(id))
    reject(409,'사용 중지된 학생이 있습니다. 참여 명단에서 제외하거나 관리자에게 계정 상태를 확인하세요.');
}

// A candidate is never an accepted participant. Only launch() can publish
// an application-based roster. The journal serializes these writes.
function enroll(db,user,data) {
  const applying=data.action==='apply';
  const p=applying ? db.prepare("SELECT * FROM active_programs WHERE id=? AND mode!='direct'").get(field(data.program,80))
    : ownProgram(db,user,data.program);
  if (!p) reject(404,'모집 활동을 찾을 수 없습니다.');
  if(p.course)reject(403,'수업반 명단은 관리자가 교과 수업반에서 변경합니다.');
  const ids=applying?[user.id]:data.students;
  if (!Array.isArray(ids)||!ids.length||ids.length>10000) reject(400,'학생을 선택하세요.');
  if (applying && kstMinute()>p.closes) reject(409,'신청 기한이 지났습니다.');
  const direct=p.mode==='direct';
  if (!direct && !db.prepare("UPDATE recruitments SET revision=revision+1 WHERE program=? AND started=''").run(p.id).changes)
    reject(409,'명단이 확정되어 모집이 종료되었습니다.');
  let used=direct?db.prepare("SELECT count(*) n FROM live_participants WHERE program=?").get(p.id).n:
    db.prepare('SELECT count(*) n FROM candidates WHERE program=?').get(p.id).n;
  const find=db.prepare('SELECT state FROM participants WHERE program=? AND student=?');
  const insert=db.prepare('INSERT INTO participants VALUES (?,?,?,?)');
  const change=db.prepare('UPDATE participants SET state=? WHERE program=? AND student=?');
  const choose=db.prepare('INSERT OR IGNORE INTO candidates VALUES (?,?)');
  const drop=db.prepare('DELETE FROM candidates WHERE program=? AND student=?');
  for (const value of new Set(ids)) {
    const id=field(value,64);
    const old=find.get(p.id,id);
    if (applying || data.action==='add') {
      enrollee(db,p,id);
      if(direct&&old?.state==='pending'){
        if(++used>p.capacity)reject(409,'모집 정원이 찼습니다.');
        change.run('accepted',p.id,id);continue;
      }
      if (old) reject(409,'이미 신청하거나 등록한 학생입니다.');
      insert.run(p.id,id,direct?'accepted':'pending',new Date().toISOString());
      if (direct) used++;
      else if (!applying||p.mode==='first') used+=choose.run(p.id,id).changes;
    } else if (direct && data.action==='remove' && old?.state==='accepted') {
      if (db.prepare(`SELECT 1 FROM program_steps s JOIN records r ON r.activity=s.activity
        WHERE s.program=? AND r.student=?`).get(p.id,id)) reject(409,'작성한 보고서가 있어 제외할 수 없습니다.');
      db.prepare('DELETE FROM participants WHERE program=? AND student=?').run(p.id,id);
    } else if (!direct && old && ['accept','reject'].includes(data.action)) {
      if (data.action==='accept') {
        enrollee(db,p,id);
        used+=choose.run(p.id,id).changes;
        change.run('pending',p.id,id);
      } else {
        used-=drop.run(p.id,id).changes;
        change.run('rejected',p.id,id);
      }
    } else reject(409,'신청 명단을 다시 확인하세요.');
    if (used>p.capacity) reject(409,'모집 정원이 찼습니다.');
  }
}

function launch(db,user,data) {
  const p=ownProgram(db,user,data.program);
  const recruitment=db.prepare('SELECT * FROM recruitments WHERE program=?').get(p.id);
  if (!recruitment||recruitment.started||data.revision!==recruitment.revision)
    reject(409,'신청 명단이 변경되었거나 이미 시작했습니다. 최신 명단을 다시 확인하세요.');
  const chosen=db.prepare('SELECT student FROM candidates WHERE program=?').all(p.id);
  if (!chosen.length||chosen.length>p.capacity) reject(409,'정원 안에서 한 명 이상을 선택하세요.');
  for (const row of chosen) enrollee(db,p,row.student);
  db.prepare(`UPDATE participants SET state=CASE WHEN student IN
    (SELECT student FROM candidates WHERE program=?) THEN 'accepted' ELSE 'rejected' END WHERE program=?`).run(p.id,p.id);
  db.prepare('UPDATE recruitments SET started=?,revision=revision+1 WHERE program=?').run(new Date().toISOString(),p.id);
  db.prepare('DELETE FROM candidates WHERE program=?').run(p.id);
  return {started:true,count:chosen.length};
}

function listPrograms(db,user,discover=false) {
  const common=`SELECT p.*,t.name AS teacher,
    (SELECT count(*) FROM live_participants WHERE program=p.id) AS enrolled,
    (SELECT count(*) FROM program_steps WHERE program=p.id) AS rounds,
    (SELECT max(deadline) FROM program_steps WHERE program=p.id) AS finalDue`;
  if (user.role==='teacher') return db.prepare(common+`,
    (SELECT count(*) FROM participants WHERE program=p.id AND state='pending' AND p.mode!='direct') AS pending,
    EXISTS(SELECT 1 FROM recruitments WHERE program=p.id AND started='') AS recruiting,
    (SELECT count(*) FROM candidates WHERE program=p.id) AS shortlisted,
    (SELECT count(*) FROM program_steps s JOIN live_reports r ON r.activity=s.activity
      WHERE s.program=p.id AND r.status='submitted') AS waiting
    FROM active_programs p JOIN accounts t ON t.id=p.owner WHERE p.owner=? ORDER BY p.created DESC,p.id`).all(user.id);
  requireRole(user,'student');
  if (!discover) return db.prepare(common+`,m.state FROM live_participants m JOIN active_programs p ON p.id=m.program
    JOIN accounts t ON t.id=p.owner WHERE m.student=? AND m.state='accepted'
    ORDER BY p.created DESC,p.id`).all(user.id);
  // Recruitment notices have a separate, limited projection. Neither an
  // application nor a provisional choice exposes report deadlines or forms.
  return db.prepare(`SELECT p.id,p.title,p.guide,p.category,p.subject,p.day,p.grade,p.mode,p.capacity,p.closes,
    t.name teacher,CASE WHEN q.started='' AND m.state IS NOT NULL THEN 'pending' ELSE m.state END state,
    CASE WHEN p.mode='first' AND q.started='' THEN (SELECT count(*) FROM candidates WHERE program=p.id) END reserved
    FROM active_programs p JOIN accounts t ON t.id=p.owner JOIN recruitments q ON q.program=p.id
    LEFT JOIN participants m ON m.program=p.id AND m.student=?
    WHERE m.state IS NOT NULL OR (q.started='' AND (p.grade=0 OR p.grade=?) AND p.closes>=?)
    ORDER BY p.created DESC,p.id`).all(user.id,studentInfo(db,user.id)?.grade??0,kstMinute());
}

function detail(db,user,id) {
  const program=ownProgram(db,user,id);
  const recruitment=db.prepare('SELECT started,revision FROM recruitments WHERE program=?').get(id);
  const students=db.prepare(`SELECT p.student AS id,s.name,m.room,sp.number,p.applied,p.state,
    EXISTS(SELECT 1 FROM account_holds h WHERE h.account=p.student) AS paused,
    EXISTS(SELECT 1 FROM candidates WHERE program=p.program AND student=p.student) AS chosen FROM participants p
    JOIN accounts s ON s.id=p.student JOIN memberships m ON m.account=s.id
    LEFT JOIN student_profiles sp ON sp.account=s.id WHERE p.program=?
      AND (p.state!='accepted' OR EXISTS(SELECT 1 FROM live_participants l WHERE l.program=p.program AND l.student=p.student))
      ORDER BY p.rowid`).all(id);
  const steps=db.prepare('SELECT * FROM submission_steps WHERE program=? ORDER BY position').all(id);
  const reports=db.prepare(`SELECT r.student,r.activity,CASE WHEN r.status='draft' THEN 'revising' ELSE r.status END status,
    CASE WHEN r.status!='draft' THEN r.version END version,
    EXISTS (SELECT 1 FROM report_edits e WHERE e.activity=r.activity AND e.student=r.student AND e.version=r.version-1 AND r.status='approved') AS amended FROM live_reports r
    JOIN program_steps step ON step.activity=r.activity WHERE step.program=? AND (r.status!='draft' OR r.reviewer IS NOT NULL)`).all(id);
  for(const step of steps) {
    step.questions=forms.questions(db,step.activity);
    step.questionVersion=db.prepare('SELECT question_version FROM step_revisions WHERE activity=?').get(step.activity)?.question_version||0;
    step.locked=questionLocked(db,step.activity);
  }
  return {program,steps,students,reports,recruitment};
}

function questionLocked(db,activity){
  if(require('./work-copy').active(db,'report',activity))return true;
  // Pre-upgrade clients could save a completely empty draft. Keep its version
  // for concurrent edits, but ignore it when deciding whether to lock a form.
  const drafts=db.prepare(`SELECT r.*,a.answers,
    EXISTS(SELECT 1 FROM assignment_files f WHERE f.activity=r.activity AND f.student=r.student AND f.linked=1) AS files
    FROM records r LEFT JOIN report_answers a ON a.activity=r.activity AND a.student=r.student WHERE r.activity=?`);
  for(const r of drafts.iterate(activity)){
    if(r.status!=='draft'||r.reviewer||r.feedback||r.files||[r.doing,r.learning,r.next].some(x=>x.trim())
      ||forms.hasAnswers(JSON.parse(r.answers||'{}')))return true;
  }
  return false;
}
function editProgram(db,user,op,data) {
  const p=ownProgram(db,user,field(data.program,80));
  const steps=db.prepare('SELECT * FROM program_steps WHERE program=? ORDER BY position').all(p.id);
  if(op==='change-questions') {
    const step=steps.find(s=>s.activity===data.activity);
    if(!step) reject(404,'활동 회차를 확인하세요.');
    if(questionLocked(db,step.activity))
      reject(409,'이미 작성 중이거나 제출된 답변이 있어 질문을 수정할 수 없습니다.');
    const version=db.prepare('SELECT question_version FROM step_revisions WHERE activity=?').get(step.activity)?.question_version||0;
    if(version!==data.version) reject(409,'질문이 변경되었습니다. 새로고침하세요.');
    const questions=forms.normalize(data.questions,1).map(q=>({...q,scope:'all'}));
    // The lock check above guarantees any old answer map contains only blanks.
    db.prepare('DELETE FROM report_answers WHERE activity=?').run(step.activity);
    db.prepare('DELETE FROM report_forms WHERE activity=?').run(step.activity);
    forms.install(db,step.activity,questions,1,1);
    db.prepare(`INSERT INTO step_revisions(activity,question_version) VALUES (?,1)
      ON CONFLICT(activity) DO UPDATE SET question_version=question_version+1`).run(step.activity);
    return;
  }
  if(!Array.isArray(data.dates)||data.dates.length!==steps.length||JSON.stringify(steps.map(s=>s.deadline))!==JSON.stringify(data.previous))
    reject(409,'다른 화면에서 기한이 변경됐습니다. 다시 확인하세요.');
  let previous=p.closes;
  const [,until]=yearSpan(db);
  for(const [i,s] of steps.entries()) {
    const due=deadline(data.dates[i]);
    if(due<=previous || due.slice(0,10)<p.day || due.slice(0,10)>=until || (s.deadline!==due&&due<kstMinute()))
      reject(400,'신청 마감, 활동일과 회차 순서를 확인하세요. 변경할 기한은 학년도 안에서 현재 이후로 정하세요.');
    previous=due;
    if(s.deadline===due) continue;
    db.prepare('UPDATE program_steps SET deadline=? WHERE activity=?').run(due,s.activity);
    db.prepare(`INSERT INTO step_revisions(activity,schedule_version) VALUES (?,1)
      ON CONFLICT(activity) DO UPDATE SET schedule_version=schedule_version+1`).run(s.activity);
    db.prepare('DELETE FROM notification_reads WHERE activity=?').run(s.activity);
  }
}

function annualRoster(db,user,room) {
  const scope=roles(db,user.id);
  const whole=/^([1-9]|1[0-2])학년 전체$/.exec(room);
  const grade=whole?Number(whole[1]):db.prepare('SELECT grade FROM school_rooms WHERE room=?').get(room)?.grade;
  if (!(scope.lead.includes(grade)||(!whole&&scope.home.includes(room)))) reject(403,'담당 학급 또는 학년을 선택하세요.');
  return db.prepare(`SELECT a.id,a.name,sp.number,m.room,
    (SELECT count(*) FROM participants p JOIN active_programs ap ON ap.id=p.program WHERE p.student=a.id AND state='accepted' AND ap.category!='교과세특') AS programs,
    (SELECT count(*) FROM records r JOIN active_activities act ON act.id=r.activity WHERE student=a.id AND status!='draft' AND act.category!='교과세특') AS reports,
    (SELECT count(*) FROM student_sections WHERE student=a.id AND body!='') AS sections
    FROM memberships m JOIN accounts a ON a.id=m.account LEFT JOIN student_profiles sp ON sp.account=a.id
    JOIN school_rooms c ON c.room=m.room
    WHERE c.grade=? AND (? OR m.room=?) AND a.role='student'
    ORDER BY c.num,sp.number IS NULL,sp.number,a.id`).all(grade,Number(!!whole),room);
}

// A returned draft is still pending. Only expose the activity identity, never
// the revision text, answers, files or edit metadata. Caller checks roster scope.
function pendingRevisions(db,student){
  return db.prepare(`SELECT r.activity,a.day,a.title,a.category,t.name teacher,
      s.program,s.label stepLabel,s.position,'revising' status
    FROM records r JOIN active_activities a ON a.id=r.activity JOIN accounts t ON t.id=a.owner
    LEFT JOIN submission_steps s ON s.activity=a.id
    WHERE r.student=? AND r.status='draft' AND r.reviewer IS NOT NULL AND a.category!='교과세특'
    ORDER BY a.day,a.id`).all(student);
}
function annual(db,user,id) {
  const {row,home,lead}=staffAccess(db,user.id,id);
  if (!home && !lead) reject(403,'담임 또는 학년부장 권한이 필요합니다.');
  const programs=db.prepare(`SELECT p.id,p.title,p.category,p.day,t.name teacher FROM active_programs p
    JOIN participants m ON m.program=p.id JOIN accounts t ON t.id=p.owner WHERE m.student=? AND m.state='accepted' AND p.category!='교과세특'
    ORDER BY p.day DESC`).all(id);
  const reports=db.prepare(`SELECT r.*,a.room,a.title,a.category,a.subject,a.day,t.name AS teacher,reviewer.name AS teacherName,
    step.program,step.label AS stepLabel,step.position,step.fileMode,
    EXISTS (SELECT 1 FROM report_edits e WHERE e.activity=r.activity AND e.student=r.student AND e.version=r.version-1 AND r.status='approved') AS amended FROM records r
    JOIN active_activities a ON a.id=r.activity JOIN accounts t ON t.id=a.owner LEFT JOIN accounts reviewer ON reviewer.id=r.reviewer
    LEFT JOIN submission_steps step ON step.activity=r.activity
    WHERE r.student=? AND r.status!='draft' AND a.category!='교과세특' ORDER BY a.day DESC,step.position DESC,a.title,a.id`).all(id);
  // An assignment belongs to a student and the entire activity, across rounds.
  const choices=new Map(db.prepare('SELECT entry,area FROM student_area_choices WHERE student=?').all(id).map(c=>[c.entry,c.area]));
  for (const item of [...programs,...reports]) {
    item.categories=item.category.split(separator);
    const selected=choices.get(item.program||item.activity||item.id);
    item.destination=item.categories.length===1?item.category:item.categories.includes(selected)?selected:'';
  }
  assignments.populate(db,reports);
  forms.populate(db,reports);
  const observations=db.prepare(observationQuery+' AND o.student=? ORDER BY o.day DESC,o.created DESC,o.id').all(id);
  const sections=db.prepare(`SELECT s.*,a.name AS editorName FROM student_sections s JOIN accounts a ON a.id=s.editor
    WHERE student=?`).all(id);
  return {student:row,home,lead,programs,reports,observations,sections,recordRules:activeRules(db)};
}

// Previous years are a separate, read-only projection. Never put these rows
// in annual(), which also drives current-year exports and AI evidence.
function priorYears(db,student){
  const {expires}=require('./year-cycle');
  const now=new Date().toISOString();
  return db.prepare(`SELECT n.year,n.grade,n.room,n.number,c.closed
    FROM year_names n JOIN annual_closures c ON c.year=n.year
    WHERE n.account=? AND n.grade IS NOT NULL AND n.year<(SELECT year FROM school_settings)
      AND NOT EXISTS(SELECT 1 FROM year_reviews x WHERE x.year=n.year)
      AND NOT EXISTS(SELECT 1 FROM graduates WHERE student=n.account)
      AND NOT EXISTS(SELECT 1 FROM account_holds WHERE account=n.account)
    ORDER BY n.year`).all(student).map(({closed,...row})=>({...row,until:expires(closed)}))
    .filter(row=>row.until>now);
}

function priorRecord(db,user,student,year) {
  requireRole(user,'teacher');
  student=field(student,64);
  if(!staffAccess(db,user.id,student).home)reject(403,'현재 담임만 이전 학년도 기록을 볼 수 있습니다.');
  const term=priorYears(db,student).find(r=>r.year===year);
  if(!term)reject(404,'해당 학년도의 보관 기록이 없거나 열람 기간이 지났습니다.');
  const programs=db.prepare(`SELECT p.id,p.title,p.category,p.day,p.subject
    FROM participants m JOIN programs p ON p.id=m.program
    JOIN closed_entries e ON e.kind='program' AND e.id=p.id
    WHERE e.year=? AND m.student=? AND m.state='accepted' AND p.category!='교과세특'
      AND NOT EXISTS(SELECT 1 FROM course_programs cp WHERE cp.program=p.id)
      AND NOT EXISTS(SELECT 1 FROM trashed_programs t WHERE t.id=p.id)
    ORDER BY p.day DESC,p.title`).all(year,student);
  const accepted=new Set(programs.map(p=>p.id));
  const reports=db.prepare(`SELECT r.activity,r.student,r.status,r.doing,r.learning,r.next,r.feedback,
      a.title,a.category,a.subject,a.day,s.program,s.label stepLabel,s.position
    FROM records r JOIN activities a ON a.id=r.activity
    JOIN closed_entries e ON e.kind='activity' AND e.id=a.id
    LEFT JOIN program_steps s ON s.activity=a.id
    WHERE e.year=? AND r.student=? AND r.status!='draft' AND a.category!='교과세특'
      AND NOT EXISTS(SELECT 1 FROM trashed_classwork t WHERE t.id=a.id)
    ORDER BY a.day DESC,s.position,a.title`).all(year,student)
    .filter(r=>!r.program||accepted.has(r.program));
  assignments.populate(db,reports);
  forms.populate(db,reports);
  for(const r of reports){
    delete r.student;
    r.attachments=r.attachments.map(({id,name,size})=>({id,name,size}));
  }
  const observations=db.prepare(`SELECT o.area,o.day,o.body FROM latest_observations o
    JOIN closed_entries e ON e.kind='observation' AND e.id=o.id
    WHERE e.year=? AND o.student=? ORDER BY o.day DESC,o.id`).all(year,student);
  const sections=db.prepare(`SELECT area,body FROM archived_sections
    WHERE year=? AND student=? AND latest=1 ORDER BY area`).all(year,student);
  const choices=new Map(db.prepare('SELECT entry,area FROM student_area_choices WHERE student=?').all(student).map(r=>[r.entry,r.area]));
  for(const a of [...programs,...reports]){
    const chosen=choices.get(a.program||a.activity||a.id);
    if(chosen&&a.category.split(separator).includes(chosen))a.destination=chosen;
  }
  const remainingMs=Date.parse(term.until)-Date.now();
  if(remainingMs<=0)reject(404,'열람 기간이 지났습니다.');
  return {student,term,programs,reports,observations,sections,remainingMs};
}

// The caller has already scoped these records to the session. Keep requests
// out of annual evidence, downloads, and the teacher's final evaluation.
function addRequests(db,records) {
  if(!records.length)return;
  const query=db.prepare(`SELECT body FROM request_history
    WHERE activity=? AND student=? ORDER BY version DESC`);
  for(const r of records){
    if(r.version<2)continue;
    const requests=query.pluck().all(r.activity,r.student);
    if(requests.length)r.requests=requests;
  }
}
function report(db,user,activity,student) {
  const access=reportAccess(db,user,activity,student);
  const current=db.prepare("SELECT * FROM records WHERE activity=? AND student=? AND status!='draft'").get(activity,student);
  if (!current) reject(404,'제출된 보고서가 없습니다.');
  addRequests(db,[current]);
  assignments.populate(db,[current]);
  forms.populate(db,[current]);
  const edits=db.prepare(`SELECT e.original,e.edited,a.name FROM report_edits e JOIN accounts a ON a.id=e.editor
    WHERE activity=? AND student=? ORDER BY e.version`).all(activity,student);
  return {current,edits,task:access.task,canEdit:!!(access.manage||access.lead),manage:!!access.manage,student:studentInfo(db,student)};
}

function revise(db,user,data) {
  const {current,canEdit}=report(db,user,field(data.activity,80),field(data.student,64));
  if (!canEdit) reject(403,'활동 담당 교사 또는 학년부장만 수정할 수 있습니다.');
  if (data.version!==current.version) reject(409,'다른 화면에서 보고서를 수정했습니다. 새로고침하세요.');
  const now=new Date().toISOString();
  require('./work-copy').guard(db,user,'revision',current.student,current.activity,data.editToken);
  const fields=['doing','learning','next'].map(k=>field(data[k],4000,false));
  if (!fields.some(Boolean) && !current.attachments.length) reject(400,'원문을 모두 지울 수 없습니다.');
  db.prepare('INSERT INTO report_edits VALUES (?,?,?,?,?,?)').run(current.activity,current.student,current.version,user.id,now,
    JSON.stringify({doing:current.doing,learning:current.learning,next:current.next}));
  db.prepare('UPDATE records SET doing=?,learning=?,next=?,version=version+1,updated=? WHERE activity=? AND student=?')
    .run(...fields,now,current.activity,current.student);
}

function chooseArea(db,user,data) {
  const student=field(data.student,64),entry=field(data.entry,80);
  const info=annual(db,user,student);
  if (!info.home) reject(403,'담임이 담당 학생의 기록 영역을 정할 수 있습니다.');
  const activity=info.reports.find(r=>(r.program||r.activity)===entry && r.status==='approved');
  if (!activity||activity.categories.length<2||
      (data.area!==''&&(!areas.includes(data.area)||!activity.categories.includes(data.area))))
    reject(400,'이 활동의 기록 후보 영역을 확인하세요.');
  if (activity.destination!==data.previous) reject(409,'기록 영역이 바뀌었습니다. 새로고침한 뒤 확인하세요.');
  if (data.area==='') db.prepare('DELETE FROM student_area_choices WHERE student=? AND entry=?').run(student,entry);
  else db.prepare(`INSERT INTO student_area_choices VALUES(?,?,?,?,?)
    ON CONFLICT(student,entry) DO UPDATE SET area=excluded.area,editor=excluded.editor,updated=excluded.updated`)
    .run(student,entry,data.area,user.id,new Date().toISOString());
  return {entry,area:data.area};
}

const observationQuery=`SELECT o.*,a.name AS authorName,e.name AS editorName
  FROM latest_observations o JOIN accounts a ON o.author=a.id JOIN accounts e ON e.id=o.editor
  WHERE NOT EXISTS(SELECT 1 FROM closed_entries WHERE kind='observation' AND id=o.id)`;
function observationHistory(db,user,q){
  const student=field(q.get('student'),64),id=field(q.get('observation'),80);
  if(!staffAccess(db,user.id,student).home)reject(403,'현재 담임만 관찰 기록의 이전 버전을 볼 수 있습니다.');
  const row=db.prepare(observationQuery+' AND o.student=? AND o.id=?').get(student,id);
  if(!row)reject(404,'해당 학생의 관찰 기록을 찾을 수 없습니다.');
  const before=Number(q.get('before')||Number.MAX_SAFE_INTEGER);
  if(!Number.isSafeInteger(before)||before<1)reject(400,'저장 이력 범위를 확인하세요.');
  const rows=db.prepare(`SELECT o.area,o.day,o.body,o.created AS updated,1 AS version,a.name AS editorName
     FROM observations o JOIN accounts a ON a.id=o.author WHERE o.id=? AND 1<?
     UNION ALL SELECT e.area,e.day,e.body,e.updated,e.version,a.name
     FROM observation_edits e JOIN accounts a ON a.id=e.editor WHERE e.observation=? AND e.version<?
     ORDER BY version DESC LIMIT 11`).all(id,before,id,before);
  return {rows:rows.slice(0,10),more:rows.length>10};
}
function sectionHistory(db,user,q) {
  if(q.has('observation'))return observationHistory(db,user,q);
  const student=field(q.get('student'),64),area=field(q.get('area'),40);
  const {home,lead}=staffAccess(db,user.id,student);
  if (!home&&!lead) reject(403,'담당 학생만 조회할 수 있습니다.');
  const before=Number(q.get('before')||Number.MAX_SAFE_INTEGER);
  if (!areas.includes(area)||!Number.isSafeInteger(before)||before<1) reject(400,'저장 이력 범위를 확인하세요.');
  const rows=db.prepare(`SELECT s.body,s.version,s.updated,a.name AS editorName
    FROM section_history s JOIN accounts a ON a.id=s.editor
    WHERE s.student=? AND s.area=? AND s.version<? ORDER BY s.version DESC LIMIT 11`).all(student,area,before);
  return {rows:rows.slice(0,10),more:rows.length>10};
}

function writeAnnual(db,user,data,observation) {
  function requireCurrentYear(){
    if(data.year!==undefined&&Number(data.year)!==structure(db).year)
      reject(409,'이전 학년도 기록은 조회만 가능합니다.');
  }
  const student=field(data.student,64);
  const {home,lead}=staffAccess(db,user.id,student);
  if (!home && (observation || !lead)) reject(403,'담당 범위와 권한을 확인하세요.');
  if (!areas.includes(data.area)) reject(400,'학생부 영역을 선택하세요.');
  const now=new Date().toISOString();
  if (observation) {
    requireCurrentYear();
    checkDate(data.day,...yearSpan(db));
    const edit=data.observation!==undefined;
    const id=edit?field(data.observation,80):randomUUID(),body=field(data.body,4000);
    if(edit){
      const old=db.prepare(observationQuery+' AND o.student=? AND o.id=?').get(student,id);
      if(!old)reject(404,'해당 학생의 관찰 기록을 찾을 수 없습니다.');
      if(old.version!==data.version)reject(409,'다른 화면에서 수정했습니다. 작성한 내용을 복사한 뒤 새로고침하세요.');
      require('./work-copy').guard(db,user,'note',student,id,data.editToken);
      if(old.body!==body||old.area!==data.area||old.day!==data.day){
        db.prepare('INSERT INTO observation_edits VALUES (?,?,?,?,?,?,?)')
          .run(id,old.version+1,user.id,data.area,data.day,body,now);
        require('./access-control').audit(db,user.id,'담임 관찰 기록 수정',id);
      }
    }else db.prepare('INSERT INTO observations VALUES (?,?,?,?,?,?,?)').run(id,student,user.id,data.area,data.day,body,now);
    db.prepare("DELETE FROM writing_drafts WHERE account=? AND kind='note' AND student=? AND entry=?").run(user.id,student,edit?id:'');
    return {ok:true,observation:db.prepare(observationQuery+' AND o.id=?').get(id)};
  } else {
    const old=db.prepare('SELECT version FROM student_sections WHERE student=? AND area=?').get(student,data.area);
    if ((old?.version||0)!==data.version) reject(409,'학생부가 다른 화면에서 변경됐습니다. 내용을 복사한 뒤 새로고침하세요.');
    // This snapshot and its replacement share the same write transaction.
    if(data.basis!==undefined){
      if(!home)reject(403,'담임만 AI 근거를 사용할 수 있습니다.');
      const info=annual(db,user,student);
      const revisions=new Map([
        ...info.reports.filter(r=>r.destination===data.area&&r.status==='approved').map(r=>[r.activity,r.version]),
        ...info.observations.filter(o=>o.area===data.area).map(o=>[o.id,o.version])
      ]);
      if(!Array.isArray(data.basis)||!data.basis.length||data.basis.some(v=>!Array.isArray(v)||
          v.length!==2||!Number.isSafeInteger(v[1])||revisions.get(v[0])!==v[1]))
        reject(409,'선택한 보고서나 관찰 기록이 변경되었습니다. 최신 근거를 확인한 뒤 다시 작성하세요.');
    }
    const body=sectionBody(db,data.body,data.area);
    requireCurrentYear();
    require('./work-copy').guard(db,user,'section',student,data.area,data.editToken);
    if (old) db.prepare(`INSERT INTO section_history(student,area,version,body,editor,updated)
      SELECT student,area,version,body,editor,updated FROM student_sections
      WHERE student=? AND area=? AND version=?`).run(student,data.area,old.version);
    db.prepare(`INSERT INTO student_sections VALUES (?,?,?,?,?,1) ON CONFLICT(student,area)
      DO UPDATE SET body=excluded.body,editor=excluded.editor,updated=excluded.updated,version=version+1`)
      .run(student,data.area,body,user.id,now);
    db.prepare('DELETE FROM writing_drafts WHERE account=? AND kind=? AND student=? AND entry=?').run(user.id,'section',student,data.area);
    return {ok:true,section:db.prepare('SELECT s.*,a.name AS editorName FROM student_sections s JOIN accounts a ON a.id=s.editor WHERE s.student=? AND s.area=?').get(student,data.area)};
  }
}

function read(db,user,op,q) {
  if (op==='discover') {
    requireRole(user,'student');
    return listPrograms(db,user,true);
  }
  requireRole(user,'teacher');
  if (op==='courses') return require('./courses').list(db,user);
  if (op==='program') return detail(db,user,q.get('id'));
  if (op==='roster') return annualRoster(db,user,q.get('room'));
  if (op==='history') return sectionHistory(db,user,q);
  if (op==='annual') {
    const result=annual(db,user,q.get('student'));
    result.revisions=pendingRevisions(db,result.student.id).map(r=>{
      const entry=result.programs.find(p=>p.id===r.program);
      return {...r,categories:r.category.split(separator),destination:entry?.destination||(!r.category.includes(separator)?r.category:'')};
    });
    if(result.home)result.priorYears=priorYears(db,result.student.id);
    return result;
  }
  if (op==='report') return report(db,user,field(q.get('activity'),80),field(q.get('student'),64));
  if (op==='search') {
    const grade=Number(q.get('grade')||0);
    const query=field(q.get('q')||'',80,false);
    const room=field(q.get('room')||'',80,false);
    // Recheck only previously picked accounts, within the same search scope.
    if(q.has('ids')){
      let ids;
      try{ids=JSON.parse(q.get('ids'));}catch{reject(400,'선택한 학생을 다시 확인하세요.');}
      if(!Array.isArray(ids)||ids.length>40||ids.some(id=>typeof id!=='string'||id.length>64))
        reject(400,'선택한 학생을 다시 확인하세요.');
      return db.prepare(`SELECT a.id,a.name,m.room,p.number,c.grade FROM json_each(?) picked
        JOIN accounts a ON a.id=picked.value JOIN memberships m ON m.account=a.id
        JOIN school_rooms c ON c.room=m.room LEFT JOIN student_profiles p ON p.account=a.id
        WHERE a.role='student' AND NOT EXISTS(SELECT 1 FROM account_holds WHERE account=a.id)
          AND (?=0 OR c.grade=?) AND (?='' OR m.room=?)`).all(JSON.stringify(ids),grade,grade,room,room);
    }
    if(q.get('scope')==='grade')return gradeRoster(db,grade);
    const paged=q.has('page'),page=Number(q.get('page')||0);
    if(!Number.isSafeInteger(page)||page<0||page>10000)reject(400,'검색 페이지를 확인하세요.');
    if (!query && !room) return paged?{rows:[],total:0}:[];
    const result=db.prepare(`SELECT a.id,a.name,m.room,p.number,c.grade,count(*) OVER() AS matches
      FROM accounts a JOIN memberships m ON m.account=a.id
      LEFT JOIN student_profiles p ON p.account=a.id LEFT JOIN school_rooms c ON c.room=m.room
      WHERE a.role='student' AND NOT EXISTS (SELECT 1 FROM account_holds WHERE account=a.id)
        AND (?=0 OR c.grade=?) AND (?='' OR m.room=?) AND (instr(lower(a.name),lower(?))>0 OR instr(lower(a.id),lower(?))>0
        OR (c.grade IS NOT NULL AND p.number IS NOT NULL AND printf('%d%02d%02d',c.grade,c.num,p.number)=?))
      ORDER BY c.grade,c.num,p.number,a.id LIMIT 150 OFFSET ?`).all(grade,grade,room,room,query,query,query,page*150);
    const rows=result.map(({matches,...student})=>student);
    return paged?{rows,total:result[0]?.matches||0}:rows;
  }
  reject(404,'경로를 찾을 수 없습니다.');
}

function write(db,user,op,data) {
  if(op==='room-roles')return require('./school-duty').setRoom(db,user,data);
  if (op==='structure'||op==='roles') {
    requireRole(user,'admin');
    if (op==='structure') configure(db,data);
    else assign(db,data);
    return;
  }
  if (op==='apply') {
    requireRole(user,'student');
    return enroll(db,user,{...data,action:'apply'});
  }
  requireRole(user,'teacher');
  if(op==='course-former')return require('./courses').formerWork(db,user,data);
  if(op==='course-grade')return require('./courses').gradeView(db,user,data);
  if(op==='course-request')return createOnce(db,user,op,data,()=>require('./courses').request(db,user,data,create));
  if(op==='course-evidence')return require('./courses').evidence(db,user,data);
  if(op==='course-save')return require('./courses').save(db,user,data);
  if(op==='course-export')return require('./courses').exportRows(db,user,data);
  if(op==='change-questions'||op==='schedule') return editProgram(db,user,op,data);
  if (op==='create') return createOnce(db,user,op,data,()=>create(db,user,data));
  if (op==='launch') return launch(db,user,data);
  if (op==='participants' && data.action!=='apply') return enroll(db,user,data);
  if (op==='revise') return revise(db,user,data);
  if (op==='destination') return chooseArea(db,user,data);
  if (op==='observation'||op==='section') return writeAnnual(db,user,data,op==='observation');
  reject(404,'경로를 찾을 수 없습니다.');
}

module.exports={read,write,createOnce,pendingRevisions,addRequests,priorRecord,recordRulesFor,listPrograms,categoryOf,areas,categories,annual,annualRoster,checkDate,requireRole};
