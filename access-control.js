'use strict';
const crypto = require('node:crypto');
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_holds (
      account TEXT PRIMARY KEY REFERENCES accounts(id), since TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS class_reviewers (
      activity TEXT NOT NULL REFERENCES activities(id), teacher TEXT NOT NULL REFERENCES accounts(id),
      PRIMARY KEY(activity,teacher)
    );
    CREATE INDEX IF NOT EXISTS reviewer_teacher ON class_reviewers(teacher);
    CREATE TABLE IF NOT EXISTS access_log (
      seq INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
      target TEXT NOT NULL, amount INTEGER NOT NULL, result INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS access_time ON access_log(at);
    CREATE TABLE IF NOT EXISTS scope_versions (account TEXT PRIMARY KEY, version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS step_revisions (
      activity TEXT PRIMARY KEY REFERENCES program_steps(activity), question_version INTEGER NOT NULL DEFAULT 0,
      schedule_version INTEGER NOT NULL DEFAULT 0
    );
    PRAGMA user_version=11;
  `);
}
function audit(db,actor,action,target='',amount=1,result=200) {
  db.prepare('INSERT INTO access_log(at,actor,action,target,amount,result) VALUES (?,?,?,?,?,?)')
    .run(new Date().toISOString(),actor,action,target,amount,result);
}
function invalidate(db,id) {
  db.prepare('INSERT INTO scope_versions VALUES (?,1) ON CONFLICT(account) DO UPDATE SET version=version+1').run(id);
}
function stamp(db,user) {
  const version=db.prepare('SELECT version FROM scope_versions WHERE account=?').get(user.id)?.version||0;
  const duties=db.prepare('SELECT kind,scope FROM staff_roles WHERE teacher=? ORDER BY kind,scope').all(user.id);
  const rooms=db.prepare('SELECT room FROM memberships WHERE account=? ORDER BY room').all(user.id);
  return crypto.createHash('sha256').update(JSON.stringify([user.id,user.role,version,duties,rooms])).digest('hex');
}
// Roster turnover is independent of a teacher's own authorization and draft token.
function rosterStamp(db,user) {
  if(user.role!=='teacher')return undefined;
  const rows=db.prepare(`WITH visible(room) AS (
      SELECT room FROM memberships WHERE account=? UNION
      SELECT scope FROM staff_roles WHERE teacher=? AND kind='home' UNION
      SELECT room FROM school_rooms c JOIN staff_roles r ON r.kind='lead' AND r.scope=CAST(c.grade AS TEXT) WHERE r.teacher=?
    ) SELECT m.room,a.id,a.name,p.number FROM visible v JOIN memberships m ON m.room=v.room
      JOIN accounts a ON a.id=m.account AND a.role='student'
      LEFT JOIN student_profiles p ON p.account=a.id ORDER BY m.room,a.id`).raw().all(user.id,user.id,user.id);
  return crypto.createHash('sha256').update(JSON.stringify([user.id,rows])).digest('hex');
}
function account(db,id) {
  if (typeof id!=='string') fail(400,'대상을 선택하세요.');
  const row=db.prepare(`SELECT id,role,name,EXISTS(SELECT 1 FROM account_holds WHERE account=id) AS paused
    FROM accounts WHERE id=? AND role IN ('student','teacher') AND id NOT IN (SELECT student FROM graduates)`).get(id);
  if (!row) fail(404,'재학 중인 학생 또는 교사를 선택하세요.');
  return row;
}
// Operational links can be discarded only on a confirmed, otherwise unused account.
// All historical links (including archived years) prevent deletion.
const transient=['edit_locks','writing_drafts','year_tickets','sessions','student_profiles','memberships','teacher_subjects','staff_roles','planner_preferences','notification_reads','account_holds'];
function links(db,id) {
  const counts={};
  const refs=db.prepare(`SELECT t.name AS tbl,f."from" AS col FROM sqlite_schema t, pragma_foreign_key_list(t.name) f
    WHERE t.type='table' AND f."table"='accounts'`).all();

  for (const {tbl,col} of refs) {
    if(transient.includes(tbl)||tbl==='ai_calls') continue;  // Teacher link is anonymized on deletion.
    if(!/^\w+$/.test(tbl)||!/^\w+$/.test(col)) fail(409,'연결 자료를 확인해 주세요.');
    const count=db.prepare(`SELECT count(*) n FROM "${tbl}" WHERE "${col}"=?`).get(id).n;
    if(count)counts[tbl]=(counts[tbl]||0)+count;
  }
  return counts;
}
// A program and all its reporting rounds are one deletion unit. Never expose
// report text, file names or student names on the account management screen.
function ownedWork(db,owner) {
  const rows=db.prepare(`SELECT a.id,a.owner,a.title,a.day,a.room,a.category,
    EXISTS(SELECT 1 FROM trashed_classwork WHERE id=a.id) trashed,
    (SELECT count(*) FROM records WHERE activity=a.id) records,
    (SELECT count(*) FROM records WHERE activity=a.id AND status='draft') drafts,
    (SELECT count(*) FROM assignment_files WHERE activity=a.id) files,
    (SELECT count(*) FROM class_reviewers WHERE activity=a.id) reviewers,
    (SELECT count(*) FROM notification_reads WHERE activity=a.id) notices,
    (SELECT count(*) FROM student_area_choices WHERE entry=a.id) choices
    FROM current_activities a WHERE a.id=?`);
  const programs=db.prepare(`SELECT p.id,p.title,p.day,p.grade,p.category,
    EXISTS(SELECT 1 FROM trashed_programs WHERE id=p.id) trashed,
    EXISTS(SELECT 1 FROM course_programs WHERE program=p.id) course,
    (SELECT count(*) FROM participants WHERE program=p.id) participants,
    (SELECT count(*) FROM student_area_choices WHERE entry=p.id) choices
    FROM current_programs p WHERE owner=? ORDER BY day DESC,id`).all(owner);
  const rounds=db.prepare('SELECT activity FROM program_steps WHERE program=? ORDER BY position');
  const classes=db.prepare(`SELECT id FROM current_activities a WHERE owner=?
    AND NOT EXISTS(SELECT 1 FROM program_steps WHERE activity=a.id) ORDER BY day DESC,id`).all(owner);
  const pupils=db.prepare("SELECT count(*) n FROM memberships m JOIN accounts u ON u.id=m.account WHERE m.room=? AND u.role='student'");
  function describe(kind,item,ids) {
    const parts=ids.map(id=>rows.get(id)).filter(Boolean);
    const total=k=>parts.reduce((sum,p)=>sum+p[k],0);
    const reasons=[];
    if(!ids.length||parts.length!==ids.length||parts.some(p=>p.owner!==owner))reasons.push('회차 또는 담당자 확인 필요');
    if(item.course)reasons.push('교과 수업반 연동');
    const students=kind==='program'?item.participants:pupils.get(item.room).n;
    if(students)reasons.push((kind==='program'?'신청·참여 ':'학급 학생 ')+students+'명');
    if(total('records'))reasons.push('작성 기록 보존');
    if(total('files'))reasons.push('첨부 보존');
    if(total('reviewers'))reasons.push('공동 검토자 배정');
    if(total('notices')||total('choices')||item.choices)reasons.push('학생 연결 이력');
    const scope=kind==='class'?item.room:(item.grade?item.grade+'학년':'전교');
    return {key:kind+'/'+item.id,kind,title:item.title,day:item.day,category:item.category,scope,
      trashed:!!item.trashed,rounds:ids.length,submitted:total('records')-total('drafts'),drafts:total('drafts'),
      files:total('files'),reasons};
  }
  return [...classes.map(({id})=>describe('class',rows.get(id),[id])),
    ...programs.map(p=>describe('program',p,rounds.all(p.id).map(r=>r.activity)))];
}
function removeEmpty(db,actor,a,keys) {
  if(!Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length)fail(400,'정리할 활동을 선택하세요.');
  const selected=keys.map(key=>a.work.find(w=>w.key===key));
  if(selected.some(w=>!w||w.reasons.length))fail(409,'학생 자료가 있거나 정리할 수 없는 활동입니다. 목록을 다시 확인하세요.');
  // The caller holds BEGIN IMMEDIATE from the fresh summary through the audit.
  for(const item of selected) {
    const id=item.key.slice(item.kind.length+1);
    const program=item.kind==='program';
    const parts=program?db.prepare('SELECT activity FROM program_steps WHERE program=?').pluck().all(id):[id];
    for(const activity of parts){
      for(const table of ['report_forms','step_revisions','final_file_rules'])
        db.prepare('DELETE FROM '+table+' WHERE activity=?').run(activity);
      db.prepare('DELETE FROM trashed_classwork WHERE id=?').run(activity);
      if(program)db.prepare('DELETE FROM program_steps WHERE activity=? AND program=?').run(activity,id);
      if(db.prepare('DELETE FROM activities WHERE id=? AND owner=?').run(activity,a.id).changes!==1)
        fail(409,'활동의 담당자가 변경되었습니다.');
    }
    if(program){
      db.prepare('DELETE FROM recruitments WHERE program=?').run(id);
      db.prepare('DELETE FROM trashed_programs WHERE id=?').run(id);
      if(db.prepare('DELETE FROM programs WHERE id=? AND owner=?').run(id,a.id).changes!==1)
        fail(409,'운영 활동이 변경되었습니다.');
    }
    audit(db,actor,'빈 활동 영구 삭제',a.id+' · '+item.key,parts.length);
  }
}
function summary(db,id) {
  const a=account(db,id);
  const work=a.role==='teacher'?ownedWork(db,id):[];
  const programs=work.filter(w=>w.kind==='program').length,classes=work.length-programs;
  const counts=links(db,id);
  const duties=db.prepare('SELECT kind,scope FROM staff_roles WHERE teacher=? ORDER BY kind,scope').all(id);
  const rooms=db.prepare('SELECT room FROM memberships WHERE account=? ORDER BY room').all(id).map(r=>r.room);
  const result={...a,links:Object.values(counts).reduce((n,v)=>n+v,0),programs,classes,duties,rooms,counts,work};
  const revision=crypto.createHash('sha256').update(JSON.stringify([stamp(db,a),result])).digest('hex');
  return {...result,revision};
}
function lifecycle(db,actor,data) {
  const a=summary(db,data.id);
  const id=a.id, op=data.action;
  if(actor===id||data.confirm!==id || (data.revision!==undefined
    ? data.revision!==a.revision : JSON.stringify(a)!==JSON.stringify(data.expected)))
    fail(409,'계정과 연결 자료를 다시 확인하세요.');
  if(op==='pause'&&!a.paused) {
    db.prepare('INSERT INTO account_holds VALUES (?,?)').run(id,new Date().toISOString());
  } else if(op==='resume'&&a.paused) {
    if(a.role==='student'){
      const pupil=require('./report-access').studentInfo(db,id);
      if(!pupil||(!pupil.number&&db.prepare('SELECT 1 FROM departed_students WHERE year=(SELECT year FROM school_settings) AND account=?').get(id)))
        fail(409,'현재 학급과 번호를 먼저 지정하거나 학년도 관리에서 명단을 대조하세요.');
      require('./school-duty').restoreDirect(db,id);
      db.prepare('DELETE FROM departed_students WHERE year=(SELECT year FROM school_settings) AND account=?').run(id);
    }
    db.prepare('DELETE FROM account_holds WHERE account=?').run(id);
  } else if(op==='cleanup'&&a.paused&&a.role==='teacher') {
    if(!db.inTransaction||!db.prepare("SELECT 1 FROM accounts WHERE id=? AND role='admin'").get(actor))
      fail(403,'관리자만 정리할 수 있습니다.');
    removeEmpty(db,actor,a,data.keys);
  } else if(op==='handover'&&a.paused&&a.role==='teacher'&&(a.programs+a.classes)) {
    if(require('./courses').assigned(db,id))fail(409,'교과 수업반에서 담당 교사를 먼저 변경하세요.');
    const next=account(db,data.to);
    if(next.paused||next.role!=='teacher'||next.id===id) fail(400,'인계받을 교사를 확인하세요.');
    const missing=db.prepare(`SELECT DISTINCT room FROM current_activities WHERE owner=? AND id NOT IN (SELECT activity FROM program_steps)
      AND room NOT IN (SELECT room FROM memberships WHERE account=?)`).all(id,next.id);
    if(missing.length) fail(409,'인계받을 교사의 담당 반에 먼저 추가하세요. '+missing.map(r=>r.room).join(', '));
    db.prepare(`UPDATE activities SET owner=? WHERE owner=? AND id IN (SELECT id FROM current_activities)`).run(next.id,id);
    db.prepare(`UPDATE programs SET owner=? WHERE owner=? AND id IN (SELECT id FROM current_programs)`).run(next.id,id);
    invalidate(db,next.id);
    audit(db,actor,'활동 인계',id+' → '+next.id,a.programs+a.classes);
  } else if(op==='delete'&&a.paused) {
    if(a.links) fail(409,'연결된 자료가 있어 삭제할 수 없습니다. 사용 중지를 유지하세요.');
    for (const tbl of transient) db.prepare('DELETE FROM '+tbl+' WHERE '+(tbl==='staff_roles'?'teacher':'account')+'=?').run(id);
    db.prepare("DELETE FROM accounts WHERE id=? AND role!='admin'").run(id);
  } else fail(409,'현재 계정 상태를 다시 확인하세요.');
  if(a.role==='student'&&(op==='pause'||op==='resume')){
    db.prepare(`UPDATE courses SET revision=revision+1 WHERE year=(SELECT year FROM school_settings)
      AND id IN (SELECT course FROM course_members WHERE student=?)`).run(id);
  }
  db.prepare('DELETE FROM sessions WHERE account=?').run(id);
  invalidate(db,id);
  if(!['cleanup','handover'].includes(op)) audit(db,actor,{pause:'계정 중지',resume:'계정 재개',delete:'계정 영구 삭제'}[op],id);
}
function manageReviewers(db,user,data) {
  const a=db.prepare(`SELECT * FROM active_activities WHERE id=? AND owner=? AND id NOT IN (SELECT activity FROM program_steps)
    AND room IN (SELECT room FROM memberships WHERE account=?)`).get(data.activity,user.id,user.id);
  if (!a || user.role!=='teacher') fail(403,'개설한 학급 활동만 변경할 수 있습니다.');
  const previous=db.prepare('SELECT teacher FROM class_reviewers WHERE activity=? ORDER BY teacher').all(a.id).map(r=>r.teacher);
  if(JSON.stringify(previous)!==JSON.stringify(data.previous)) fail(409,'공동 검토자가 변경됐습니다. 새로고침하세요.');
  if(!Array.isArray(data.teachers)||data.teachers.length>100) fail(400,'검토자를 확인하세요.');
  db.prepare('DELETE FROM class_reviewers WHERE activity=?').run(a.id);
  for(const id of new Set(data.teachers)) {
    const teacher=account(db,id);
    if(id===user.id||teacher.paused||teacher.role!=='teacher'||!db.prepare('SELECT 1 FROM memberships WHERE account=? AND room=?').get(id,a.room))
      fail(400,'같은 반을 담당하는 교사를 선택하세요.');
    db.prepare('INSERT INTO class_reviewers VALUES (?,?)').run(a.id,id);
  }
  for(const id of new Set([...previous,...data.teachers])) invalidate(db,id);
  audit(db,user.id,'공동 검토자 변경',a.id,data.teachers.length);
}
module.exports={migrate,stamp,rosterStamp,audit,account,lifecycle,summary,manageReviewers,invalidate};
