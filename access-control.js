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
function account(db,id) {
  if (typeof id!=='string') fail(400,'대상을 선택하세요.');
  const row=db.prepare(`SELECT id,role,name,EXISTS(SELECT 1 FROM account_holds WHERE account=id) AS paused
    FROM accounts WHERE id=? AND role IN ('student','teacher') AND id NOT IN (SELECT student FROM graduates)`).get(id);
  if (!row) fail(404,'재학 중인 학생 또는 교사를 선택하세요.');
  return row;
}
// Operational links can be discarded only on a confirmed, otherwise unused account.
// All historical links (including archived years) prevent deletion.
const transient=['year_tickets','sessions','student_profiles','memberships','teacher_subjects','staff_roles','planner_preferences','notification_reads','account_holds'];
function links(db,id) {
  const refs=db.prepare(`SELECT t.name AS tbl,f."from" AS col FROM sqlite_schema t, pragma_foreign_key_list(t.name) f
    WHERE t.type='table' AND f."table"='accounts'`).all();
  let total=0;
  for (const {tbl,col} of refs) {
    if(transient.includes(tbl)) continue;
    if(!/^\w+$/.test(tbl)||!/^\w+$/.test(col)) fail(409,'연결 자료를 확인해 주세요.');
    total+=db.prepare(`SELECT count(*) n FROM "${tbl}" WHERE "${col}"=?`).get(id).n;
  }
  return total;
}
function summary(db,id) {
  const a=account(db,id);
  const programs=db.prepare('SELECT count(*) n FROM current_programs WHERE owner=?').get(id).n;
  const classes=db.prepare('SELECT count(*) n FROM current_activities WHERE owner=? AND id NOT IN (SELECT activity FROM program_steps)').get(id).n;
  const duties=db.prepare('SELECT kind,scope FROM staff_roles WHERE teacher=? ORDER BY kind,scope').all(id);
  const rooms=db.prepare('SELECT room FROM memberships WHERE account=? ORDER BY room').all(id).map(r=>r.room);
  return {...a,links:links(db,id),programs,classes,duties,rooms};
}
function lifecycle(db,actor,data) {
  const a=summary(db,data.id);
  const id=a.id, op=data.action;
  if(actor===id||data.confirm!==id || JSON.stringify(a)!==JSON.stringify(data.expected))
    fail(409,'계정과 연결 자료를 다시 확인하세요.');
  if(op==='pause'&&!a.paused) {
    db.prepare('INSERT INTO account_holds VALUES (?,?)').run(id,new Date().toISOString());
  } else if(op==='resume'&&a.paused) {
    db.prepare('DELETE FROM account_holds WHERE account=?').run(id);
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
  db.prepare('DELETE FROM sessions WHERE account=?').run(id);
  invalidate(db,id);
  if(op!=='handover') audit(db,actor,{pause:'계정 중지',resume:'계정 재개',delete:'계정 영구 삭제'}[op],id);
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
module.exports={migrate,stamp,audit,account,lifecycle,summary,manageReviewers,invalidate};
