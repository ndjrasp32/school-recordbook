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
function depart(db,id,year){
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
module.exports={migrate,remove,setRoom,depart,archiveMember};
