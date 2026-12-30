'use strict';
const {execFile}=require('node:child_process');
const path=require('node:path');
const {structure}=require('./school-store');
const {requireRole}=require('./programs');
const {reject}=require('./account-store');

// Keep the home page and PDF on the same roster and activity boundaries.
const currentStudents=`SELECT a.id,coalesce(min(c.grade),0) grade FROM accounts a
    LEFT JOIN memberships m ON a.id=m.account LEFT JOIN school_rooms c ON c.room=m.room WHERE a.role='student' AND a.id NOT IN (SELECT student FROM graduates) AND a.id NOT IN (SELECT account FROM account_holds) GROUP BY a.id`;
const currentActivities=`SELECT owner,day,mode FROM active_programs WHERE day>=? AND day<?
    UNION ALL SELECT owner,day,'class' mode FROM active_activities a WHERE day>=? AND day<?
    AND NOT EXISTS(SELECT 1 FROM program_steps WHERE activity=a.id)`;
const asOfKst=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,16).replace('T',' ');

// Aggregate in SQLite. Opening the dashboard never loads the account directory,
// individual reports, attachment metadata or AI settings into the workspace.
function dashboard(db,user,school) {
  requireRole(user,'admin');
  const {from,until,counts}=school;
  const grades=Array.from({length:counts.length+1},(_,grade)=>({grade,students:0,active:0}));
  const totals=db.prepare(`SELECT count(*) activities,count(DISTINCT owner) organizers
    FROM (${currentActivities})`).get(from,until,from,until);
  totals.teachers=db.prepare("SELECT count(*) n FROM accounts WHERE role='teacher'").get().n;
  Object.assign(totals,{students:0,active:0,reports:0,submitted:0});
  const missing={...unassigned(db,school),students:0};
  const grouped=db.prepare(`WITH roster AS (${currentStudents}), work AS (
      SELECT r.student,count(*) reports,sum(r.status='submitted') pending
      FROM live_reports r JOIN active_activities a ON r.activity=a.id
      WHERE r.status!='draft' AND a.day>=? AND a.day<? GROUP BY r.student
    )
    SELECT s.grade,count(*) students,count(w.student) active,
      total(w.reports) reports,total(w.pending) submitted,
      sum(s.grade=0 OR p.number IS NULL) incomplete
    FROM roster s LEFT JOIN work w ON w.student=s.id
    LEFT JOIN student_profiles p ON p.account=s.id GROUP BY s.grade`);
  for (const row of grouped.iterate(from,until)) {
    Object.assign(grades[row.grade],{students:row.students,active:row.active});
    for (const key of ['students','active','reports','submitted']) totals[key]+=row[key];
    missing.students+=row.incomplete;
  }
  // Only aggregates belong on the initial page, even during a year change.
  const teaching=db.prepare(`SELECT count(DISTINCT c.id) classes,
      count(DISTINCT c.teacher) teachers,count(DISTINCT m.student) students,
      count(DISTINCT CASE WHEN t.account IS NOT NULL THEN c.id END) paused
    FROM courses c LEFT JOIN course_members m ON c.id=m.course AND m.student NOT IN (SELECT account FROM account_holds)
    LEFT JOIN account_holds t ON c.teacher=t.account WHERE c.year=?`).get(school.year);
  teaching.activeStaff=db.prepare("SELECT count(*) n FROM accounts WHERE role='teacher' AND id NOT IN (SELECT account FROM account_holds)").get().n;
  return {progress:require('./year-cycle').progress(db,school),asOf:asOfKst(),totals,grades:grades.filter(g=>g.grade||g.students),missing,teaching};
}

// Count each scope once, including shared duties. The report gets only counts.
function unassigned(db,{rooms,counts}) {
  const missing={home:[],lead:[]};
  const assigned={home:new Set(),lead:new Set()};
  for (const {kind,scope} of db.prepare(`SELECT DISTINCT kind,scope FROM staff_roles
    WHERE teacher NOT IN (SELECT account FROM account_holds)`).iterate()) assigned[kind].add(scope);
  for (const r of rooms) if (!assigned.home.has(r.room)) missing.home.push(r.grade+'-'+r.num);
  for (let g=1;g<=counts.length;g++) if (!assigned.lead.has(String(g))) missing.lead.push(g);
  return missing;
}

// Snapshot counts. Do not select answers, filenames, names, contacts or keys.
// Activity dates are stable when another teacher updates a report later.
function usage(db,user) {
  requireRole(user,'admin');
  const school=structure(db);
  const {year,from,until,counts,rooms}=school;
  const missing=unassigned(db,school);
  const coverage={grades:counts.length,rooms:rooms.length,
    withHome:rooms.length-missing.home.length,withLead:counts.length-missing.lead.length};
  const modes={direct:0,first:0,select:0,class:0};
  const rounds={progress:0,final:0,class:0};
  const months=Array.from({length:12},(_,i)=>({month:(i+2)%12+1,activities:0,reports:0,approved:0}));
  const byMonth=day=>months[(Number(day.slice(5,7))+9)%12];
  const grades=Array.from({length:counts.length+1},(_,grade)=>({grade,students:0,active:0,reports:0,approved:0,sections:0,complete:0}));
  const totals={students:0,teachers:0,active:0,staff:0,activities:0,participations:0,reports:0,approved:0,submitted:0,returned:0,observations:0,sections:0,complete:0,files:0};
  const areas=[0,0,0];
  const operators=new Set();
  const students=new Map();
  for (const r of db.prepare(currentStudents).iterate()) {
    students.set(r.id,{grade:grades[r.grade],active:false,saved:0});
    grades[r.grade].students++; totals.students++;
  }
  totals.teachers=db.prepare("SELECT count(*) n FROM accounts WHERE role='teacher'").get().n;
  for (const r of db.prepare(currentActivities).iterate(from,until,from,until)) {
    totals.activities++;modes[r.mode]++;byMonth(r.day).activities++;operators.add(r.owner);
  }
  // Count each student/program pair once, including direct enrollment.
  // A traditional classroom task has no sign-up list, so use submitted work.
  totals.organizers=operators.size;
  const participants=new Set();
  for (const r of db.prepare(`SELECT m.student,count(*) n FROM live_participants m JOIN active_programs p ON m.program=p.id
    WHERE m.state='accepted' AND p.day>=? AND p.day<? GROUP BY m.student`).iterate(from,until)) {
    if (!students.has(r.student)) continue;
    participants.add(r.student);
    totals.participations+=r.n;
  }
  for (const r of db.prepare(`SELECT r.student,r.status,r.reviewer,a.day,s.program,s.fileMode,
    (SELECT count(*) FROM assignment_files f WHERE f.activity=r.activity AND f.student=r.student AND f.linked=1) files
    FROM live_reports r JOIN active_activities a ON r.activity=a.id LEFT JOIN submission_steps s ON s.activity=a.id
    WHERE r.status!='draft' AND a.day>=? AND a.day<?`).iterate(from,until)) {
    const student=students.get(r.student),m=byMonth(r.day);
    if (!student) continue;
    if (!student.active) {student.active=true;student.grade.active++;totals.active++;}
    rounds[!r.program?'class':r.fileMode==='progress'?'progress':'final']++;
    student.grade.reports++;m.reports++;totals.reports++;totals[r.status]++;totals.files+=r.files;
    if (r.status==='approved') {student.grade.approved++;m.approved++;}
    if (!r.program) {totals.participations++;participants.add(r.student);}
    if (r.reviewer) operators.add(r.reviewer);
  }
  for (const r of db.prepare('SELECT author FROM latest_observations WHERE day>=? AND day<?').iterate(from,until)) {
    operators.add(r.author);totals.observations++;
  }
  for(const r of db.prepare(`SELECT DISTINCT e.editor FROM observation_edits e JOIN latest_observations o
    ON e.observation=o.id WHERE o.day>=? AND o.day<?`).iterate(from,until))operators.add(r.editor);
  for (const r of db.prepare(`SELECT DISTINCT e.editor FROM report_edits e JOIN active_activities a ON a.id=e.activity
    WHERE a.day>=? AND a.day<?`).iterate(from,until)) operators.add(r.editor);
  const names=require('./programs').areas;
  for (const r of db.prepare("SELECT student,editor,area FROM student_sections WHERE body!=''").iterate()) {
    const s=students.get(r.student);
    if (!s||!names.includes(r.area)) continue;
    operators.add(r.editor);s.saved++;s.grade.sections++;totals.sections++;areas[names.indexOf(r.area)]++;
    if (s.saved===3) {s.grade.complete++;totals.complete++;}
  }
  totals.staff=operators.size;
  totals.participants=participants.size;
  return {year,asOf:asOfKst(),
    totals,months,grades:grades.filter(r=>r.grade||r.students),areas,coverage,modes,rounds};
}

// Produce a vector PDF from aggregates only, in memory. Bound simultaneous
// work, process time, and output size independently of the web server.
let busy=false;
async function pdf(snapshot) {
  if (busy) reject(429,'PDF를 생성하고 있습니다. 잠시 후 다시 시도하세요.');
  busy=true;
  try {
    return await new Promise((resolve,fail)=>{
      const child=execFile('/usr/bin/python3',['-I','-B',path.join(__dirname,'usage-pdf.py')],
        {encoding:'buffer',timeout:12000,maxBuffer:3*1024*1024},(error,stdout)=>{
          if (error||!stdout?.subarray(0,5).equals(Buffer.from('%PDF-'))) fail(Object.assign(Error('통계 PDF를 생성하지 못했습니다.'),{status:503}));
          else resolve(stdout);
        });
      child.stdin.on('error',fail);
      const {version}=require('./package.json');
      const identity=require('./identity');
      child.stdin.end(JSON.stringify({...snapshot,version,school:identity.school,title:identity.title}));
    });
  } finally {busy=false;}
}
// School-wide staff data is admin only. Grade leads use a separately scoped request.
// Never add these rows to usage() or the PDF snapshot.
function teacherUsage(db,user,grade=null) {
  if (grade===null) requireRole(user,'admin');
  else {
    requireRole(user,'teacher');
    if (!Number.isInteger(grade) || grade<1 || !require('./school-store').roles(db,user.id).lead.includes(grade))
      reject(403,'담당 학년만 조회할 수 있습니다.');
  }
  const {year,from,until}=structure(db);
  const teachers=db.prepare("SELECT id,name FROM accounts WHERE role='teacher' ORDER BY name,id").all();
  const index=new Map(teachers.map(t=>[t.id,Object.assign(t,{activities:[]})]));
  const rows=db.prepare(`WITH pupils AS (
      SELECT DISTINCT m.account FROM memberships m JOIN school_rooms c ON c.room=m.room WHERE c.grade=:grade
    ), submitted AS (
      SELECT a.id, count(*) AS reports, sum(r.status='approved') AS approved
      FROM active_activities a JOIN live_reports r ON r.activity=a.id
      WHERE a.day>=:from AND a.day<:until AND r.status!='draft'
        AND (:grade IS NULL OR r.student IN pupils) GROUP BY a.id
    ), enrolled AS (
      SELECT program,count(*) AS total FROM live_participants WHERE state='accepted'
        AND (:grade IS NULL OR student IN pupils) GROUP BY program
    )
    SELECT p.owner,p.title,p.category,p.day,p.subject,
      CASE WHEN p.grade=0 THEN '전교' ELSE p.grade||'학년' END AS scope,
      count(s.activity) AS rounds,coalesce(e.total,0) AS participants,
      coalesce(sum(r.reports),0) AS reports,coalesce(sum(r.approved),0) AS approved
    FROM active_programs p LEFT JOIN program_steps s ON s.program=p.id
    LEFT JOIN submitted r ON r.id=s.activity LEFT JOIN enrolled e ON e.program=p.id
    WHERE p.day>=:from AND p.day<:until
      AND (:grade IS NULL OR p.grade=:grade OR (p.grade=0 AND e.total>0)) GROUP BY p.id
    UNION ALL
    SELECT a.owner,a.title,a.category,a.day,a.subject,a.room,1,
      coalesce(r.reports,0),coalesce(r.reports,0),coalesce(r.approved,0)
    FROM active_activities a LEFT JOIN submitted r ON r.id=a.id
    WHERE a.day>=:from AND a.day<:until
      AND (:grade IS NULL OR a.room IN (SELECT room FROM school_rooms WHERE grade=:grade))
      AND NOT EXISTS(SELECT 1 FROM program_steps s WHERE s.activity=a.id)
    ORDER BY day DESC,title`);
  for(const {owner,...item} of rows.iterate({from,until,grade})) index.get(owner)?.activities.push(item);
  if (grade===null) return {year,teachers};
  // Derive current work from already recorded facts. This is not a login log.
  const homerooms=db.prepare(`WITH staff AS (
      SELECT c.room,c.num,t.id,t.name FROM school_rooms c
      JOIN staff_roles f ON f.kind='home' AND f.scope=c.room
      JOIN accounts t ON t.id=f.teacher AND t.role='teacher' WHERE c.grade=:grade
    ), work AS (
      SELECT id,author,created AS at FROM observations
      UNION ALL SELECT observation,editor,updated FROM observation_edits
    ), notes AS (
      SELECT m.room,w.author,count(DISTINCT w.id) AS entries,count(DISTINCT o.student) AS pupils,max(w.at) AS latest
      FROM work w JOIN latest_observations o ON o.id=w.id JOIN memberships m ON m.account=o.student
      JOIN staff t ON t.room=m.room AND t.id=w.author
      WHERE o.day>=:from AND o.day<:until GROUP BY m.room,w.author
    ), saved AS (
      SELECT m.room,s.editor,count(*) AS sections,max(s.updated) AS latest
      FROM student_sections s JOIN memberships m ON m.account=s.student
      JOIN staff t ON t.room=m.room AND t.id=s.editor WHERE s.body!='' GROUP BY m.room,s.editor
    ), roster AS (
      SELECT c.room,count(*) AS students FROM school_rooms c JOIN memberships m ON c.room=m.room
      JOIN accounts a ON a.id=m.account AND a.role='student' WHERE c.grade=:grade GROUP BY c.room
    )
    SELECT t.id,t.name,t.room, coalesce(r.students,0) AS students,
      coalesce(n.entries,0) AS observations,coalesce(n.pupils,0) AS observed,
      coalesce(s.sections,0) AS sections,
      max(coalesce(n.latest,''),coalesce(s.latest,'')) AS lastWork
    FROM staff t LEFT JOIN notes n ON t.id=n.author AND t.room=n.room
    LEFT JOIN saved s ON t.id=s.editor AND t.room=s.room LEFT JOIN roster r ON r.room=t.room
    ORDER BY t.num,t.name,t.id`).all({grade,from,until});
  for (const t of homerooms) t.opened=index.get(t.id).activities.length;
  return {year,grade,teachers:teachers.filter(t=>t.activities.length),homerooms};
}
module.exports={dashboard,usage,pdf,teacherUsage};
