'use strict';
const {randomBytes,createHash,timingSafeEqual}=require('node:crypto');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {reject,passwordHash,writeSubjects,subjectsOf}=require('./account-store');
const {structure,writeRooms}=require('./school-store');
const {audit}=require('./access-control');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const now=()=>new Date().toISOString();
const room=(g,r)=>g+'학년 '+r+'반';
const norm=x=>x.normalize('NFC').replace(/\s/g,'');
const collator=new Intl.Collator('ko');
const byName=(a,b)=>collator.compare(a.name,b.name)||a.room-b.room||a.number-b.number;
function migrate(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS yearly_setup(year INTEGER PRIMARY KEY,opened TEXT,by_admin TEXT);
    CREATE TABLE IF NOT EXISTS year_tickets(account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      secret TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('code','password')));
    CREATE TABLE IF NOT EXISTS year_names(year INTEGER NOT NULL REFERENCES annual_closures(year),account TEXT NOT NULL REFERENCES accounts(id),
      name TEXT NOT NULL,grade INTEGER,room TEXT,number INTEGER,PRIMARY KEY(year,account));
    CREATE TABLE IF NOT EXISTS year_reviews(year INTEGER PRIMARY KEY REFERENCES annual_closures(year),reviewed TEXT NOT NULL,actor TEXT NOT NULL);
    INSERT OR IGNORE INTO year_names(year,account,name,grade,room,number)
       SELECT h.year,a.id,a.name,CAST(h.room AS INTEGER),h.room,h.number FROM class_history h JOIN accounts a ON a.id=h.account
       WHERE a.role='student' AND NOT EXISTS(SELECT 1 FROM year_reviews x WHERE x.year=h.year);
    PRAGMA user_version=12;`);
}
const waiting=db=>!!db.prepare('SELECT 1 FROM yearly_setup WHERE year=(SELECT year FROM school_settings) AND opened IS NULL').get();
function loginAllowed(db,id,code){
  const ticket=db.prepare("SELECT secret FROM year_tickets WHERE account=? AND kind='code'").get(id);
  if(!ticket)return true;
  const candidate=typeof code==='string'?code.trim().toUpperCase():'';
  return /^[A-F0-9]{12}$/.test(candidate)&&timingSafeEqual(Buffer.from(candidate),Buffer.from(ticket.secret));
}
function snapshot(db,year){
  db.prepare(`INSERT INTO year_names SELECT ?,a.id,a.name,r.grade,m.room,p.number
    FROM accounts a LEFT JOIN memberships m ON m.account=a.id AND a.role='student'
    LEFT JOIN school_rooms r ON r.room=m.room LEFT JOIN student_profiles p ON p.account=a.id
    WHERE a.role!='admin' AND a.id NOT IN (SELECT student FROM graduates)
      AND (a.role='teacher' OR m.room IS NOT NULL)`).run(year);
  db.prepare('INSERT OR IGNORE INTO year_names SELECT * FROM departed_students WHERE year=?').run(year);
  db.prepare('DELETE FROM departed_students WHERE year=?').run(year);
}
function expires(iso){
  const d=new Date(iso),m=d.getUTCMonth();d.setUTCFullYear(d.getUTCFullYear()+3);
  if(d.getUTCMonth()!==m)d.setUTCDate(0);
  return d.toISOString();
}
// The wizard and dashboard derive their current step from the same live roster.
function progress(db,school=structure(db)){
  const {year,counts}=school;
  const p=db.prepare(`SELECT
    (SELECT COUNT(*) FROM accounts a JOIN memberships m ON m.account=a.id WHERE a.role='student' AND a.id NOT IN (SELECT account FROM account_holds)) pupils,
    (SELECT COUNT(*) FROM accounts WHERE role='teacher' AND id NOT IN (SELECT account FROM account_holds)) staff,
    (SELECT COUNT(DISTINCT scope) FROM staff_roles WHERE kind='home' AND teacher NOT IN (SELECT account FROM account_holds)) homes,
    (SELECT COUNT(DISTINCT scope) FROM staff_roles WHERE kind='lead' AND teacher NOT IN (SELECT account FROM account_holds)) leads,
    (SELECT COUNT(*) FROM next_placements) planned`).get();
  const provisional=db.prepare("SELECT term FROM timetable_versions WHERE seq IN (SELECT max(seq) FROM timetable_versions WHERE year=? GROUP BY term) AND state='draft' ORDER BY seq DESC").pluck().all(year);
  const active=!!(p.staff&&p.pupils&&!waiting(db));
  const phase=waiting(db)?'개설 준비':!p.pupils&&!p.staff?'개설 준비':!active?'명단 등록 중':
    p.planned?'진급 준비 중':p.homes<counts.reduce((a,b)=>a+b,0)||p.leads<counts.length?'권한 배정 중':'운영 중';
  return {...p,active,phase,provisional};
}
function dashboard(db){
  const {year,counts,revision}=structure(db);
  const totals=db.prepare(`SELECT
    (SELECT count(*) FROM memberships m JOIN accounts a ON a.id=m.account WHERE a.role='student') students,
    (SELECT count(*) FROM accounts WHERE role='teacher' AND id NOT IN (SELECT account FROM account_holds)) teachers,
    (SELECT count(*) FROM current_activities) activities,
    (SELECT count(*) FROM records WHERE activity IN (SELECT id FROM current_activities)) reports,
    (SELECT count(*) FROM student_sections) sections,
    (SELECT count(*) FROM observations o WHERE NOT EXISTS(SELECT 1 FROM closed_entries WHERE kind='observation' AND id=o.id)) notes,
    (SELECT count(*) FROM next_placements) planned`).get();
  const archives=db.prepare(`SELECT c.year,c.closed,(SELECT count(*) FROM class_history h JOIN accounts a ON h.account=a.id
    WHERE h.year=c.year AND a.role='student') students,
    (SELECT count(*) FROM archived_sections s WHERE s.year=c.year AND latest=1) sections,
    (SELECT count(*) FROM records r JOIN closed_entries e ON e.id=r.activity AND e.kind='activity' WHERE e.year=c.year) reports
    FROM annual_closures c WHERE c.year NOT IN(SELECT year FROM year_reviews) ORDER BY year DESC`).all()
    .map(a=>({...a,until:expires(a.closed),expired:expires(a.closed)<=now()}));
  const opened=db.prepare('SELECT opened FROM yearly_setup WHERE year=?').get(year)?.opened;
  const tickets=db.prepare('SELECT count(*) n FROM year_tickets t JOIN accounts a ON a.id=t.account WHERE a.must_change_password=1 AND a.id NOT IN (SELECT account FROM account_holds) AND a.id NOT IN (SELECT student FROM graduates)').get().n;
  const paused=waiting(db);
  const timetable=db.prepare('SELECT term,count(*) n FROM courses WHERE year=? GROUP BY term ORDER BY term').all(year);
  const status=progress(db,{year,counts});
  return {year,counts,timetable,...status,...totals,pending:paused,opened,tickets,archives,canStart:!opened&&!totals.students&&!totals.planned,
    canReconcile:!paused&&!totals.planned&&!!(totals.students||opened),
    token:hash([year,revision,counts,totals,opened,paused,db.prepare("SELECT id,name,role,must_change_password FROM accounts ORDER BY id").all(),
      db.prepare('SELECT account,number FROM student_profiles ORDER BY account').all(),
      db.prepare('SELECT account,subject FROM teacher_subjects ORDER BY account,subject').all(),db.prepare('SELECT * FROM memberships ORDER BY account,room').all(),db.prepare('SELECT * FROM staff_roles ORDER BY teacher,kind,scope').all(),db.prepare('SELECT * FROM account_holds ORDER BY account').all()])};
}
function checkAdmin(user){if(user?.role!=='admin')reject(403,'관리자만 사용할 수 있습니다.');}
function endYear(db,user,data){
  checkAdmin(user);
  return db.transaction(()=>{
    const d=dashboard(db);
    if(d.token!==data.token)reject(409,'명단이나 계정 상태가 변경되었습니다. 현재 명단을 다시 확인한 뒤 종료하세요.');
    if(d.pending||!d.students||d.year>=2198||d.planned||data.confirm!==d.year+'학년도 종료')
      reject(409,'현재 학년도와 명단을 확인하세요. 반배정안은 기존 진급 절차에서 확정하거나 먼저 비워 주세요.');
    if(db.prepare("SELECT 1 FROM accounts WHERE role='student' AND id NOT IN (SELECT student FROM graduates) AND id NOT IN (SELECT account FROM account_holds) AND id NOT IN (SELECT account FROM memberships)").get())
      reject(409,'소속 반이 없는 학생을 확인하세요.');
    require('./placements').closeYear(db,user,{year:d.year,counts:d.counts,canClose:true,ready:0,graduating:0});
    db.prepare('INSERT INTO yearly_setup(year) VALUES (?)').run(d.year+1);
    db.exec('DELETE FROM year_tickets WHERE account IN (SELECT student FROM graduates); DELETE FROM teacher_subjects; DELETE FROM ai_keys WHERE shared=0;');
    audit(db,user.id,'학년도 종료',String(d.year),d.students);
    return {closed:d.year,year:d.year+1};
  }).immediate();
}
const sameCounts=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function plan(db,form,links={}){
  const status=dashboard(db),advance=form.intake!==undefined,year=status.year+Number(advance);
  let transition;
  if(advance){
    if(status.pending||!status.students)reject(409,'현재 학년도의 진급 대상이 없습니다.');
    transition=require('./placements').opening(db,form.intake);
    if(!sameCounts(status.counts,form.counts))reject(409,'업무분장과 현재 학급 수가 다릅니다. 학급 수 변경 시 전체 명단 방식으로 진행하세요.');
    form={...form,students:transition.students,placement:transition.current.token};
  }
  if(!links||typeof links!=='object'||Array.isArray(links))reject(400,'기존 계정 선택을 다시 확인하세요.');
  const reconcile=!advance&&form.reconcile===true;
  if(!advance&&!(reconcile?status.canReconcile:status.canStart))reject(409,'학생이 등록된 학년도입니다. 기존 배정안을 먼저 확인하세요.');
  if(form.year!==year)reject(400,'문서의 학년도가 현재 준비 중인 '+year+'학년도와 일치하지 않습니다.');
  if(!Array.isArray(form.counts)||form.counts.length===0||form.counts.length>12||form.counts.some(n=>!Number.isInteger(n)||n<1||n>99))reject(400,'학급 구성을 확인하세요.');
  if(!form.students.length||!form.teachers.length)reject(400,'명단이 비어 있습니다.');
  if(JSON.stringify(form.counts)!==JSON.stringify(status.counts)){
    if(status.activities)reject(409,'활동이 있는 학급 구성은 먼저 학년·학급 설정에서 확인하세요.');
    const rooms=new Set(form.counts.flatMap((n,i)=>Array.from({length:n},(_,k)=>room(i+1,k+1))));
    const outside=db.prepare("SELECT room FROM memberships UNION SELECT scope FROM staff_roles WHERE kind='home'").pluck().all().some(x=>!rooms.has(x));
    if(outside||db.prepare("SELECT 1 FROM staff_roles WHERE kind='lead' AND CAST(scope AS INTEGER)>? LIMIT 1").get(form.counts.length)||
      db.prepare("SELECT 1 FROM courses WHERE year=? AND grade>? LIMIT 1").get(year,form.counts.length))
      reject(409,'기존 배정에 필요한 학급이 빠져 있습니다. 교사 권한과 학년·학급 설정을 먼저 확인하세요.');
  }
  const prior=advance?db.prepare(`SELECT a.id,a.name,a.role,EXISTS(SELECT 1 FROM account_holds p WHERE p.account=a.id) held
    FROM accounts a WHERE a.role='teacher' ORDER BY a.id`).all():reconcile?db.prepare(`SELECT a.id,a.role,a.name,c.grade,m.room,p.number,
    EXISTS(SELECT 1 FROM account_holds z WHERE z.account=a.id) held
    FROM accounts a LEFT JOIN memberships m ON a.role='student' AND m.account=a.id
    LEFT JOIN student_profiles p ON p.account=a.id LEFT JOIN school_rooms c ON c.room=m.room
    WHERE a.role!='admin' AND a.id NOT IN (SELECT student FROM graduates) ORDER BY a.id`).all()
    :db.prepare(`SELECT a.id,a.role,a.name,h.grade,h.room,h.number,
    EXISTS(SELECT 1 FROM account_holds p WHERE p.account=a.id) held
    FROM accounts a LEFT JOIN year_names h ON h.account=a.id AND h.year=?
    WHERE a.role!='admin' AND a.id NOT IN (SELECT student FROM graduates) ORDER BY a.id`).all(year-1);
  const ids=new Set(db.prepare('SELECT id FROM accounts').all().map(r=>r.id));
  const used=new Set(), counters=new Map();
  function newId(prefix){
    let i=counters.get(prefix)||0,id;
    do{if(++i>999)reject(409,'연도별 아이디 범위를 초과했습니다.');id=prefix+String(i).padStart(3,'0');}while(ids.has(id));
    ids.add(id);counters.set(prefix,i);return id;
  }
  const students=form.students.toSorted((a,b)=>a.grade-b.grade||byName(a,b));
  const teachers=form.teachers.toSorted(byName);
  const rows=[];
  for(const [role,list] of [['teacher',teachers],['student',students]]){
    const type=role==='teacher'?'t':'s';
    const names=new Map();
    for(const row of list){const key=norm(row.name)+'/'+(row.grade||0);names.set(key,(names.get(key)||0)+1);}
    for(const [index,r] of list.entries()){
      const key=type+index;
      if(advance&&type==='s'){
        const id=r.fixed||r.id;
        if(!id||used.has(id))reject(409,'진급 또는 입학 대상이 중복됩니다.');
        used.add(id);
        const {phone,fixed,...info}=r;
        rows.push({...info,key,id,role,fresh:!fixed,ambiguous:false,candidates:[]});
        continue;
      }
      const eligible=prior.filter(a=>a.role===role&&norm(a.name)===norm(r.name)&&(type==='t'||(reconcile?(!a.grade||a.grade===r.grade):(a.grade&&a.grade+1===r.grade))));
      const candidates=eligible.map(({id,room,number,held})=>({id,room,number,held}));
      const changedSeat=reconcile&&type==='s'&&candidates.length===1&&
        (candidates[0].room!==room(r.grade,r.room)||candidates[0].number!==r.number);
      const ambiguous=changedSeat||candidates.length>1||candidates.length===1&&(names.get(norm(r.name)+'/'+(r.grade||0))>1||candidates[0].held);
      let id=ambiguous?'':candidates[0]?.id||'+';
      if(Object.hasOwn(links,key)){
        id=links[key];
        if(id!=='+'&&!eligible.some(a=>a.id===id))reject(409,'기존 계정 연결 대상을 확인하세요.');
      }
      const fresh=id==='+';
      if(fresh)id=newId(type==='t'?'t'+year:String(year-r.grade+1));
      if(id&&used.has(id))reject(409,'같은 계정을 두 번 선택할 수 없습니다.');
      if(id)used.add(id);
      rows.push({...r,key,id,role,fresh,ambiguous,candidates});
    }
  }
  // The file cannot distinguish a co-teacher from a former assignee.
  const sameYear=!advance&&!status.pending;
  const retained=[],absent=[],review=[];
  const duties=db.prepare('SELECT kind,scope FROM staff_roles WHERE teacher=? ORDER BY kind,scope');
  const teachersById=new Map(rows.filter(r=>r.role==='teacher'&&!r.fresh&&r.id).map(r=>[r.id,r]));
  for(const a of prior){
    if(sameYear&&a.role==='teacher'){
      const assigned=teachersById.get(a.id),previous=duties.all(a.id);
      if(!assigned&&!a.held){
        retained.push({id:a.id,name:a.name});
        review.push({id:a.id,name:a.name,kind:'account',previous});
      }
      if(assigned){
        for(const {kind,scope} of previous){
          const included=kind==='home'?assigned.home.some(([g,c])=>room(g,c)===scope):assigned.lead.includes(+scope);
          if(!included&&!a.held)review.push({id:a.id,name:a.name,kind,scope});
        }
        assigned.subjects=[...new Set([assigned.subject,...subjectsOf(db,a.id)])];
      }
    }else if(!a.held&&!used.has(a.id)){
      const {id,name,role,room}=a;
      absent.push({id,name,role,room});
    }
  }
  return {rows,absent,retained,review,year,advance,reconcile,graduating:transition?.current.graduating,counts:form.counts,excluded:form.excluded,missingYear:form.missingYear,token:hash([status.token,form,rows.map(r=>r.id),review]),pending:status.pending};
}
async function apply(db,user,form,data,recheck){
  checkAdmin(user);
  const first=plan(db,form,data.links);
  if(first.token!==data.token||data.confirm!==first.year+(first.reconcile?'학년도 명단 반영':'학년도 시작')||first.rows.some(r=>!r.id))
    reject(409,'미리보기와 학년도, 동명이인 연결을 다시 확인하세요.');
  if(first.advance&&data.close!==first.year-1+'학년도 종료')reject(409,'마감할 학년도를 다시 확인하세요.');
  if(first.reconcile&&first.absent.length&&data.stop!=='중지 '+first.absent.length+'명')reject(409,'명단에서 빠진 사용 중지 대상을 확인하세요.');
  const decisions=data.dutyDecisions??[];
  if(!Array.isArray(decisions)||decisions.length!==first.review.length||first.review.some((r,i)=>
    !(r.kind==='account'?['keep','clear','pause']:['keep','clear']).includes(decisions[i])))
    reject(409,'파일과 다른 기존 담당 권한을 모두 확인하세요.');
  const shared=data.password||'';
  if(typeof shared!=='string'||(shared&& (shared.length<8||shared.length>256)))reject(400,'공통 임시 비밀번호는 8~256자로 입력하세요.');
  const generated=new Map();
  const queue=first.rows.filter(s=>s.fresh||(first.advance||first.pending)&&db.prepare('SELECT must_change_password FROM accounts WHERE id=?').get(s.id)?.must_change_password);
  async function work(){
    while(queue.length){
      const s=queue.pop(),secret=randomBytes(6).toString('hex').toUpperCase();
      generated.set(s.id,{secret,hash:await passwordHash(shared||secret)});
    }
  }
  await Promise.all([work(),work()]);
  return db.transaction(()=>{
    recheck();
    const batch=plan(db,form,data.links);
    if(batch.token!==first.token)reject(409,'검토 중 학급 정보가 변경됐습니다. 다시 확인하세요.');
    const {year,rows,counts}=batch;
    const dutyTools=require('./school-duty');
    // Changes refer only to assignments represented by the bound preview.
    for(const [i,r] of batch.review.entries()){
      const action=decisions[i];
      audit(db,user.id,'명단 대조 권한 확인',JSON.stringify([r.id,r.kind,r.scope||'',action]));
      if(r.kind==='account'){
        if(action!=='keep')for(const prev of r.previous)dutyTools.remove(db,r.id,prev.kind,prev.scope);
        if(action==='pause')batch.absent.push({role:'teacher',id:r.id});
      }else if(action==='keep'){
        const row=rows.find(x=>x.role==='teacher'&&x.id===r.id);
        if(r.kind==='home')row.home=[...row.home,r.scope.match(/\d+/g).map(Number)];
        else row.lead=[...row.lead,+r.scope];
      }
    }
    const phones=new Map();
    if(batch.advance){
      const {current,students}=require('./placements').opening(db,form.intake);
      for(const s of students)if(s.id&&s.phone)phones.set(s.id,s.phone);
      require('./placements').closeYear(db,user,current);
      db.exec('DELETE FROM year_tickets WHERE account IN (SELECT student FROM graduates); DELETE FROM teacher_subjects; DELETE FROM ai_keys WHERE shared=0;');
      audit(db,user.id,'학년도 종료',String(current.year),current.rows.length);
    }
    if(JSON.stringify(structure(db).counts)!==JSON.stringify(counts)){
      writeRooms(db,counts);
    }
    const add=db.prepare('INSERT INTO accounts(id,name,role,hash,must_change_password) VALUES(?,?,?,?,1)');
    const ticket=db.prepare('INSERT INTO year_tickets VALUES(?,?,?)');
    const membership=db.prepare('INSERT INTO memberships VALUES(?,?)');
    const duty=db.prepare('INSERT INTO staff_roles VALUES(?,?,?)');
    const seat=db.prepare("INSERT INTO student_profiles(account,number,phone) VALUES(?,?,'') ON CONFLICT(account) DO UPDATE SET number=excluded.number");
    const affectedRooms=new Set();
    const priorRooms=id=>db.prepare('SELECT room FROM memberships WHERE account=? ORDER BY room').pluck().all(id);
    for(const s of batch.absent){
      db.prepare('INSERT OR IGNORE INTO account_holds VALUES(?,?)').run(s.id,now());
      db.prepare('DELETE FROM sessions WHERE account=?').run(s.id);
      if(batch.reconcile){
        if(s.role==='student'){
          for(const before of priorRooms(s.id))affectedRooms.add(before);
          dutyTools.depart(db,s.id,year);
        }
        require('./access-control').invalidate(db,s.id);
      }
    }
    for(const s of rows){
      if(s.role==='student')db.prepare('DELETE FROM departed_students WHERE year=? AND account=?').run(year,s.id);
      if(s.role==='teacher'&&!s.fresh&&!batch.pending&&!batch.advance){
        // Change only this year's duty grants. Keep independent classroom access.
        const current=db.prepare('SELECT kind,scope FROM staff_roles WHERE teacher=?').all(s.id);
        const next=[...s.home.map(([g,c])=>({kind:'home',scope:room(g,c)})),...s.lead.map(g=>({kind:'lead',scope:String(g)}))];
        const has=(list,row)=>list.some(x=>x.kind===row.kind&&x.scope===row.scope);
        for(const r of current)if(!has(next,r))dutyTools.remove(db,s.id,r.kind,r.scope);
        for(const r of next)if(!has(current,r)){
          duty.run(s.id,r.kind,r.scope);
          if(r.kind==='home'&&!priorRooms(s.id).includes(r.scope)){
            membership.run(s.id,r.scope);
            db.prepare('INSERT INTO home_links VALUES (?,?)').run(s.id,r.scope);
          }
          require('./access-control').invalidate(db,s.id);
        }
        if(db.prepare('DELETE FROM account_holds WHERE account=?').run(s.id).changes){
          db.prepare('DELETE FROM sessions WHERE account=?').run(s.id);
          require('./access-control').invalidate(db,s.id);
        }
        writeSubjects(db,s.id,s.subjects||[s.subject]);
        continue;
      }
      if(s.fresh){
        const cred=generated.get(s.id);
        add.run(s.id,s.name,s.role,cred.hash);ticket.run(s.id,cred.secret,shared?'code':'password');
      }else{
        if(batch.reconcile){
          const old=priorRooms(s.id);
          if(old.length===1&&old[0]===room(s.grade,s.room)&&!db.prepare('SELECT 1 FROM account_holds WHERE account=?').get(s.id)){
            seat.run(s.id,s.number);continue;
          }
          for(const before of old)affectedRooms.add(before);
          require('./access-control').invalidate(db,s.id);
        }
        db.prepare('DELETE FROM account_holds WHERE account=?').run(s.id);
        db.prepare('DELETE FROM sessions WHERE account=?').run(s.id);
        db.prepare('DELETE FROM memberships WHERE account=?').run(s.id);
        db.prepare('DELETE FROM staff_roles WHERE teacher=?').run(s.id);
        const cred=generated.get(s.id);
        if(cred && db.prepare('SELECT must_change_password FROM accounts WHERE id=?').get(s.id).must_change_password){
          db.prepare('UPDATE accounts SET hash=? WHERE id=?').run(cred.hash,s.id);
          db.prepare('DELETE FROM year_tickets WHERE account=?').run(s.id);
          ticket.run(s.id,cred.secret,shared?'code':'password');
        }
      }
      if(s.role==='student'){
        membership.run(s.id,room(s.grade,s.room));seat.run(s.id,s.number);
        if(phones.has(s.id))db.prepare('UPDATE student_profiles SET phone=? WHERE account=?').run(phones.get(s.id),s.id);
      }else{
        writeSubjects(db,s.id,s.subjects||[s.subject]);
        for(const [g,c] of s.home){
          membership.run(s.id,room(g,c));duty.run(s.id,'home',room(g,c));
          db.prepare('INSERT INTO home_links VALUES (?,?)').run(s.id,room(g,c));
        }
        for(const g of s.lead)duty.run(s.id,'lead',String(g));
      }
    }
    if(affectedRooms.size){
      const readers=db.prepare(`SELECT teacher FROM staff_roles WHERE (kind='home' AND scope=?) OR
        (kind='lead' AND scope=(SELECT CAST(grade AS TEXT) FROM school_rooms WHERE room=?))
        UNION SELECT account FROM memberships JOIN accounts ON id=account WHERE room=? AND role='teacher'`).pluck();
      const ids=new Set([...affectedRooms].flatMap(r=>readers.all(r,r,r)));
      for(const id of ids)require('./access-control').invalidate(db,id);
    }
    db.prepare('INSERT OR REPLACE INTO yearly_setup VALUES (?,?,?)').run(year,now(),user.id);
    db.exec('UPDATE school_settings SET revision=revision+1');
    audit(db,user.id,batch.reconcile?'학년도 명단 대조 반영':'학년도 시작',String(year),rows.length);
    return {year,created:rows.filter(s=>s.fresh).length,linked:rows.filter(s=>!s.fresh).length,paused:batch.absent.length};
  }).immediate();
}

// No originals on disk. Both inputs stay scoped to one authenticated session.
function parseForms(student,duty){
  return new Promise((resolve,rejectPromise)=>{
    const reader=spawn('/usr/bin/python3',['-I','-B',join(__dirname,'school-forms.py')],{
      stdio:['pipe','pipe','ignore'],env:{LANG:'C.UTF-8',PATH:'/usr/bin:/bin'},cwd:'/',timeout:16000,killSignal:'SIGKILL'});
    const err=message=>rejectPromise(Object.assign(Error(message||'문서를 읽지 못했습니다. 원본 파일을 확인하세요.'),{status:400}));
    const parts=[];let size=0;
    reader.on('error',()=>err());reader.stdin.on('error',()=>err());
    reader.stdout.on('data',p=>{if((size+=p.length)>1500000)reader.kill('SIGKILL');else parts.push(p);});
    reader.on('close',code=>{
      if(code!==0)return err();
      try{const data=JSON.parse(Buffer.concat(parts).toString('utf8'));if(data.error)return err(data.error);resolve(data);}
      catch{return err();}
    });
    const head=Buffer.alloc(4);head.writeUInt32BE(student.length);
    reader.stdin.end(Buffer.concat([head,student,duty]));
  });
}
function issueList(db,user){
  checkAdmin(user);
  const rows=db.prepare(`SELECT t.kind,t.secret,a.role,a.id,a.name,p.number,
    (SELECT group_concat(room,' / ') FROM memberships m WHERE m.account=a.id) room
    FROM year_tickets t JOIN accounts a ON t.account=a.id LEFT JOIN student_profiles p ON p.account=a.id
    WHERE a.must_change_password=1 AND a.id NOT IN (SELECT account FROM account_holds)
    AND a.id NOT IN (SELECT student FROM graduates) ORDER BY a.role DESC,room,p.number,a.id`).all();
  audit(db,user.id,'초기 발급표 열람','',rows.length);return {rows};
}
function archive(db,user,year){
  checkAdmin(user);
  const info=dashboard(db).archives.find(a=>a.year===year);
  if(!info||info.expired)reject(409,'열람 기간이 지났거나 보관 중인 학년도가 아닙니다.');
  const rows=db.prepare(`SELECT n.room,n.number,n.name,n.account id,s.area,s.body,s.updated,'학생부' kind
    FROM archived_sections s JOIN year_names n ON n.year=s.year AND n.account=s.student WHERE s.year=? AND s.latest=1
    UNION ALL SELECT n.room,n.number,n.name,n.account,c.term||'학기 '||c.subject||' '||c.code,b.body,b.updated,'교과세특'
    FROM courses c JOIN course_notes b ON b.course=c.id JOIN year_names n ON n.year=c.year AND n.account=b.student
    WHERE c.year=? AND b.version=(SELECT max(version) FROM course_notes WHERE course=c.id AND student=b.student)
    UNION ALL SELECT n.room,n.number,n.name,n.account,o.area,o.body,o.day,'담임 관찰'
    FROM latest_observations o JOIN closed_entries e ON e.kind='observation' AND e.id=o.id JOIN year_names n ON n.year=e.year AND n.account=o.student WHERE e.year=?
    UNION ALL SELECT n.room,n.number,n.name,n.account,a.title,r.doing||char(10)||r.learning||char(10)||r.next||char(10)||r.feedback,r.updated,'제출 기록'
    FROM records r JOIN activities a ON r.activity=a.id JOIN closed_entries e ON e.kind='activity' AND e.id=a.id
    JOIN year_names n ON n.year=e.year AND n.account=r.student WHERE e.year=? AND r.status!='draft' ORDER BY 1,2,7`).all(year,year,year,year);
  audit(db,user.id,'종료 학년도 기록 내려받기',String(year),rows.length);
  return {rows};
}
function erase(db,user,data){
  checkAdmin(user);
  return db.transaction(()=>{
    const year=data.year;
    const row=dashboard(db).archives.find(a=>a.year===year);
    if(!row?.expired||data.confirm!==year+'학년도 영구 파기'||data.closed!==row.closed)
      reject(409,'보관 기한과 영구 파기 확인 문구를 확인하세요.');
    const ids=kind=>"SELECT id FROM closed_entries WHERE year=? AND kind='"+kind+"'";
    const activities=ids('activity'),programs=ids('program');
    db.prepare('DELETE FROM timetable_versions WHERE year=?').run(year);
    db.prepare('DELETE FROM courses WHERE year=?').run(year);
    for(const table of ['assignment_files','report_answers','report_forms','report_edits','notification_reads','class_reviewers','step_revisions','records','final_file_rules','program_steps'])
      db.prepare('DELETE FROM '+table+' WHERE activity IN ('+activities+')').run(year);
    for(const table of ['recruitments','participants'])db.prepare('DELETE FROM '+table+' WHERE program IN ('+programs+')').run(year);
    for(const [table,kind] of [['trashed_classwork','activity'],['activities','activity'],['trashed_programs','program'],['programs','program'],['observations','observation']])
      db.prepare('DELETE FROM '+table+' WHERE id IN ('+ids(kind)+')').run(year);
    db.prepare('DELETE FROM student_area_choices WHERE entry IN (SELECT id FROM closed_entries WHERE year=?)').run(year);
    for(const table of ['ai_calls','archived_sections','class_history','duty_history','year_names','closed_entries'])
      db.prepare('DELETE FROM '+table+' WHERE year=?').run(year);
    db.prepare('INSERT INTO year_reviews VALUES(?,?,?)').run(year,now(),user.id);
    audit(db,user.id,'종료 학년도 자료 파기',String(year),row.students);
    return {year};
  }).immediate();
}
function manager(db,onAdvance=()=>{}){
  const jobs=new Map();let publishing=false;
  function drop(key){const j=jobs.get(key);if(j?.buffers)for(const buf of j.buffers)buf.fill(0);jobs.delete(key);}
  setInterval(()=>{for(const [key,j] of jobs)if(!j.busy&&j.until<Date.now())drop(key);},60000).unref();
  return async (user,data,recheck,key)=>{
    checkAdmin(user);recheck();
    const {op}=data;
    if(op==='status')return dashboard(db);
    if(op==='tickets')return issueList(db,user);
    if(op==='archive')return archive(db,user,data.year);
    if(op==='erase')return erase(db,user,data);
    if(op==='end'){
      if(publishing)reject(409,'학년도 시작 처리 중입니다.');
      const result=endYear(db,user,data);for(const k of jobs.keys())drop(k);return result;
    }
    if(op==='begin'){
      const advance=data.advance===true,d=dashboard(db),reconcile=!advance&&data.reconcile===true;
      if((advance?(!d.planned||d.pending):!(reconcile?d.canReconcile:d.canStart))||jobs.get(key)?.busy)reject(409,'현재 학년도에는 새 명단을 적용할 수 없습니다.');
      drop(key);
      if(jobs.size>=3||!Array.isArray(data.sizes)||data.sizes.length!==2||data.sizes.some(n=>!Number.isInteger(n)||n<1||n>8388608))
        reject(400,'파일당 8MB 이내의 양식 두 개를 선택하세요.');
      const token=randomBytes(16).toString('hex');
      jobs.set(key,{token,advance,reconcile,buffers:data.sizes.map(n=>Buffer.alloc(n)),offsets:[0,0],until:Date.now()+900000});
      return {token};
    }
    const job=jobs.get(key);
    if(!job||job.token!==data.job||job.until<Date.now())reject(409,'미리보기가 만료되었습니다. 명단을 다시 선택하세요.');
    if(op==='progress'){
      if(job.error)reject(409,job.error);
      if(job.result)return {done:true,...job.result};
      return {done:false};
    }
    if(job.busy)reject(409,'처리 중입니다.');
    if(op==='cancel'){drop(key);return {ok:true};}
    if(op==='part'){
      const i=data.index;
      if(![0,1].includes(i)||!job.buffers||data.offset!==job.offsets[i]||typeof data.chunk!=='string')reject(400,'파일 순서를 확인하세요.');
      const chunk=Buffer.from(data.chunk,'base64');
      if(!chunk.length||chunk.length+data.offset>job.buffers[i].length)reject(400,'파일 크기를 확인하세요.');
      chunk.copy(job.buffers[i],data.offset);job.offsets[i]+=chunk.length;return {offset:job.offsets[i]};
    }
    if(op==='preview'){
      if(job.buffers){
        if(job.buffers.some((b,i)=>b.length!==job.offsets[i]))reject(400,'전송을 완료하세요.');
        job.busy=true;
        try{
          if(job.advance){
            const [csv,duty]=job.buffers;
            if(csv.length>512*1024)reject(400,'신입생 명단을 512KB 이내로 줄여 주세요.');
            job.form={...await parseForms(Buffer.alloc(0),duty),intake:csv.toString('utf8')};
          }else job.form={...await parseForms(...job.buffers),reconcile:job.reconcile};
          recheck();
        }
        finally{for(const b of job.buffers)b.fill(0);delete job.buffers;job.busy=false;}
      }
      if(!job.form)reject(400,'명단을 다시 선택하세요.');
      const preview=plan(db,job.form,data.links);
      audit(db,user.id,'학년도 명단 미리보기',String(preview.year),preview.rows.length);return preview;
    }
    if(op==='start'&&job.form&&!job.result&&!publishing){
      job.busy=publishing=true;delete job.error;
      apply(db,user,job.form,data,recheck).then(result=>{
          job.result=result;delete job.form;
          if(job.advance){for(const k of jobs.keys())drop(k);onAdvance(key);}
        })
        .catch(e=>{job.error=e.status?e.message:'등록하지 못했습니다. 원본과 기존 배정을 확인하세요.';})
        .finally(()=>{job.busy=publishing=false;});
      return {started:true};
    }
    reject(409,'미리보기 상태를 확인하세요.');
  };
}
module.exports={progress,migrate,waiting,loginAllowed,snapshot,dashboard,plan,parseForms,apply,endYear,manager,expires};
