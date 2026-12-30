'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {join}=require('node:path');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {openDatabase}=require('./account-store');
const {validateRoster,importStudents}=require('./student-roster');
const {processPlacement}=require('./placements');
const cycle=require('./year-cycle');
const admin={id:'admin',role:'admin'};

function provision(t) {
  const dir=mkdtempSync(join(tmpdir(),'roster-readiness-'));
  const config={RECORDBOOK_DATA_DIR:join(dir,'data'),RECORDBOOK_DB_KEY_FILE:join(dir,'vault','database.key')};
  const previous={...process.env};let db;
  t.after(()=>{
    db?.close();rmSync(dir,{recursive:true,force:true});
    for(const name of Object.keys(config)){
      if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];
    }
  });
  Object.assign(process.env,config);
  require('./storage').init();
  db=openDatabase();
  db.exec("INSERT INTO accounts VALUES ('admin','관리자','admin','test-only',0)");
  return db;
}

test('명단 미리보기는 계정을 만들지 않고 실제 발급 때 최신 반·번호를 다시 검사한다',async t=>{
  const db=provision(t);
  const teachers=validateRoster(db,'교사 ID,성명,담당 반,교과목\nexample,가상교사,1-01|1학년 1반,영어|국어','teacher');
  assert.deepEqual(teachers[0].rooms,['1학년 1반']);
  assert.deepEqual(teachers[0].subjects,['국어','영어']);
  assert.equal(db.prepare('SELECT count(*) n FROM accounts').get().n,1);
  const csv='학번,이름,학년,반,번호,연락처\n2027001,가상학생,1,1,2,';
  assert.equal(validateRoster(db,csv,'student')[0].number,2);
  assert.throws(()=>validateRoster(db,csv+'\n2027002,다른학생,1,1,02,','student'),/2행과 3행/);
  await assert.rejects(importStudents(db,csv,()=>{
    db.exec("INSERT INTO accounts VALUES ('duplicate','가상학생','student','test-only',1); INSERT INTO memberships VALUES ('duplicate','1학년 1반'); INSERT INTO student_profiles VALUES ('duplicate',2,'')");
  }),{status:409});
  assert.equal(db.prepare('SELECT count(*) n FROM accounts').get().n,1);
});

test('전체 명단에서 제외된 보관 계정은 이후 진급을 막지 않고 이전 학년도 이력을 유지한다',async t=>{
  const db=provision(t);
  const teachers=[{name:'가상교사',home:[[1,1]],lead:[1],subject:'국어'}];
  const students=[{name:'가상하나',grade:1,room:1,number:1},{name:'가상두리',grade:1,room:1,number:2}];
  async function start(year,students) {
    const form={year,counts:[1,1,1],excluded:0,teachers,students};
    const plan=cycle.plan(db,form);
    return cycle.apply(db,admin,form,{token:plan.token,confirm:year+'학년도 시작'},()=>{});
  }
  await start(2027,students);
  const [kept,removed]=db.prepare('SELECT account FROM student_profiles ORDER BY number').pluck().all();
  const old=cycle.dashboard(db);
  db.exec("UPDATE student_profiles SET number=3 WHERE number=2");
  assert.throws(()=>cycle.endYear(db,admin,{token:old.token,confirm:'2027학년도 종료'}),{status:409});
  cycle.endYear(db,admin,{token:cycle.dashboard(db).token,confirm:'2027학년도 종료'});
  const applied=await start(2028,[{...students[0],grade:2}]);
  assert.equal(applied.paused,1);
  const place=data=>processPlacement(db,admin,data,()=>{});
  const status=await place({op:'status'});
  assert.equal(status.rows.length,1);
  assert.equal(status.rows[0].id,kept);
  const header='이전학년,이전반,이전번호,이름,새학년,새반,새번호\n';
  const csv=header+'2학년,1반,1번,가상하나,3학년,1반,2번';
  await assert.rejects(place({op:'preview',csv:csv.replace('2학년','2반')}),/이전 학년/);
  const save=async()=>place({op:'save',csv,token:(await place({op:'preview',csv})).token});
  const first=await save();
  assert.equal(first.yearInfo.planned,1);
  assert.equal((await place({op:'clear',token:first.token})).yearInfo.planned,0);
  const ready=await save();
  assert(ready.canClose);
  const result=await place({op:'close',token:ready.token,confirm:'2029'});
  assert.equal(result.placed,1);
  assert.equal(db.prepare('SELECT number FROM class_history WHERE year=2027 AND account=?').get(removed).number,3);
  assert(db.prepare('SELECT 1 FROM account_holds WHERE account=?').get(removed));
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('반별 합계와 취소선, 업무분장 PDF의 비담임 교사와 교과별 인원을 검증한다',()=>{
  const code=String.raw`
import runpy,sys,types
reader=runpy.run_path(sys.argv[1])
def table(rows):
    return [[[ [text,False] ] if text else [] for text in row] for row in rows]
t=table([['번호','1학년'],['','1반'],['1번','가상학생'],['2','가상이전'],['합계','1명'],['담임','가상담임'],['부담임','가상교사']])
t[3][1][0][1]=True
reader['roster'].__globals__['tables']=lambda _:([t],{2027})
_,rows,counts,excluded,homes,subs=reader['roster'](b'')
assert counts==[1] and len(rows)==1 and excluded==1
t[4][1][0][0]='2명'
try:reader['roster'](b'')
except reader['FormError'] as e:assert '1학년 1반' in str(e)
else:raise AssertionError()
def duties(counts):
    raw='2027학년도\n담임 부담임\n팀장 가상부장 담임 가상담임\n기획 가상교사 부담임 가상교사\n교과부장       국어           수학\n'+counts+'\n           가상담임         가상교사\n           가상부장         가상전담\n4.'
    reader['pdf_duties'].__globals__['subprocess']=types.SimpleNamespace(run=lambda *args,**kw:types.SimpleNamespace(stdout=raw.encode()))
    return reader['pdf_duties'](b'',homes,subs)
*_,teachers=duties('(2명) (2명)')
assert teachers['가상전담']=='수학' and teachers['가상부장']=='국어'
try:duties('(1명) (3명)')
except reader['FormError'] as e:assert '인원' in str(e)
else:raise AssertionError()
`;
  execFileSync('/usr/bin/python3',['-I','-B','-c',code,join(__dirname,'school-forms.py')]);
});

test('개설 마법사 · 동명이인 진급과 졸업, 교사 교체, 신입생 배정을 동시에 처리한다',async t=>{
  const db=provision(t),place=data=>processPlacement(db,admin,data,()=>{});
  const first={year:2027,counts:[1,1,1],students:[{name:'같은이름',grade:1,room:1,number:1},
    {name:'같은이름',grade:1,room:1,number:2},{name:'졸업예정',grade:3,room:1,number:3}],
    teachers:[{name:'계속교사',subject:'정보',home:[[1,1]],lead:[]},{name:'이전교사',subject:'수학',home:[],lead:[1]}]};
  const start=(f,d)=>cycle.apply(db,admin,f,{confirm:f.year+'학년도 시작',...d},()=>{});
  await start(first,{token:cycle.plan(db,first).token});
  db.exec("UPDATE accounts SET must_change_password=0; DELETE FROM year_tickets;");
  const hash=db.prepare("SELECT hash FROM accounts WHERE id='2027001'").pluck().get();
  const csv='이전학년,이전반,이전번호,이름,새학년,새반,새번호\n1,1,1,같은이름,2,1,8\n1,1,2,같은이름,2,1,7';
  const promotion=await place({op:'preview',csv});
  await place({op:'save',csv,token:promotion.token});
  const next={year:2028,counts:first.counts,teachers:[{...first.teachers[0],home:[[2,1]]},{name:'새교사',subject:'수학',home:[[1,1]],lead:[2]}],
    intake:'이름,반,번호,연락처\n가상학생,1,1,'};
  const review=cycle.plan(db,next);
  assert.equal(review.graduating,1);
  assert.equal(review.rows.find(x=>x.number===8).id,'2027001');
  const input={token:review.token,close:'2027학년도 종료'};
  assert.throws(()=>cycle.plan(db,{...next,counts:[2,1,1]}),/학급 수/);
  await assert.rejects(start(next,{...input,close:''}),/마감/);
  db.exec("CREATE TRIGGER prevent_open BEFORE INSERT ON yearly_setup BEGIN SELECT RAISE(ABORT,'rollback'); END");
  await assert.rejects(start(next,input),/rollback/);
  assert.equal(cycle.dashboard(db).year,2027);
  assert.equal(cycle.dashboard(db).archives.length,0);
  db.exec('DROP TRIGGER prevent_open');
  await start(next,input);
  assert.equal(cycle.dashboard(db).students,3);
  assert.equal(cycle.dashboard(db).archives.length,1);
  assert.equal(db.prepare("SELECT hash FROM accounts WHERE id='2027001'").pluck().get(),hash);
  assert.equal(db.prepare("SELECT number FROM student_profiles WHERE account='2027001'").pluck().get(),8);
  assert.equal(db.prepare("SELECT count(*) FROM account_holds").pluck().get(),1);
  assert.ok(db.prepare("SELECT 1 FROM staff_roles WHERE scope='2학년 1반' AND kind='home'").get());
  assert.ok(db.prepare("SELECT 1 FROM accounts WHERE id='2028001'").get());
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('학년 중 전체 명단을 대조해도 로그인과 기록을 지키며 반 변경과 누락은 직접 확인한다',async t=>{
  const db=provision(t);
  db.exec("INSERT INTO accounts VALUES ('a','가상담임','teacher','same-teacher',0),('b','가상하나','student','same-student',1),('c','가상둘','student','held-later',0);"+
    "INSERT INTO memberships VALUES ('a','1학년 1반'),('b','1학년 1반'),('c','1학년 1반');"+
    "INSERT INTO student_profiles VALUES ('b',1,''),('c',2,'');INSERT INTO staff_roles VALUES ('a','home','1학년 1반');"+
    "INSERT INTO student_sections VALUES ('b','진로활동','이전 저장본','a','2027-03-10',1);");
  const f={year:2027,reconcile:true,counts:[1,1,1],teachers:[{name:'가상담임',subject:'국어',home:[[1,1]],lead:[]}],
    students:[{name:'가상하나',grade:1,room:1,number:1}]};
  const before=cycle.dashboard(db);
  assert.ok(before.canReconcile&&before.active);
  assert.equal(cycle.plan(db,{...f,students:[{...f.students[0],number:3}]}).rows.at(-1).id,'');
  const p=cycle.plan(db,f);
  assert.deepEqual(p.absent.map(v=>v.id),['c']);
  const input={token:p.token,confirm:'2027학년도 명단 반영'};
  await assert.rejects(cycle.apply(db,admin,f,input,()=>{}),/중지/);
  assert.equal(db.prepare('SELECT count(*) FROM account_holds').pluck().get(),0);
  const result=await cycle.apply(db,admin,f,{...input,stop:'중지 1명'},()=>{});
  assert.equal(result.created,0);assert.equal(result.linked,2);
  assert.equal(db.prepare('SELECT account FROM account_holds').pluck().get(),'c');
  assert.deepEqual(db.prepare("SELECT hash FROM accounts WHERE id IN ('a','b') ORDER BY id").pluck().all(),['same-teacher','same-student']);
  assert.equal(db.prepare("SELECT body FROM student_sections WHERE student='b'").pluck().get(),'이전 저장본');
  assert.equal(cycle.plan(db,f).absent.length,0);
});

test('학기 초 600개 수업반과 18,000건을 연결하고 미확인 반만 다시 검토한다',t=>{
  const db=provision(t),courses=require('./courses'),versions=require('./timetable'),access=require('./access-control');
  const add=db.prepare("INSERT INTO accounts VALUES (?,?,?,'test-only',0)");
  const member=db.prepare('INSERT INTO memberships VALUES (?,?)');
  const profile=db.prepare("INSERT INTO student_profiles VALUES (?,?,'')");
  db.transaction(()=>{
    for(let n=0;n<60;n++)add.run('t'+n,'가상교사'+n,'teacher');
    for(let i=0;i<600;i++){
      add.run('p'+i,'가상학생'+i,'student');
      member.run('p'+i,(1+Math.floor(i/300))+'학년 '+(1+Math.floor(i/30)%10)+'반');
      profile.run('p'+i,i%30+1);
    }
  })();
  const state=()=>courses.list(db,admin);
  const classes=Array.from({length:600},(_,i)=>({grade:1+(i%20>=10?1:0),teacher:'t'+(i%60),subject:'탐구'+Math.floor(i/20),code:'C'+i,
    students:Array.from({length:30},(_,k)=>'p'+((i%20)*30+k)),slots:'월1',location:'1-1'}));
  const pending={...classes[0],teacher:'',subject:'추가과목',code:'Z',rawTeacher:'미확인',missing:[{room:1,number:31,name:'가상누락'}]};
  const apply=(list,extra={})=>courses.publish(db,admin,{...state(),term:1,classes:list,confirm:true,...extra});
  const r=apply([...classes,pending],{mode:'partial',selected:classes.map((_,i)=>i)});
  assert.equal(r.confirmed,600);assert.equal(r.total,18000);assert.deepEqual(cycle.progress(db).provisional,[1]);
  const initial=state(),rest=versions.review(db,admin,initial.versions[0].seq,initial);
  assert.equal(rest.incoming.at(-1).missing[0].name,'가상누락');
  assert.throws(()=>apply(rest.incoming),/확인할 수업반/);
  const teacher={id:'t0',role:'teacher'},pupil={id:'p0',role:'student'};
  const stamps=()=>[teacher,pupil].map(u=>access.stamp(db,u));
  const old=stamps(),first=initial.classes.find(c=>c.code==='C0');
  const note={course:first.id,student:pupil.id,version:0,revision:first.revision,body:'관찰 기록'};
  const plan=courses.match(db,admin,{year:2027,term:1,classes:[{grade:1,subject:'탐구0',code:'C0',rawSubject:'탐구0',
    rawTeacher:'가상교사0',matched:true,homeRoom:1,groups:[],rows:[],location:'1-9',slots:'목2'}]});
  assert.equal(plan.incoming[0].id,first.id);assert.equal(plan.incoming[0].slots,'월1');
  assert.equal(plan.incoming.filter(c=>c.omitted).length,599);
  const fixed=rest.incoming.at(-1);
  fixed.teacher='t0';fixed.missing=[];
  apply(rest.incoming);
  assert.deepEqual(cycle.progress(db).provisional,[]);
  const before=stamps();
  apply(state().classes.map(c=>c.id===first.id?{...c,slots:'화2',location:'1-9'}:c));
  assert.deepEqual(stamps(),before);assert.notDeepEqual(stamps(),old);
  assert.equal(courses.save(db,teacher,note).version,1);
  const handoff=state().classes.map(c=>c.id===first.id?{...c,teacher:'t1'}:c);
  assert.throws(()=>apply(handoff),/인계/);
  assert.equal(courses.own(db,teacher,first.id,pupil.id).teacher,teacher.id);
  apply(handoff,{handoffs:[first.id]});
  assert.throws(()=>courses.own(db,teacher,first.id,pupil.id),{status:403});
  assert.equal(courses.own(db,{id:'t1',role:'teacher'},first.id,pupil.id).teacher,'t1');
  assert.equal(db.prepare('SELECT body FROM course_notes WHERE course=?').pluck().get(first.id),note.body);
  assert.equal(stamps()[1],before[1]);
});

test('개인 작성 복구본은 작성자와 현재 권한, 저장 버전, 학년도와 유효기간을 모두 확인한다',t=>{
  const db=provision(t),draft=require('./work-copy'),access=require('./access-control');
  db.exec("INSERT INTO accounts VALUES ('t','교사갑','teacher','sample',0),('u','교사을','teacher','sample',0),('s','학생갑','student','sample',0);"+
    "INSERT INTO memberships VALUES ('s','1학년 1반');INSERT INTO student_profiles VALUES('s',1,'');"+
    "INSERT INTO staff_roles VALUES ('t','home','1학년 1반'),('u','lead','1')");
  const actor=id=>({id,role:'teacher'}),area=require('./programs').areas[0];
  const req=(id='t',extra={})=>draft.handle(db,actor(id),{stamp:access.stamp(db,actor(id)),year:2027,kind:'section',entry:area,
    student:'s',base:0,op:'get',token:'',...extra});
  const put={op:'put',fields:[['body','작성 중인 문장']]};
  const saved=req('t',put);
  assert.deepEqual(req().fields,put.fields);
  assert.throws(()=>req('t',put),{status:409});
  assert.equal(req('u').token,'');
  assert.throws(()=>req('u',{kind:'note',entry:''}),{status:403});
  assert.throws(()=>req('t',{...put,fields:[['password','x']],token:saved.token}),{status:400});
  assert.throws(()=>req('t',{stamp:'changed'}),{status:409});
  assert.throws(()=>req('t',{year:2026}),{status:409});
  db.exec("DELETE FROM staff_roles WHERE teacher='t'");
  assert.throws(()=>req(),{status:403});
  db.exec("INSERT INTO staff_roles VALUES ('t','home','1학년 1반')");
  db.prepare("INSERT INTO student_sections VALUES ('s',?,'저장본','u','2027-05-02',1)").run(area);
  assert.throws(()=>req(),{status:409});
  assert.equal(req('t',{base:1}).token,'');
  db.exec('UPDATE writing_drafts SET updated=0');draft.expire(db);
  assert.equal(db.prepare('SELECT COUNT(*) FROM writing_drafts').pluck().get(),0);
});
