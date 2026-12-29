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
