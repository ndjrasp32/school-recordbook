'use strict';

const {createHash}=require('node:crypto');
const {field,reject,subjectsOf,normalizeSubjects,writeSubjects}=require('./account-store');
const {kstMinute}=require('./report-access');

function guard(user) {
  if (!['teacher','student'].includes(user.role)) reject(403,'학생 또는 교사 계정이 필요합니다.');
}

function profile(db,user) {
  guard(user);
  if (user.role==='student') return {number:db.prepare('SELECT number FROM student_profiles WHERE account=?').get(user.id)?.number};
  return {
    choices:db.prepare('SELECT DISTINCT subject FROM teacher_subjects ORDER BY subject').all().map(r=>r.subject),
    trash:db.prepare(`SELECT p.id,p.title,p.day,t.removed,'program' kind FROM trashed_programs t
      JOIN current_programs p ON p.id=t.id WHERE p.owner=?
      UNION ALL SELECT a.id,a.title,a.day,t.removed,'classwork' FROM trashed_classwork t
      JOIN current_activities a ON a.id=t.id WHERE a.owner=? AND EXISTS(SELECT 1 FROM memberships WHERE account=a.owner AND room=a.room) ORDER BY removed DESC`).all(user.id,user.id)
  };
}

// Times in program_steps are school-local ISO minutes. The final minute is
// inclusive, as it is in checkDeadline. No client clock or browser timezone.
function phase(due,now) {
  if (!due) return 'none';
  if (due<now) return 'past';
  const days=(Date.parse(due.slice(0,10))-Date.parse(now.slice(0,10)))/86400000;
  return days===0?'today':days===1?'tomorrow':days<=3?'soon':'new';
}

function snapshot(db,user,now=kstMinute()) {
  guard(user);
  const teacher=user.role==='teacher';
  // Only confirmed participants and the teacher who opened a program see
  // its deadlines. Teachers get aggregate counts, never the content of drafts.
  const rows=teacher?db.prepare(`SELECT s.activity,p.id program,p.title,s.label,s.deadline,
      EXISTS(SELECT 1 FROM recruitments q WHERE q.program=p.id AND q.started='') recruiting,
      (SELECT count(*) FROM live_participants m WHERE m.program=p.id AND m.state='accepted') total,
      count(r.student) received,count(CASE WHEN r.status='submitted' THEN 1 END) waiting,
      coalesce(sum(r.version),0) version
    FROM active_programs p JOIN program_steps s ON s.program=p.id
    LEFT JOIN live_reports r ON r.activity=s.activity AND r.status IN ('submitted','approved')
    WHERE p.owner=? GROUP BY s.activity`).all(user.id)
  :db.prepare(`SELECT s.activity,p.id program,p.title,s.label,s.deadline,r.status,r.version,
      r.reviewer IS NOT NULL AS reviewed, EXISTS(SELECT 1 FROM step_revisions v WHERE v.activity=s.activity AND v.schedule_version>0) AS rescheduled
    FROM live_participants m JOIN active_programs p ON p.id=m.program JOIN program_steps s ON s.program=p.id
    LEFT JOIN records r ON r.activity=s.activity AND r.student=m.student
    WHERE m.student=? AND m.state='accepted'`).all(user.id);
  // A returned class report follows its author across room changes. Keep it
  // out of dated tasks, including while the student saves a revised draft.
  const corrections=teacher?[]:db.prepare(`SELECT r.activity,a.title,r.status,r.version,'' deadline,
      '학급 활동' label,1 reviewed
    FROM records r JOIN active_activities a ON a.id=r.activity
    WHERE r.student=? AND r.reviewer IS NOT NULL AND r.status IN ('returned','draft')
      AND a.category!='교과세특' AND NOT EXISTS(SELECT 1 FROM program_steps s WHERE s.activity=a.id)
      AND EXISTS(SELECT 1 FROM memberships m WHERE m.account=r.student)
    ORDER BY r.updated DESC,r.activity`).all(user.id);
  // Only the current room's undated tasks. Keep bodies, student identifiers
  // and files out of the compact calendar. Returns have their own notices.
  const classwork=teacher?[]:db.prepare(`SELECT a.id activity,a.title,r.status
    FROM memberships m JOIN active_activities a ON a.room=m.room
    LEFT JOIN records r ON r.student=m.account AND r.activity=a.id
    WHERE m.account=? AND a.category!='교과세특'
      AND NOT EXISTS(SELECT 1 FROM program_steps s WHERE s.activity=a.id)
      AND (r.reviewer IS NULL OR r.status NOT IN ('returned','draft'))
    ORDER BY CASE r.status WHEN 'draft' THEN 0 WHEN 'submitted' THEN 2 WHEN 'approved' THEN 3 ELSE 1 END,
      a.day DESC,a.title,a.id`).all(user.id);
  const seen=new Map(db.prepare('SELECT activity,token FROM notification_reads WHERE account=?').all(user.id).map(r=>[r.activity,r.token]));
  const hideDone=!teacher && !!db.prepare('SELECT hide_done FROM planner_preferences WHERE account=?').get(user.id)?.hide_done;
  const reminders={new:'새 제출 기한',soon:'마감 임박',tomorrow:'내일 마감',today:'오늘 마감',past:'기한 경과'};
  let unread=0;
  for (const r of [...rows,...corrections]) {
    r.phase=phase(r.deadline,now);
    r.done=!teacher && ['approved','submitted'].includes(r.status);
    r.revise=!teacher && (r.status==='returned'||(r.status==='draft'&&!!r.reviewed));
    r.notice=teacher ? (r.recruiting?'명단 확정 전':r.waiting ? '검토 대기 '+r.waiting+'건' : r.phase==='new'?'제출 일정 등록':reminders[r.phase])
      : r.revise?'보완 요청':r.status==='approved'?'기록 확정':r.done?'':reminders[r.phase];
    if(!teacher&&!r.revise&&!r.done&&r.rescheduled) r.notice=r.phase==='new'?'기한 변경':'기한 변경 · '+r.notice;
    // A read receipt covers only this state. A new deadline phase, return or
    // submission must surface even if an older tab marks its list as read.
    const state=teacher?[r.phase,r.recruiting,r.total,r.received,r.waiting,r.version]:
      r.done||r.revise?[r.notice,r.version]:[r.phase];
    r.token=createHash('sha256').update(JSON.stringify([user.id,r.activity,r.deadline,...state])).digest('hex');
    // Saving one's own revision is not a new request from the teacher.
    r.unread=!!r.notice && !(r.revise&&r.status==='draft') && seen.get(r.activity)!==r.token;
    if (r.unread) unread++;
    delete r.version;delete r.reviewed;
  }
  const group=r=>r.done?3:r.phase==='past'&&!r.revise?2:1;
  rows.sort((a,b)=>group(a)-group(b)||(group(a)>=2?-1:1)*a.deadline.localeCompare(b.deadline)||a.title.localeCompare(b.title,'ko')||a.activity.localeCompare(b.activity));
  const pending=teacher?0:db.prepare("SELECT count(*) n FROM participants m JOIN active_programs p ON p.id=m.program JOIN recruitments q ON q.program=p.id WHERE m.student=? AND q.started=''").get(user.id).n;
  return {rows,corrections,classwork,pending,now,hideDone,unread};
}

// All writes are inside the journal's BEGIN IMMEDIATE transaction.
function update(db,user,op,data) {
  guard(user);
  if (op==='read-notices') {
    if (!Array.isArray(data.tokens)||data.tokens.length>1000||data.tokens.some(t=>typeof t!=='string'||t.length!==64))
      reject(400,'확인할 알림을 선택하세요.');
    const wanted=new Set(data.tokens);
    const save=db.prepare(`INSERT INTO notification_reads VALUES(?,?,?)
      ON CONFLICT(account,activity) DO UPDATE SET token=excluded.token`);
    const {rows,corrections}=snapshot(db,user);
    for (const r of [...rows,...corrections])
      if (r.unread&&wanted.has(r.token)) save.run(user.id,r.activity,r.token);
    return {ok:true};
  }
  if (op==='hide-done') {
    if (user.role!=='student'||typeof data.hide!=='boolean') reject(400,'제출 완료 표시를 확인하세요.');
    db.prepare(`INSERT INTO planner_preferences VALUES(?,?) ON CONFLICT(account)
      DO UPDATE SET hide_done=excluded.hide_done`).run(user.id,Number(data.hide));
    return {ok:true};
  }
  if (user.role!=='teacher') reject(403,'담당 교사만 변경할 수 있습니다.');
  if (op==='my-subjects') {
    if (JSON.stringify(data.previous)!==JSON.stringify(subjectsOf(db,user.id)))
      reject(409,'담당 교과목이 변경되었습니다. 새로고침 후 확인해 주세요.');
    const subjects=normalizeSubjects(data.subjects);
    if (subjects.length>100) reject(400,'담당 교과목은 최대 100개입니다.');
    writeSubjects(db,user.id,subjects);
    return {ok:true};
  }
  if (op!=='trash' && op!=='restore') reject(404,'지원하지 않는 작업입니다.');
  const id=field(data.id,80);
  const program=data.kind==='program';
  if (!program && data.kind!=='classwork') reject(400,'활동 유형을 확인하세요.');
  const entry=program?db.prepare('SELECT id FROM current_programs WHERE id=? AND owner=?').get(id,user.id)
    :db.prepare(`SELECT id FROM current_activities WHERE id=? AND owner=?
      AND EXISTS(SELECT 1 FROM memberships WHERE account=current_activities.owner AND room=current_activities.room)
      AND NOT EXISTS(SELECT 1 FROM program_steps WHERE activity=current_activities.id)`).get(id,user.id);
  if (!entry) reject(404,'직접 개설한 활동을 선택하세요.');
  // Store one tombstone per program. All rounds, answers, files and review
  // histories remain linked, and reappear together on restore.
  const table=program?'trashed_programs':'trashed_classwork';
  const result=op==='trash'?db.prepare('INSERT OR IGNORE INTO '+table+' VALUES(?,?)').run(id,new Date().toISOString())
    :db.prepare('DELETE FROM '+table+' WHERE id=? AND removed=?').run(id,field(data.removed,40));
  if (!result.changes) reject(409,'활동 상태가 이미 변경되었습니다. 새로고침해 주세요.');
  return {ok:true};
}
module.exports={snapshot,profile,update,phase};
