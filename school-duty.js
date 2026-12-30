'use strict';
const {reject}=require('./account-store');
const access=require('./access-control');

// Track only the classroom grants supplied by the year import. Explicit activity
// and subject assignments have their own lifecycles and never confer a homeroom.
function migrate(db){
  db.exec(`CREATE TABLE IF NOT EXISTS home_links(
    account TEXT NOT NULL,room TEXT NOT NULL,PRIMARY KEY(account,room),
    FOREIGN KEY(account,room) REFERENCES memberships(account,room) ON DELETE CASCADE);
    INSERT OR IGNORE INTO home_links SELECT m.account,m.room FROM memberships m
      JOIN staff_roles f ON f.teacher=m.account AND f.kind='home' AND f.scope=m.room
      WHERE EXISTS(SELECT 1 FROM yearly_setup WHERE year=(SELECT year FROM school_settings) AND opened IS NOT NULL);
    CREATE TABLE IF NOT EXISTS departed_students(
      year INTEGER NOT NULL,account TEXT NOT NULL REFERENCES accounts(id),name TEXT NOT NULL,
      grade INTEGER,room TEXT,number INTEGER,PRIMARY KEY(year,account));
    CREATE TABLE IF NOT EXISTS former_course_members(
      course TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,student TEXT NOT NULL REFERENCES accounts(id),
      room TEXT,number INTEGER,PRIMARY KEY(course,student));
    PRAGMA user_version=17;`);
  require('./work-copy').clearEmpty(db);
}
// Keep the original participants and submissions as history. Only this view
// grants current access to a round, including after an account is resumed.
function continuity(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS edit_locks(
      kind TEXT NOT NULL,student TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,entry TEXT NOT NULL,
      account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,year INTEGER NOT NULL,
      base INTEGER NOT NULL,token TEXT NOT NULL,expires INTEGER NOT NULL,
      PRIMARY KEY(student,kind,entry));
    CREATE TABLE IF NOT EXISTS observation_edits(
      observation TEXT NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version>1),editor TEXT NOT NULL REFERENCES accounts(id),
      area TEXT NOT NULL,day TEXT NOT NULL,body TEXT NOT NULL,updated TEXT NOT NULL,
      PRIMARY KEY(observation,version));
    CREATE VIEW IF NOT EXISTS latest_observations AS
      SELECT o.id,o.student,o.author,o.created,coalesce(e.day,o.day) AS day,coalesce(e.area,o.area) AS area,
        coalesce(e.body,o.body) AS body,coalesce(e.version,1) AS version,coalesce(e.editor,o.author) AS editor,
        coalesce(e.updated,o.created) AS updated
      FROM observations o LEFT JOIN observation_edits e ON e.observation=o.id AND e.version=(
        SELECT max(version) FROM observation_edits WHERE observation=o.id);
    CREATE VIEW IF NOT EXISTS live_participants AS
      SELECT p.* FROM participants p
      WHERE p.state='accepted' AND EXISTS(SELECT 1 FROM memberships WHERE account=p.student)
        AND NOT EXISTS(SELECT 1 FROM account_holds WHERE account=p.student)
        AND NOT EXISTS(SELECT 1 FROM course_programs x WHERE x.program=p.program AND NOT EXISTS(
          SELECT 1 FROM course_members m WHERE m.course=x.course AND m.student=p.student));
    CREATE VIEW IF NOT EXISTS live_reports AS
      SELECT r.* FROM records r WHERE NOT EXISTS(SELECT 1 FROM account_holds WHERE account=r.student)
        AND NOT EXISTS(SELECT 1 FROM program_steps s WHERE s.activity=r.activity AND NOT EXISTS(
          SELECT 1 FROM live_participants p WHERE p.program=s.program AND p.student=r.student));
    -- Only review rights follow the student's current homeroom. Neither
    -- ownership, trash rights nor unrelated programs follow the homeroom.
    CREATE VIEW IF NOT EXISTS class_review_scope AS
      SELECT a.id AS activity,a.room,m.account AS teacher,0 AS inherited
        FROM active_activities a JOIN memberships m ON m.room=a.room
        WHERE NOT EXISTS(SELECT 1 FROM program_steps WHERE activity=a.id)
          AND (m.account=a.owner OR EXISTS(SELECT 1 FROM class_reviewers r WHERE r.activity=a.id AND r.teacher=m.account))
      UNION ALL
      SELECT a.id,a.room,f.teacher,1
        FROM active_activities a JOIN staff_roles f ON f.kind='home' AND f.scope=a.room
        WHERE a.category!='교과세특' AND NOT EXISTS(SELECT 1 FROM program_steps WHERE activity=a.id)
          AND NOT EXISTS(SELECT 1 FROM memberships m WHERE m.account=f.teacher AND m.room=a.room AND
             (m.account=a.owner OR EXISTS(SELECT 1 FROM class_reviewers r WHERE r.activity=a.id AND r.teacher=m.account)));
    PRAGMA user_version=18;`);
  // Repair earlier withdrawals, including databases where the enrollment
  // links have already been removed. Never alter a launched recruitment.
  for(const id of db.prepare(`SELECT DISTINCT p.student FROM participants p
    JOIN recruitments q ON q.program=p.program JOIN current_programs a ON a.id=q.program
    WHERE q.started='' AND EXISTS(SELECT 1 FROM departed_students d WHERE d.account=p.student
      AND d.year=(SELECT year FROM school_settings))
      AND NOT EXISTS(SELECT 1 FROM memberships WHERE account=p.student)`).pluck().all())
    withdrawApplications(db,id);
}
function withdrawApplications(db,id){
  const rows=db.prepare(`SELECT p.program FROM participants p JOIN recruitments q ON q.program=p.program
    JOIN current_programs a ON a.id=p.program WHERE p.student=? AND q.started=''`).pluck().all(id);
  for(const program of rows){
    db.prepare('DELETE FROM candidates WHERE program=? AND student=?').run(program,id);
    db.prepare('DELETE FROM participants WHERE program=? AND student=?').run(program,id);
    db.prepare('UPDATE recruitments SET revision=revision+1 WHERE program=?').run(program);
  }
}
function remove(db,teacher,kind,scope){
  db.prepare('DELETE FROM staff_roles WHERE teacher=? AND kind=? AND scope=?').run(teacher,kind,scope);
  if(kind==='home'&&db.prepare('SELECT 1 FROM home_links WHERE account=? AND room=?').get(teacher,scope)){
    db.prepare('DELETE FROM memberships WHERE account=? AND room=?').run(teacher,scope);
    db.prepare('DELETE FROM class_reviewers WHERE teacher=? AND activity IN (SELECT id FROM activities WHERE room=?)').run(teacher,scope);
  }
  access.invalidate(db,teacher);
}
function setRoom(db,user,data){
  if(user.role!=='admin')reject(403,'관리자만 담당자를 지정할 수 있습니다.');
  const {room,previous,teachers}=data;
  const valid=x=>Array.isArray(x)&&x.every(v=>typeof v==='string')&&x.length===new Set(x).size;
  if(typeof room!=='string'||!db.prepare('SELECT 1 FROM school_rooms WHERE room=?').get(room)||
    !valid(previous)||!valid(teachers)||data.confirm!==true)reject(400,'학급과 담당 교사를 확인하세요.');
  const current=db.prepare("SELECT teacher FROM staff_roles WHERE kind='home' AND scope=? ORDER BY teacher").pluck().all(room);
  if(JSON.stringify(current)!==JSON.stringify([...previous].sort())||
     data.year!==db.prepare('SELECT year FROM school_settings').pluck().get())
    reject(409,'학년도나 담임이 변경됐습니다. 새로고침 후 다시 확인하세요.');
  const active=db.prepare("SELECT 1 FROM accounts WHERE role='teacher' AND id=? AND id NOT IN (SELECT account FROM account_holds)");
  if(teachers.some(t=>!current.includes(t)&&!active.get(t)))reject(409,'사용 중인 교사만 담임으로 지정할 수 있습니다.');
  const added=teachers.filter(t=>!current.includes(t)),removed=current.filter(t=>!teachers.includes(t));
  if(!teachers.length&&removed.length&&data.clear!==true)reject(409,'담임 전체 해제를 다시 확인하세요.');
  for(const t of removed)remove(db,t,'home',room);
  for(const t of added){
    db.prepare("INSERT INTO staff_roles VALUES(?,'home',?)").run(t,room);
    access.invalidate(db,t);
  }
  if(added.length||removed.length)access.audit(db,user.id,'학급별 담임 변경',JSON.stringify({room,added,removed}),added.length+removed.length);
  return {ok:true};
}
// Active seats and the history of a direct activity have different lifetimes.
// If a seat was filled in the meantime, let the teacher explicitly re-add the
// returning student later. Never displace a current participant.
function restoreDirect(db,student){
  db.prepare(`UPDATE participants SET state='pending' WHERE student=? AND state='accepted'
    AND program IN (SELECT a.id FROM current_programs a WHERE a.mode='direct'
      AND NOT EXISTS(SELECT 1 FROM course_programs c WHERE c.program=a.id)
      AND (SELECT count(*) FROM live_participants l WHERE l.program=a.id AND l.student!=?)>=a.capacity)`)
    .run(student,student);
}
function depart(db,id,year){
  withdrawApplications(db,id);
  db.prepare(`INSERT OR REPLACE INTO departed_students
    SELECT ?,a.id,a.name,r.grade,m.room,p.number FROM accounts a JOIN memberships m ON m.account=a.id
    JOIN school_rooms r ON r.room=m.room LEFT JOIN student_profiles p ON p.account=a.id
    WHERE a.role='student' AND a.id=?`).run(year,id);
  const rows=db.prepare('SELECT c.id,c.teacher FROM courses c JOIN course_members m ON c.id=m.course WHERE m.student=? AND c.year=?').all(id,year);
  for(const row of rows){
    archiveMember(db,row.id,id);
    db.prepare('DELETE FROM course_members WHERE course=? AND student=?').run(row.id,id);
    db.prepare('UPDATE courses SET revision=revision+1 WHERE id=?').run(row.id);
    access.invalidate(db,row.teacher);
  }
  db.prepare('DELETE FROM memberships WHERE account=?').run(id);
}
function archiveMember(db,course,student){
  db.prepare(`INSERT OR REPLACE INTO former_course_members SELECT ?,a.id,m.room,p.number FROM accounts a
    LEFT JOIN memberships m ON m.account=a.id LEFT JOIN student_profiles p ON p.account=a.id WHERE a.id=?`).run(course,student);
}
module.exports={restoreDirect,migrate,continuity,remove,setRoom,depart,archiveMember};
