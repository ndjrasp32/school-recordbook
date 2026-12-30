'use strict';
const {reject} = require('./account-store');

function kstMinute() {
  return new Date(Date.now() + 9*3600000).toISOString().slice(0,16);
}

function studentInfo(db,id) {
  return db.prepare(`SELECT s.id,s.name,m.room,c.grade,p.number FROM accounts s
    JOIN memberships m ON m.account=s.id LEFT JOIN school_rooms c ON c.room=m.room
    LEFT JOIN student_profiles p ON p.account=s.id WHERE s.role='student' AND s.id=?`).get(id);
}

function staffAccess(db,teacher,student) {
  const row = studentInfo(db,student);
  if (!row) reject(404,'학생을 찾을 수 없습니다.');
  const rights = db.prepare(`SELECT kind FROM staff_roles WHERE teacher=?
    AND ((kind='home' AND scope=?) OR (kind='lead' AND scope=?))`).all(teacher,row.room,String(row.grade));
  return {row, home:rights.some(r=>r.kind==='home'), lead:rights.some(r=>r.kind==='lead')};
}

function reportAccess(db,user,activity,student) {
  const task = db.prepare(`SELECT a.*, step.program,step.deadline,step.label,step.fileMode FROM active_activities a
    LEFT JOIN submission_steps step ON step.activity=a.id WHERE a.id=?`).get(activity);
  if (!task) reject(404,'활동을 찾을 수 없습니다.');
  const member = id => !!db.prepare('SELECT 1 FROM memberships WHERE room=? AND account=?').get(task.room,id);
  const participating = task.program
    ? !!db.prepare("SELECT 1 FROM live_participants WHERE program=? AND student=?").get(task.program,student)
    : member(student);
  if(user.role==='student'&&user.id===student){
    if(participating)return {task,student:true};
    // Moving rooms never opens a former class. Only an existing, returned
    // report follows its author until they resubmit it.
    if(!task.program&&task.category!=='교과세특'&&studentInfo(db,student)&&
       db.prepare(`SELECT 1 FROM records WHERE student=? AND activity=? AND reviewer IS NOT NULL
         AND status IN ('returned','draft')`).get(student,activity))return {task,student:true};
  }
  if (user.role==='teacher') {
    const {home,lead} = staffAccess(db,user.id,student);
    // A move to another room changes the homeroom for this student's saved
    // reports. It never gives access to classmates or to a subject course.
    const classroom=home&&!task.program&&task.category!=='교과세특'&&
      !!db.prepare("SELECT 1 FROM records WHERE activity=? AND student=? AND status!='draft'").get(activity,student);
    const manage = classroom || (participating && (task.program ? task.owner===user.id :
      !!db.prepare('SELECT 1 FROM class_review_scope WHERE activity=? AND teacher=?').get(activity,user.id)));
    if(task.category==='교과세특'){
      if(manage||lead)return {task,manage,home:false,lead:false,gradeRead:lead};
    }else if (manage || home || lead) return {task, manage, home, lead};
  }
  reject(404,'이 활동의 담당 학생을 찾을 수 없습니다.');
}

function checkDeadline(task,record) {
  // A student may save an intermediate draft while responding to a return.
  const revising=record?.status==='returned'||(record?.status==='draft'&&record.reviewer);
  if (task.deadline && kstMinute() > task.deadline && !revising)
    reject(409,'제출 기한이 지났습니다. 활동 담당 선생님께 문의하세요.');
}

module.exports = {kstMinute,studentInfo,staffAccess,reportAccess,checkDeadline};

