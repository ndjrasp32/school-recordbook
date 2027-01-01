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
  const recheck=(who,grade,ids=[student.id])=>read(db,who,'search',new URLSearchParams({grade,ids:JSON.stringify(ids)}));
  assert.deepEqual(recheck(teacher,1),search());
  assert.deepEqual(recheck(teacher,2),[]);
  assert.deepEqual(recheck(teacher,1,['unknown',teacher.id]),[]);
  assert.throws(()=>recheck(student,1),{status:403});
  assert.throws(()=>recheck(teacher,1,Array(41).fill('pupil')),{status:400});
  assert.equal(search().length,1);
  const grade=()=>read(db,teacher,'search',new URLSearchParams({scope:'grade',grade:1}));
  assert.deepEqual(grade(),search());
  const whole={...common,mode:'direct',wholeGrade:true,students:grade().map(s=>s.id)};
  db.prepare('INSERT INTO account_holds VALUES(?,?)').run(student.id,new Date().toISOString());
  assert.equal(search().length,0);
  assert.deepEqual(grade(),[]);
  assert.throws(()=>change('create',whole),/학년 명단이 바뀌었습니다/);
  assert.deepEqual(recheck(teacher,1),[]);
  assert.equal(detail().students[0].paused,1);
  assert.throws(()=>change('launch',{program,revision:detail().recruitment.revision}),/사용 중지/);
  assert.throws(()=>change('create',{...common,mode:'direct',students:[student.id]}),/사용 중지/);
  assert.equal(detail().recruitment.started,'');
  assert.equal(db.prepare('SELECT count(*) n FROM programs').get().n,2);
  assert.equal(db.prepare('SELECT doing FROM records WHERE activity=?').get(activity).doing,'작성한 내용');
  await t.test('이전 버전에서 이관한 보완 요청은 이력에만 표시되고 확정 평가는 그대로 남는다',()=>{
    db.prepare("UPDATE records SET version=3,feedback='다시 확인' WHERE activity=?").run(activity);
    const extra=db.prepare('SELECT activity FROM program_steps WHERE program=?').get(program).activity;
    db.prepare("INSERT INTO records VALUES(?,?,2,'approved','제출','학습','','교사 평가',?,?)").run(extra,student.id,teacher.id,common.day);
    db.exec('DROP TABLE request_history; PRAGMA user_version=18');
    db.close();db=openDatabase();
    assert.equal(db.pragma('user_version',{simple:true}),19);
    assert.deepEqual(db.prepare('SELECT activity,body FROM request_history').all(),[{activity,body:'다시 확인'}]);
    assert.equal(db.prepare('SELECT feedback FROM records WHERE activity=?').get(extra).feedback,'교사 평가');
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
  });
});

test('업무 찾기에서 교사용 표현을 실제 권한에 맞는 화면과 연결한다',()=>{
  const js=source('journal-ui.js');
  const model=vm.createContext({workspace:{user:{role:'teacher'},rooms:[]},schoolUI:{tabs:()=>[
    ['annual','담임 학급'],['programs','활동 관리'],['reviews','보고서 검토'],['courses','내 수업 · 교과세특'],
    ['create','일반 활동 개설'],['profile','내 계정']
  ]}});
  vm.runInContext(js.slice(js.indexOf('function taskIndex()'),js.indexOf('function findTasks()')),model);
  const find=query=>model.matchTasks(model.taskIndex(),query)[0];
  assert.equal(find('생기부 쓰기').id,'annual');
  assert.equal(find('학생 검색').jump,'pupil-search');
  assert.equal(find('관찰 기록 추가').id,'annual');
  assert.equal(find('기한 연장').id,'programs');
  assert.equal(find('활동 만들기').id,'create');
  assert.equal(find('세특 작성').id,'courses');
  for(const query of ['과제 확인','보고서 검토','제출 현황','미제출'])assert.equal(find(query).id,'reviews');
  assert.equal(find('기한 변경').id,'programs');
  assert.equal(find('이전 학년').id,'annual');
  assert.equal(find('작년 기록').id,'annual');
  model.workspace.hasCourses=true;
  assert.equal(find('교과 활동 개설').id,'courses');
  assert.equal(find('교과 보고서 검토').id,'reviews');
  assert.equal(find('학급 활동 만들기'),undefined);
  assert.equal(find('계정 관리'),undefined);
  model.workspace.rooms=['1학년 1반'];
  assert.equal(find('학급 활동 만들기').jump,'homeroom');
  model.workspace.user.role='student';
  model.schoolUI.tabs=()=>[['activities','활동 기록 쓰기'],['calendar','제출 캘린더'],['discover','활동 신청'],['notices','알림']];
  assert.equal(find('보완 요청').id,'notices');
  assert.equal(find('첨부파일').id,'activities');
  assert.equal(find('신청 현황').id,'discover');
  assert.equal(find('학생 검색'),undefined);
  assert.equal(find('과제 제출').id,'activities');
  assert.equal(find('생기부 쓰기'),undefined);
  assert.equal(find('과제 확인'),undefined);
  model.workspace.user.role='admin';
  model.schoolUI.tabs=()=>[['roles','교사 권한'],['courses','교과 수업반']];
  assert.equal(find('담임 변경').id,'roles');
  for(const q of ['수업반 배정','반편성 수정','시간표 변경'])assert.equal(find(q).id,'courses');
});

test('다른 학생의 명단 변경은 보고서 검토를 유지하고 검토 대상 이동과 권한 상실은 차단한다',async()=>{
  const pupil={id:'pupil',name:'가상대상',room:'1학년 1반',number:3};
  const report={current:{student:pupil.id,activity:'task',version:1},student:pupil,manage:true,canEdit:true};
  const initial={user:{role:'teacher'},school:{year:2027},roles:{home:[pupil.room],lead:[]},ai:{},rooms:[]};
  let roster=[pupil],fresh=report,requested=0;
  const app=vm.createContext({workspace:initial,panel:'annual',URLSearchParams,api:async route=>{
    if(route.startsWith('school/roster?'))return roster;
    assert.equal(route,'school/report');requested++;
    if(fresh===null)throw Object.assign(Error('권한 변경'),{status:404});
    return fresh;
  }});
  const ui=vm.runInContext(source('school-ui.js')+'\nschoolUI',app);
  ui.installPanel({room:pupil.room,annual:{student:pupil},report});
  const next={...initial,rosterStamp:'new'},sync=()=>ui.syncRoster(next,()=>true);
  assert.equal(await sync(),true);
  assert.equal(app.workspace,next);
  assert.equal(await ui.syncRoster(initial,()=>false),false);
  assert.equal(await ui.syncRoster({...initial,school:{year:2028}},()=>true),false);
  fresh={...report,canEdit:false};assert.equal(await sync(),false);
  fresh=null;assert.equal(await sync(),false);
  fresh=report;roster=[];assert.equal(await sync(),false);
  assert.equal(requested,3);
});

test('활동 개설 중 고른 학생은 고정 아이디로 다시 조회하고 변경된 학번과 제외 인원을 표시한다',async()=>{
  const initial={user:{role:'teacher'},school:{year:2027},roles:{home:[],lead:[]},ai:{},rooms:[]};
  const picked=new Map([['same',{id:'same',name:'가상유지'}],['left',{id:'left',name:'가상제외'}]]);
  const results={replaceChildren(){}},chosen={},msg={};
  const f={isConnected:true,dataset:{school:'create'},elements:{grade:{value:'1'}},
    querySelector:key=>({'[data-results]':results,'[data-chosen]':chosen,'.form-message':msg,'[data-page="1"]':{hidden:false}}[key])};
  const app=vm.createContext({workspace:initial,panel:'create',root:{querySelector:()=>f},
    h:String,studentCode:(_,n)=>'1020'+n,api:async(route,payload)=>{
      assert.equal(route,'school/search');
      assert.equal(payload.grade,1);
      assert.deepEqual(JSON.parse(payload.ids),['same','left']);
      return [{id:'same',room:'1학년 2반',number:3,name:'가상유지'}];
    }});
  const ui=vm.runInContext(source('school-ui.js')+'\nschoolUI',app);
  const state={picked};
  ui.installPanel(state);
  assert.equal(await ui.syncRoster({...initial},()=>true),true);
  assert.deepEqual([...state.picked.keys()],['same']);
  assert.match(chosen.innerHTML,/10203/);
  assert.doesNotMatch(chosen.innerHTML,/가상제외/);
  assert.match(msg.textContent,/1명을 제외/);
});

test('학생 캘린더가 선택 날짜와 보완 상태에 맞는 과제만 바로 열고 신청 대기를 구분한다',async()=>{
  const rows=[
    {activity:'middle',title:'탐구',label:'중간 보고',phase:'today',deadline:'2027-03-08T16:00'},
    {activity:'final',title:'탐구',label:'최종 보고',phase:'soon',deadline:'2027-03-10T10:30'}
  ];
  const workspace={user:{role:'student'},planner:{rows,now:'2027-03-08T09:00',hideDone:true,pending:1},
    rooms:['가상 학급'],records:[],activities:[]};
  const ui=vm.runInNewContext(source('planner-ui.js')+'\nplannerUI',{workspace,panel:'calendar',icons:{check:'',calendar:''},
    sessionEpoch:1,selected:'',h:String,render(){},matchMedia:()=>({matches:false})});
  const top=()=>ui.view('calendar').split('<div class="plan-layout">')[0];
  const date=id=>ui.action({dataset:{plan:'date',id}});
  assert.match(top(),/오늘 마감.*16:00/);
  assert.match(top(),/data-id="middle"/);
  assert.match(top(),/data-panel="discover".*확정 대기 1건/);
  await date('2027-03-09');assert.doesNotMatch(top(),/data-plan="open"/);
  await date('2027-03-10');assert.match(top(),/data-id="final"/);
  rows[1].done=true;assert.doesNotMatch(top(),/data-plan="open"/);
  Object.assign(rows[1],{done:false,revise:true});assert.match(top(),/보완하기/);
  await date('2027-03-10');rows.length=0;
  workspace.planner.classwork=[{title:'독서',activity:'reading'}];
  assert.match(top(),/data-plan="classwork" data-id="reading"/);
});

test('신청 결과의 버튼은 실제 열리는 회차와 제출 상태를 따른다',()=>{
  const item={program:'topic',activity:'first',deadline:'2027-04-26T15:00',label:'중간 보고'};
  const workspace={planner:{rows:[item],now:'2027-04-26T10:00'}};
  const ui=vm.runInNewContext(source('planner-ui.js')+'\nplannerUI',{workspace});
  const action=()=>ui.roundAction('topic').action;
  assert.equal(ui.roundAction('unconfirmed'),undefined);
  assert.equal(action(),'작성하기');
  item.status='draft';assert.equal(action(),'이어서 작성');
  workspace.planner.now='2027-04-26T15:01';assert.equal(action(),'마감 내역 보기');
  item.revise=true;assert.equal(action(),'보완하기');
  item.done=true;assert.equal(action(),'제출 내역 보기');
  workspace.planner.rows.push({...item,activity:'second',label:'최종 보고',done:false,revise:false,status:null,deadline:'2027-05-03T17:00'});
  assert.equal(ui.roundAction('topic').activity,'second');assert.equal(action(),'작성하기');
});

test('제출 전에는 글과 파일 조건에 따라 필요한 첫 번째 항목을 표시한다',()=>{
  const src=source('journal-ui.js');
  const missing=vm.runInNewContext(src.slice(src.indexOf('function missingReportField'),src.indexOf('function clearReportError'))+'\nmissingReportField');
  const text={doing:'관찰',learning:'변화의 원인'};
  for(const mode of ['none','progress','optional',null]){
    assert.equal(missing({...text,doing:'   '},mode,false)[0],'doing');
    assert.equal(missing({...text,learning:''},mode,false)[0],'learning');
    assert.equal(missing(text,mode,false),undefined);
  }
  assert.equal(missing(text,'required',false)[0],'assignment-picker');
  assert.equal(missing({},'required',true),undefined);
  assert.equal(missing({},'optional',true),undefined);
});

test('학급 제출 검토와 일반·교과 검토 건수는 서로 섞이지 않는다',()=>{
  const workspace={user:{role:'teacher'},rooms:['가상 학급'],activities:[],programs:[],records:[
    {status:'approved'},{status:'returned'},{status:'submitted'}]};
  const app=vm.createContext({workspace,panel:'programs',h:String,URLSearchParams});
  const ui=vm.runInContext(source('school-ui.js')+'\nschoolUI',app);
  const page=()=>ui.view('programs');
  assert.match(page(),/data-jump="class-waiting">학급 제출 검토 · 1건/);
  assert.match(page(),/일반·교과 검토 대기 없음/);
  workspace.records.pop();assert.doesNotMatch(page(),/class-waiting/);
});

test('기한 없는 학급 목록에서 임시 저장을 이어 쓰고 날짜 선택은 해당 일정에만 초점을 둔다',async()=>{
  const workspace={user:{role:'student'},activities:['old','closed','new','draft','done'].map(id=>({id})),
    records:[{activity:'done',status:'submitted'}],planner:{now:'2027-04-03T08:00',hideDone:false,
      rows:[{activity:'closed',deadline:'2027-04-02T15:00',title:'마감',phase:'past'}],
      classwork:[{activity:'draft',title:'이어 쓸 글',status:'draft'},{activity:'new',title:'첫 기록'},{activity:'done',title:'제출한 글',status:'submitted'}]}};
  let target;
  const root={querySelector:selector=>({querySelector:()=>({focus(){target=selector;}}),scrollIntoView(){}})};
  const ui=vm.runInNewContext(source('planner-ui.js')+'\nplannerUI',{workspace,root,panel:'calendar',selected:'',icons:{check:'',calendar:''},
    sessionEpoch:1,h:String,render(){},matchMedia:()=>({matches:true})});
  const html=()=>ui.view('calendar');
  assert.deepEqual(Array.from(ui.activityOrder(),a=>a.id),['draft','new','closed','old','done']);
  assert.match(html(),/data-plan="undated">기한 없는 학급 활동 3개/);
  assert.match(html(),/data-id="draft">이어서 작성/);
  assert.match(ui.hideControl(),/숨기기 \(1\)/);
  workspace.planner.hideDone=true;
  assert.doesNotMatch(html(),/제출한 글/);
  workspace.planner.corrections=[{activity:'revise',title:'이전 학급 보완',revise:true,deadline:'',notice:'보완 요청'}];
  await ui.action({dataset:{plan:'date',id:'2027-04-02'}});
  assert.equal(target,'[data-schedule]');
  assert.doesNotMatch(html(),/data-undated/);
  await ui.action({dataset:{plan:'undated'}});
  assert.equal(target,'[data-undated]');
  assert.match(html(),/data-undated/);
});

test('명단 확정 후 신청 결과를 갱신하되 이동한 화면과 작성 중인 양식을 덮지 않는다',async()=>{
  const old=()=>({rows:[],pending:1,now:'2027-03-15T10:00'});
  const workspace={user:{id:'student',role:'student'},planner:old(),discovery:[{state:'pending'}]};
  let updates=0,requests=0,poll,leave=true;
  const app={workspace,sessionEpoch:1,panel:'discover',issuing:false,document:{addEventListener(){}},
    setInterval:fn=>{poll=fn;return 1;},root:{querySelector:()=>null},render(){updates++;},
    api:async path=>{
      if(path==='school/planner')return {...old(),account:'student',pending:0};
      assert.equal(path,'school/discover');requests++;
      if(leave)app.panel='activities';
      return [{state:'accepted'}];
    }};
  const ui=vm.runInNewContext(source('planner-ui.js')+'\nplannerUI',app);
  ui.start();await poll();
  assert.equal(workspace.discovery[0].state,'pending');assert.equal(updates,0);
  app.panel='discover';leave=false;ui.reset();await poll();
  assert.equal(workspace.discovery[0].state,'accepted');assert.equal(updates,1);
  app.panel='activities';workspace.planner=old();ui.reset();await poll();
  assert.equal(updates,1);assert.equal(requests,2);
});

test('학급 검토에서 다른 학생의 기존 의견 입력란은 학생과 활동 및 제출 버전이 같을 때만 유지한다',()=>{
  const src=source('journal-ui.js');
  const make=(student,version,activity='activity')=>{
    const details={open:false};
    return {dataset:{student,version,activity},closest:()=>details,replaceWith(node){this.kept=node;}};
  };
  const old=[make('first','1'),make('second','2')],next=[make('first','2'),make('second','2'),make('other','2'),make('second','2','another')];
  old[1].closest().open=true;
  let forms=old;
  const sync=vm.runInNewContext(src.slice(src.indexOf('function refreshClassReviews'),src.indexOf('function focusActivity'))+'\nrefreshClassReviews',
    {document:{},root:{querySelectorAll:()=>forms},render(){forms=next;}});
  sync();
  assert.equal(next[1].kept,old[1]);assert.equal(next[1].closest().open,true);
  for(const i of [0,2,3])assert.equal(next[i].kept,undefined);
});

test('검토할 다음 회차를 안내할 때 현재 검색한 학생과 상태 안에서만 찾는다',()=>{
  const src=source('journal-ui.js');
  const button={dataset:{}},live={},clear={},filter={query:'학생B',status:'submitted'};
  const bar={querySelectorAll:()=>[],querySelector:key=>key==='[role=status]'?live:clear};
  const other={dataset:{roundCol:'second'},querySelector:()=>({dataset:{id:'second',who:'B'}})};
  const row={dataset:{submitPerson:'학생B'},querySelector:()=>({dataset:{submission:'approved'}}),querySelectorAll:()=>[other]};
  const root={
    querySelector:key=>key==='.submit-filter'?bar:key==='.review-next'?{querySelector:()=>button}:null,
    querySelectorAll:key=>key==='[data-submit-person]'?[row]:['first','second'].map(round=>({dataset:{round,roundLabel:round==='first'?'중간 보고':'최종 보고'}}))
  };
  const run=vm.runInNewContext(src.slice(src.indexOf('function filterReports()'),src.indexOf("root.addEventListener('input',e=>",src.indexOf('function filterReports()')))+'\nfilterReports',{root,reportFilter:filter});
  run();
  assert.equal(button.hidden,false);
  assert.equal(button.dataset.id,'second');
  assert.equal(button.dataset.who,'B');
  assert.match(button.textContent,/최종 보고.*1건/);
  filter.query='학생A';run();assert.equal(button.hidden,true);
  filter.query='학생B';filter.status='missing';run();assert.equal(button.hidden,true);
  filter.status='returned';row.querySelector=()=>({dataset:{submission:'revising'}});
  run();assert.equal(row.hidden,false);assert.equal(button.hidden,true);
});

test('제출 후 다음 보고서는 개인 캘린더와 같은 순서이며 완료·기한 경과·현재 보고서를 다시 권하지 않는다',()=>{
  const planner={now:'2027-03-20T10:00',rows:[
    {activity:'current',deadline:'2027-03-21T16:00'},
    {activity:'past',deadline:'2027-03-19T16:00'},
    {activity:'sent',deadline:'2027-03-22T16:00',done:true},
    {activity:'work',deadline:'2027-03-23T16:00',title:'<탐구>',label:'최종 보고',status:'draft'}
  ],corrections:[{activity:'return',title:'보완',label:'학급 활동',revise:true}],
  classwork:[{activity:'class',title:'독서'}],pending:1,hideDone:true};
  const ui=vm.runInNewContext(source('planner-ui.js')+'\nplannerUI',{
    workspace:{planner,user:{role:'student'}},h:v=>String(v).replaceAll('<','&lt;')});
  const next=()=>ui.afterSubmission('current');
  assert.match(next(),/&lt;탐구> · 최종 보고 · 3월 23일 16:00까지/);
  assert.match(next(),/data-id="work">다음 보고서 이어 쓰기/);
  planner.rows[3].done=true;
  assert.match(next(),/data-plan="open" data-id="return">다음 보고서 보완/);
  planner.corrections=[];
  assert.match(next(),/data-plan="classwork" data-id="class">다음 보고서 작성/);
  planner.classwork[0].status='approved';
  assert.equal(next(),'');
  planner.rows[1].revise=true;
  assert.match(next(),/data-id="past">다음 보고서 보완/);
});

test('일반·교과 활동은 같은 중간 보고 날짜 선택기를 쓰고 오류가 난 회차를 가리킨다',()=>{
  const workspace={school:{until:'2028-03-01'},serverNow:'2027-03-20T10:00'};
  let focused;
  const msg={},group={},form={querySelector:key=>key==='[data-rounds]'?group:msg};
  const field=value=>({value,setAttribute(){},addEventListener(){},focus(){focused=this;},scrollIntoView(){}});
  const first=field('2027-03-21T12:00'),second=field('2027-03-20T15:00');
  let middle=[first,second];
  form.elements={day:{value:'2027-03-20'},finalDue:field('2027-03-24T16:00')};
  form.querySelectorAll=()=>middle;
  const ui=vm.runInNewContext(source('school-ui.js')+'\nschoolUI',{
    workspace,h:String,notify(){},FormData:class {getAll(){return middle.map(f=>f.value);}}});
  assert.match(ui.roundPicker(),/중간 보고 없음/);
  assert.match(ui.roundPicker(),/20회/);
  ui.change({form,name:'rounds',value:'2'});
  assert.equal((group.innerHTML.match(/datetime-local/g)||[]).length,2);
  assert.match(group.innerHTML,/2027-03-21T12:00/);
  assert.equal(ui.checkSchedule(form),false);
  assert.equal(focused,second);
  assert.match(msg.textContent,/중간 보고 2차/);
  second.value='2027-03-24T16:00';
  assert.equal(ui.checkSchedule(form),false);
  assert.equal(focused,form.elements.finalDue);
  second.value='2027-03-22T15:00';
  assert.equal(ui.checkSchedule(form),true);
  middle=[];
  assert.equal(ui.checkSchedule(form),true);
  form.elements.mode={value:'first'};
  form.elements.closes=field('2027-03-24T16:00');
  assert.equal(ui.checkSchedule(form),false);
  assert.match(msg.textContent,/신청 마감/);
});

test('개설 응답 유실 후 재시도는 재시작 후에도 한 건이며 새 개설·삭제·권한 변경을 구분한다',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'creation-check-'));
  const keys=['RECORDBOOK_DATA_DIR','RECORDBOOK_DB_KEY_FILE'],before=keys.map(k=>process.env[k]);
  let db;
  t.after(()=>{
    db?.close();rmSync(dir,{recursive:true,force:true});
    keys.forEach((k,i)=>{if(before[i]===undefined)delete process.env[k];else process.env[k]=before[i];});
  });
  process.env.RECORDBOOK_DATA_DIR=join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE=join(dir,'vault','database.key');
  require('./storage').init();
  const {openDatabase,addAccount}=require('./account-store'),programs=require('./programs'),planner=require('./planner');
  const {randomUUID}=require('node:crypto');
  db=openDatabase();
  const year=Math.max(2027,new Date().getFullYear()+1),teacher={id:'tutor',role:'teacher'};
  db.prepare('UPDATE school_settings SET year=?').run(year);
  await addAccount(db,teacher.id,'가상교사','teacher',[],'test-only-secret');
  await addAccount(db,'pupil','가상학생','student',['1-1'],'test-only-secret');
  const write=(op,p)=>db.transaction(()=>programs.write(db,teacher,op,p)).immediate();
  const form={requestId:randomUUID(),title:'과학 발표',category:'자율활동',guide:'관찰 내용을 제출하세요.',
    day:year+'-04-05',steps:[{deadline:year+'-04-20T16:00'}],grade:1,mode:'direct',capacity:5,students:['pupil']};
  assert.throws(()=>write('create',{...form,requestId:'bad'}),{status:400});
  assert.throws(()=>write('create',{...form,students:['unknown']}));
  const created=write('create',form);
  db.close();db=openDatabase();
  assert.equal(write('create',form).id,created.id);
  assert.throws(()=>write('create',{...form,title:'수정한 제목'}),{status:409});
  assert.equal(db.prepare('SELECT count(*) FROM programs').pluck().get(),1);
  assert.equal(db.prepare('SELECT count(*) FROM program_steps').pluck().get(),1);
  assert.notEqual(write('create',{...form,requestId:randomUUID()}).id,created.id);
  planner.update(db,teacher,'trash',{id:created.id,kind:'program'});
  assert.throws(()=>write('create',form),{status:409});
  planner.update(db,teacher,'restore',planner.profile(db,teacher).trash[0]);
  assert.equal(write('create',form).id,created.id);
  const course=randomUUID();
  db.prepare('INSERT INTO courses VALUES(?,?,1,1,?,?,?,?,?,1)').run(course,year,'과학','A1','1-1','월1',teacher.id);
  db.prepare('INSERT INTO course_members VALUES(?,?)').run(course,'pupil');
  const data={course,revision:1,title:form.title,guide:form.guide,day:form.day,steps:form.steps,requestId:randomUUID()};
  const result=write('course-request',data);
  assert.equal(write('course-request',data).id,result.id);
  assert.equal(db.prepare('SELECT count(*) FROM course_programs').pluck().get(),1);
  db.prepare('UPDATE courses SET revision=2 WHERE id=?').run(course);
  assert.throws(()=>write('course-request',data),{status:409});
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('다음 보고서를 눌렀을 때 최신 마감순과 완료 여부로 다시 고르고 실제 연 알림만 읽는다',async()=>{
  const now='2027-03-02T10:00',make=(activity,day)=>({activity,deadline:'2027-03-'+day+'T09:00',unread:true,token:activity});
  const old=make('first','03'),second=make('second','04');
  const view=rows=>({user:{role:'student'},accessStamp:'same',planner:{rows,now,unread:2},activities:rows.map(r=>({id:r.activity}))});
  const reads=[];
  let latest;
  const app={workspace:view([old,second]),panel:'activities',selected:'',studentFilter:'',sessionEpoch:1,
    window:{scrollTo(){}},schoolUI:{reset(){}},notify(){},render(){},focusActivity(){},loadMenu:async()=>{},
    api:async (route,data)=>{if(route==='workspace')return latest;assert.equal(route,'school/read-notices');reads.push(...data.tokens);}};
  const ui=vm.runInNewContext(source('planner-ui.js')+'\nplannerUI',app);
  const click=()=>ui.action({dataset:{plan:'open',id:'first'},isConnected:true,closest:()=>true});
  latest=view([second,make('first','06')]);
  await click();assert.equal(app.selected,'second');assert.deepEqual(reads,['second']);
  latest=view([{...old,done:true},{...second,done:true}]);
  await click();assert.equal(app.panel,'calendar');assert.equal(app.selected,'');
  latest=view([]);latest.planner.classwork=[{activity:'class'}];latest.activities=[{id:'class'}];
  await click();assert.equal(app.selected,'class');assert.deepEqual(reads,['second']);
});
