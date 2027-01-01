const crypto = require('node:crypto');
const {version:uiVersion}=require('./package.json');
const fs = require('node:fs');
const path = require('node:path');
const access=require('./access-control');
const assignments = require('./assignments');
const forms = require('./report-forms');
const programs = require('./programs');
const planner = require('./planner');
const {structure, roles, yearSpan} = require('./school-store');
const {reportAccess, checkDeadline, kstMinute, staffAccess} = require('./report-access');
const ai = require('./school-ai');
const { createUploadQueue } = require('./upload-queue');
const { openDatabase, addAccount, subjectsOf, managedAccounts, changeRooms, choosePassword, matchesPassword, reject, field } = require('./account-store');

const { headers: rosterHeaders, teacherHeaders, validateRoster, importStudents, importTeachers, resetStudentPassword } = require('./student-roster');

const categories = ['교과세특', '자율활동', '진로활동', '행동특성 및 종합의견'];
const lifetime = 8 * 60 * 60 * 1000;

function csvValue(value) {
  let text = String(value ?? '');
  if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

function createJournal(options={}) {
  const db = openDatabase(options.directory);
  // Never reuse a trial login in a later run.
  let trialLocked=!!options.directory,trialGeneration=0,trialAI=false;

  if(options.directory)db.exec('DELETE FROM sessions');
  function entryInfo() {
    return {...db.prepare('SELECT year FROM school_settings').get(),...(options.directory?{trial:true,restricted:trialLocked,trialAI}:{})};
  }
  const journal={handle,entryInfo,pilot:false,adminSession(key){
    return db.prepare("SELECT s.expires FROM sessions s JOIN accounts a ON a.id=s.account WHERE digest=? AND expires>? AND a.role='admin' AND a.id='admin' AND a.must_change_password=0").get(key,Date.now());
  },logoutAdmin(key){db.prepare("DELETE FROM sessions WHERE digest=? AND account='admin'").run(key);}};
  const cycle=require('./year-cycle'),years=cycle.manager(db,key=>{
    if(options.directory){trialGeneration++;trialLocked=true;trialAI=false;}
    options.parent?.logoutAdmin(key);
    jobs.clear();require('./report-text').clear(db);
  });
  const courseImports=require('./course-import').manager(db);
  const transfers = createUploadQueue();
  const jobs = ai.createJobs(db);
  const copies=require('./work-copy');
  copies.expire(db);
  assignments.expire(db);
  setInterval(() => {
    try { copies.expire(db); assignments.expire(db); }
    catch (error) { console.error('임시 과제물 정리 지연', error.code); }
  }, 60 * 60 * 1000).unref();
  const dummySalt = crypto.randomBytes(16).toString('hex');
  const failures = new Map();
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const roomsOf = id => db.prepare('SELECT room FROM memberships WHERE account=? ORDER BY room').all(id).map(row => row.room);

  function workspace(user, studentFilter = null, view = null) {
    const school=structure(db);

    const base={user,school,accessStamp:access.stamp(db,user),trial:!!options.directory,trialAI};
    if(user.role==='teacher')base.rosterStamp=access.rosterStamp(db,user);
    if(user.role==='admin')base.yearPending=cycle.waiting(db);
    if (view==='usage' && user.role==='admin') return base;
    if (view==='dashboard' && user.role==='admin') return {...base,dashboard:require('./usage').dashboard(db,user,school)};
    const common={...base,ai:ai.settings(db,user)};
    if(options.directory&&!trialAI&&user.role==='teacher'){
      common.ai.shared=null;common.ai.personal=null;
    }
    if (user.role === 'admin') {
      const accounts=managedAccounts(db);
      return {...common,recordRules:programs.recordRulesFor(school.year),accounts,staff:Object.fromEntries(accounts.filter(a=>a.role==='teacher').map(a=>[a.id,roles(db,a.id)]))};
    }
    const teacher = user.role === 'teacher';
    const courseCount=teacher?db.prepare('SELECT count(*) FROM courses WHERE year=(SELECT year FROM school_settings) AND teacher=?').pluck().get(user.id):0;
    const activities = teacher ? db.prepare(`SELECT a.*,t.name AS teacher,v.inherited
      FROM class_review_scope v JOIN active_activities a ON a.id=v.activity JOIN accounts t ON t.id=a.owner
      WHERE v.teacher=? ORDER BY a.day DESC,a.title,a.id`).all(user.id)
    :db.prepare(`SELECT a.*, t.name AS teacher,step.program,step.deadline,step.label AS stepLabel,step.fileMode,
      EXISTS(SELECT 1 FROM course_programs x JOIN former_course_members f ON f.course=x.course
        WHERE x.program=step.program AND f.student=:id) AS former,
      EXISTS(SELECT 1 FROM participants p JOIN active_programs g ON g.id=p.program
        WHERE p.program=step.program AND p.student=:id AND p.state='pending' AND g.mode='direct'
          AND NOT EXISTS(SELECT 1 FROM course_programs c WHERE c.program=p.program)) AS rejoining
      FROM active_activities a JOIN accounts t ON t.id=a.owner LEFT JOIN submission_steps step ON step.activity=a.id
      WHERE (step.program IS NULL AND (EXISTS(SELECT 1 FROM memberships WHERE room=a.room AND account=:id)
        OR EXISTS(SELECT 1 FROM records WHERE activity=a.id AND student=:id)))
        OR EXISTS(SELECT 1 FROM live_participants WHERE program=step.program AND student=:id)
        OR ((former OR rejoining) AND EXISTS(SELECT 1 FROM records WHERE activity=a.id AND student=:id AND status!='draft'))
      ORDER BY a.day DESC,step.deadline,a.title,a.id`).all({id:user.id});
    let records = db.prepare(`SELECT r.*, s.name AS studentName, t.name AS teacherName FROM records r
      JOIN active_activities a ON a.id=r.activity
      JOIN accounts s ON s.id=r.student LEFT JOIN accounts t ON t.id=r.reviewer
      WHERE (? IS NULL OR r.student=?) AND (r.student=? OR (? AND r.status!='draft'
        AND EXISTS(SELECT 1 FROM class_review_scope v WHERE v.activity=a.id AND v.teacher=?)
        AND EXISTS(SELECT 1 FROM memberships WHERE room=a.room AND account=r.student)))
      ORDER BY a.day, a.id, s.name, s.id`).all(studentFilter, studentFilter, user.id, Number(teacher), user.id);
    const roster = teacher ? db.prepare(`SELECT s.id, s.name, m.room, profile.number FROM accounts s
      JOIN memberships m ON m.account=s.id
      LEFT JOIN student_profiles profile ON profile.account=s.id
      WHERE s.role='student' AND m.room IN (SELECT room FROM memberships WHERE account=?
        UNION SELECT room FROM class_review_scope WHERE teacher=? AND inherited=1)
      AND (? IS NULL OR s.id=?) ORDER BY m.room,profile.number IS NULL,profile.number,s.name,s.id`).all(user.id,user.id,studentFilter,studentFilter) : [];
    if (teacher) {
      const reviewers=db.prepare('SELECT teacher FROM class_reviewers WHERE activity=? ORDER BY teacher');
      const peers=db.prepare(`SELECT a.id,a.name FROM accounts a JOIN memberships m ON m.account=a.id
        WHERE m.room=? AND a.role='teacher' AND a.id!=? AND a.id NOT IN (SELECT account FROM account_holds) ORDER BY a.name`);
      for(const a of activities) if(!a.program && !a.inherited && a.owner===user.id) {
        a.reviewers=reviewers.all(a.id).map(r=>r.teacher);
        a.peers=peers.all(a.room,user.id);
      }
    }
    if(!teacher){
      const visible=new Set(activities.map(a=>a.id));
      records=records.filter(r=>visible.has(r.activity));
    }
    assignments.populate(db, records);
    if(teacher)programs.addRequests(db,records);
    const revisions=teacher?db.prepare(`SELECT r.activity,r.student,'revising' status FROM records r
      WHERE r.status='draft' AND r.reviewer IS NOT NULL AND (? IS NULL OR r.student=?)
        AND EXISTS(SELECT 1 FROM class_review_scope v JOIN memberships m ON m.room=v.room
          WHERE v.activity=r.activity AND v.teacher=? AND m.account=r.student)`).all(studentFilter,studentFilter,user.id):[];
    if (!teacher) {
      for (const a of activities) if (a.program) {
        if(a.former||a.rejoining)a.deadline=null;
        a.questions=forms.questions(db,a.id);
        a.questionVersion=db.prepare('SELECT question_version FROM step_revisions WHERE activity=?').get(a.id)?.question_version||0;
      }
      forms.populate(db,records);
    }
    const plan=planner.snapshot(db,user);
    return { ...common, pending:plan.pending, planner:plan, profile:planner.profile(db,user), roles:teacher?roles(db,user.id):undefined, courseCount,hasCourses:courseCount>0, programs:programs.listPrograms(db,user),
      areas:programs.areas,programCategories:programs.categories,serverNow:kstMinute(),fileLimits: assignments.limits, rooms: roomsOf(user.id), subjects: teacher ? subjectsOf(db, user.id) : [], categories, activities, records, revisions, roster };
  }

  function change(user, route, data) {
    if (user.role === 'admin') reject(403, '학생 또는 담당 교사 계정이 필요합니다.');
    if (route === '/api/activity') {
      if (user.role !== 'teacher') reject(403, '담당 교사만 활동을 등록할 수 있습니다.');
      if (!roomsOf(user.id).includes(data.room)) reject(403, '담당 반을 확인해 주세요.');
      const category=programs.categoryOf(data,categories);
      if(category==='교과세특')reject(403,'내 수업 · 교과세특에서 배정된 수업반을 선택하세요.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data.day)) reject(400, '영역과 활동일을 확인해 주세요.');
      programs.checkDate(data.day,...yearSpan(db));
      const subject = field(data.subject ?? '', 80, false);
      if (subject && !subjectsOf(db, user.id).includes(subject)) reject(400, '현재 배정된 담당 교과목을 선택해 주세요.');
      return programs.createOnce(db,user,'classwork',data,()=>{
        const id=crypto.randomUUID();
        db.prepare('INSERT INTO activities(id,owner,room,title,category,day,guide,subject) VALUES (?,?,?,?,?,?,?,?)').run(id, user.id, data.room,
          field(data.title, 160), category, data.day, field(data.guide, 4000), subject);
        return {ok:true,id};
      });
    }
    const studentEdit = route === '/api/record';
    if (studentEdit !== (user.role === 'student')) reject(403, '이 작업에 필요한 권한이 없습니다.');
    const student = studentEdit ? user.id : field(data.student, 64);
    const permission=reportAccess(db,user,field(data.activity,80),student);
    const activity=permission.task;
    if (!studentEdit && !permission.manage) reject(404,'담당 활동을 확인하세요.');
    const previous = db.prepare('SELECT * FROM records WHERE activity=? AND student=?').get(activity.id, student);
    if(studentEdit && activity.program) {
      const version=db.prepare('SELECT question_version FROM step_revisions WHERE activity=?').get(activity.id)?.question_version||0;
      if((data.questionVersion??0)!==version) reject(409,'질문이 바뀌었습니다. 작성한 내용을 복사한 뒤 새로고침하세요.');
    }
    const answers=studentEdit?forms.normalizeAnswers(forms.questions(db,activity.id),data.answers,data.status==='submitted'):null;
    if (data.version !== (previous?.version || 0)) {
      // An interrupted response may be retried after a successful commit. Only acknowledge
      // the exact write at the next version. A later edit or review still conflicts.
      if (studentEdit && data.returnWorkspace === true && previous && previous.version === data.version + 1 &&
          previous.status === data.status && ['doing','learning','next'].every(k => previous[k] === field(data[k] ?? '',4000,false)) &&
          Array.isArray(data.attachments) && JSON.stringify(answers)===JSON.stringify(forms.answers(db,activity.id,student))) {
        assignments.populate(db, [previous]);
        const saved = previous.attachments.map(file => file.id).sort();
        const requested = [...data.attachments].sort();
        if (saved.length === requested.length && saved.every((id,i) => id === requested[i])) return;
      }
      reject(409, '다른 화면에서 기록이 변경되었습니다. 입력 내용을 복사한 뒤 새로고침해 주세요.');
    }
    const now = new Date().toISOString();
    if (studentEdit) {
      if (['approved','submitted'].includes(previous?.status)) reject(409, '제출한 기록은 교사가 보완 요청한 뒤 수정할 수 있습니다.');
      if (!['draft','submitted'].includes(data.status)) reject(400, '기록 상태를 확인해 주세요.');
      checkDeadline(activity,previous);
      const count = assignments.setRecordFiles(db, activity.id, student, data.attachments, activity.fileMode);
      if (data.status==='submitted' && activity.fileMode==='required' && !count)
        reject(400,'최종 보고서에 파일을 한 개 이상 첨부하세요.');
      if(data.status==='draft'&&!count&&!forms.hasAnswers(answers)&&
         !['doing','learning','next'].some(k=>field(data[k]??'',4000,false)))
        reject(400,'저장할 내용이 없습니다. 글을 쓰거나 질문에 답하거나 파일을 첨부하세요. 기존 저장본은 유지됩니다.');
      const required = data.status === 'submitted' && count === 0;
      // Keep the feedback visible while the student revises a returned record.
      db.prepare(`INSERT INTO records(activity,student,version,status,doing,learning,next,feedback,updated)
        VALUES (?,?,1,?,?,?,?, '',?) ON CONFLICT(activity,student) DO UPDATE SET version=version+1,
        status=excluded.status,doing=excluded.doing,learning=excluded.learning,next=excluded.next,
        feedback=CASE WHEN excluded.status='submitted' THEN '' ELSE records.feedback END,updated=excluded.updated`)
        .run(activity.id, student, data.status, field(data.doing ?? '', 4000, required), field(data.learning ?? '', 4000, required), field(data.next ?? '', 4000, false), now);
      forms.save(db,activity.id,student,answers);
    } else {
      if (!previous || previous.status !== 'submitted') reject(409, '제출된 기록을 선택해 주세요.');
      if (!['approved','returned'].includes(data.status)) reject(400, '검토 상태를 확인해 주세요.');
      copies.guard(db,user,'revision',student,activity.id,data.editToken);
      const feedback=field(data.feedback,4000,data.status==='returned');
      if(data.status==='returned'){
        db.prepare('INSERT INTO request_history VALUES(?,?,?,?)').run(activity.id,student,previous.version+1,feedback);
      }else if(feedback&&data.finalReview!==true&&db.prepare(
        'SELECT 1 FROM request_history WHERE activity=? AND student=? AND body=? LIMIT 1'
      ).get(activity.id,student,feedback)){
        reject(409,'이전 보완 요청이 의견란에 남아 있습니다. 새로고침한 뒤 최종 의견을 확인하세요.');
      }
      db.prepare('UPDATE records SET version=version+1,status=?,feedback=?,reviewer=?,updated=? WHERE activity=? AND student=?')
        .run(data.status,feedback,user.id,now,activity.id,student);
    }
    db.prepare('DELETE FROM writing_drafts WHERE account=? AND kind=? AND entry=? AND student=?')
      .run(user.id,studentEdit?'report':'review',activity.id,student);
  }

  async function handle(req, res, url, readBody, json, readBytes) {
    try {
      let route = url.pathname;
      if (req.method === 'GET' && route === '/api/year') return json(res,200,entryInfo());
      if (req.method === 'GET' && (route === '/api/student-template.csv' || route === '/api/teacher-template.csv')) {
        const teacher = route === '/api/teacher-template.csv';
        const filename = teacher ? 'school-teachers.csv' : 'school-students.csv';
        res.writeHead(200, {'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${filename}"`,'Cache-Control':'no-store'});
        return res.end('\uFEFF' + (teacher ? teacherHeaders : rosterHeaders).join(',') + '\r\n');
      }
      const token = /(?:^|;\s*)recordbook_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '';
      const cookie = (value, seconds) => `recordbook_session=${value}; Path=/recordbook/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
      if (req.method === 'POST' && route === '/api/login') {
        const data = await readBody(req, 3000);
        const generation=trialGeneration;
        if(trialLocked)reject(403,'현재 시험 공간은 운영 관리자만 확인할 수 있습니다.');
        const id = field(data.id, 64);
        if (typeof data.password !== 'string' || data.password.length > 256) reject(400, '로그인 정보를 확인해 주세요.');
        const row = db.prepare('SELECT id,hash,role FROM accounts WHERE id=? AND id NOT IN (SELECT student FROM graduates) AND id NOT IN (SELECT account FROM account_holds)').get(id);
        const now = Date.now();
        for (const [key, entry] of failures) if (entry.until <= now) failures.delete(key);
        const keys = ['ip:' + req.socket.remoteAddress, 'account:' + id];
        for (const [i,key] of keys.entries()) {
          const limit = i === 0 ? 120 : 10;
          if ((failures.get(key)?.count || 0) >= limit) reject(429, '로그인 시도가 많습니다. 잠시 후 다시 시도해 주세요.');
          const entry = failures.get(key) || { count: 0, until: now + 600000 };
          entry.count++;
          failures.set(key, entry);
        }
        const stored = row?.hash || dummySalt + ':' + '00'.repeat(64);
        const valid=await matchesPassword(data.password, stored);

        if (!valid || !row || generation!==trialGeneration || (options.parent&&row.role==='admin') || !cycle.loginAllowed(db,id,data.code) || ((trialLocked||cycle.waiting(db)) && row.role!=='admin')) reject(401, '아이디와 비밀번호를 확인해 주세요.');
        let expires=now+lifetime;

        failures.delete(keys[1]);
        if (failures.has(keys[0])) failures.get(keys[0]).count--;
        db.prepare('DELETE FROM sessions WHERE expires<=? OR digest=?').run(now, digest(token));
        const fresh = crypto.randomBytes(32).toString('hex');
        const issued = db.prepare('INSERT INTO sessions(digest,account,expires) SELECT ?,id,? FROM accounts WHERE id=? AND hash=? AND id NOT IN (SELECT student FROM graduates) AND id NOT IN (SELECT account FROM account_holds)')
          .run(digest(fresh), expires, id, stored);
        if (!issued.changes) reject(401, '다시 로그인해 주세요.');
        res.setHeader('Set-Cookie', cookie(fresh, lifetime / 1000));
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && route === '/api/logout') {
        options.parent?.logoutAdmin(digest(token));
        db.prepare('DELETE FROM sessions WHERE digest=?').run(digest(token));
        res.setHeader('Set-Cookie', cookie('', 0));
        return json(res, 200, { ok: true });
      }
      const adminBridge=()=>options.parent?.adminSession(digest(token));
      const sessionUser = () => adminBridge()?db.prepare("SELECT id,name,role,must_change_password FROM accounts WHERE id='admin' AND role='admin'").get():
        trialLocked?null:db.prepare(`SELECT a.id,a.name,a.role,a.must_change_password FROM sessions s JOIN accounts a ON a.id=s.account
        WHERE s.digest=? AND s.expires>? AND a.id NOT IN (SELECT account FROM account_holds)`).get(digest(token),Date.now());
      const user = sessionUser();
      if (!user) reject(401, '로그인이 필요합니다.');
      if(options.directory&&!trialAI&&['/api/school/generate','/api/school/generate-batch','/api/school/preview','/api/school/preview-batch'].includes(route))
        reject(403,'이번 시험은 외부 AI가 꺼져 있습니다. 관리자에게 문의하세요.');
      if(options.directory&&user.role==='admin'&&route==='/api/change-password')reject(403,'운영 화면에서 비밀번호를 변경하세요.');
      let log;
      const track=(action,target='',amount=1)=>{log={action,target,amount};};
      const record=()=>{
        if(!log) return;
        try {access.audit(db,user.id,log.action,log.target,log.amount,res.writableFinished?res.statusCode:499);}
        catch {console.error('감사 기록을 저장하지 못했습니다.');}
        log=null;
      };
      res.once('finish',record);res.once('close',record);
      if (user.must_change_password) {
        if (req.method === 'GET' && route === '/api/workspace') return json(res, 200, { user, passwordChangeRequired: true });
        if (req.method === 'POST' && route === '/api/first-password') {
          const data = await readBody(req, 3000);
          await choosePassword(db, user, digest(token), data.password);
          res.setHeader('Set-Cookie', cookie('', 0));
          return json(res, 200, { ok: true });
        }
        reject(403, '먼저 새 비밀번호를 설정해 주세요.');
      }
      if (req.method==='POST' && route==='/api/change-password') {
        const data=await readBody(req,3000);
        const active=sessionUser();
        if (!active||active.id!==user.id||active.must_change_password) reject(401,'다시 로그인해 주세요.');
        const key='password:'+user.id, now=Date.now();
        const prior=failures.get(key);
        const attempt=prior?.until>now?prior:{count:0,until:now+600000};
        if (attempt.count>=8) reject(429,'잠시 후 다시 시도해 주세요.');
        attempt.count++;
        failures.set(key,attempt);
        track('본인 비밀번호 변경');
        await choosePassword(db,active,digest(token),data.password,data.current);
        failures.delete(key);
        res.setHeader('Set-Cookie',cookie('',0));
        return json(res,200,{ok:true});
      }
      if(cycle.waiting(db)&&req.method==='POST'&&!['/api/admin/year','/api/admin/placement','/api/admin/audit'].includes(route))
        reject(409,'새 학년도 시작을 먼저 완료하세요.');
      if(req.method==='POST'&&route==='/api/work-copy'){
        const data=await readBody(req,90*1024);
        const active=sessionUser();
        if(!active||active.id!==user.id||active.must_change_password)reject(401,'다시 로그인해 주세요.');
        const run=db.transaction(()=>copies.handle(db,active,data));
        return json(res,200,['get','peek'].includes(data?.op)?run():run.immediate());
      }
      if(req.method==='GET'&&route==='/api/access-state') return json(res,200,{stamp:access.stamp(db,user),rosterStamp:access.rosterStamp(db,user)});
      if (req.method==='GET' && route==='/api/school/planner')
        return json(res,200,{account:user.id,...planner.snapshot(db,user)});
      if (req.method==='GET' && route==='/api/school/grade-usage') {
        const targets=url.searchParams.getAll('grade');
        const grade=targets.length===1 && /^[1-9]\d?$/.test(targets[0]) ? Number(targets[0]) : 0;
        return json(res,200,require('./usage').teacherUsage(db,user,grade));
      }
      if (req.method==='GET' && route==='/api/school/ai-usage')
        return json(res,200,require('./ai-usage').report(db,user));
      if (req.method==='GET' && route==='/api/school/teacher-usage') {
        return json(res,200,require('./usage').teacherUsage(db,user));
      }
      if (req.method==='GET' && (route==='/api/school/usage'||route==='/api/school/usage.pdf')) {
        const stats=require('./usage');
        if(route.endsWith('.pdf')) track('사용 통계 PDF');
        const counts={...stats.usage(db,user),trial:!!options.directory};
        if (route.endsWith('/usage')) return json(res,200,counts);
        const pdf=await stats.pdf(counts);
        const current=sessionUser();
        if (current?.role!=='admin'||current.id!==user.id||current.must_change_password) reject(401,'다시 로그인해 주세요.');
        const stamp=counts.asOf.replace(/[^0-9]/g,'');
        res.writeHead(200,{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="school-usage-'+(counts.trial?'trial-':'')+counts.year+'-'+stamp+'.pdf"','Cache-Control':'private, no-store','Content-Length':pdf.length});
        return res.end(pdf);
      }
      // Keep student identifiers, searches and job IDs out of proxy access logs.
      // Existing read links remain supported for older clients.
      const privateRead=req.method==='POST'&&['annual','history','report','search','job','download','evidence','export','prior-year','prior-file'].some(op=>route==='/api/school/'+op);
      if (privateRead) {
        const params=await readBody(req,4096);
        const active=sessionUser();
        if (!active||active.id!==user.id||active.must_change_password) reject(401,'다시 로그인해 주세요.');
        url.search=new URLSearchParams(params).toString();
        if (route==='/api/school/evidence') route='/api/ai-evidence';
        if (route==='/api/school/export') route='/api/export.csv';
        if ((route==='/api/school/download'||route==='/api/ai-evidence')&&!url.searchParams.get('student')) reject(400,'학생을 선택하세요.');
      }
      if (route.startsWith('/api/school/')) {
        const op=route.slice('/api/school/'.length), q=url.searchParams;
        if (req.method==='GET'||privateRead) {
          if (op==='prior-year'||op==='prior-file') {
            if(!privateRead)reject(405,'학생 기록 화면에서 다시 시도하세요.');
            const student=field(q.get('student'),64),year=Number(q.get('year'));
            const event=op==='prior-file'?'이전 학년도 첨부 열람':'이전 학년도 학생 기록 조회';
            track(event,'',0);
            const record=programs.priorRecord(db,user,student,year);
            track(event,year+' · '+student,1);
            if(op==='prior-file'){
              const id=field(q.get('id'),80);
              const file=record.reports.flatMap(r=>r.attachments).find(f=>f.id===id);
              if(!file)reject(404,'해당 제출 기록의 첨부파일을 찾을 수 없습니다.');
              return await assignments.streamFile(db,file,res);
            }
            return json(res,200,record);
          }
          if (op==='history'&&!privateRead) reject(405,'앱 화면에서 다시 시도해 주세요.');
          if (op==='job') return json(res,200,jobs.get(user,q.get('id')));
          if (op==='responses.csv') {
            track('회차 응답 CSV','',0);
            const rows=forms.collect(db,user,q.get('activity'));
            track('회차 응답 CSV',q.get('activity'),Math.max(0,rows.length-1));
            res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="activity-responses.csv"','Cache-Control':'no-store'});
            return res.end('\uFEFF'+rows.map(row=>row.map(csvValue).join(',')).join('\r\n'));
          }
          if (op==='download') {
            track('학생 자료 다운로드','',0);
            programs.requireRole(user,'teacher');
            const room=field(q.get('room'),80);
            const people=programs.annualRoster(db,user,room).filter(s=>!q.get('student')||s.id===q.get('student'));
            if (q.get('student')&&!people.length) reject(404,'담당 학생을 확인하세요.');
            const year=structure(db).year;
            const reports=q.get('kind')==='reports';
            track(reports?'활동 보고서 CSV':'학생부 CSV',q.get('student')||room,people.length);
            const rows=[['학년도','학급','번호','학생 아이디','이름',...(reports?
              ['활동일','활동·회차','기록 영역','상태','한 일','배운 점','계획','검토 의견','추가 질문과 답변']:programs.areas)]];
            const sections=db.prepare('SELECT area,body FROM student_sections WHERE student=?');
            const entries=db.prepare(`SELECT r.student,r.activity,a.day,a.title,a.category,r.status,r.doing,r.learning,r.next,r.feedback
              FROM records r JOIN active_activities a ON a.id=r.activity WHERE r.student=? AND r.status!='draft' AND a.category!='교과세특' ORDER BY a.day,a.title,a.id`);
            for (const s of people) {
              const info=[year,s.room,s.number,s.id,s.name];
              if (reports) {
                const submitted=entries.all(s.id);
                forms.populate(db,submitted);
                const pending=programs.pendingRevisions(db,s.id);
                for (const r of [...submitted,...pending].sort((a,b)=>a.day.localeCompare(b.day))) rows.push([...info,r.day,r.title,r.category,
                  {approved:'확정',submitted:'검토 대기',returned:'보완 요청',revising:'보완 중'}[r.status],r.doing,r.learning,r.next,r.status==='submitted'?'':r.feedback,forms.summary(r)]);
              } else {
                const text=Object.fromEntries(sections.all(s.id).map(r=>[r.area,r.body]));
                rows.push([...info,...programs.areas.map(a=>text[a])]);
              }
            }
            res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="'+(reports?'activity-reports-':'student-records-')+year+'.csv"','Cache-Control':'no-store'});
            return res.end('\uFEFF'+rows.map(row=>row.map(csvValue).join(',')).join('\r\n'));
          }
          return json(res,200,programs.read(db,user,op,q));
        }
        if (req.method!=='POST') reject(405,'지원하지 않는 요청입니다.');
        const data=await readBody(req,96*1024);
        const active=sessionUser();
        if (!active || active.must_change_password) reject(401,'다시 로그인해 주세요.');
        if(options.directory&&!trialAI&&op==='key'&&data.remove!==true)
          reject(403,'시험 로그인을 열 때 외부 AI를 허용해야 키를 등록할 수 있습니다.');
        if (op==='report-text') {
          const current=()=>{
            const now=sessionUser();
            if (!now || now.id!==active.id || now.must_change_password) reject(401,'다시 로그인해 주세요.');
          };
          return json(res,200,await require('./report-text').read(db,active,data,ai.redactEvidence,current));
        }
        if (op==='preview-batch') return json(res,200,ai.previewBatch(db,active,data));
        if (op==='generate-batch'||op==='generate') {
          const started=op==='generate'?jobs.begin(active,data):jobs.beginBatch(active,data);
          track('AI 초안 요청',data.student);
          return json(res,202,started);
        }
        if (op==='preview') return json(res,200,ai.preview(db,active,data).public);
        let result;
        db.exec('BEGIN IMMEDIATE');
        try {
          if(op==='reviewers') access.manageReviewers(db,active,data);
          else if (['read-notices','hide-done','my-subjects','trash','restore'].includes(op))
            result=planner.update(db,active,op,data);
          else result=op==='key'?ai.setKey(db,active,data):programs.write(db,active,op,data);
          if(op==='roles') access.audit(db,user.id,'교사 권한 변경',data.teacher+' · 담임 '+(data.home.join(',')||'없음')+' · 학년부장 '+(data.lead.join(',')||'없음'));
          if(['schedule','change-questions','trash','restore'].includes(op)) access.audit(db,user.id,{schedule:'제출 기한 변경','change-questions':'보고 질문 변경',trash:'활동 삭제',restore:'활동 복원'}[op],op==='schedule'||op==='change-questions'?data.program:'');
          db.exec('COMMIT');
        } catch(error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return json(res,200,result||{ok:true});
      }
      if (route.startsWith('/api/admin/')) {
        if (user.role !== 'admin') reject(403, '관리자만 사용할 수 있습니다.');
        const template=req.method==='GET'&&/^\/api\/admin\/(intake|promotion|teacher|student)-template\.xlsx$/.exec(route);
        if (template) {
          const kind=template[1],file=kind+'-template.xlsx';
          const {year}=db.prepare('SELECT year FROM school_settings').get();
          const filename=(kind==='promotion'?year+1:year)+'-'+({intake:'신입생',promotion:'반배정표',teacher:'교사명단',student:'학생명단'})[kind]+'.xlsx';
          const bytes=fs.readFileSync(path.join(__dirname,file));
          res.writeHead(200,{
            'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition':"attachment; filename=\""+file+"\"; filename*=UTF-8''"+encodeURIComponent(filename),
            'Content-Length':bytes.length,'Cache-Control':'private, no-store'
          });
          return res.end(bytes);
        }
        if (req.method !== 'POST' || !['/api/admin/year','/api/admin/placement','/api/admin/courses','/api/admin/accounts','/api/admin/rooms','/api/admin/import-students','/api/admin/import-teachers','/api/admin/reset-student','/api/admin/reset-teacher','/api/admin/detail','/api/admin/summary','/api/admin/lifecycle','/api/admin/audit'].includes(route)) reject(404, '경로를 찾을 수 없습니다.');
        const data = await readBody(req, 96 * 1024);
        const checkAdmin=()=>{
          const active=sessionUser();
          if (active?.id!==user.id || active.role!=='admin' || active.must_change_password) reject(401,'다시 로그인해 주세요.');
        };
        checkAdmin();
        if(cycle.waiting(db)&&!['/api/admin/year','/api/admin/placement','/api/admin/audit'].includes(route))
          reject(409,'새 학년도 시작을 먼저 완료하세요.');
        if(['/api/admin/reset-student','/api/admin/reset-teacher','/api/admin/lifecycle','/api/admin/rooms'].includes(route)) {
          res.once('finish',()=>{
            if(res.statusCode>=400) {
              try {access.audit(db,user.id,'계정 변경 거부','',0,res.statusCode);} catch {console.error('감사 기록을 저장하지 못했습니다.');}
            }
          });
        }
        if (route==='/api/admin/courses') return json(res,200,await courseImports(user,data,checkAdmin,digest(token)));
        if (route==='/api/admin/year') {
          if(data.op==='pilot-access'){
            if(!options.directory||!adminBridge())reject(403,'시험 공간의 운영 관리자만 설정할 수 있습니다.');
            const d=cycle.dashboard(db),open=data.open;
            if(typeof open!=='boolean'||open!==trialLocked||data.token!==d.token||
                data.confirm!==d.year+(open?' 시험 로그인 열기':' 시험 로그인 중지')||
                (open&&(!d.opened||!d.students||d.pending)))
              reject(409,'시험 학년도와 현재 로그인 상태를 다시 확인하세요.');
            const enableAI=open&&data.externalAI===true;
            db.transaction(()=>{
              db.exec('DELETE FROM sessions');

              access.audit(db,user.id,enableAI?'시험 로그인 열기 · 외부 AI 허용':open?'시험 로그인 열기':'시험 로그인 중지',String(d.year));
            }).immediate();
            trialGeneration++;trialLocked=!open;trialAI=enableAI;
            jobs.clear();require('./report-text').clear(db);
            return json(res,200,{trialLocked,trialAI});
          }
          const result=await years(user,data,checkAdmin,digest(token));
          if(data.op==='status'){
            result.trialAvailable=journal.pilot;
            if(options.directory)Object.assign(result,{trialLocked,trialAI});
          }
          if(data.op==='end'){
            if(options.directory){trialGeneration++;trialLocked=true;trialAI=false;}
            options.parent?.logoutAdmin(digest(token));
            jobs.clear();require('./report-text').clear(db);
            res.setHeader('Set-Cookie',cookie('',0));
          }
          return json(res,200,result);
        }
        if (route === '/api/admin/placement') {
          const result=await require('./placements').processPlacement(db,user,data,checkAdmin);
          if (data.op==='close') {
            if(options.directory){trialGeneration++;trialLocked=true;trialAI=false;}
            jobs.clear();
            require('./report-text').clear(db);
            res.setHeader('Set-Cookie',cookie('',0));
          }
          return json(res,200,result);
        }
        if(route.startsWith('/api/admin/import-')) {
          const teacher=route.endsWith('teachers');
          const year=structure(db).year;
          if(data.year!==undefined&&data.year!==year)reject(409,'학년도가 바뀌었습니다. 새로고침 후 다시 확인하세요.');
          if(data.preview===true) {
            const rows=validateRoster(db,data.csv,teacher?'teacher':'student');
            // Preview never issues credentials or returns contact information.
            return json(res,200,{rows:rows.map(({line,id,name,rooms,number,subjects})=>({line,id,name,rooms,number,subjects}))});
          }
          const issued=await (teacher?importTeachers:importStudents)(db,data.csv,()=>{
            checkAdmin();
            if(cycle.waiting(db)||structure(db).year!==year)reject(409,'학년도가 마감됐습니다. 새 학년도 시작 후 명단을 다시 확인하세요.');
          });
          track(teacher?'교사 명단 등록':'학생 명단 등록','',issued.length);
          return json(res,201,{issued});
        }
        if(route==='/api/admin/detail') {
          const a=access.account(db,data.id);
          if(a.role!=='student') reject(404,'학생을 선택하세요.');
          const profile=db.prepare('SELECT number,phone FROM student_profiles WHERE account=?').get(a.id);
          track('학생 연락처 조회',a.id);
          return json(res,200,profile||{number:null,phone:''});
        }
        if(route==='/api/admin/summary') return json(res,200,access.summary(db,data.id));
        if(route==='/api/admin/audit') {
          const before=Number.isSafeInteger(data.before)&&data.before>0?data.before:Number.MAX_SAFE_INTEGER;
          return json(res,200,{rows:db.prepare('SELECT * FROM access_log WHERE seq<? ORDER BY seq DESC LIMIT 51').all(before)});
        }
        if (route.startsWith('/api/admin/reset-')) return json(res,200,{issued:[await resetStudentPassword(db,data.id,checkAdmin,route.endsWith('teacher')?'teacher':'student',user.id)]});
        if (route === '/api/admin/accounts') {
          await addAccount(db, data.id, data.name, data.role, data.rooms, data.password, true, data.profile, data.subjects, checkAdmin);
          track('개별 계정 등록',data.id);
          return json(res, 201, { ok: true });
        }
        let summary;
        db.exec('BEGIN IMMEDIATE');
        try {
          if(route==='/api/admin/lifecycle') {
            checkAdmin();
            access.lifecycle(db,user.id,data);
            if(data.action!=='delete')summary=access.summary(db,data.id);
            if(data.action==='pause') jobs.clearOwner(data.id);
          }
          else {
            changeRooms(db, data);
            access.audit(db,user.id,'계정 정보 수정',data.id);
          }
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return json(res, 200, { ok: true, summary });
      }
      if (req.method === 'GET' && route === '/api/workspace') {
        const session=adminBridge()||db.prepare('SELECT expires FROM sessions WHERE digest=?').get(digest(token));
        return json(res,200,{...workspace(user,null,url.searchParams.get('view')),uiVersion,expiresInMs:Math.max(0,session.expires-Date.now())});
      }
      if (req.method === 'GET' && route.startsWith('/api/files/')) {
        const fileId=route.slice('/api/files/'.length);
        track('과제물 다운로드',/^[a-f0-9-]{36}$/.test(fileId)?fileId:'');
        return await assignments.download(db, user, route.slice('/api/files/'.length), res);
      }
      if ((req.method === 'GET'||privateRead) && route === '/api/ai-evidence') {
        if (user.role !== 'teacher') reject(403, '담당 교사만 확정 자료를 내려받을 수 있습니다.');
        track('확정 근거 JSON','',0);
        const student = field(url.searchParams.get('student'), 64);
        const access=staffAccess(db,user.id,student);
        const scoped=access.home||access.lead;
        const summary=scoped?programs.annual(db,user,student):null;
        const data = scoped ? {roster:[summary.student],records:summary.reports,
          activities:summary.reports.map(r=>({...r,id:r.activity}))} : workspace(user, student);
        const target = data.roster.find(row => row.id === student);
        if (!target) reject(404, '담당 학생을 찾을 수 없습니다.');
        const activities = new Map(data.activities.map(a => [a.id,a]));
        const records = data.records.filter(r => r.student === student && r.status === 'approved').map(r => {
          const a = activities.get(r.activity);
          return {
            activity: {id:a.id, title:a.title, room:a.room, date:a.day, category:a.category, subject:a.subject},
            studentReport: {doing:r.doing, learning:r.learning, next:r.next, ...(r.questions?{additional:forms.pairs(r)}:{})},
            review: {teacher:r.teacherName, feedback:r.feedback, approvedAt:r.updated, version:r.version},
            attachments: r.attachments.map(f => ({...f, downloadPath:'/recordbook/api/files/' + f.id}))
          };
        });
        track('확정 근거 JSON',student,records.length);
        res.setHeader('Content-Disposition', 'attachment; filename="recordbook-evidence.json"');
        return json(res, 200, {schemaVersion:1, academicYear:structure(db).year, student:{id:target.id,name:target.name}, records});
      }
      if ((req.method === 'GET'||privateRead) && route === '/api/export.csv') {
        if (user.role !== 'teacher') reject(403, '담당 교사만 내려받을 수 있습니다.');
        const data = workspace(user);
        const activities = new Map(data.activities.map(a => [a.id,a]));
        const rows = [['학년도','학생 ID','학생','반','활동일','영역','활동','내가 한 일','배운 점','다음 계획','교사 관찰·피드백','확정 교사','확정 시각','교과목']];
        const student = url.searchParams.get('student');
        for (const r of data.records.filter(r => r.status === 'approved' && (!student || r.student === student))) {
          const a = activities.get(r.activity);
          const academicYear = Number(a.day.slice(0,4)) - Number(a.day.slice(5,7) < '03');
          rows.push([academicYear,r.student,r.studentName,a.room,a.day,a.category,a.title,r.doing,r.learning,r.next,r.feedback,r.teacherName,r.updated,a.subject]);
        }
        track('학급 확정 CSV',data.roster.some(s=>s.id===student)?student:'담당 활동',rows.length-1);
        res.writeHead(200, {'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="recordbook-records.csv"','Cache-Control':'no-store'});
        return res.end('\uFEFF' + rows.map(row => row.map(csvValue).join(',')).join('\r\n'));
      }
      const binary = route === '/api/files/part';
      const upload = binary || route === '/api/files/start' || route === '/api/files/chunk';
      if (req.method !== 'POST' || (!upload && !['/api/activity','/api/record','/api/review'].includes(route))) reject(404, '경로를 찾을 수 없습니다.');
      let data;
      if (binary) {
        const id = url.searchParams.get('id');
        const offset = url.searchParams.get('offset');
        if (!/^(0|[1-9][0-9]{0,7})$/.test(offset)) reject(400, '파일 전송 위치를 확인해 주세요.');
        assignments.checkPart(db, user, id);
        if (!transfers.has(id)) reject(428, '파일 전송 순서를 다시 확인해 주세요.');
        transfers.renew(id);
        data = { id, offset:Number(offset), content:await readBytes(req, assignments.limits.partBytes) };
      } else {
        data = await readBody(req, (upload || route==='/api/record') ? 96 * 1024 : 70000);
      }
      let result = { ok: true };
      db.exec('BEGIN IMMEDIATE');
      try {
        const active = sessionUser();
        if (!active || active.must_change_password) reject(401, '다시 로그인해 주세요.');
        if (route === '/api/files/start') result = assignments.start(db,active,data);
        else if (binary || route === '/api/files/chunk') result = assignments.append(db,active,data,binary);
        else result = change(active,route,data) ?? result;
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      if (route === '/api/record' && data.returnWorkspace === true) result = workspace(user);
      if (route === '/api/files/start' && data.binary === true && result.offset < data.size) {
        // Wait outside the transaction, and recheck the session before returning a slot.
        const granted = await transfers.acquire(data.id);
        if (!sessionUser()) {
          if (granted) transfers.release(data.id);
          reject(401, '다시 로그인해 주세요.');
        }
        if (!granted) result.retryAfterMs = 1000;
      }
      if (binary) {
        if (result.sha256) transfers.release(data.id);
        else if (transfers.has(data.id)) transfers.renew(data.id);
      }
      return json(res, 200, result);
    } catch (err) {
      return json(res, err.status || 400, { error: err.status ? err.message : '요청을 처리하지 못했습니다.' });
    }
  }
  return journal;
}

module.exports = { openDatabase, addAccount, createJournal };
