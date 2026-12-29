'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync,readFileSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const vm=require('node:vm');
const source=name=>readFileSync(join(__dirname,name),'utf8');

test('학생 신청 결과에서 기한이 지난 중간 보고를 건너뛰고 보완 요청을 다시 연다',()=>{
  const rows=[
    {activity:'first',program:'a',deadline:'2027-04-02T15:00'},
    {activity:'second',program:'a',deadline:'2027-04-04T15:00'},
    {activity:'late',program:'a',deadline:'2027-04-01T15:00'},
    {activity:'other',program:'b',deadline:'2027-04-05T15:00'}
  ];
  const workspace={planner:{rows,now:'2027-04-03T15:00',hideDone:true},records:[],user:{role:'student'}};
  const ui=vm.runInNewContext(source('planner-ui.js')+'\nplannerUI',{workspace,panel:'calendar',icons:{check:''}});
  assert.equal(ui.nextRound('a'),'second');
  assert.equal(ui.nextRound('unknown'),'');
  rows[0].revise=true;
  assert.equal(ui.nextRound('a'),'first');
  rows[0].done=true;
  assert.equal(ui.nextRound('a'),'second');
  rows[1].done=true;
  assert.equal(ui.nextRound('a'),'first');
  assert.match(ui.hideControl(),/다시 보기/);
});

test('담임 활동 필터와 저장 영역이 일치하고 저장 전 CSV 다운로드를 취소할 수 있다',async()=>{
  const areas=['자율활동','진로활동','행동특성 및 종합의견'];
  const root={querySelector:()=>null,querySelectorAll:()=>[]};
  const app=vm.createContext({workspace:{areas,ai:{}},root,document:{},confirm:()=>false,
    privateDownload(){throw Error('취소 후 다운로드 금지');}});
  const init=vm.runInContext(source('annual-ui.js')+'\nstudentEditor',app);
  const data={home:true,student:{id:'pupil'},sections:[],recordRules:{limits:{[areas[1]]:1500}}};
  let written;
  const ui=init(data,{post:async(op,p)=>{written={op,...p};return {section:{}};},active:()=>false});
  ui.change({hasAttribute:key=>key==='data-ed-filter',value:areas[1]});
  await ui.save({dataset:{school:'section'},elements:{body:{}}});
  assert.equal(written,undefined);
  const form={querySelector:()=>({})};
  root.querySelector=sel=>sel==='.ed-tabs'?{}:null;
  app.TextEncoder=TextEncoder;
  app.h=String;
  ui.input({id:'ed-body',value:'진로 탐색 활동을 수행함.',form});
  await ui.action({dataset:{do:'ed-csv'}});
  await ui.save({dataset:{school:'section'},elements:{body:{}}});
  assert.equal(written.area,areas[1]);
  assert.equal(written.body,'진로 탐색 활동을 수행함.');
});

test('계정 중지 학생은 새 활동 명단에서 제외하고 이미 작성한 기록은 보존한다',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'activity-check-'));
  const before=[process.env.RECORDBOOK_DATA_DIR,process.env.RECORDBOOK_DB_KEY_FILE];
  let db;
  t.after(()=>{
    db?.close();
    rmSync(dir,{recursive:true,force:true});
    for(const [i,name] of ['RECORDBOOK_DATA_DIR','RECORDBOOK_DB_KEY_FILE'].entries()){
      if(before[i]===undefined)delete process.env[name];else process.env[name]=before[i];
    }
  });
  process.env.RECORDBOOK_DATA_DIR=join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE=join(dir,'vault','database.key');
  require('./storage').init();
  const {openDatabase,addAccount}=require('./account-store'),{write,read}=require('./programs');
  db=openDatabase();
  const year=Math.max(2027,new Date().getFullYear()+1);
  db.prepare('UPDATE school_settings SET year=?').run(year);
  const teacher={role:'teacher',id:'tutor'},student={role:'student',id:'pupil'};
  for(const person of [teacher,student])await addAccount(db,person.id,person.id,person.role,person===teacher?[]:['1-1'],'test-only-secret');
  const common={title:'관찰',category:'자율활동',guide:'가상 수업',grade:1,day:year+'-05-20',capacity:3,steps:[{deadline:year+'-06-10T15:00'}]};
  const change=(op,p)=>db.transaction(()=>write(db,teacher,op,p)).immediate();
  const search=()=>read(db,teacher,'search',new URLSearchParams({q:'pupil'}));
  const old=change('create',{...common,mode:'direct',students:[student.id]}).id;
  const activity=db.prepare('SELECT activity FROM program_steps WHERE program=?').get(old).activity;
  db.prepare("INSERT INTO records VALUES(?,?,1,'submitted','작성한 내용','배운 점','','',NULL,?)").run(activity,student.id,common.day);
  const program=change('create',{...common,mode:'first',students:[],closes:year+'-05-10T15:00'}).id;
  write(db,student,'apply',{program});
  const detail=()=>read(db,teacher,'program',new URLSearchParams({id:program}));
  assert.equal(search().length,1);
  db.prepare('INSERT INTO account_holds VALUES(?,?)').run(student.id,new Date().toISOString());
  assert.equal(search().length,0);
  assert.equal(detail().students[0].paused,1);
  assert.throws(()=>change('launch',{program,revision:detail().recruitment.revision}),/사용 중지/);
  assert.throws(()=>change('create',{...common,mode:'direct',students:[student.id]}),/사용 중지/);
  assert.equal(detail().recruitment.started,'');
  assert.equal(db.prepare('SELECT count(*) n FROM programs').get().n,2);
  assert.equal(db.prepare('SELECT doing FROM records WHERE activity=?').get(activity).doing,'작성한 내용');
});

test('업무 찾기에서 교사용 표현을 실제 권한에 맞는 화면과 연결한다',()=>{
  const js=source('journal-ui.js');
  const model=vm.createContext({workspace:{user:{role:'teacher'},rooms:[]},schoolUI:{tabs:()=>[
    ['annual','담임 학급'],['programs','내 운영 활동'],['courses','내 수업 · 교과세특'],
    ['create','활동 개설'],['profile','내 계정']
  ]}});
  vm.runInContext(js.slice(js.indexOf('function taskIndex()'),js.indexOf('function findTasks()')),model);
  const find=query=>model.matchTasks(model.taskIndex(),query)[0];
  assert.equal(find('생기부 쓰기').id,'annual');
  assert.equal(find('활동 만들기').id,'create');
  assert.equal(find('세특 작성').id,'courses');
  assert.equal(find('과제 확인').jump,'waiting');
  assert.equal(find('보고서 검토').jump,'waiting');
  assert.equal(find('학급 활동 만들기'),undefined);
  assert.equal(find('계정 관리'),undefined);
  model.workspace.rooms=['1학년 1반'];
  assert.equal(find('학급 활동 만들기').jump,'homeroom');
  model.workspace.user.role='student';
  model.schoolUI.tabs=()=>[['activities','활동 기록 쓰기'],['calendar','제출 캘린더']];
  assert.equal(find('과제 제출').id,'activities');
  assert.equal(find('생기부 쓰기'),undefined);
  assert.equal(find('과제 확인'),undefined);
});
