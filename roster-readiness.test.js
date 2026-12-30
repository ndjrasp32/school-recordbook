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
parse=reader['parse']
original=parse.__globals__.copy()
parse.__globals__['roster']=lambda _ : ({2027},rows,counts,excluded,{(1,1):'가상담임/가상교사'}, {})
parse.__globals__['duties']=lambda _ : ({2027},{(1,1):'가상교사,가상담임'},{},{1:'가상부장'},{'가상담임':'정보','가상교사':'음악','가상부장':'미술'})
assert [t['home'] for t in parse(b'a',b'b')['teachers']]==[[[1,1]],[[1,1]],[]]
parse.__globals__['roster']=lambda _ : ({2027},rows,counts,excluded,{(1,1):'가상교사'}, {})
try:parse(b'a',b'b')
except reader['FormError']:pass
else:raise AssertionError()
parse.__globals__.update(original)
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
  const prior=req('t',{base:1});assert.equal(prior.stale,true);
  assert.deepEqual(prior.fields,put.fields);assert.equal(prior.token,saved.token);
  assert.equal(req('u',{base:1}).token,'');
  assert.throws(()=>req('t',{...put,base:1}),{status:409});
  const next=req('t',{...put,base:1,token:prior.token});
  assert.equal(req('t',{...put,base:1,retry:true,token:prior.token}).token,next.token);
  assert.equal(req('t',{base:1}).stale,false);
  const empty={...put,base:1,token:next.token,fields:[['body','']]};
  assert.equal(req('t',empty).empty,true);
  assert.equal(req('t',{...empty,retry:true}).empty,true);
  assert.throws(()=>req('t',{...put,base:1,token:next.token,retry:true}),{status:409});
  req('t',{...put,base:1});
  db.exec('UPDATE writing_drafts SET updated=0');draft.expire(db);
  assert.equal(db.prepare('SELECT COUNT(*) FROM writing_drafts').pluck().get(),0);
});

function dutyFixture(t){
  const db=provision(t),programs=require('./programs'),room='1학년 1반';
  const teacher={role:'teacher',id:'old'},other={...teacher,id:'next'},pupil={role:'student',id:'pupil'};
  db.exec("INSERT INTO accounts VALUES ('old','가상전임','teacher','old-hash',0),('next','가상후임','teacher','next-hash',0),"+
    "('pupil','가상학생','student','student-hash',0),('left','가상전출','student','left-hash',0);"+
    "INSERT INTO memberships VALUES ('old','1학년 1반'),('old','1학년 2반'),('left','1학년 1반'),('pupil','1학년 1반');"+
    "INSERT INTO student_profiles VALUES ('pupil',1,''),('left',2,''); INSERT INTO staff_roles VALUES ('old','home','1학년 1반');"+
    "INSERT INTO home_links VALUES ('old','1학년 1반'); INSERT INTO teacher_subjects VALUES ('next','물리학'),('next','과학');");
  const write=(u,op,data)=>db.transaction(()=>programs.write(db,u,op,data)).immediate();
  const edit=(previous,teachers,extra={})=>write(admin,'room-roles',{year:2027,room,teachers,previous,confirm:true,...extra});
  const file={year:2027,reconcile:true,counts:cycle.dashboard(db).counts,teachers:[{name:'가상후임',subject:'과학',home:[[1,1]],lead:[]}],
    students:[{name:'가상학생',grade:1,room:1,number:1},{name:'가상전출',grade:1,room:1,number:2}]};
  const apply=(opts={})=>cycle.apply(db,admin,file,{token:cycle.plan(db,file,opts.links).token,confirm:'2027학년도 명단 반영',...opts},()=>{});
  return {db,programs,room,write,edit,teacher,other,pupil,file,apply};
}
test('공동 담임은 기존 기록을 함께 보며 해제 즉시 이전 세션의 읽기와 쓰기 권한이 사라진다',t=>{
  const {db,programs,room,write,edit,teacher,other}=dutyFixture(t);
  const access=require('./access-control'),before=access.stamp(db,teacher);
  const input={student:'pupil',area:'진로활동',body:'가상 관찰 내용',day:'2027-03-02',version:0};
  write(teacher,'observation',input);write(teacher,'section',input);
  const load=u=>programs.annual(db,u,'pupil');
  assert.throws(()=>load(other),{status:403});
  assert.throws(()=>write(other,'room-roles',{}),{status:403});
  edit(['old'],['old','next']);
  assert.equal(load(other).observations[0].body,input.body);
  assert.equal(load(other).sections[0].body,input.body);
  assert.equal(access.stamp(db,teacher),before);
  assert.throws(()=>edit(['old'],['next']),{status:409});
  assert.throws(()=>edit(['old','next'],[]),{status:409});
  edit(['old','next'],['next']);
  assert.notEqual(access.stamp(db,teacher),before);
  assert.throws(()=>load(teacher),{status:403});
  assert.throws(()=>programs.annualRoster(db,teacher,room),{status:403});
  for(const op of ['observation','section'])assert.throws(()=>write(teacher,op,input),{status:403});
  assert.deepEqual(db.prepare("SELECT room FROM memberships WHERE account='old'").pluck().all(),['1학년 2반']);
  assert.equal(load(other).observations[0].author,teacher.id);
  write(other,'section',{...input,version:1,body:'새 저장본'});
  assert.equal(load(other).sections[0].version,2);
  edit(['next'],[],{clear:true});
  assert.throws(()=>load(other),{status:403});
  edit([],['old']);assert.equal(load(teacher).sections[0].body,'새 저장본');
  db.exec("INSERT INTO staff_roles VALUES ('old','lead','1')");
  edit(['old'],['next']);assert.equal(load(teacher).observations.length,1);
  assert.equal(load(teacher).sections.length,1);
  assert.throws(()=>write(teacher,'observation',input),{status:403});
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});
test('명단 대조에서 누락 계정과 개별 역할을 명시적으로 확인하고 추가 교과와 별도 활동 권한을 유지한다',async t=>{
  const {db,programs,teacher,other,apply,file}=dutyFixture(t);
  const plan=()=>cycle.plan(db,file),home=u=>programs.annual(db,u,'pupil').home;
  const initial=plan();
  assert.deepEqual(initial.review.map(a=>a.id),['old']);
  await assert.rejects(apply(),{status:409});
  await apply({dutyDecisions:['keep']});
  assert.ok(home(teacher)&&home(other));
  await assert.rejects(apply({token:initial.token,dutyDecisions:['clear']}),{status:409});
  await apply({dutyDecisions:['keep']});
  assert.ok(home(teacher)&&home(other));
  assert.deepEqual(new Set(require('./account-store').subjectsOf(db,other.id)),new Set(['물리학','과학']));
  file.teachers.push({name:'가상전임',subject:'음악',home:[],lead:[]});
  assert.equal(plan().review[0].kind,'home');
  await apply({dutyDecisions:['keep']});assert.ok(home(teacher));
  await apply({dutyDecisions:['clear']});assert.throws(()=>home(teacher),{status:403});
  assert.deepEqual(db.prepare("SELECT room FROM memberships WHERE account='old'").pluck().all(),['1학년 2반']);
  assert.equal(plan().review.length,0);
  file.teachers.pop();await apply({dutyDecisions:['pause']});
  assert.equal(plan().review.length,0);
  assert.ok(db.prepare("SELECT 1 FROM account_holds WHERE account='old'").get());
  assert.equal(db.prepare("SELECT hash FROM accounts WHERE id='next'").pluck().get(),'next-hash');
});
test('전출생의 기존 교과 보고서와 세특은 보관하고 재학생만 새 과제를 받는다',async t=>{
  const {db,teacher,other,file,apply,write}=dutyFixture(t),courses=require('./courses');
  courses.publish(db,admin,{...courses.list(db,admin),term:1,confirm:true,classes:[{grade:1,teacher:teacher.id,subject:'탐구',code:'B',slots:'금2',location:'1-1',students:['pupil','left']}],removed:[]});
  const current=()=>courses.list(db,teacher).classes[0],c=current();
  const request=()=>write(teacher,'course-request',{course:c.id,revision:current().revision,title:'가상 수업',day:'2027-04-23',guide:'가상 과제',steps:[{deadline:'2028-02-02T15:30'}]});
  const prior=request();
  write(teacher,'course-save',{course:c.id,student:'left',revision:c.revision,version:0,body:'가상 이전 기록'});
  db.prepare("INSERT INTO records SELECT activity,'left',1,'submitted','기존 활동','배운 점','','',NULL,'2027-04-30' FROM program_steps WHERE program=?").run(prior.id);
  file.students.pop();
  await apply({dutyDecisions:['clear'],stop:'중지 1명'});
  assert.equal(current().former,1);assert.equal(current().work[0].waiting,0);
  const former=u=>write(u,'course-former',{course:c.id}).students;
  assert.throws(()=>former(other),{status:403});
  assert.equal(former(teacher)[0].body,'가상 이전 기록');
  assert.equal(former(teacher)[0].reports[0].doing,'기존 활동');
  assert.equal(former(teacher)[0].number,2);
  assert.deepEqual(db.prepare('SELECT student FROM participants WHERE program=?').pluck().all(request().id),['pupil']);
  assert.equal(db.prepare('SELECT count(*) FROM participants WHERE program=?').pluck().get(prior.id),2);
  cycle.endYear(db,admin,{token:cycle.dashboard(db).token,confirm:'2027학년도 종료'});
  assert.equal(db.prepare("SELECT room FROM year_names WHERE year=2027 AND account='left'").pluck().get(),'1학년 1반');
  assert.equal(db.prepare('SELECT count(*) FROM departed_students').pluck().get(),0);
  assert.equal(db.prepare("SELECT doing FROM records WHERE student='left'").pluck().get(),'기존 활동');
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});
test('실제 작성본이 있으면 질문을 보호하고 빈 자동 보관본은 즉시 해제한다',t=>{
  const {db,programs,pupil,teacher,write}=dutyFixture(t);
  const year=Math.max(2027,new Date().getFullYear()+1);
  db.prepare('UPDATE school_settings SET year=?').run(year);
  const {id}=write(teacher,'create',{title:'가상 기록',grade:1,mode:'direct',category:'자율활동',capacity:2,
    guide:'가상 연습',students:['pupil'],day:year+'-03-10',steps:[{deadline:year+'-04-10T15:00'}]});
  const step=()=>programs.read(db,teacher,'program',new URLSearchParams({id})).steps[0];
  const entry=step().activity,base={op:'put',kind:'report',base:0,year,student:'pupil',entry,stamp:require('./access-control').stamp(db,pupil)};
  const copy=(value,token='')=>require('./work-copy').handle(db,pupil,{...base,token,fields:[['doing',value]]});
  const change=()=>write(teacher,'change-questions',{program:id,activity:entry,version:0,questions:[]});
  const draft=copy('가상 내용');
  assert.ok(step().locked);
  assert.throws(change,{status:409});
  assert.throws(()=>copy(''),{status:409});
  assert.ok(copy('   ',draft.token).empty);
  assert.ok(!step().locked);change();
  assert.throws(()=>copy('이전 양식'),{status:409});
});

test('현재 학생 소속으로 담임 관찰 수정, 원문과 수정 이력, 학생부 근거를 구분한다',t=>{
  const {db,programs,teacher,other,pupil,write,edit}=dutyFixture(t);
  const student=pupil.id,area='진로활동',day='2027-04-02',ai=require('./school-ai');
  const original=write(teacher,'observation',{student,area,day,body:'토론 자료를 찾아봄'}).observation;
  const id=original.id,history=(actor,subject=student,before)=>programs.read(db,actor,'history',
    new URLSearchParams({student:subject,observation:id,...(before?{before}:{})}));
  const change=(u,version,body,subject=student)=>write(u,'observation',{student:subject,area,day,body,observation:id,version});
  assert.throws(()=>history(other),{status:403});
  edit(['old'],['old','next']);
  const edited=change(other,1,'토론에서 통계 자료를 비교함').observation;
  assert.equal(edited.version,2);assert.equal(edited.author,'old');assert.equal(edited.editor,'next');
  assert.throws(()=>change(teacher,1,'다른 창의 내용'),{status:409});
  assert.throws(()=>change(other,2,'다른 학생','left'),{status:404});
  assert.throws(()=>history(other,'left'),{status:404});
  assert.deepEqual(history(teacher).rows.map(x=>x.body),[edited.body,original.body]);
  assert.equal(db.prepare('SELECT body FROM observations WHERE id=?').pluck().get(id),original.body);
  ai.setKey(db,admin,{provider:'solar',key:'mock-school-key'});
  const preview=u=>ai.preview(db,u,{student,area,source:'shared',reportIds:[],observationIds:[id]}).public.prompt;
  assert.match(preview(teacher),/통계 자료를 비교함/);
  assert.doesNotMatch(preview(teacher),/토론 자료를 찾아봄/);
  edit(['old','next'],['next']);
  assert.throws(()=>change(teacher,2,'해제된 담임'),{status:403});
  assert.throws(()=>history(teacher),{status:403});
  assert.throws(()=>preview(teacher),{status:403});
  for(let n=2;n<13;n++)change(other,n,'확인한 근거 '+n);
  const page=history(other);assert.equal(page.more,true);assert.equal(page.rows.length,10);
  assert.equal(history(other,student,page.rows.at(-1).version).rows.at(-1).body,original.body);
  db.prepare("INSERT INTO staff_roles VALUES('old','home','1학년 2반')").run();
  db.prepare("UPDATE memberships SET room='1학년 2반' WHERE account='pupil'").run();
  assert.throws(()=>history(other),{status:403});
  assert.equal(history(teacher).rows[0].version,13);
  assert.equal(programs.annual(db,teacher,student).observations.length,1);
  cycle.endYear(db,admin,{token:cycle.dashboard(db).token,confirm:'2027학년도 종료'});
  assert.throws(()=>history(teacher));
  assert.equal(db.prepare('SELECT body FROM latest_observations WHERE id=?').pluck().get(id),'확인한 근거 12');
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('학급 검토는 학생 반을 따르고 후임에게 별도 활동의 소유권이나 교과 접근권을 주지 않는다',t=>{
  const {db,teacher,other,write,edit,room}=dutyFixture(t);
  const {reportAccess}=require('./report-access');
  const add=db.prepare("INSERT INTO activities VALUES(?,?,?,?,?,'2027-04-12','설명','')");
  add.run('classA','old',room,'가상 학급 활동','자율활동');
  add.run('classB','old',room,'가상 이전 교과','교과세특');
  db.prepare("INSERT INTO records VALUES('classA','pupil',1,'submitted','최초 원문','배움','','',NULL,'2027-04-12')").run();
  assert.throws(()=>reportAccess(db,other,'classA','pupil'));
  edit(['old'],['next']);
  assert.equal(reportAccess(db,other,'classA','pupil').manage,true);
  assert.throws(()=>reportAccess(db,teacher,'classA','pupil'));
  assert.throws(()=>reportAccess(db,other,'classB','pupil'));
  assert.equal(db.prepare("SELECT owner FROM activities WHERE id='classA'").pluck().get(),'old');
  assert.throws(()=>require('./planner').update(db,teacher,'trash',{kind:'classwork',id:'classA'}));
  write(other,'revise',{activity:'classA',student:'pupil',version:1,doing:'확인한 원문',learning:'배움',next:''});
  assert.match(db.prepare("SELECT original FROM report_edits WHERE activity='classA'").pluck().get(),/최초 원문/);
  db.exec("INSERT INTO staff_roles VALUES('old','home','1학년 2반'); UPDATE memberships SET room='1학년 2반' WHERE account='pupil'");
  assert.throws(()=>reportAccess(db,other,'classA','pupil'));
  assert.equal(reportAccess(db,teacher,'classA','pupil').manage,true);
  assert.equal(reportAccess(db,other,'classA','left').manage,true);
});

test('전출 시 미확정 신청만 정리하며 오래된 모집 화면의 확정을 거부한다',async t=>{
  const {db,teacher,pupil,programs,write,apply,file}=dutyFixture(t),left={role:'student',id:'left'};
  const year=2027,details=id=>programs.read(db,teacher,'program',new URLSearchParams({id}));
  const runs=[];
  for(const mode of ['first','select']){
    const {id}=write(teacher,'create',{mode,title:'가상 행사',guide:'탐구',category:'진로활동',grade:1,capacity:2,
      day:year+'-04-02',closes:year+'-04-03T12:00',steps:[{deadline:'2028-02-20T11:00'}]});
    for(const child of [left,pupil])write(child,'apply',{program:id});
    if(mode==='select')write(teacher,'participants',{program:id,action:'accept',students:['pupil','left']});
    runs.push([id,details(id).recruitment.revision]);
  }
  file.students.pop();
  await apply({dutyDecisions:['keep'],stop:'중지 1명'});
  for(const [id,revision] of runs){
    assert.deepEqual(details(id).students.map(s=>s.id),['pupil']);
    assert.equal(programs.listPrograms(db,teacher).find(x=>x.id===id).shortlisted,1);
    assert.throws(()=>write(teacher,'launch',{program:id,revision}),{status:409});
    write(teacher,'launch',{program:id,revision:details(id).recruitment.revision});
    assert.equal(details(id).students[0].state,'accepted');
  }
  assert.equal(require('./planner').snapshot(db,pupil).rows.length,2);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('복귀한 이전 수강생은 재배정 전 읽기만 가능하고 검토 대기 수는 모든 화면에서 같다',async t=>{
  const {db,teacher,write,programs,apply,file}=dutyFixture(t),courses=require('./courses');
  const planner=require('./planner'),stats=require('./usage'),left={id:'left',role:'student'};
  const base=()=>courses.list(db,admin);
  const publish=classes=>courses.publish(db,admin,{...base(),term:1,classes,removed:[],confirm:true});
  publish([{teacher:teacher.id,code:'G',subject:'탐구',grade:1,students:['pupil','left'],slots:'금2',location:'1-1'}]);
  const current=()=>courses.list(db,teacher).classes[0],c=current();
  const task=title=>write(teacher,'course-request',{course:c.id,revision:current().revision,title,day:'2027-03-12',guide:'탐구',steps:[{deadline:'2028-02-20T11:00'}]}).id;
  const prog=task('이전 수업'),activity=db.prepare('SELECT activity FROM program_steps WHERE program=?').pluck().get(prog);
  db.prepare("INSERT INTO records VALUES(?,'left',1,'submitted','가상 과제','배운 점','','',NULL,'2027-03-12')").run(activity);
  const counts=()=>[planner.snapshot(db,teacher).rows.find(x=>x.program===prog).waiting,current().work.find(x=>x.id===prog).waiting,
    programs.listPrograms(db,teacher).find(x=>x.id===prog).waiting,stats.dashboard(db,admin,require('./school-store').structure(db)).totals.submitted,stats.usage(db,admin).totals.submitted];
  assert.deepEqual(counts(),[1,1,1,1,1]);
  const removed=file.students.pop();await apply({dutyDecisions:['keep'],stop:'중지 1명'});
  assert.deepEqual(counts(),[0,0,0,0,0]);
  const newer=task('전출 후 수업');
  file.students.push(removed);
  const key=cycle.plan(db,file).rows.find(x=>x.name===removed.name).key;
  await apply({links:{[key]:'left'},dutyDecisions:['keep']});
  assert.equal(planner.snapshot(db,left).rows.length,0);
  assert.deepEqual(counts(),[0,0,0,0,0]);
  assert.throws(()=>require('./report-access').reportAccess(db,left,activity,'left'),{status:404});
  assert.throws(()=>require('./report-access').reportAccess(db,teacher,activity,'left'),{status:404});
  assert.equal(require('./report-forms').collect(db,teacher,activity).length,2);
  assert.equal(courses.formerWork(db,teacher,{course:c.id}).students[0].reports[0].doing,'가상 과제');
  const old=base().classes[0];publish([{...old,students:['pupil','left']}]);
  assert.deepEqual(planner.snapshot(db,left).rows.map(r=>r.program),[prog]);
  assert.deepEqual(counts(),[1,1,1,1,1]);
  assert.equal(db.prepare('SELECT count(*) FROM participants WHERE program=? AND student=?').pluck().get(newer,'left'),0);
  assert.equal(current().former,0);assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('같은 교사의 새 탭은 본래 탭의 편집권과 자동 보관본을 바꾸지 못하고 다른 영역은 편집한다',t=>{
  const {db,teacher,write,pupil}=dutyFixture(t);
  const copies=require('./work-copy'),access=require('./access-control');
  const student=pupil.id,area='진로활동',one='first-window-01234',two='second-window-56789';
  const req=(token,op,entry=area,extra={})=>db.transaction(()=>copies.handle(db,teacher,{
    kind:'section',student,entry,base:0,year:2027,stamp:access.stamp(db,teacher),token,op,...extra})).immediate();
  const save=editToken=>write(teacher,'section',{student,area,editToken,body:'첫 번째 탭의 문장',version:0});
  assert(req(one,'lock').locked);
  assert(req(two,'peek').others[0].ownTab);
  assert.equal(req(two,'lock').locked,false);
  assert.deepEqual(req(one,'peek').others,[]);
  assert(req(two,'lock','자율활동').locked);
  req(two,'release');
  assert.throws(()=>save(two),{status:409});
  assert.throws(()=>save(undefined),{status:409});
  assert.throws(()=>req('','put',area,{editToken:two,fields:[['body','다른 탭']]}),{status:409});
  const saved=req('','put',area,{editToken:one,fields:[['body','기존 초안']]});
  assert(saved.token);
  const drop=editToken=>req(saved.token,'drop',area,{editToken});
  assert.throws(()=>drop(two),{status:409});
  assert.throws(()=>drop(undefined),{status:409});
  assert.deepEqual(req('','get').fields,[['body','기존 초안']]);
  assert.equal(drop(one).token,'');
  assert.equal(req('','get').token,'');
  assert.equal(save(one).section.version,1);
  assert.equal(req(two,'peek').stale,true);
  assert.throws(()=>save(two),{status:409});
  assert.equal(db.prepare('SELECT body FROM student_sections WHERE student=? AND area=?').pluck().get(student,area),'첫 번째 탭의 문장');
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('공동 담임의 같은 기록 편집만 잠그고 권한 해제·만료·저장 뒤에는 풀린다',t=>{
  const {db,teacher,other,write,edit,room,pupil}=dutyFixture(t);
  const copies=require('./work-copy'),access=require('./access-control');
  edit(['old'],['old','next']);
  const student=pupil.id,area='진로활동',data={student,day:'2027-04-20',area,body:'원문',version:0};
  const id=write(teacher,'observation',data).observation.id;
  const req=(u,kind,entry,op='lock',base=1,extra={})=>db.transaction(()=>copies.handle(db,u,{
    op,student,kind,entry,base,year:2027,token:'dummy-0123456789-'+u.id,stamp:access.stamp(db,u),...extra})).immediate();
  const note=(u,op)=>req(u,'note',id,op);
  assert.equal(note(teacher).locked,true);
  assert.deepEqual(note(other,'peek').others,[{same:true,name:'가상전임',label:'관찰 기록'}]);
  assert.equal(note(other).locked,false);
  const change=u=>write(u,'observation',{...data,editToken:'dummy-0123456789-'+u.id,observation:id,version:1,body:'후임이 추가한 근거'});
  assert.throws(()=>change(other),{status:409});
  assert.throws(()=>req(other,'note',id,'put',1,{token:'',fields:[['body','충돌']]}),{status:409});
  assert.throws(()=>req(pupil,'note',id),{status:400});
  assert.throws(()=>req(other,'note',id,'lock',1,{student:'left'}),{status:403});
  const section=(u,op)=>req(u,'section',area,op,0);
  const another=section(other);
  assert.equal(another.locked,true);assert.equal(another.others[0].same,false);
  assert.throws(()=>write(teacher,'section',data),{status:409});
  assert.equal(req(teacher,'section','자율활동','lock',0).locked,true);
  req(other,'section',area,'release',0,{token:'old-token-00000000'});
  assert.equal(section(teacher).locked,false);
  section(other,'release');assert.equal(section(teacher).locked,true);
  write(teacher,'section',{...data,editToken:'dummy-0123456789-'+teacher.id});
  assert.equal(section(other).stale,true);assert.throws(()=>write(other,'section',data),{status:409});
  db.exec("UPDATE edit_locks SET expires=0 WHERE kind='note'");
  assert.equal(note(other).locked,true);note(other,'release');note(teacher);
  edit(['old','next'],['next']);
  assert.equal(note(other).locked,true);
  assert.throws(()=>note(teacher,'peek'),{status:403});
  change(other);assert.equal(note(other,'peek').stale,true);
  assert.equal(db.prepare("SELECT count(*) FROM edit_locks WHERE kind='note'").pluck().get(),0);
  edit(['next'],['old','next']);
  db.prepare("INSERT INTO activities VALUES('c','old',?,'가상 학급 활동','자율활동','2027-04-12','설명','')").run(room);
  db.exec("INSERT INTO records VALUES('c','pupil',1,'submitted','최초 원문','배움','','',NULL,'2027-04-12')");
  const revise=u=>write(u,'revise',{editToken:'dummy-0123456789-'+u.id,activity:'c',student,version:1,doing:'편집한 내용',learning:'배움',next:''});
  assert.equal(req(other,'revision','c').locked,true);
  assert.throws(()=>revise(teacher),{status:409});revise(other);
  assert.equal(req(teacher,'revision','c').stale,true);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('기존 빈 임시 저장은 추가 질문 변경을 막지 않고 실제 응답은 보호한다',t=>{
  const {db,teacher,write}=dutyFixture(t);
  const q=label=>[{label,type:'short',required:false}];
  const {id}=write(teacher,'create',{mode:'direct',grade:1,capacity:2,students:['pupil'],title:'가상 활동',category:'자율활동',
    day:'2027-04-02',guide:'탐구',steps:[{deadline:'2028-02-20T11:00'}],questions:q('수정 전')});
  const activity=db.prepare('SELECT activity FROM program_steps WHERE program=?').pluck().get(id);
  db.prepare("INSERT INTO records VALUES(?,'pupil',1,'draft','  ','','','',NULL,'2027-04-12')").run(activity);
  const answer=v=>db.prepare("INSERT INTO report_answers VALUES(?,'pupil',?)").run(activity,JSON.stringify({q1:v}));
  const change=version=>write(teacher,'change-questions',{version,program:id,activity,questions:q('수정 후')});
  answer('');change(0);assert.equal(require('./report-forms').questions(db,activity)[0].label,'수정 후');
  answer('탐구 계획');assert.throws(()=>change(1),{status:409});
  assert.equal(require('./report-forms').answers(db,activity,'pupil').q1,'탐구 계획');
});

test('학년부장은 저장된 관찰만 읽고, 후임 담임이 고친 근거로만 초안을 반영한다',t=>{
  const {db,programs,teacher,other,write,edit}=dutyFixture(t);
  const ai=require('./school-ai'),usage=require('./usage');
  const note={area:'자율활동',student:'pupil',day:'2027-03-04',body:'탐구를 발표함'};
  const {id}=write(teacher,'observation',note).observation;
  ai.setKey(db,admin,{provider:'solar',key:'mock-placeholder-only'});
  const request={...note,source:'shared',reportIds:[],observationIds:[id]};
  const proof=u=>ai.preview(db,u,request).public;
  const offered=proof(teacher);
  assert.deepEqual(offered.basis,[[id,1]]);
  edit(['old'],['next']);
  db.exec("INSERT INTO staff_roles VALUES ('old','lead','2')");
  assert.throws(()=>programs.annual(db,teacher,'pupil'),{status:403});
  db.exec("INSERT INTO staff_roles VALUES ('old','lead','1')");
  const revise=(u,version,body)=>write(u,'observation',{...note,observation:id,version,body});
  assert.throws(()=>revise(teacher,1,'수정 시도'),{status:403});
  assert.throws(()=>proof(teacher),{status:403});
  revise(other,1,'자료를 분류하고 발표함');
  const read=programs.annual(db,teacher,'pupil');
  assert.equal(read.home,false);
  assert.equal(read.observations[0].body,'자료를 분류하고 발표함');
  assert.equal(read.observations[0].author,'old');
  assert.equal(read.observations[0].editor,'next');
  const save=basis=>write(other,'section',{...note,version:0,basis});
  assert.throws(()=>save(offered.basis),{status:409});
  revise(other,2,note.body);
  assert.equal(usage.teacherUsage(db,teacher,1).homerooms[0].observations,1);
  const current=proof(other);
  assert.deepEqual(current.basis,[[id,3]]);
  assert.throws(()=>save(offered.basis),{status:409});
  assert.equal(save(current.basis).section.version,1);
});
test('교과 이동은 별도 확인 후 원 수업 자료를 보관하며 이전 반의 과제와 새 반을 분리한다',t=>{
  const {db,teacher,other,write}=dutyFixture(t),courses=require('./courses');
  const list=()=>courses.list(db,admin);
  const publish=(classes,archiveChanges=false)=>courses.publish(db,admin,{...list(),term:1,confirm:true,classes,removed:[],archiveChanges});
  const base={grade:1,subject:'탐구',slots:'금2',location:'1-1'};
  publish([{...base,teacher:'old',code:'A',students:['pupil']},{...base,teacher:'next',code:'B',students:['left']}]);
  const a=list().classes.find(c=>c.code==='A');
  const task=write(teacher,'course-request',{course:a.id,revision:a.revision,title:'이전 수업',day:'2027-04-23',guide:'관찰',steps:[{deadline:'2028-02-02T15:30'}]});
  write(teacher,'course-save',{course:a.id,student:'pupil',revision:a.revision,version:0,body:'첫 수업 기록'});
  db.prepare("INSERT INTO records SELECT activity,'pupil',1,'submitted','이전 보고서','관찰','','',NULL,'2027-04-30' FROM program_steps WHERE program=?").run(task.id);
  const move=list().classes.map(c=>({...c,students:c.code==='A'?[]:['pupil','left']}));
  assert.throws(()=>publish(move),{status:409});
  publish(move,true);
  assert.equal(courses.formerWork(db,teacher,{course:a.id}).students[0].reports[0].doing,'이전 보고서');
  assert.throws(()=>courses.formerWork(db,other,{course:a.id}),{status:403});
  assert.equal(db.prepare('SELECT count(*) FROM live_participants WHERE program=?').pluck().get(task.id),0);
  db.exec("INSERT INTO staff_roles VALUES ('next','lead','1')");
  const view=courses.gradeView(db,other,{student:'pupil'}).classes;
  assert.equal(view.find(c=>c.former).body,'첫 수업 기록');
  assert.equal(view.find(c=>!c.former).reports.length,0);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});
test('전출과 복귀 때 학급 명단만 갱신하고, 만석인 직접 배정 활동은 재참여 대기로 둔다',async t=>{
  const {db,teacher,other,write,file,apply}=dutyFixture(t),access=require('./access-control');
  const lifecycle=(action)=>db.transaction(()=>access.lifecycle(db,admin.id,{id:'left',action,confirm:'left',revision:access.summary(db,'left').revision})).immediate();
  const {id}=write(teacher,'create',{title:'한 자리',grade:1,mode:'direct',category:'자율활동',capacity:1,
    guide:'탐구',students:['left'],day:'2027-03-10',steps:[{deadline:'2027-04-10T15:00'}]});
  const stamp=access.stamp(db,teacher),before=access.rosterStamp(db,teacher);
  lifecycle('pause');
  const removed=file.students.pop();
  await apply({dutyDecisions:['keep'],stop:'중지 1명'});
  assert.equal(access.stamp(db,teacher),stamp);
  assert.notEqual(access.rosterStamp(db,teacher),before);
  assert.throws(()=>lifecycle('resume'),{status:409});
  const add=student=>write(teacher,'participants',{program:id,students:[student],action:'add'});
  add('pupil');
  file.students.push(removed);
  const key=cycle.plan(db,file).rows.find(x=>x.name===removed.name).key;
  await apply({links:{[key]:'left'},dutyDecisions:['keep']});
  assert.equal(access.rosterStamp(db,teacher),before);
  assert.equal(db.prepare("SELECT state FROM participants WHERE student='left' AND program=?").pluck().get(id),'pending');
  assert.throws(()=>add('left'),{status:409});
  assert.equal(db.prepare('SELECT count(*) FROM live_participants WHERE program=?').pluck().get(id),1);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});
