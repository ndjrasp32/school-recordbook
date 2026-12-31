'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {mkdtempSync,rmSync,statSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {randomUUID}=require('node:crypto');
const {openDatabase,passwordHash,addAccount}=require('./account-store');

test('학교 역할과 학급·활동별 접근, 신청·수합, 학생부와 AI',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'recordbook-school-'));
  process.env.RECORDBOOK_DATA_DIR = require('node:path').join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE = require('node:path').join(dir,'vault','database.key');
  require('./storage').init();
  const db=openDatabase(),password='scoped-test-password';
  let server;
  t.after(async()=>{
    if(server && server.exitCode===null) { const stopped=once(server,'exit'); server.kill(); await stopped; }
    db.close(); rmSync(dir,{recursive:true,force:true});
  });
  db.prepare('INSERT INTO accounts(id,name,role,hash,must_change_password) VALUES (?,?,?,?,0)')
    .run('admin','관리자','admin',await passwordHash(password));
  for(const teacher of ['owner','home','lead','other']) await addAccount(db,teacher,teacher,'teacher',teacher==='other'?['1-1']:[],password);
  for (const [id,room] of [['s001','1-1'],['s002','1-2'],['s003','2-1']]) await addAccount(db,id,'학생'+id,'student',[room],password);
  // This process has no network path to AI providers, including on failure.
  const mock=String.raw`globalThis.fetch=async(url,o)=>{
    const body=JSON.parse(o.body);
    if (o.body.includes('강제 실패 예시')) throw Error();
    if(body.messages&&o.body.includes('분량 검사 설계')){
      const retry=o.body.includes('더 짧게 다시 작성하세요.');
      if(retry&&(o.body.includes('첫 응답만 있는 문구')||o.body.includes('후속 실패')))throw Error();
      const content=retry&&!o.body.includes('두 번 초과')?'관찰 근거로 설계를 개선함.':
        o.body.includes('긴 문장 예시')?'가'.repeat(161)+'함.':o.body.includes('평가 분리')?'설계함.\n\n교사 평가: 근거를 찾음.':'가'.repeat(510)+'첫 응답만 있는 문구';
      return Response.json({choices:[{message:{content}}],usage:{prompt_tokens:100,prompt_tokens_details:{cached_tokens:10},completion_tokens:30}});
    }
    if (o.redirect!=='error'|| /s001|010-0000|무관한|미확정/.test(o.body)||!o.body.includes('설계')) throw Error();
    if(url==='https://api.upstage.ai/v1/chat/completions'&&o.headers.Authorization==='Bearer mock-school-key'&&body.messages)
      return Response.json({choices:[{message:{content:'solar'}}]});
    if(url==='https://api.openai.com/v1/responses'&&o.headers.Authorization==='Bearer personal-openai'&&body.store===false)
      return Response.json({status:'completed',output:[{content:[{type:'output_text',text:'openai'}]}]});
    if(url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/gemini-')&&o.headers['x-goog-api-key']==='personal-gemini'&&body.contents)
      return Response.json({candidates:[{content:{parts:[{text:'gemini'}]}}]});
    throw Error();
  }`;
  server=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(mock),'server.js'],{
    cwd:__dirname,env:{...process.env,RECORDBOOK_MODE:'shared',PORT:'0'},stdio:['ignore','pipe','inherit']});
  const base=(await once(server.stdout,'data'))[0].toString().match(/http:\/\/[^\s]+/)[0]+'api/';
  const cookies={};
  for (const id of ['admin','owner','home','lead','other','s001','s002','s003']) {
    const res=await fetch(base+'login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,password})});
    assert.equal(res.status,200);
    cookies[id]=res.headers.get('set-cookie').split(';')[0];
  }
  const send=(id,route,data)=>fetch(base+route,{method:data?'POST':'GET',
    headers:{cookie:cookies[id],'content-type':'application/json'},body:data?JSON.stringify(data):undefined});
  async function call(id,route,data,expected=200) {
    const r=await send(id,route,data),text=await r.text();
    assert.equal(r.status,expected,id+' '+route+' '+text.slice(0,160));
    return r.headers.get('content-type').includes('json')?JSON.parse(text):text;
  }
  const school=(id,op,...p)=>call(id,'school/'+op,...p);
  const get=id=>call(id,'workspace');
  const overview=id=>call(id,'workspace?view=dashboard');
  const empty={home:[],lead:[]},room='1학년 1반',area='자율활동';
  const role=(teacher,home,lead,previous=empty)=>({teacher,home,lead,previous});
  const year=Math.max(2027,new Date().getFullYear()+1);
  const day=year+'-05-05';
  const config={year,counts:[3,2,1],revision:1};
  const activity={title:'모형 제작',mode:'direct',day,category:area,grade:0,capacity:3,guide:'기록을 제출하세요.',
    steps:[{deadline:year+'-05-06T16:00'},{deadline:year+'-05-12T16:00'}],students:['s001','s003']};
  let pid,task,final;
  await t.test('학급 편성 보호, 겸임과 기존 담당 반의 권한 분리',async()=>{
    assert.equal((await get('admin')).school.rooms.length,30);
    const {recordRulesFor}=require('./programs');
    assert.equal(recordRulesFor(2026).provisional,false);
    assert.equal(recordRulesFor(2027).provisional,true);
    assert.equal(recordRulesFor(2027).year,2026);
    assert.equal(recordRulesFor(2028).schoolYear,2028);
    await school('owner','structure',config,403);
    await school('admin','structure',config);
    assert.equal((await get('admin')).recordRules.schoolYear,year);
    await school('admin','structure',{...config,revision:2,counts:[1]},409);
    await school('admin','roles',role('lead',[],[1]));
    await school('admin','roles',role('home',[room],[2]));
    await school('admin','roles',role('home',[],[]),409);
    const add=role('other',[room],[]);
    await school('admin','roles',add,409);
    await school('admin','roles',{...add,overlap:{[room]:{mode:'share',previous:['home']}}});
    const {missing}= (await overview('admin')).dashboard;
    assert.deepEqual(missing.home,['1-2','1-3','2-1','2-2','3-1']);
    assert.deepEqual(missing.lead,[3]);
    assert.equal(missing.students,3);
    await school('admin','roles',role('other',[],[],{home:[room],lead:[]}));
    await school('admin','roles',{...add,overlap:{[room]:{mode:'replace',previous:['home']}}});
    await school('home','annual?student=s001',undefined,403);
    await school('admin','roles',{...role('home',[room],[2],{home:[],lead:[2]}),overlap:{[room]:{mode:'replace',previous:['other']}}});
    await school('s001','search?q=s',undefined,403);
    await school('other','annual?student=s001',undefined,403);
    await school('home','annual?student=s002',undefined,403);
    await school('home','annual?student=s003');
    await school('lead','annual?student=s003',undefined,403);
    const scope=await school('lead','roster?room='+encodeURIComponent('1학년 전체'));
    assert.deepEqual(scope.map(s=>s.id),['s001','s002']);
    assert.equal((await school('owner','search?q=s&grade=1')).length,2);
    const all=await school('owner','search?grade=1&scope=grade');
    assert.deepEqual(all.map(s=>s.id).sort(),['s001','s002']);
    assert(all.every(s=>!('phone' in s)));
    await school('s001','search?grade=1&scope=grade',undefined,403);
    await school('owner','search?grade=0&scope=grade',undefined,400);
    const page=await school('owner','search?q=s&grade=1&page=0');
    assert.equal(page.total,2);assert.deepEqual(page.rows,all);
    await school('owner','search?q=s&page=-1',undefined,400);
    assert.equal((await school('owner','search?q=s'))[0].phone,undefined);
  });
  await t.test('관리자만 중지된 교사의 빈 활동을 선별 정리하고 보호 자료와 계정은 분리한다',async()=>{
    const id='qa-teacher',who={role:'teacher',id};
    await addAccount(db,id,'임시 교사','teacher',['1-3'],password);
    const task=randomUUID();
    db.prepare('INSERT INTO activities VALUES(?,?,?,?,?,?,?,?)').run(task,id,'1학년 3반','보관 전 수업','교과세특',day,'확인','');
    const p=require('./programs').write(db,who,'create',{...activity,students:[],fileMode:'required'}).id;
    const first=db.prepare('SELECT activity FROM program_steps WHERE program=? ORDER BY position').get(p).activity;
    db.prepare('INSERT INTO trashed_programs VALUES(?,?)').run(p,day);
    db.prepare('INSERT INTO report_forms VALUES(?,?)').run(first,'[]');
    db.prepare('INSERT INTO step_revisions(activity) VALUES(?)').run(first);
    const summary=()=>call('admin','admin/summary',{id});
    const keys=['class/'+task,'program/'+p];
    const act=(a,action='cleanup',status=200,extra={},actor='admin')=>call(actor,'admin/lifecycle',
      {id,action,confirm:id,revision:a.revision,keys,...extra},status);
    const active=await summary();
    await call('lead','admin/summary',{id},403);
    await act(active,'cleanup',409);
    let a=(await act(active,'pause')).summary;
    assert.equal(a.work.length,2);assert.equal(a.work.find(w=>w.kind==='program').trashed,true);
    assert(a.work.every(w=>!w.reasons.length));
    await act(a,'cleanup',403,{},'owner');
    await act(a,'delete',409);
    await act(a,'cleanup',409,{confirm:'wrong'});
    await act(a,'cleanup',409,{keys:[keys[0],'class/not-owned']});
    await act(a,'cleanup',400,{keys:[]});
    db.prepare("INSERT INTO records VALUES(?,?,1,'draft','보호 본문','','','',NULL,?)").run(first,'s001',day);
    await act(a,'cleanup',409);
    const protectedWork=await summary();
    assert.equal(protectedWork.work.find(w=>w.kind==='program').drafts,1);
    assert(!JSON.stringify(protectedWork).includes('보호 본문'));
    await act(protectedWork,'cleanup',409);
    assert.equal((await summary()).work.length,2);
    db.prepare('DELETE FROM records WHERE activity=?').run(first);
    db.prepare("INSERT INTO assignment_files VALUES('partial',?,'s001','part.pdf',1,'application/pdf',0,NULL,0,?)").run(first,Date.now());
    await act(await summary(),'cleanup',409);
    db.prepare("DELETE FROM assignment_files WHERE id='partial'").run();
    db.prepare("INSERT INTO participants VALUES(?,'s001','pending',?)").run(p,day);
    await act(await summary(),'cleanup',409);
    db.prepare('DELETE FROM participants WHERE program=?').run(p);
    db.prepare("INSERT INTO class_reviewers VALUES(?,'owner')").run(task);
    await act(await summary(),'cleanup',409);
    db.prepare('DELETE FROM class_reviewers WHERE activity=?').run(task);
    db.prepare("INSERT INTO memberships VALUES('s001','1학년 3반')").run();
    await act(await summary(),'cleanup',409);
    db.prepare("DELETE FROM memberships WHERE account='s001' AND room='1학년 3반'").run();
    a=(await act(await summary())).summary;
    assert.equal(a.links,0);assert.equal(a.paused,1);assert.equal(a.work.length,0);
    assert(!db.prepare('SELECT 1 FROM activities WHERE owner=?').get(id));
    assert.equal(db.prepare("SELECT count(*) n FROM access_log WHERE action='빈 활동 영구 삭제' AND actor='admin'").get().n,2);
    await act(a,'delete');
    await call('admin','admin/summary',{id},404);
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
  });
  await t.test('학급 확정 자료에는 담당 학생 번호만 포함하고 연락처를 제외',async()=>{
    db.prepare('INSERT INTO student_profiles(account,number,phone) VALUES(?,?,?)').run('s001',3,'010-0000-0000');
    try {
      assert.deepEqual((await get('other')).roster,[{id:'s001',name:'학생s001',room,number:3}]);
      assert.deepEqual((await get('s001')).roster,[]);
      assert.deepEqual((await get('owner')).roster,[]);
    } finally {
      db.prepare('DELETE FROM student_profiles WHERE account=?').run('s001');
    }
  });
  await t.test('대상 학년과 선착순 마지막 한 자리, 신청 후 선발, 회차 기한과 원자적 취소',async child=>{
    const opens={...activity,mode:'first',grade:1,capacity:1,closes:year+'-05-01T18:00',students:[]};
    const p=(await school('lead','create',opens)).id;
    await school('s003','apply',{program:p},400);
    const res=await Promise.all(['s001','s002'].map(id=>send(id,'school/apply',{program:p})));
    assert.deepEqual(res.map(r=>r.status).sort(),[200,409]);
    const p2=(await school('home','create',{...opens,mode:'select'})).id;
    await school('s002','apply',{program:p2});
    assert.equal((await get('s002')).activities.some(a=>a.program===p2),false);
    await school('lead','participants',{program:p2,action:'accept',students:['s002']},404);
    await school('home','participants',{program:p2,action:'accept',students:['s002']});
    assert.equal((await get('s002')).activities.filter(a=>a.program===p2).length,0);
    await school('home','launch',{program:p2,revision:(await school('home','program?id='+p2)).recruitment.revision});
    assert.equal((await get('s002')).activities.filter(a=>a.program===p2).length,2);
    await school('owner','create',{...activity,steps:activity.steps.slice().reverse()},400);
    assert.equal((await get('owner')).programs.length,0);
    pid=(await school('owner','create',activity)).id;
    [task,final]=(await school('owner','program?id='+pid)).steps.map(s=>s.activity);
    await school('other','program?id='+pid,undefined,404);
    const updateQuestions={program:p2,activity:(await school('home','program?id='+p2)).steps[1].activity,questions:[{label:'사용한 자료',required:true,type:'short'}],version:0};
    await school('owner','change-questions',updateQuestions,404);
    await school('home','change-questions',updateQuestions);
    await school('home','change-questions',updateQuestions,409);
    await call('s002','record',{activity:updateQuestions.activity,version:0,status:'draft'},409);
    const prior=activity.steps.map(s=>s.deadline);
    const schedule={program:pid,dates:[prior[0],year+'-05-13T15:00'],previous:prior};
    await school('other','schedule',schedule,404);
    await school('owner','schedule',schedule);
    await school('owner','schedule',schedule,409);
    const updated=(await get('s001')).planner.rows.find(r=>r.activity===final);
    assert.equal(updated.deadline,schedule.dates[1]);
    assert.match(updated.notice,/기한 변경/);
    assert.ok(!(await get('s002')).planner.rows.some(r=>r.activity===final));
    await call('s002','record',{activity:task,version:0,status:'draft'},404);
    db.prepare("UPDATE program_steps SET deadline='2001-03-05T09:00' WHERE activity=?").run(final);
    await call('s001','record',{activity:final,version:0,status:'draft'},409);
    await call('s001','files/start',{activity:final},409);
    const returned={student:'s003',activity:task,doing:'검토',learning:'변경',next:'',attachments:[]};
    await call('s003','record',{...returned,version:0,status:'submitted'});
    await call('owner','review',{...returned,version:1,status:'returned',feedback:'보완'});
    db.prepare("UPDATE program_steps SET deadline='2001-03-05T09:00' WHERE activity=?").run(task);
    await call('s003','record',{...returned,doing:'보이지 않아야 하는 임시 본문',version:2,status:'draft'});
    await child.test('보완 중인 학생은 미제출과 구분하고 재제출 전까지 본문을 전달하지 않는다',async()=>{
      const owner=await school('owner','program?id='+pid),annual=await school('home','annual?student=s003');
      const pending=owner.reports.find(r=>r.activity===task&&r.student==='s003');
      assert.equal(pending.status,'revising');assert.equal(pending.version,null);
      assert(annual.revisions.some(r=>r.activity===task&&r.status==='revising'));
      assert(!annual.reports.some(r=>r.activity===task));
      const rows=require('./report-forms').collect(db,{role:'teacher',id:'owner'},task);
      assert.equal(rows.find(r=>r[3]==='s003')[5],'보완 중');
      assert.doesNotMatch(JSON.stringify([owner,annual,rows]),/보이지 않아야 하는 임시 본문/);
      await school('owner','report?activity='+task+'&student=s003',undefined,404);
    });
    await call('s003','record',{...returned,version:3,status:'submitted'});
    const again=await school('owner','report?activity='+task+'&student=s003');
    assert.deepEqual(again.current.requests,['보완']);
    assert(!(await school('home','annual?student=s003')).revisions.some(r=>r.activity===task));
    assert.equal(again.current.feedback,'');
    db.prepare('UPDATE program_steps SET deadline=? WHERE activity=?').run(activity.steps[0].deadline,task);
  });
  await t.test('임시 저장 비공개, 과제물 다운로드, 검토와 수정 이력, 연간 학생부 충돌 방지',async()=>{
    const target={activity:task,student:'s001'},file=randomUUID();
    await call('s001','files/start',{id:file,activity:task,name:'자료.pdf',size:3},403);
    // Simulate a pre-upgrade linked attachment and verify it survives revision.
    db.prepare(`INSERT INTO assignment_files VALUES (?,?,'s001','자료.pdf',3,'application/pdf',3,?,1,?)`)
      .run(file,task,require('node:crypto').createHash('sha256').update('abc').digest('hex'),Date.now());
    db.prepare('INSERT INTO assignment_chunks VALUES (?,0,?)').run(file,Buffer.from('abc'));
    const report={...target,doing:'설계 학생s001 010-0000-0000',learning:'관찰',next:'',attachments:[file]};
    await call('s001','record',{...report,version:0,status:'draft'});
    await call('lead','files/'+file,undefined,404);
    assert.equal((await school('home','annual?student=s001')).reports.length,0);
    await call('s001','record',{...report,version:1,status:'submitted'});
    for(const id of ['owner','home','lead']) assert.equal(await call(id,'files/'+file),'abc');
    for(const id of ['s002','other','admin']) await call(id,'files/'+file,undefined,404);
    assert.equal((await get('other')).records.length,0);
    await school('owner','participants',{program:pid,action:'remove',students:['s001']},409);
    await school('home','revise',{...report,version:2},403);
    await school('lead','revise',{...report,learning:'과정 기록',version:2});
    await school('owner','revise',{...report,version:2},409);
    await call('owner','review',{...target,version:3,status:'approved',feedback:'완료'});
    const edit=await school('home','report?activity='+task+'&student=s001');
    assert.equal(edit.edits.length,1);
    assert.equal((await call('lead','ai-evidence?student=s001')).records.length,1);
    const section={student:'s001',area,body:'관찰함.',day,version:0};
    await school('lead','observation',section,403);
    await school('home','observation',section);
    await school('home','observation',{...section,area:'진로활동',body:'무관한 관찰'});
    assert.equal((await school('lead','annual?student=s001')).observations.length,2);
    await school('owner','section',section,403);
    await school('home','section',section);
    await school('lead','section',section,409);
    await school('lead','section',{...section,version:1,body:'검토 후 저장함.'});
    const route='download?room='+encodeURIComponent('1학년 전체');
    assert.match(await school('lead',route),/검토 후 저장함/);
    assert.match(await school('lead',route+'&kind=reports'),/과정 기록/);
    await school('home',route,undefined,403);
  });
  await t.test('비로그인, 다른 출처, 무관한 사용자와 삭제 요청으로부터 저장본과 다운로드 보호',async()=>{
    const target={student:'s001',area,room}, editor={...target,version:2,body:'변경 확인용'};
    const read=()=>db.prepare("SELECT * FROM student_sections WHERE student='s001'").all();
    const previous=read();
    assert.ok(previous.length);
    for (const op of ['annual','history','report','evidence','export','download','revise','section','destination','key','generate-batch']) {
      const response=await fetch(base+'school/'+op,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(editor)});
      assert.equal(response.status,401,op);
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.deepEqual(Object.keys(await response.json()),['error']);
    }
    for (const route of ['export.csv','files/example','school/download','school/responses.csv','school/usage.pdf','workspace']) {
      const response=await fetch(base+route);
      assert.equal(response.status,401,route);
      assert.equal(response.headers.get('access-control-allow-origin'),null);
      await response.arrayBuffer();
    }
    for(const origin of ['cross-site','same-site']) {
      const headers={cookie:cookies.home,'content-type':'application/json','sec-fetch-site':origin};
      for(const [path,opts] of [['workspace',{}],['school/section',{method:'POST',body:JSON.stringify(editor)}]]) {
        const response=await fetch(base+path,{...opts,headers});
        assert.equal(response.status,403);
        await response.arrayBuffer();
      }
    }
    for(const method of ['DELETE','PUT','PATCH']) {
      const response=await fetch(base+'school/section',{method,headers:{cookie:cookies.home}});
      assert.equal(response.status,405);
      await response.arrayBuffer();
    }
    for(const id of ['s002','admin','owner','other']) {
      await school(id,'section',editor,403);
      await school(id,'download',target,403);
      await school(id,'history',target,403);
    }
    assert.deepEqual(read(),previous);
  });
  await t.test('질문 종류와 회차, 필수 응답, 임시 저장·재시도와 권한별 다운로드',async()=>{
    const questions=[
      {type:'short',label:'모둠 이름',required:true},
      {type:'long',label:'더 알아볼 내용',required:false,scope:'final'},
      {type:'single',label:'조사 지역',required:true,options:['상류','중류']},
      {type:'multi',label:'조사 항목',required:true,options:['수온','수심','수질']},
      {type:'select',label:'역할',required:false,options:['분석','조사']},
      {type:'date',label:'탐사일',required:true,scope:'1'}
    ];
    for (const q of [{type:'script'},{type:'single',options:['A','A']},{scope:'2'},{label:' '}]) {
      await school('owner','create',{...activity,questions:[{...questions[0],...q}]},400);
    }
    await school('owner','create',{...activity,questions:Array(13).fill(questions[0])},400);
    const {id}=await school('owner','create',{...activity,questions});
    const [a,b]=(await school('owner','program?id='+id)).steps;
    assert.deepEqual(a.questions.map(q=>q.id),['q1','q3','q4','q5','q6']);
    assert.deepEqual(b.questions.map(q=>q.id),['q1','q2','q3','q4','q5']);
    assert.equal((await get('s001')).activities.find(r=>r.id===a.activity).questions.length,5);
    assert.equal((await get('s002')).activities.some(r=>r.id===a.activity),false);
    const download='responses.csv?activity='+a.activity;
    const reportURL='report?activity='+a.activity+'&student=s001';
    const report={activity:a.activity,status:'draft',version:0,doing:'설계',learning:'비교함',next:'',attachments:[],returnWorkspace:true,answers:{q1:'미공개 응답'}};
    await call('s001','record',report);
    await school('owner','change-questions',{program:id,activity:a.activity,questions:[],version:0},409);
    await call('s001','record',report);
    await call('s001','record',{...report,answers:{q1:'다른 내용'}},409);
    assert.doesNotMatch(await school('owner',download),/미공개 응답/);
    await school('lead',reportURL,undefined,404);
    const valid={q1:'=추가근거',q3:'중류',q4:['수온','수심'],q5:'분석',q6:day};
    const entry={...report,version:1,status:'submitted',answers:valid};
    for (const invalid of [{q1:' '},{q2:'다른 회차'},{q3:'하류'},{q4:[]},{q4:['수온','수온']},{q4:'수온'},{q5:'발표'},{q6:'2027-02-30'}]) {
      await call('s001','record',{...entry,answers:{...valid,...invalid}},400);
    }
    const saved=await call('s001','record',entry);
    assert.deepEqual(saved.records.find(r=>r.activity===a.activity).answers,valid);
    for (const t of ['owner','lead','home']) assert.deepEqual((await school(t,reportURL)).current.answers,valid);
    await school('other',reportURL,undefined,404);
    for (const t of ['lead','home','other']) await school(t,download,undefined,404);
    await school('s001',download,undefined,403);
    const csv=await school('owner',download);
    assert.match(csv,/'=추가근거/);assert.match(csv,/수온 \/ 수심/);assert.doesNotMatch(csv,/더 알아볼 내용/);
    await call('owner','review',{activity:a.activity,student:'s001',version:2,status:'returned',feedback:'다시 확인'});
    assert.deepEqual((await get('s001')).records.find(r=>r.activity===a.activity).answers,valid);
    await call('s001','record',{...entry,version:3,answers:{...valid,q3:'상류'}});
    await call('owner','review',{activity:a.activity,student:'s001',version:4,status:'approved',feedback:''});
    assert.match(await school('home','download?kind=reports&room='+encodeURIComponent(room)),/조사 지역 — 상류/);
    const evidence=(await call('lead','ai-evidence?student=s001')).records.find(r=>r.activity.id===a.activity);
    assert.equal(evidence.studentReport.additional[1].answer,'상류');
    await school('admin','key',{key:'mock-school-key',provider:'solar'});
    const params={student:'s001',area,source:'shared'};
    assert.doesNotMatch((await school('home','preview',params)).prompt,/추가근거/);
    assert.match((await school('home','preview',{...params,includeExtra:true})).prompt,/추가근거/);
  });
  await t.test('관리자 첫 화면은 명단과 개인 자료를 제외하고 통계와 같은 기준으로 집계한다',async()=>{
    for (const id of ['s001','owner','home','lead']) {
      const w=await overview(id);
      assert.ok(!w.dashboard&&!w.accounts&&!w.staff);
      assert.equal(w.user.id,id);
    }
    const w=await overview('admin');
    assert.equal(w.uiVersion,require('./package.json').version);
    assert.ok(!w.accounts&&!w.staff&&!w.ai);
    assert.doesNotMatch(JSON.stringify(w.dashboard),/s001|학생|010-0000|관찰함|설계|자료.pdf|owner|mock-school|추가근거/);
    const sum=await school('admin','usage');
    for (const k of ['students','teachers','activities','organizers','reports','active','submitted'])
      assert.equal(w.dashboard.totals[k],sum.totals[k],k);
    assert.deepEqual(w.dashboard.grades,sum.grades.map(({grade,students,active})=>({grade,students,active})));
    assert.equal((await get('admin')).accounts.length,7);
    db.prepare('INSERT INTO account_holds VALUES (?,?)').run('home',new Date().toISOString());
    try {
      const {missing}= (await overview('admin')).dashboard;
      const {coverage}=await school('admin','usage');
      assert.equal(coverage.withHome,coverage.rooms-missing.home.length);
      assert.equal(coverage.withLead,coverage.grades-missing.lead.length);
      assert.ok(missing.home.includes('1-1')&&missing.lead.includes(2));
      assert.ok(!missing.lead.includes(1));
    } finally {db.prepare('DELETE FROM account_holds WHERE account=?').run('home');}
  });
  await t.test('교육청 보고 자료는 참여자와 연인원, 개설 방식과 제출 회차를 구분한다',async()=>{
    const w=await call('admin','workspace?view=usage');
    assert.ok(!w.accounts&&!w.staff&&!w.ai&&!w.dashboard);
    const {totals,coverage,modes,rounds}=await school('admin','usage');
    const n=sql=>db.prepare(sql).get().n;
    assert.deepEqual(coverage,{grades:3,rooms:6,withHome:1,withLead:2});
    assert.equal(totals.participants,n("SELECT count(DISTINCT student) n FROM participants WHERE state='accepted'"));
    assert.equal(totals.participations,n("SELECT count(*) n FROM participants WHERE state='accepted'"));
    assert.equal(totals.organizers,n("SELECT count(DISTINCT owner) n FROM programs"));
    for(const mode of ['first','direct','select']) assert.equal(modes[mode],db.prepare('SELECT count(*) n FROM programs WHERE mode=?').get(mode).n);
    assert.equal(modes.class,0);
    assert.equal(rounds.progress,n("SELECT count(*) n FROM records r JOIN submission_steps s ON r.activity=s.activity WHERE s.fileMode='progress' AND r.status!='draft'"));
    assert.equal(rounds.class,0);
    assert.equal(rounds.final+rounds.progress,totals.reports);
    assert.equal(totals.submitted+totals.returned+totals.approved,totals.reports);
  });
  await t.test('관리자 통계와 PDF는 개인 식별 정보 없이 실제 활동·회차를 구분한다',async()=>{
    for (const id of ['s001','owner','home','lead']) {
      await school(id,'usage',undefined,403);
      await school(id,'usage.pdf',undefined,403);
    }
    const sum=await school('admin','usage');
    assert.doesNotMatch(JSON.stringify(sum),/s001|학생|010-0000|관찰함|설계|자료.pdf|owner|mock-school|추가근거/);
    const n=sql=>db.prepare(sql).get().n;
    assert.equal(sum.totals.students,3);
    assert.equal(sum.totals.activities,n('SELECT count(*) n FROM programs'));
    assert.equal(sum.totals.reports,n("SELECT count(*) n FROM records WHERE status!='draft'"));
    assert.equal(sum.totals.active,n("SELECT count(distinct student) n FROM records WHERE status!='draft'"));
    assert.equal(sum.totals.sections,1);
    assert.equal(sum.totals.observations,2);
    assert.equal(sum.totals.files,1);
    assert.deepEqual(sum.areas,[1,0,0]);
    assert.deepEqual(sum.months.map(m=>m.month),[3,4,5,6,7,8,9,10,11,12,1,2]);
    for (const key of ['reports','approved','activities']) assert.equal(sum.months.reduce((s,m)=>s+m[key],0),sum.totals[key]);
    for (const key of ['reports','students','active','sections','approved']) assert.equal(sum.grades.reduce((s,g)=>s+g[key],0),sum.totals[key]);
    const pdf=await send('admin','school/usage.pdf');
    assert.equal(pdf.status,200);
    assert.equal(pdf.headers.get('content-type'),'application/pdf');
    assert.match(pdf.headers.get('cache-control'),/no-store/);
    assert.match(pdf.headers.get('content-disposition'),/usage-\d{4}-\d{12}\.pdf/);
    const bytes=Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
    assert.match(bytes.toString('latin1'),/CreationDate \(D:\d{14}\+09'00'/);
    assert.equal((bytes.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,2);
  });
  await t.test('교사별 개설 활동은 관리자 전용이고 집계 및 회차가 일치한다',async()=>{
    for (const id of ['s001','owner','home','lead','other']) await school(id,'teacher-usage',undefined,403);
    const stats=await school('admin','usage');
    const {teachers}=await school('admin','teacher-usage');
    assert.equal(teachers.length,stats.totals.teachers);
    assert.ok(teachers.some(t=>!t.activities.length));
    const items=teachers.flatMap(t=>t.activities);
    assert.equal(items.length,stats.totals.activities);
    assert.ok(items.some(a=>a.rounds>1));
    for(const key of ['reports','approved','participants'])
      assert.equal(items.reduce((sum,a)=>sum+a[key],0),stats.totals[key==='participants'?'participations':key]);
    assert.doesNotMatch(JSON.stringify(teachers),/s001|010-0000|관찰함|자료.pdf|mock-school|추가근거/);
  });
  await t.test('학년부장은 담당 학년 참여와 담임의 집계만 조회하며 권한 회수가 즉시 적용된다',async()=>{
    const scoped='grade-usage?grade=1';
    for (const id of ['owner','other','home','s001','admin']) await school(id,scoped,undefined,403);
    for (const q of ['','?grade=2','?grade=0','?grade=1&grade=2','?grade=1.0']) await school('lead','grade-usage'+q,undefined,403);
    const example=await school('owner','create',{...activity,title:'타학년 한정',grade:2,students:['s003']});
    const second=await school('owner','create',{...activity,title:'타학년만 참여한 전교 활동',students:['s003']});
    const related=await school('owner','create',{...activity,title:'우리 학년 대상 모집 전',grade:1,students:[]});
    const report=await school('lead',scoped);
    const group=report.teachers.flatMap(t=>t.activities);
    assert.equal(report.grade,1);
    assert.ok(group.some(a=>a.title==='우리 학년 대상 모집 전'&&a.participants===0));
    assert.ok(group.some(a=>a.title==='모형 제작'&&a.rounds===2&&a.participants===1&&a.reports===1&&a.approved===1));
    assert.doesNotMatch(JSON.stringify(report),/타학년|s001|s002|s003|학생s|010-0000|관찰함|무관한 관찰|자료.pdf|mock-school|추가근거/);
    assert.equal(report.homerooms.length,1);
    const tutor=report.homerooms[0];
    assert.deepEqual([tutor.id,tutor.observations,tutor.observed,tutor.students,tutor.sections],['home',2,1,1,0]);
    assert.ok(tutor.lastWork);
    const two=await school('home','grade-usage?grade=2');
    assert.ok(two.teachers.flatMap(t=>t.activities).some(a=>a.title==='타학년 한정'));
    assert.equal(two.homerooms.length,0);
    await school('admin','roles',role('lead',[],[],{home:[],lead:[1]}));
    await school('lead',scoped,undefined,403);
    await school('admin','roles',role('lead',[],[1]));
  });
  await t.test('학생별 조회·근거 선택·자료 다운로드에도 서버가 권한을 다시 확인한다',async()=>{
    const student='s001',params={student,area,source:'shared'};
    await school('admin','key',{key:'mock-school-key',provider:'solar'});
    const report=(await school('home','annual',{student})).reports.find(r=>r.activity===task);
    assert.equal(report.program,pid);
    assert.equal(report.stepLabel,'중간 보고 1차');
    await school('s001','annual',{student},403);
    await school('other','annual',{student},403);
    await school('home','annual',{student:'s002'},403);
    await school('home','download',{student:'s002',room},404);
    await school('home','download',{room},400);
    await school('s002','evidence',{student},403);
    await school('s001','section',{student,area,body:'본문',version:1},403);
    await school('owner','preview',params,403);
    await school('home','preview',{...params,reportIds:[],observationIds:[]},409);
    await school('home','preview',{...params,reportIds:['not-eligible']},409);
    await school('home','preview',{...params,reportIds:[task,task]},409);
    await school('home','observation',{student,area,day,body:'학생s002 s003 user@example.org +82 10 1234 5678 010.1111.2222 990102-1234567'});
    const masked=await school('home','preview',params);
    assert.doesNotMatch(masked.prompt,/s002|s003|example|1234|1111|990102|자료.pdf/);
    assert.match(masked.prompt,/\[이메일\]/);
    const selected=await school('home','preview',{...params,reportIds:[task],observationIds:[]});
    assert.equal(selected.notes,0);
    assert.equal(selected.reports,1);
    assert.doesNotMatch(selected.prompt,/관찰함/);
    await school('home','generate',{...params,hash:selected.hash,confirm:true},409);
    const res=await send('home','school/annual',{student});
    assert.match(res.headers.get('cache-control'),/no-store/);
    assert.equal(res.headers.get('referrer-policy'),'no-referrer');
  });
  await t.test('학년도별 영역 한도, 줄바꿈과 초과 저장 방지, 근거 없는 영역',async()=>{
    const student='s001';
    const rules=(await school('home','annual',{student})).recordRules;
    assert.deepEqual(rules,{year:2026,page:208,schoolYear:year,provisional:true,limits:{'자율활동':1500,'진로활동':1500,'행동특성 및 종합의견':900}});
    assert.deepEqual((await get('admin')).recordRules,rules);
    assert.deepEqual((await school('lead','annual',{student})).recordRules,rules);
    assert.equal((await get('s001')).recordRules,undefined);
    for (const [area,max] of Object.entries(rules.limits)) {
      const version=area==='자율활동'?2:0;
      const text='가'.repeat(max/3-1)+'\r\nA1';
      const data={student,area,body:text,version};
      await school('lead','section',{...data,body:'한'.repeat(max/3)+'A'},400);
      await school('home','section',{...data,body:text+'1',recordRules:{limits:{[area]:9999}},year:2025},400);
      const saved=(await school('home','section',data)).section;
      assert.equal(Buffer.byteLength(saved.body),max);
      assert.equal(saved.body,text.replace('\r\n','\n'));
      await school('lead','section',{...data,version:version+1,body:text+'나'},400);
      assert.equal((await school('home','annual',{student})).sections.find(s=>s.area===area).body,saved.body);
    }
    const behavior={student,source:'shared',area:'행동특성 및 종합의견'};
    await school('home','preview',behavior,409);
    await school('home','observation',{student,area:behavior.area,day,body:'자료를 정리함.'});
    const proof=await school('home','preview',behavior);
    assert.equal(proof.reports,0);assert.equal(proof.notes,1);
    assert.match(proof.prompt,/900바이트/);assert.match(proof.prompt,/근거가 적으면 짧게/);
    assert.doesNotMatch(proof.prompt,/설계|가가가/);
    const selected=await school('home','preview',{student,area,source:'shared',reportIds:[task],observationIds:[]});
    assert.equal(selected.activities,1);
    assert.match(selected.prompt,/1500바이트/);
    assert.match(selected.prompt,/교사 평가  완료/);
  });
  await t.test('세 개는 권장 수이며 다섯 활동의 모든 회차와 평가도 선택 가능',async()=>{
    const student='s001',area='진로활동',reportIds=[];
    for(let i=1;i<=5;i++) {
      const {id}=await school('owner','create',{...activity,title:'탐색 활동 '+i,students:[student],category:area});
      const rounds=(await school('owner','program?id='+id)).steps;
      for(const {activity:aid} of rounds){
        await call(student,'record',{activity:aid,doing:'설계 '+i,learning:'비교함',next:'',attachments:[],status:'submitted',version:0});
        await call('owner','review',{activity:aid,student,status:'approved',feedback:'평가 '+i,version:1});
        reportIds.push(aid);
      }
    }
    const params={student,area,reportIds,observationIds:[],source:'shared'};
    const proof=await school('home','preview',params);
    assert.equal(proof.activities,5);
    assert.equal(proof.reports,10);
    assert.match(proof.prompt,/평가 5/);
    assert.match(proof.prompt,/평가 1/);
    const part=await school('home','preview',{...params,reportIds:reportIds.slice(0,6)});
    assert.equal(part.activities,3);
    assert.doesNotMatch(part.prompt,/평가 [45]/);
    const {id}=await school('home','generate',{...params,hash:proof.hash,confirm:true},202);
    assert.equal((await school('home','job?id='+id)).text,'solar');
  });
  await t.test('복수 영역 배정은 학생별로 저장하고 같은 활동의 모든 회차에 적용한다',async()=>{
    const career='진로활동',student='s001',categories=[career,area];
    for(const bad of [[],['기타',area],['교과세특',career],[career,career],['잘못된 값'],null,area])
      await school('owner','create',{...activity,categories:bad},400);
    const {id}=await school('owner','create',{...activity,title:'복수 영역 프로젝트',categories,students:[student,'s002']});
    const detail=await school('owner','program?id='+id);
    assert.equal(detail.program.category,'자율활동 · 진로활동');
    const ids=detail.steps.map(s=>s.activity);
    for(const aid of ids){
      for(const who of [student,'s002']){
        await call(who,'record',{activity:aid,doing:'설계 및 비교',learning:'분석',next:'',attachments:[],status:'submitted',version:0});
        await call('owner','review',{activity:aid,student:who,version:1,status:'approved',feedback:'근거를 제시함'});
      }
    }
    const data={student,entry:id,previous:'',area:career};
    for (const who of ['owner','other','s001','lead']) await school(who,'destination',data,403);
    await school('home','destination',{...data,student:'s002'},403);
    await school('home','destination',{...data,area:'행동특성 및 종합의견'},400);
    const params={student,reportIds:ids,observationIds:[],source:'shared',area:career};
    await school('home','preview',params,409);
    await school('home','destination',data);
    await school('home','destination',{...data,area},409);
    const read=async who=> (await school('lead','annual',{student:who})).reports.filter(r=>r.program===id).map(r=>r.destination);
    assert.deepEqual(await read(student),[career,career]);assert.deepEqual(await read('s002'),['','']);
    const preview=await school('home','preview',params);
    assert.equal(preview.activities,1);assert.equal(preview.reports,2);
    await school('home','preview',{...params,area},409);
    await school('home','destination',{...data,previous:career,area});
    await school('home','generate',{...params,confirm:true,hash:preview.hash},409);
    assert.deepEqual(await read(student),[area,area]);
    await school('home','destination',{...data,previous:area,area:''});
  });
  await t.test('한 학생의 2·4·1개 활동을 분리해 작성하고 일부 실패에도 다른 문장과 저장본을 보존한다',async()=>{
    const student='s001',titles=['자율활동','진로활동','행동특성 및 종합의견'];
    const data={student,source:'shared',items:[]};
    const before=JSON.stringify((await school('home','annual',{student})).sections);
    for(const [i,target] of titles.entries()){
      const reportIds=[];
      for(let j=0;j<[2,4,1][i];j++){
        const {id}=await school('owner','create',{...activity,category:target,title:'분리 근거 '+i+'번 '+j,students:[student]});
        const aid=(await school('owner','program?id='+id)).steps[0].activity;
        await call(student,'record',{activity:aid,doing:'설계 비교 '+i,learning:'측정',next:'',attachments:[],status:'submitted',version:0});
        await call('owner','review',{activity:aid,student,version:1,status:'approved',feedback:'과정 기록'});
        reportIds.push(aid);
      }
      data.items.push({area:target,reportIds,observationIds:[]});
    }
    for(const who of ['s001','lead','other','owner'])await school(who,'preview-batch',data,403);
    for(const items of [[],[data.items[0],data.items[0]],[{area}],null])await school('home','preview-batch',{...data,items},400);
    const check=async params=>{
      const proof=await school('home','preview-batch',params);
      return {...params,items:params.items.map((item,i)=>{
        const p=proof.items[i];
        assert.equal(p.activities,item.reportIds.length);
        for (const [j,target] of titles.entries()) assert.equal(p.prompt.includes('분리 근거 '+j+'번'),item.area===target);
        assert.doesNotMatch(p.prompt,/가가가|저장함|무관한/);
        return {...item,hash:p.hash};
      }),confirm:true};
    };
    const run=async payload=>{
      const {id}=await school('home','generate-batch',payload,202);
      await school('lead','job',{id},404);
      for(let n=0;n<40;n++){
        const j=await school('home','job',{id});
        if(j.state==='done')return j.items;
        await new Promise(r=>setTimeout(r,12));
      }
      assert.fail('초안 시간 초과');
    };
    const confirmed=await check(data);
    await school('home','generate-batch',{...confirmed,confirm:false},409);
    await school('home','generate-batch',{...confirmed,items:confirmed.items.map((r,i)=>i===2?{...r,hash:'stale'}:r)},409);
    assert.deepEqual((await run(confirmed)).map(x=>x.text),['solar','solar','solar']);
    const one={...data,items:[{...data.items[1],reportIds:data.items[1].reportIds.slice(0,3)}]};
    assert.deepEqual((await run(await check(one))).map(x=>x.area),[titles[1]]);
    const {observation}=await school('home','observation',{student,area:titles[1],day,body:'강제 실패 예시'});
    data.items[1].observationIds=[observation.id];
    assert.deepEqual((await run(await check(data))).map(x=>x.state),['done','failed','done']);
    assert.equal(JSON.stringify((await school('home','annual',{student})).sections),before);
  });
  await t.test('초안 보정은 동의한 영역만 한 차례 수행하며 초과 원문과 저장본을 보존한다',async()=>{
    const student='s001',area='진로활동';
    const before=(await school('home','annual',{student})).sections;
    const run=async (kind,allowRevision,batch=true)=>{
      const {observation}=await school('home','observation',{student,area,day,body:'분량 검사 설계 '+kind});
      const item={area,reportIds:[],observationIds:[observation.id]};
      const base={student,source:'shared'},proof=await school('home','preview',{...base,...item});
      assert.equal(proof.limit,1500);
      assert.match(proof.retryInstruction,/더 짧게/);
      item.hash=proof.hash;
      const {id}=await school('home',batch?'generate-batch':'generate',{...base,...(batch?{items:[item]}:item),confirm:true,allowRevision},202);
      for(let i=0;i<80;i++){
        const result=await school('home','job',{id});
        if(result.state==='done')return batch?result.items[0]:result;
        await new Promise(r=>setTimeout(r,10));
      }
      assert.fail('보정 응답 시간 초과');
    };
    const usage=async()=>{const stats=await school('admin','ai-usage');
      assert(!/s001|mock-school-key|분량 검사|첫 응답만|강제 실패|관찰 근거/.test(JSON.stringify(stats)));
      const list=stats.rows.filter(r=>r.id==='home'&&r.shared===1&&r.provider==='solar');
      return ['calls','revisions','failed','input','output','cached','nanos','unpriced'].map(k=>list.reduce((n,r)=>n+r[k],0));
    };
    for(const id of ['home','lead','owner','s001'])await school(id,'ai-usage',undefined,403);
    const prior=await usage();
    const first=await run('수동',false);
    assert(first.text.endsWith('첫 응답만 있는 문구'));assert(!first.revised);
    const good=await run('자동',true);
    assert.equal(good.original,first.text);assert.equal(good.text,'관찰 근거로 설계를 개선함.');assert(good.revised);
    const labels=await run('평가 분리',true,false);assert.match(labels.original,/교사 평가/);assert(labels.revised);
    assert((await run('긴 문장 예시',true)).revised);
    for(const mode of ['두 번 초과','후속 실패']){
      const kept=await run(mode,true);assert(kept.review);assert.equal(kept.text,first.text);
    }
    assert.deepEqual((await school('home','annual',{student})).sections,before);
    assert.deepEqual((await usage()).map((n,i)=>n-prior[i]),[11,5,1,1000,300,100,318000,1]);
  });
  await t.test('저장 이력은 담당 교사만 조회하고 낡은 버전과 초과 본문은 이력을 만들지 않는다',async()=>{
    const student='s001',params={student,area};
    const current=(await school('home','annual', {student})).sections.find(r=>r.area===area);
    const prior=(await school('home','history',params)).rows;
    assert.deepEqual(prior.map(r=>r.body),['검토 후 저장함.','관찰함.']);
    for(const who of ['owner','s001','other','admin']) await school(who,'history',params,403);
    await school('home','history',{...params,student:'s002'},403);
    await school('home','history?student=s001&area='+encodeURIComponent(area),undefined,405);
    await school('home','section',{...params,body:'충돌',version:current.version-1},409);
    await school('home','section',{...params,body:'가'.repeat(501),version:current.version},400);
    assert.deepEqual((await school('lead','history',params)).rows,prior);
    const saved=await school('home','section',{...params,body:prior[1].body,version:current.version});
    assert.equal(saved.section.version,current.version+1);
    const now=await school('lead','history',params);
    assert.equal(now.rows[0].body,current.body);
    assert.deepEqual((await school('lead','history',{...params,before:current.version})).rows,prior);
  });
  await t.test('같은 반 학생별 일정, 알림 읽음, 제출 완료 숨기기와 보완 요청 재표시',async()=>{
    await addAccount(db,'peer','같은 반 학생','student',['1-1'],password);
    const signed=await send('peer','login',{id:'peer',password});
    assert.equal(signed.status,200);cookies.peer=signed.headers.get('set-cookie').split(';')[0];
    const published=(await school('owner','create',{...activity,title:'개인 일정',students:['peer']})).id;
    const own=await get('peer'), [one,two]=own.planner.rows;
    assert.equal(own.planner.rows.length,2);
    assert.deepEqual(own.planner.rows.map(r=>r.deadline),activity.steps.map(s=>s.deadline));
    assert.equal(own.planner.unread,2);
    assert.equal(own.programs[0].id,published);
    for (const id of ['s001','other','home','lead']) {
      const plan=await school(id,'planner?student=peer');
      assert.equal(plan.rows.some(r=>r.program===published),false);
    }
    await school('admin','planner',undefined,403);
    await school('s001','read-notices',{tokens:[one.token]});
    assert.equal((await school('peer','planner')).unread,2);
    await school('peer','read-notices',{tokens:[one.token,two.token]});
    assert.equal((await school('peer','planner')).unread,0);
    await school('peer','hide-done',{hide:true});
    assert.equal((await get('s001')).planner.hideDone,false);
    await school('owner','hide-done',{hide:true},400);
    const body={activity:one.activity,doing:'관찰',learning:'발견',next:'',attachments:[]};
    await call('peer','record',{...body,version:0,status:'submitted'});
    const saved=await get('peer');
    assert.equal(saved.planner.hideDone,true);
    assert.equal(saved.planner.rows.at(-1).done,true);
    assert.equal(saved.records.length,1);
    const waiting=(await school('owner','planner')).rows.find(r=>r.activity===one.activity);
    assert.equal(waiting.waiting,1);assert.equal(waiting.received,1);
    await call('owner','review',{...body,student:'peer',version:1,status:'returned',feedback:'다시 쓰기'});
    const returned=(await school('peer','planner')).rows.find(r=>r.activity===one.activity);
    assert.equal(returned.done,false);assert.equal(returned.revise,true);assert.equal(returned.unread,true);
    await school('peer','read-notices',{tokens:[one.token]});
    assert.equal((await school('peer','planner')).unread,1);
    await call('peer','record',{...body,version:2,status:'draft'});
    assert.equal((await school('peer','planner')).rows[0].revise,true);
    const {phase}=require('./planner'),due='2027-05-10T11:00';
    for(const [stamp,want] of [['06T23:59','new'],['07T00:00','soon'],['09T00:00','tomorrow'],['10T11:00','today'],['10T11:01','past']])
      assert.equal(phase(due,'2027-05-'+stamp),want);
  });
  await t.test('선착순·심사 후보는 시작 전 비공개, 교사 추가·제외, 명단 충돌과 시작 후 신청 차단',async()=>{
    for (const mode of ['first','select']) {
      const initialPending=(await school('s001','planner')).pending;
      const id=(await school('owner','create',{...activity,mode,students:[],capacity:2,closes:year+'-05-01T13:00'})).id;
      const details=()=>school('owner','program?id='+id);
      const before=await details();
      const first=before.steps[0].activity;
      const checkHidden=async who=>{
        const w=await get(who);
        assert.ok(!w.planner.rows.some(r=>r.program===id));
        assert.ok(!w.activities.some(r=>r.program===id));
        assert.ok(!w.programs.some(p=>p.id===id));
        const notice=(await school(who,'discover')).find(p=>p.id===id);
        assert.ok(notice && !('finalDue' in notice) && !('steps' in notice) && !('rounds' in notice));
        await call(who,'record',{activity:first,status:'draft',version:0},404);
        await call(who,'files/start',{activity:first},404);
      };
      await checkHidden('peer');
      await school('peer','apply',{program:id});
      await school('s001','apply',{program:id});
      const applied=await details();
      assert.equal((await school('s001','planner')).pending,(await get('s001')).pending);
      assert.equal((await school('s001','planner')).pending,initialPending+1);
      assert.equal(applied.students.filter(s=>s.chosen).length,mode==='first'?2:0);
      if (mode==='select') {
        await school('owner','launch',{program:id,revision:applied.recruitment.revision},409);
        await school('owner','participants',{program:id,action:'accept',students:['peer','s001']});
      }
      await checkHidden('s001');await checkHidden('peer');
      await school('owner','participants',{program:id,action:'reject',students:['peer']});
      await school('owner','participants',{program:id,action:'add',students:['s002']});
      const current=await details();
      const waiting=(await school('admin','usage')).totals.participations;
      assert.equal(current.students.filter(s=>s.chosen).length,2);
      await school('owner','launch',{program:id,revision:applied.recruitment.revision},409);
      await checkHidden('s002');
      const request={program:id,revision:current.recruitment.revision};
      await school('other','launch',request,404);
      await school('peer','launch',request,403);
      assert.equal((await school('owner','launch',request)).count,2);
      assert.equal((await school('s001','planner')).pending,initialPending);
      assert.equal((await school('admin','usage')).totals.participations,waiting+2);
      await school('owner','launch',request,409);
      await school('s003','apply',{program:id},409);
      await school('owner','participants',{program:id,action:'add',students:['s003']},409);
      await checkHidden('peer');
      assert.equal((await school('peer','discover')).find(p=>p.id===id).state,'rejected');
      for (const who of ['s001','s002']) {
        const w=await get(who);
        assert.equal(w.activities.filter(r=>r.program===id).length,2);
        assert.equal(w.planner.rows.filter(r=>r.program===id && r.unread).length,2);
      }
    }
  });
  await t.test('개설자 휴지통은 연간 기록과 통계, 다운로드까지 차단하고 원본을 복원한다',async()=>{
    const item={kind:'program',id:pid};
    const before=await school('admin','usage');
    const original=await school('home','annual?student=s001');
    const link=original.reports.find(r=>r.activity===task).attachments[0].id;
    await school('other','trash',item,404);await school('s001','trash',item,403);
    await school('owner','trash',{kind:'classwork',id:task},404);
    await school('owner','trash',item);
    await school('owner','trash',item,409);
    await school('owner','program?id='+pid,undefined,404);
    const hidden=await school('home','annual?student=s001');
    assert.ok(!hidden.programs.some(r=>r.id===pid));
    assert.ok(!hidden.reports.some(r=>r.activity===task));
    assert.deepEqual(hidden.sections,original.sections);
    const w=await get('s001');
    assert.ok(!w.planner.rows.some(r=>r.program===pid)&&!w.activities.some(r=>r.id===task)&&!w.records.some(r=>r.activity===task));
    assert.equal((await school('admin','usage')).totals.activities,before.totals.activities-1);
    assert.equal((await overview('admin')).dashboard.totals.activities,before.totals.activities-1);
    await call('s001','files/'+link,undefined,404);await call('owner','files/'+link,undefined,404);
    await school('owner','responses.csv?activity='+task,undefined,404);
    await school('owner','report',{student:'s001',activity:task},404);
    const trash=(await get('owner')).profile.trash.find(r=>r.id===pid);
    assert.ok(trash.removed);
    await school('other','restore',trash,404);
    await school('owner','restore',{...trash,removed:'stale'},409);
    await school('owner','restore',trash);
    assert.deepEqual((await school('admin','usage')).totals,before.totals);
    assert.deepEqual((await school('home','annual?student=s001')).reports,original.reports);
    assert.equal(await call('s001','files/'+link),'abc');
    await call('other','activity',{room,title:'학급 활동 삭제 확인',day,category:area,guide:'학급 안내'});
    const legacy=(await get('peer')).activities.find(a=>a.title==='학급 활동 삭제 확인');
    await school('owner','trash',{kind:'classwork',id:legacy.id},404);
    await school('other','trash',{kind:'classwork',id:legacy.id});
    assert.ok(!(await get('peer')).activities.some(a=>a.id===legacy.id));
    await school('other','restore',(await get('other')).profile.trash.find(r=>r.id===legacy.id));
    assert.ok((await get('peer')).activities.some(a=>a.id===legacy.id));
  });
  await t.test('복귀 대기 중에는 본인 제출물만 읽고, 반 이동 후에도 학급 보완 알림에서 다시 제출한다',async()=>{
    const student='peer';
    const {id}=await school('owner','create',{...activity,title:'재참여 검증',capacity:1,students:[student]});
    const [first,last]=db.prepare('SELECT activity FROM program_steps WHERE program=? ORDER BY position').pluck().all(id);
    const report={doing:'관찰',learning:'확인',next:'',attachments:[]};
    await call(student,'record',{...report,activity:first,version:0,status:'draft'});
    await call(student,'record',{...report,activity:last,version:0,status:'submitted'});
    await call('owner','review',{student,activity:last,version:1,status:'approved',feedback:'확인'});
    const change=async action=>call('admin','admin/lifecycle',{id:student,confirm:student,action,
      revision:(await call('admin','admin/summary',{id:student})).revision});
    await change('pause');
    await school('owner','participants',{program:id,students:['s002'],action:'add'});
    await change('resume');
    const signed=await send(student,'login',{id:student,password});
    assert.equal(signed.status,200);cookies[student]=signed.headers.get('set-cookie').split(';')[0];
    const w=await get(student);
    assert.deepEqual(w.activities.filter(a=>a.program===id).map(a=>[a.id,a.rejoining,a.deadline]),[[last,1,null]]);
    assert.equal(w.records.find(r=>r.activity===last).status,'approved');
    assert(!w.planner.rows.some(r=>r.program===id));
    assert(!(await get('s002')).records.some(r=>r.activity===last));
    await call(student,'record',{...report,activity:last,version:2,status:'draft'},404);
    await school('owner','participants',{program:id,students:['s002'],action:'remove'});
    await school('owner','participants',{program:id,students:[student],action:'add'});
    assert.equal((await get(student)).planner.rows.filter(r=>r.program===id).length,2);
    const title='기한 없는 학급 보완';
    await call('other','activity',{room,title,day,category:area,guide:'학급 활동'});
    const aid=(await get(student)).activities.find(a=>a.title===title).id;
    const revise=(status,version)=>call(student,'record',{...report,activity:aid,status,version});
    const transfer=(from,to)=>call('admin','admin/rooms',{id:student,previousRooms:[from],rooms:[to]});
    const alerts=async who=>(await school(who,'planner')).corrections.filter(r=>r.activity===aid);
    const tasks=async who=>(await school(who,'planner')).classwork.filter(r=>r.activity===aid);
    assert.deepEqual(await tasks(student),[{activity:aid,title,status:null}]);
    assert.deepEqual(await tasks('other'),[]);
    await revise('submitted',0);
    assert.deepEqual(await tasks(student),[{activity:aid,title,status:'submitted'}]);
    await call('other','review',{student,activity:aid,version:1,status:'returned',feedback:'보완'});
    assert.deepEqual(await tasks(student),[]);
    await transfer(room,'1학년 2반');
    const [tip]=await alerts(student);
    assert(tip.unread&&tip.revise&&!tip.deadline);
    assert.deepEqual(await alerts('s001'),[]);
    assert.deepEqual(await alerts('other'),[]);
    await school(student,'read-notices',{tokens:[tip.token]});
    assert.equal((await alerts(student))[0].unread,false);
    await revise('draft',2);
    assert.equal((await alerts(student)).length,1);
    assert.equal((await alerts(student))[0].unread,false);
    await revise('submitted',3);
    assert.deepEqual(await alerts(student),[]);
    assert.deepEqual(await tasks(student),[]);
    await transfer('1학년 2반',room);
    await call('other','review',{student,activity:aid,version:4,status:'returned',feedback:'다시 보완'});
    await school(student,'read-notices',{tokens:[tip.token]});
    assert.equal((await alerts(student))[0].unread,true);
    await school('other','trash',{kind:'classwork',id:aid});
    assert.deepEqual(await alerts(student),[]);
    assert.deepEqual(await tasks(student),[]);
  });

  await t.test('내 교과목은 본인만, 기존 활동·배정은 보존하고 비밀번호 변경 시 모든 세션 종료',async()=>{
    const old=await get('owner');
    const update={subjects:['정보','인공지능'],previous:old.subjects,id:'other',rooms:[room]};
    await school('s001','my-subjects',update,403);
    await school('owner','my-subjects',update);
    await school('owner','my-subjects',update,409);
    assert.deepEqual((await get('owner')).rooms,old.rooms);
    assert.deepEqual((await get('other')).subjects,[]);
    const entry=(await school('owner','create',{...activity,subject:'정보',students:[]})).id;
    await school('owner','my-subjects',{subjects:[],previous:(await get('owner')).subjects});
    assert.equal((await school('owner','program?id='+entry)).program.subject,'정보');
    await school('owner','create',{...activity,subject:'정보'},400);
    const another=await fetch(base+'login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:'peer',password})});
    const token=another.headers.get('set-cookie').split(';')[0];
    const change={current:password,password:'새암호테스트123'};
    await call('peer','change-password',{...change,current:'wrong'},400);
    await call('peer','change-password',{...change,password:'short'},400);
    await call('peer','change-password',change);
    await call('peer','workspace',undefined,401);
    assert.equal((await fetch(base+'workspace',{headers:{cookie:token}})).status,401);
    await call('peer','login',{id:'peer',password:change.password});
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
  });
  await t.test('학교·개인 키 보호, 외부 전송 확인, 제공사별 모의 응답과 권한 회수',async()=>{
    await school('admin','key',{key:'mock-school-key',provider:'solar'});
    await school('owner','key',{key:'mock-school-key',provider:'solar'},403);
    assert.equal((await get('s001')).ai,undefined);
    for(const provider of ['solar','openai','gemini']) {
      if (provider!=='solar') await school('home','key',{key:'personal-'+provider,provider});
      const params={student:'s001',area,reportIds:[task],observationIds:[],source:provider==='solar'?'shared':'personal'};
      const proof=await school('home','preview',params);
      assert.doesNotMatch(JSON.stringify(proof),/s001|010-0000|무관한|mock-school|personal-/);
      await school('lead','preview',params,403);
      await school('home','generate',{...params,hash:proof.hash},409);
      await school('home','generate',{...params,hash:'stale',confirm:true},409);
      const {id}=await school('home','generate',{...params,hash:proof.hash,confirm:true},202);
      await school('lead','job?id='+id,undefined,404);
      assert.equal((await school('home','job?id='+id)).text,provider);
    }
    assert.equal(statSync(join(dir,'data','school-ai.key')).mode&0o777,0o600);
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM ai_keys').all()),/mock-school|personal-/);
    assert.doesNotMatch(JSON.stringify(await get('home')),/mock-school|personal-/);
    await school('admin','roles',role('home',[],[],{home:[room],lead:[2]}));
    await school('home','annual?student=s001',undefined,403);
    await school('home','key',{remove:true});
    await school('admin','key',{remove:true});
    assert.equal(db.prepare('SELECT count(*) n FROM ai_keys').get().n,0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });

  await t.test('입학·진급 엑셀 양식은 관리자에게만 해당 학년도의 빈 파일로 제공한다',async()=>{
    for (const [file,filename] of [['intake-template.xlsx',year+'-신입생.xlsx'],['promotion-template.xlsx',(year+1)+'-반배정표.xlsx']]) {
      const route='admin/'+file;
      assert.equal((await fetch(base+route)).status,401);
      for (const id of ['owner','home','lead','s001']) await call(id,route,undefined,403);
      const r=await send('admin',route);
      assert.equal(r.status,200);
      assert.equal(r.headers.get('content-type'),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      assert.ok(r.headers.get('content-disposition').endsWith("filename*=UTF-8''"+encodeURIComponent(filename)));
      assert.match(r.headers.get('cache-control'),/no-store/);
      assert.deepEqual(Buffer.from(await r.arrayBuffer()),require('node:fs').readFileSync(join(__dirname,file)));
    }
  });

  await t.test('최종 첨부 설정과 보고서 본문 선택, 중간 보고 연결과 외부 AI 전송 검토',async()=>{
    const student='s001',source='shared';
    await school('admin','roles',role('home',[room],[]));
    await school('admin','key',{key:'mock-school-key',provider:'solar'});
    const open=async(fileMode,steps=activity.steps)=>{
      const {id}=await school('owner','create',{...activity,fileMode,steps,students:[student]});
      return (await school('owner','program?id='+id)).steps;
    };
    const start=(activity,name,bytes,expected=200,id=randomUUID())=>call(student,'files/start',{activity,id,name,size:bytes.length},expected);
    const upload=async(activity,name,bytes)=>{
      const id=randomUUID();
      await start(activity,name,bytes,200,id);
      for(let offset=0;offset<bytes.length;offset+=61440)
        await call(student,'files/chunk',{id,offset,content:bytes.subarray(offset,offset+61440).toString('base64')});
      return id;
    };
    const submit=(activity,attachments,fields={},expected=200)=>call(student,'record',
      {activity,version:0,status:'submitted',attachments,...fields},expected);
    const approve=activity=>call('owner','review',{activity,student,version:1,status:'approved',feedback:''});
    const copy=(id,who='home',expected=200)=>school(who,'report-text',{student,id},expected);
    const pdf=require('node:child_process').execFileSync('/usr/bin/python3',['-I','-B','-c',`
from reportlab.pdfgen.canvas import Canvas
import sys
c=Canvas(sys.stdout.buffer)
c.drawString(80,650,'sensor trial 01 010-0000-0000')
c.showPage()
c.drawString(80,650,'excluded result on second page')
c.save()`]);
    const hwpx=require('node:child_process').execFileSync('/usr/bin/python3',['-I','-B','-c',`
import io,sys,zipfile
buf=io.BytesIO()
with zipfile.ZipFile(buf,'w') as z:
    z.writestr('mimetype','application/hwp+zip')
    z.writestr('Preview/PrvText.txt','무관한 미리보기')
    for n,text in [(1,'최종 검증'),(0,'센서 설계 학생s001 학번 10101 010-0000-0000')]:
        z.writestr('Contents/section%d.xml'%n,('<hs:sec xmlns:hs="urn:sec" xmlns:hp="urn:hp"><hp:p><hp:run><hp:t>'+text+'</hp:t></hp:run></hp:p></hs:sec>').encode())
sys.stdout.buffer.write(buf.getvalue())`]);
    const [{activity:plain}]=await open('none',[activity.steps[1]]);
    await start(plain,'자료.pdf',pdf,403);
    await submit(plain,[],{doing:'진행',learning:'수정'});
    const [{activity:mid},{activity:last}]=await open('required');
    const current=(await get(student)).activities;
    assert.equal(current.find(a=>a.id===mid).fileMode,'progress');
    assert.equal(current.find(a=>a.id===last).fileMode,'required');
    await start(mid,'작업.hwpx',hwpx,403);
    await submit(last,[],{doing:'진행',learning:'수정'},400);
    const doc=await upload(last,'이름을노출하지않기.hwpx',hwpx);
    await submit(mid,[doc],{},403);
    await submit(mid,[],{doing:'초기 가설',learning:'실험 조건 변경'});
    await approve(mid);
    const broken=await upload(last,'손상.pdf',Buffer.from('%PDF-1.7 invalid'));
    const photo=await upload(last,'사진.png',Buffer.from('89504e470d0a1a0a','hex'));
    await submit(last,[doc,broken,photo]);
    await copy(doc,'home',404);
    await approve(last);
    for (const who of ['owner','lead','s001','admin']) await copy(doc,who,403);
    await copy(photo,'home',404);
    await copy(broken,'home',422);
    const result=await copy(doc);
    assert.equal((await copy(doc)).proof,result.proof);
    assert.match(result.chunks[0].text,/센서 설계/);
    assert.match(result.chunks[1].text,/최종 검증/);
    assert.doesNotMatch(JSON.stringify(result),/s001|010-0000|10101|무관한/);
    const selection={id:doc,proof:result.proof,parts:[0,1]};
    const item={area,reportIds:[last,mid],observationIds:[],documents:[selection]};
    const params={source,student,items:[item]};
    const proof=(await school('home','preview-batch',params)).items[0];
    assert.equal(proof.documents,1);
    assert.match(proof.prompt,/초기 가설.*실험 조건 변경.*센서 설계.*최종 검증/s);
    assert.doesNotMatch(proof.prompt,/s001|010-0000|10101|이름을노출|무관한/);
    const preview=(extra,status)=>school('home','preview',{source,student,...item,...extra},status);
    await preview({documents:[],reportIds:[last]},409);
    await preview({reportIds:[mid]},409);
    await preview({area:'진로활동'},409);
    await preview({documents:[{...selection,proof:'expired'}]},409);
    await preview({documents:[{...selection,parts:[2]}]},400);
    const request={...params,confirm:true,items:[{...item,hash:proof.hash}]};
    await school('home','generate-batch',{...request,items:[{...request.items[0],documents:[{...selection,parts:[0]}]}]},409);
    const {id}=await school('home','generate-batch',request,202);
    assert.equal((await school('home','job?id='+id)).items[0].text,'solar');
    await school('admin','roles',role('home',[],[],{home:[room],lead:[]}));
    await copy(doc,'home',403);
    await school('home','generate-batch',request,403);
    await school('admin','roles',role('home',[room],[]));
    await school('owner','trash',{kind:'program',id:current.find(a=>a.id===last).program});
    await copy(doc,'home',404);
    const [single]=await open('optional',[activity.steps[1]]);
    assert.equal(single.fileMode,'optional');
    const singleId=await upload(single.activity,'결과.PDF',pdf);
    const txtId=await upload(single.activity,'영어 학습.TXT',Buffer.from('\ufeff참여 현황\r\n[활동 01] 영어 읽기 010-0000-0000\r\n[활동 02] 제외할 글'));
    const binaryId=await upload(single.activity,'잘못된.txt',Buffer.from([0x41,0,0x42]));
    const badTextId=await upload(single.activity,'인코딩.txt',Buffer.from([0xb1,0xe8]));
    await submit(single.activity,[singleId,txtId,binaryId,badTextId]);
    await copy(txtId,'home',404);
    await approve(single.activity);
    await copy(txtId,'owner',403);
    await copy(binaryId,'home',422);
    await copy(badTextId,'home',422);
    const txt=await copy(txtId);
    assert.equal(txt.chunks.length,3);
    assert.match(txt.chunks[1].text,/영어 읽기/);
    assert.doesNotMatch(JSON.stringify(txt),/010-0000/);
    const textOnly=await preview({reportIds:[single.activity],documents:[{id:txtId,proof:txt.proof,parts:[1]}]},200);
    assert.match(textOnly.prompt,/영어 읽기/);
    assert.doesNotMatch(textOnly.prompt,/제외할 글|010-0000/);
    const extracted=await copy(singleId);
    assert.equal(extracted.chunks.length,2);
    assert.doesNotMatch(extracted.chunks[0].text,/010-0000/);
    const pdfProof=await preview({reportIds:[single.activity],documents:[{id:singleId,proof:extracted.proof,parts:[0]}]},200);
    assert.match(pdfProof.prompt,/sensor trial/);
    assert.doesNotMatch(pdfProof.prompt,/excluded result/);
    await school('admin','roles',role('home',[],[],{home:[room],lead:[]}));
    await school('admin','key',{remove:true});
  });

  await t.test('관리자 전용 신입생 발급, 가나다순·동명이인 순번과 중복·변경 방지',async()=>{
    const place=(op,data={},status=200)=>call('admin','admin/placement',{op,...data},status);
    for (const id of ['owner','s001','lead']) await call(id,'admin/placement',{op:'status'},403);
    const csv='이름,반,번호,연락처\n하가상,1,23,\n가가상,2,05,\n가가상,1,27,010-0000-0000';
    await place('preview-admit',{csv:csv+'\n새가상,2,5,'},400);
    const batch=await place('preview-admit',{csv});
    assert.deepEqual(batch.rows.map(s=>[s.id,s.name,s.room]),[[year+'001','가가상',1],[year+'002','가가상',2],[year+'003','하가상',1]]);
    assert.ok(batch.rows.every(s=>!s.phone&&!s.password));
    await place('admit',{csv:csv.replace('하가상','나가상'),token:batch.token},409);
    const {issued}=await place('admit',{csv,token:batch.token});
    assert.equal(issued.length,3);
    assert.ok(issued.every(s=>s.password.length===8));
    assert.equal(db.prepare('SELECT must_change_password FROM accounts WHERE id=?').get(year+'001').must_change_password,1);
    await place('admit',{csv,token:batch.token},400);
    const next=await place('preview-admit',{csv:'반,번호,이름\n3,1,가가상'});
    assert.equal(next.rows[0].id,year+'004');
  });

  await t.test('학년별 반배정 검토와 마감, 기록·교과목 보존 및 이전 학년도 접근 분리',async()=>{
    const place=(op,data={},status=200)=>call('admin','admin/placement',{op,...data},status);
    const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n;
    const oldHash=db.prepare("SELECT hash FROM accounts WHERE id='s001'").get().hash;
    await addAccount(db,'grad','졸업가상','student',['3-1'],password,false,{number:1});
    db.exec("INSERT INTO student_profiles VALUES ('s001',1,''),('s002',1,''),('s003',1,''),('peer',2,'');"+
      "INSERT INTO teacher_subjects VALUES('owner','과학');");
    const header='이전 학년,이전 반,이전 번호,성명,새 학년,새 반,새 번호\n';
    const row='1,1,01,학생s001,2,2,12';
    const csv=header+row;
    const confirm=String(year+1);
    for (const bad of [row.replace('학생s001','다른학생'),row.replace('2,2,12','3,1,12'),row.replace('2,2,12','2,3,12'),
      row+'\n'+row,row+'\n1,2,1,학생s002,2,2,12']) await place('preview',{csv:header+bad},400);
    const save=async csv=>place('save',{csv,token:(await place('preview',{csv})).token});
    const before=await place('status');
    assert.equal(before.graduating,1);
    const part=await save(csv);
    assert.equal(part.ready,1);
    assert.equal(part.canClose,false);
    assert.deepEqual((await get('s001')).rooms,['1학년 1반']);
    await place('close',{token:part.token,confirm},409);
    await place('clear',{token:before.token},409);
    await place('preview',{csv:header+'1,2,1,학생s002,2,2,12'},400);
    const cleared=await place('clear',{token:part.token});
    assert.equal(cleared.ready,0);
    await save(csv);
    const rest=header+'1,2,1,학생s002,2,2,13\n1,1,2,같은 반 학생,2,1,1\n2,1,1,학생s003,3,1,1\n'+
      '1,1,27,가가상,2,1,2\n1,2,5,가가상,2,1,3\n1,1,23,하가상,2,1,4';
    const full=await save(rest);
    assert.equal(full.ready,7);
    assert.ok(full.canClose);
    await place('close',{token:full.token,confirm:String(year)},400);
    db.exec("UPDATE student_profiles SET number=7 WHERE account='s002'");
    await place('close',{token:full.token,confirm},409);
    assert.equal((await place('status')).missing,1);
    db.exec("UPDATE student_profiles SET number=1 WHERE account='s002'");
    const swap=await save(header+row.replace(',12',',13')+'\n1,2,1,학생s002,2,2,12');
    const totals=['records','assignment_files','observations','activities','programs'].map(count);
    const sections=count('student_sections')+count('section_history');
    assert.ok(sections>0 && totals.every(x=>x>0));
    await place('close',{token:full.token,confirm},409);
    const result=await place('close',{token:swap.token,confirm});
    assert.deepEqual(result,{year:year+1,placed:7,graduated:1});
    assert.deepEqual(['records','assignment_files','observations','activities','programs'].map(count),totals);
    assert.equal(count('archived_sections'),sections);
    for (const t of ['active_activities','active_programs','student_sections','section_history','staff_roles','sessions','next_placements'])
      assert.equal(count(t),0,t);
    assert.equal(db.prepare("SELECT hash FROM accounts WHERE id='s001'").get().hash,oldHash);
    assert.equal(db.prepare('SELECT phone FROM student_profiles WHERE account=?').get(year+'001').phone,'010-0000-0000');
    assert.equal(db.prepare("SELECT number FROM class_history WHERE account='s001'").get().number,1);
    assert.equal(db.prepare("SELECT subject FROM teacher_subjects WHERE account='owner'").get().subject,'과학');
    await call('owner','workspace',undefined,401);
    await call('admin','login',{id:'grad',password},401);
    for(const id of ['s001','admin','owner','home']) {
      const r=await send(id,'login',{id,password});
      assert.equal(r.status,200);
      cookies[id]=r.headers.get('set-cookie').split(';')[0];
    }
    const s=await get('s001');
    assert.deepEqual(s.rooms,['2학년 2반']);
    assert.equal(s.profile.number,13);
    assert.deepEqual(s.records,[]);
    assert.equal((await school('owner','search',{q:'20213'}))[0].id,'s001');
    const initial=await school('admin','usage');
    assert.equal(initial.totals.students,7);
    assert.equal(initial.totals.participants+initial.totals.participations+initial.totals.organizers,0);
    assert.deepEqual(initial.rounds,{class:0,progress:0,final:0});
    const {totals:current}=(await overview('admin')).dashboard;
    assert.equal(current.students,7);
    assert.equal(current.reports,0);
    await school('admin','roles',role('home',['2학년 2반'],[]));
    const annual=await school('home','annual',{student:'s001'});
    for (const k of ['reports','programs','observations','sections']) assert.deepEqual(annual[k],[]);
    await school('owner','program?id='+pid,undefined,404);
    const next=await place('status');
    const newRows=next.rows.filter(r=>!r.graduating).map((s,i)=>[s.grade,s.num,s.number,s.name,3,1,i+1].join(','));
    const nextFull=await save(header+newRows.join('\n'));
    await place('close',{token:nextFull.token,confirm:String(year+2)});
    assert.equal(count('annual_closures'),2);
    assert.equal(db.prepare("SELECT count(*) n FROM class_history WHERE account='s001'").get().n,2);
    assert.equal(db.prepare("SELECT room FROM memberships WHERE account='s001'").get().room,'3학년 1반');
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
  });
});


test('기존 6형식의 저장 문장을 보존하면서 배정·이력·일정 기능을 추가한다',async()=>{
  const prev=process.env.RECORDBOOK_DATA_DIR,dir=mkdtempSync(join(tmpdir(),'section-upgrade-'));
  process.env.RECORDBOOK_DATA_DIR = require('node:path').join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE = require('node:path').join(dir,'vault','database.key');
  require('./storage').init();
  let db;
  try {
    db=openDatabase();
    db.exec(`DROP VIEW active_programs; DROP VIEW active_activities;
      DROP TABLE trashed_programs; DROP TABLE trashed_classwork;
      DROP TABLE candidates; DROP TABLE recruitments; DROP TABLE planner_preferences; DROP TABLE notification_reads;
      DROP TABLE student_area_choices;
      DROP TABLE section_history;
      PRAGMA user_version=6;
      INSERT INTO accounts VALUES('staff','담임','teacher','test-only',0),('child','학생','student','test-only',0);
      INSERT INTO memberships VALUES('child','1학년 1반');
      INSERT INTO staff_roles VALUES('staff','home','1학년 1반');
      INSERT INTO student_sections VALUES('child','자율활동','기존 문장','staff','2027-03-01T01:00:00Z',4);`);
    const prior=db.prepare('SELECT * FROM student_sections').get();
    db.close();db=openDatabase();
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,19);
    assert.deepEqual(db.prepare('SELECT * FROM student_sections').get(),prior);
    assert.equal(db.prepare('SELECT count(*) n FROM section_history').get().n,0);
    require('./programs').write(db,{role:'teacher',id:'staff'},'section',{student:'child',area:'자율활동',body:'새 문장',version:4});
    db.close();db=openDatabase();
    assert.deepEqual(db.prepare('SELECT * FROM section_history').get(),prior);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {
    if(db?.open)db.close();
    if(prev===undefined)delete process.env.RECORDBOOK_DATA_DIR;else process.env.RECORDBOOK_DATA_DIR=prev;
    rmSync(dir,{recursive:true,force:true});
  }
});

test('7형식에서 기존 보고서는 유지하고 미시작 모집의 자동 선발은 후보로 이관한다',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'launch-upgrade-'));
  const previous={...process.env};
  let db;
  t.after(()=>{
    if(db?.open)db.close();
    for (const key of ['RECORDBOOK_DATA_DIR','RECORDBOOK_DB_KEY_FILE']) {
      if (previous[key]===undefined) delete process.env[key];
      else process.env[key]=previous[key];
    }
    rmSync(dir,{recursive:true,force:true});
  });
  process.env.RECORDBOOK_DATA_DIR=join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE=join(dir,'vault','database.key');
  require('./storage').init();
  db=openDatabase();
  db.exec(`DROP VIEW active_programs; DROP VIEW active_activities;
    DROP TABLE trashed_programs; DROP TABLE trashed_classwork; DROP TABLE planner_preferences;
    DROP TABLE notification_reads; DROP TABLE candidates; DROP TABLE recruitments;
    PRAGMA user_version=7;
    INSERT INTO accounts VALUES ('staff','교사','teacher','dummy',0),('pupil','학생','student','dummy',0);
    INSERT INTO memberships VALUES ('pupil','1학년 1반');`);
  for (const id of ['running','new']) {
    db.prepare(`INSERT INTO programs VALUES (?,'staff',?,'자율활동','','2027-04-01','안내',0,'first',30,
      '2027-03-30T09:00','2027-03-01T01:00:00Z')`).run(id,id);
    db.prepare(`INSERT INTO activities VALUES (?,'staff','전교',?,'자율활동','2027-04-01','안내','')`).run('step-'+id,id);
    db.prepare("INSERT INTO program_steps VALUES (?,?,1,'최종 보고','2027-05-01T09:00')").run('step-'+id,id);
    db.prepare("INSERT INTO participants VALUES (?,'pupil','accepted','2027-03-03T10:00:00Z')").run(id);
  }
  db.exec(`INSERT INTO records VALUES('step-running','pupil',1,'draft','보존할 원문','','','',NULL,'2027-04-01T06:00:00Z')`);
  db.close();db=openDatabase();
  assert.deepEqual(db.prepare('SELECT program FROM candidates').all(),[{program:'new'}]);
  assert.equal(db.prepare('SELECT doing FROM records').get().doing,'보존할 원문');
  const learner={id:'pupil',role:'student'};
  assert.deepEqual(require('./planner').snapshot(db,learner).rows.map(r=>r.program),['running']);
  db.close();db=openDatabase();
  assert.equal(db.pragma('user_version',{simple:true}),19);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
  assert.deepEqual(require('./programs').listPrograms(db,learner).map(p=>p.id),['running']);
});

test('가상 600명 중 400명 진급과 200명 졸업, 확정 도중 오류가 생기면 전체 복구',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'placement-size-'));
  const env=['RECORDBOOK_DATA_DIR','RECORDBOOK_DB_KEY_FILE'].map(k=>[k,process.env[k]]);
  process.env.RECORDBOOK_DATA_DIR=join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE=join(dir,'vault','database.key');
  let db;
  t.after(()=>{
    db?.close();
    rmSync(dir,{recursive:true,force:true});
    for (const [key,value] of env) {if (value===undefined) delete process.env[key]; else process.env[key]=value;}
  });
  require('./storage').init();
  db=openDatabase();
  const {processPlacement}=require('./placements');
  const place=data=>processPlacement(db,{id:'admin',role:'admin'},data,()=>{});
  const account=db.prepare("INSERT INTO accounts VALUES (?,?,?,'unused',0)");
  const room=db.prepare("INSERT INTO memberships VALUES (?,?)");
  const profile=db.prepare("INSERT INTO student_profiles VALUES (?,?,'')");
  const rows=['이전학년,이전반,이전번호,이름,새학년,새반,새번호'];
  db.transaction(()=>{
    account.run('admin','관리자','admin');
    for(let i=0;i<57;i++) {
      account.run('t'+i,'가상교사'+i,'teacher');
      room.run('t'+i,'1학년 1반');
    }
    for(let i=0;i<600;i++) {
      const g=Math.floor(i/200)+1,r=Math.floor(i%200/20)+1,n=i%20+1;
      const id='s'+i,name='가상학생'+n;
      account.run(id,name,'student');
      room.run(id,g+'학년 '+r+'반');
      profile.run(id,n);
      if(g<3) rows.push([g,r,n,name,g+1,11-r,21-n].join(','));
    }
  })();
  const csv=rows.join('\n'),preview=await place({op:'preview',csv});
  const state=await place({op:'save',csv,token:preview.token});
  assert.equal(state.ready,400);
  assert.equal(state.graduating,200);
  const close={op:'close',confirm:String(state.year+1),token:state.token};
  db.exec("CREATE TRIGGER abort_switch BEFORE UPDATE OF year ON school_settings BEGIN SELECT RAISE(ABORT,'cancel switch'); END");
  await assert.rejects(place(close),/cancel switch/);
  assert.equal((await place({op:'status'})).token,state.token);
  assert.equal(db.prepare('SELECT count(*) n FROM memberships').get().n,657);
  assert.equal(db.prepare('SELECT count(*) n FROM annual_closures').get().n,0);
  db.exec('DROP TRIGGER abort_switch');
  assert.deepEqual(await place(close),{placed:400,graduated:200,year:state.year+1});
  assert.equal(db.prepare('SELECT count(*) n FROM class_history').get().n,657);
  assert.equal(db.prepare('SELECT count(*) n FROM memberships').get().n,400);
  assert.equal((await place({op:'status'})).rows.length,400);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('학년도 시작·종료, 최초 코드, 동명이인 연결, 3년 보관과 만료 후 파기', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'yearly-'));
  const env={...process.env};process.env.RECORDBOOK_DATA_DIR=join(dir,'data');process.env.RECORDBOOK_DB_KEY_FILE=join(dir,'vault','key');
  require('./storage').init();
  const db=openDatabase();
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});for(const k of ['RECORDBOOK_DATA_DIR','RECORDBOOK_DB_KEY_FILE'])if(env[k])process.env[k]=env[k];else delete process.env[k];});
  const cycle=require('./year-cycle'),admin={role:'admin',id:'admin'},user={role:'student',id:'2027001'};
  db.prepare("INSERT INTO accounts VALUES('admin','관리자','admin',?,0)").run(await passwordHash(randomUUID()));
  const first={year:2027,counts:[1,1,1],excluded:0,teachers:[{name:'가상교사',subject:'국어',lead:[1],home:[[1,1]]}],
    students:[{grade:1,room:1,number:2,name:'가학생'},{grade:1,room:1,number:1,name:'가학생'},{grade:3,room:1,number:8,name:'나학생'}]};
  const act=cycle.manager(db),func=()=>{};
  await assert.rejects(act(user,{op:'tickets'},func,'s'),{status:403});
  const plan=cycle.plan(db,first);
  assert.deepEqual(plan.rows.map(r=>[r.id,r.number]),[['t2027001',undefined],['2027001',1],['2027002',2],[String(first.year-2)+'001',8]]);
  const start={confirm:'2027학년도 시작',token:plan.token,password:randomUUID()};
  await assert.rejects(cycle.apply(db,admin,first,{...start,token:'changed'},func),{status:409});
  await assert.rejects(cycle.apply(db,admin,first,start,()=>{throw Error('expired')}),/expired/);
  assert.equal(cycle.dashboard(db).students,0);
  await cycle.apply(db,admin,first,start,func);
  assert.throws(()=>cycle.plan(db,first),{status:409});
  const tickets=(await act(admin,{op:'tickets'},func,'a')).rows;
  assert.equal(tickets.length,4);assert.equal(new Set(tickets.map(x=>x.secret)).size,4);
  const s=tickets.find(x=>x.id===user.id);
  assert(!cycle.loginAllowed(db,s.id,''));assert(cycle.loginAllowed(db,s.id,s.secret));
  assert(!cycle.loginAllowed(db,s.id,tickets.find(t=>t.id!==s.id).secret));
  assert.equal(new Set(db.prepare("SELECT hash FROM accounts WHERE role!='admin'").all().map(r=>r.hash)).size,4);
  db.prepare("INSERT INTO sessions VALUES ('tok',?,?)").run(user.id,Date.now()+30000);
  const personal=randomUUID();
  await require('./account-store').choosePassword(db,{...user,must_change_password:1},'tok',personal);
  assert.equal((await act(admin,{op:'tickets'},func,'a')).rows.length,3);
  db.exec(`INSERT INTO activities VALUES('work','t2027001','1학년 1반','첫 활동','자율활동','2027-05-05','','');
    INSERT INTO records VALUES('work','2027001',1,'approved','활동','학습','','피드백','t2027001','2027-05-05');
    INSERT INTO observations VALUES('obs','2027001','t2027001','자율활동','2027-05-01','관찰','2027-05-05');
    INSERT INTO student_sections VALUES('2027001','자율활동','문장','t2027001','2027-05-05',1);
    INSERT INTO assignment_files VALUES('file','work','2027001','과제.pdf',1,'application/pdf',1,'digest',1,0);
    INSERT INTO assignment_chunks VALUES('file',0,x'01');`);
  await addAccount(db,'former','전임 교사','teacher',['1-1'],randomUUID());
  db.prepare("INSERT INTO staff_roles VALUES('former','home','1학년 1반')").run();
  const end={op:'end',confirm:'2027학년도 종료',token:cycle.dashboard(db).token};
  await assert.rejects(act(user,end,func,'s'),{status:403});
  await assert.rejects(act(admin,{...end,confirm:'2026학년도 종료'},func,'a'),{status:409});
  await act(admin,end,func,'a');
  assert(cycle.waiting(db));assert.equal(cycle.dashboard(db).students,0);
  const arc=(await act(admin,{op:'archive',year:2027},func,'a')).rows;
  assert.equal(arc.length,3);assert(arc.every(r=>r.name==='가학생'&&r.number===1));
  const old=cycle.dashboard(db).archives[0];
  assert.equal(+old.until.slice(0,4),+old.closed.slice(0,4)+3);
  const erase={op:'erase',confirm:'2027학년도 영구 파기',year:2027,closed:old.closed};
  await assert.rejects(act(admin,erase,func,'a'),{status:409});
  const next={...first,year:2028,students:first.students.slice(0,2).map(s=>({...s,grade:2}))};
  assert.equal(cycle.plan(db,next).rows.filter(r=>r.ambiguous&&!r.id).length,2);
  assert.throws(()=>cycle.plan(db,next,{s0:'2027001',s1:'2027001'}),{status:409});
  const links={s0:'2027002',s1:'2027001'},matched=cycle.plan(db,next,links);
  assert.deepEqual(matched.absent.filter(a=>a.role==='teacher').map(a=>a.id),['former']);
  await cycle.apply(db,admin,next,{links,token:matched.token,confirm:'2028학년도 시작'},func);
  assert(!cycle.waiting(db));assert.equal(cycle.dashboard(db).students,2);
  const previous=require('./access-control').summary(db,'former');
  assert(previous.paused && previous.counts.duty_history && previous.counts.year_names);
  assert(!previous.rooms.length&&!previous.duties.length);
  assert.throws(()=>require('./access-control').lifecycle(db,'admin',{action:'delete',id:'former',confirm:'former',revision:previous.revision}),{status:409});
  assert.equal(db.prepare('SELECT number FROM student_profiles WHERE account=?').get(user.id).number,2);
  assert(await require('./account-store').matchesPassword(personal,db.prepare('SELECT hash FROM accounts WHERE id=?').get(user.id).hash));
  const programs=require('./programs'),teacher={role:'teacher',id:'t2027001'};
  const prior=()=>programs.priorRecord(db,teacher,user.id,2027);
  await t.test('진급한 동명이인 구분, 현 담임의 읽기 전용 열람과 담당 변경',()=>{
    assert.throws(prior,{status:403});
    const assign=db.prepare("INSERT INTO staff_roles VALUES(?,'home','2학년 1반')");
    assign.run(teacher.id);
    for(const [activity,status,area] of [['draft','draft','자율활동'],['deleted','approved','자율활동'],['subject','approved','교과세특']]){
      db.prepare("INSERT INTO activities VALUES(?,'t2027001','1학년 1반','제외 활동',?,'2027-05-05','','')").run(activity,area);
      db.prepare("INSERT INTO records VALUES(?,'2027001',1,?,'제외','','','',NULL,'2027-05-05')").run(activity,status);
      db.prepare("INSERT INTO closed_entries VALUES('activity',?,2027)").run(activity);
    }
    db.prepare("INSERT INTO trashed_classwork VALUES('deleted','2027-06-01')").run();
    const record=prior();
    assert.deepEqual([record.term.room,record.term.number],['1학년 1반',1]);
    assert.deepEqual(record.reports.map(r=>[r.doing,r.feedback,r.attachments[0]?.id]),[['활동','피드백','file']]);
    assert.deepEqual(record.observations.map(r=>r.body),['관찰']);
    assert.deepEqual(record.sections.map(r=>r.body),['문장']);
    assert.deepEqual(programs.priorRecord(db,teacher,'2027002',2027).reports,[]);
    assert.throws(()=>programs.priorRecord(db,user,user.id,2027),{status:403});
    assert.throws(()=>programs.priorRecord(db,teacher,user.id,2028),{status:404});
    assert.throws(()=>programs.write(db,teacher,'section',{student:user.id,year:2027,area:'자율활동',body:'변경',version:0}),{status:409});
    assert.throws(()=>programs.write(db,teacher,'observation',{student:user.id,observation:'obs',area:'자율활동',day:'2028-05-05',body:'변경',version:1}),{status:404});
    const current=programs.annual(db,teacher,user.id);
    assert.deepEqual([current.reports,current.observations,current.sections],[[],[],[]]);
    db.prepare("DELETE FROM staff_roles WHERE teacher=? AND kind='home' AND scope='2학년 1반'").run(teacher.id);
    assert.throws(prior,{status:403});
    assign.run(teacher.id);
    assert.deepEqual(prior().sections,record.sections);
  });
  db.prepare("UPDATE annual_closures SET closed='2010-01-01T00:00:00.000Z'").run();
  assert.throws(prior,{status:404});
  await assert.rejects(act(admin,{op:'archive',year:2027},func,'a'),{status:409});
  await act(admin,{...erase,closed:'2010-01-01T00:00:00.000Z'},func,'a');
  for(const table of ['records','observations','assignment_files','assignment_chunks','year_names','archived_sections','closed_entries','activities'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0,table);
  assert.equal(cycle.dashboard(db).students,2);assert.deepEqual(db.pragma('foreign_key_check'),[]);
});

test('교과 수업반의 독립 명단, 학년 조회, 교과세특 작성과 인계',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'recordbook-school-'));
  process.env.RECORDBOOK_DATA_DIR = require('node:path').join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE = require('node:path').join(dir,'vault','database.key');
  require('./storage').init();
  const db=openDatabase(),password='scoped-test-password';
  let server;
  t.after(async()=>{
    if(server && server.exitCode===null) { const stopped=once(server,'exit'); server.kill(); await stopped; }
    db.close(); rmSync(dir,{recursive:true,force:true});
  });
  db.prepare('INSERT INTO accounts(id,name,role,hash,must_change_password) VALUES (?,?,?,?,0)')
    .run('admin','관리자','admin',await passwordHash(password));
  const year=Math.max(2027,new Date().getFullYear()+1);
  db.prepare('UPDATE school_settings SET year=?').run(year);
  for(const id of ['owner','home','lead','other'])await addAccount(db,id,id==='owner'?'예시교사':id,'teacher',[],password);
  for(const [id,name,room] of [['s001','가상일','2-3'],['s002','가상이','2-5'],['s003','가상삼','2-1']])
    await addAccount(db,id,name,'student',[room],password,false,{number:1});
  db.exec("INSERT INTO staff_roles VALUES ('home','home','2학년 3반'),('owner','home','2학년 5반'),('lead','lead','2'),('other','lead','1')");
  // This process has no network path to AI providers, including on failure.
  const mock=String.raw`globalThis.fetch=async(url,o)=>{
    const body=JSON.parse(o.body);
    if (o.body.includes('강제 실패 예시')) throw Error();
    if (o.redirect!=='error'|| /s001|010-0000|무관한|미확정/.test(o.body)||!o.body.includes('설계')) throw Error();
    if(url==='https://api.upstage.ai/v1/chat/completions'&&o.headers.Authorization==='Bearer mock-school-key'&&body.messages)
      return Response.json({choices:[{message:{content:'solar'}}]});
    throw Error();
  }`;
  server=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(mock),'server.js'],{
    cwd:__dirname,env:{...process.env,RECORDBOOK_MODE:'shared',PORT:'0'},stdio:['ignore','pipe','inherit']});
  const base=(await once(server.stdout,'data'))[0].toString().match(/http:\/\/[^\s]+/)[0]+'api/';
  const cookies={};
  for (const id of ['admin','owner','home','lead','other','s001','s002','s003']) {
    const res=await fetch(base+'login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,password})});
    assert.equal(res.status,200);
    cookies[id]=res.headers.get('set-cookie').split(';')[0];
  }
  const send=(id,route,data)=>fetch(base+route,{method:data?'POST':'GET',
    headers:{cookie:cookies[id],'content-type':'application/json'},body:data?JSON.stringify(data):undefined});
  async function call(id,route,data,expected=200) {
    const r=await send(id,route,data),text=await r.text();
    assert.equal(r.status,expected,id+' '+route+' '+text.slice(0,160));
    return r.headers.get('content-type').includes('json')?JSON.parse(text):text;
  }
  const school=(id,op,...p)=>call(id,'school/'+op,...p);
  const get=id=>call(id,'workspace');

  const files=JSON.parse(require('node:child_process').execFileSync('/usr/bin/python3',['-I','-B','-c',String.raw`
import io,zipfile,sys,base64,json
from xml.sax.saxutils import escape
year=int(sys.argv[1])
def book(rows):
    b=io.BytesIO()
    with zipfile.ZipFile(b,'w') as f:
        f.writestr('xl/workbook.xml','<workbook xmlns:r="urn:rel"><sheets><sheet r:id="sheet"/></sheets></workbook>')
        f.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="sheet" Target="worksheets/sheet1.xml"/></Relationships>')
        def cells(i,row):
            return ''.join('<c t="inlineStr" r="%s%s"><is><t>%s</t></is></c>'%(chr(65+j),i,escape(str(t))) for j,t in enumerate(row) if t!='')
        f.writestr('xl/worksheets/sheet1.xml','<worksheet><sheetData>'+''.join('<row>'+cells(i,row)+'</row>' for i,row in enumerate(rows,1))+'</sheetData></worksheet>')
    return b.getvalue()
schedule=book([[str(year)+'학년도 2학기 시간표'],[],['학반','','1-1','','2-1','2-3','2-5'],
    ['월',1,'창체','L','기하1','','공강'],['','','','','예시교사'],
    ['수',3,'','L','기하1'],['','','','','예시교사'],
    ['목',2,'','','과학','문학'],['','','','','home','lead'],
    ['금',1,'','','과학','문학'],['','','','','home','lead'],
    ['금',2,'','','체육'],['','','','','교사미등록']])
roster=book([['학년도','학년','반','번호','성명'],[year,2,3,1,'가상일'],[year,2,5,1,'가상이'],[year,2,'','','']])
bundle=io.BytesIO()
with zipfile.ZipFile(bundle,'w') as z:
    z.writestr('기하L_1.xlsx',roster)
    z.writestr('기하L.xlsx',roster)
print(json.dumps([base64.b64encode(b).decode() for b in [schedule,bundle.getvalue()]]))
`,String(year)])).map(s=>Buffer.from(s,'base64'));
  const admin=(data,expected)=>call('admin','admin/courses',data,expected);
  const upload=async(kind,items,expected=200)=>{
    const {job}=await admin({op:'begin',kind,sizes:items.map(f=>f.length)});
    for(const [index,file] of items.entries()){
      for(let offset=0;offset<file.length;offset+=1024)await admin({op:'part',job,index,offset,chunk:file.subarray(offset,offset+1024).toString('base64')});
    }
    return admin({op:'finish',job},expected);
  };
  const apply=(plan,classes,expected=200,handoffs=[])=>upload('save',[Buffer.from(JSON.stringify({term:2,year,confirm:true,token:plan.token,classes,handoffs}))],expected);
  const list=()=>admin({op:'list'});
  await call('lead','admin/courses',{op:'list'},403);
  await school('s001','courses',undefined,403);
  const alone=await upload('files',files.slice(0,1));
  assert.deepEqual(alone.skipped,[{grade:2,band:'L',count:1}]);
  assert.equal(alone.incoming.length,3);
  const science=alone.incoming.find(c=>c.code==='원반2-1'&&c.subject==='과학');
  assert.deepEqual(science.students,['s003']);
  assert.equal(science.slots,'목2 금1');
  assert.equal(science.teacher,'home');
  assert.equal(alone.incoming.find(c=>c.subject==='체육').teacher,'');
  const mixed=require('./courses').match(db,{role:'admin'},{year,term:2,classes:[
    {...science,id:undefined,matched:true,rawTeacher:'home',rows:[],groups:['L']}]});
  assert.deepEqual(mixed.incoming[0].candidate,['s003']);
  assert.deepEqual(mixed.incoming[0].students,[]);
  const plan=await upload('files',files);
  assert.equal(plan.incoming.length,4);
  assert.deepEqual(plan.incoming.find(c=>c.code==='원반2-3').students,['s001']);
  assert.equal(plan.duplicates,1);
  const [item]=plan.incoming;
  assert.equal(item.location,'2-1');
  assert.equal(item.code,'L1');
  assert.equal(item.teacher,'owner');
  assert.equal(item.slots,'월1 수3');
  assert.deepEqual(item.students,['s001','s002']);
  assert.equal((await list()).classes.length,0);
  await apply(plan,[item,{...item,code:'B'}],409);
  assert.equal((await list()).classes.length,0);
  await apply(plan,[item,{...item,code:'M',slots:'금2',students:['s003']}]);
  await apply(plan,[item],409);
  const [c]=(await school('owner','courses')).classes;
  assert.equal((await school('lead','courses')).classes.length,0);
  assert.deepEqual(c.students.map(a=>a.room),[3,5]);
  assert.deepEqual((await get('owner')).roles.home,['2학년 5반']);
  const scope={course:c.id,student:'s001'},req={course:c.id,revision:c.revision,title:'설계',day:year+'-04-02',guide:'탐구',steps:[{deadline:year+'-06-03T16:00'}]};
  await school('owner','course-request',{...req,students:['s003']},400);
  await school('lead','course-request',req,403);
  const reportIds=[], textId=randomUUID();
  for(const title of ['설계','수정']){
    const {id}=await school('owner','course-request',{...req,title});
    const p=await school('owner','program?id='+id),activity=p.steps[0].activity;
    assert.equal(p.program.course,c.id);
    assert.deepEqual(p.students.map(s=>s.id).sort(),item.students);
    assert.equal((await get('s003')).activities.length,0);
    assert.ok((await get('s002')).activities.some(a=>a.id===activity));
    await school('owner','participants',{program:id,action:'remove',students:['s001']},403);
    await school('lead','participants',{program:id,action:'remove',students:['s001']},404);
    await school('lead','schedule',{program:id},404);
    await school('lead','change-questions',{program:id,activity},404);
    await school('lead','trash',{kind:'program',id},404);
    await school('lead','program?id='+id,undefined,404);
    const attachments=[];
    if(title==='수정'){
      const bytes=Buffer.from('\ufeff[활동 01] 원문과 교사 의견\n[활동 02] 선택 제외 구간');
      await call('s001','files/start',{activity,id:textId,name:'학기말.txt',size:bytes.length});
      await call('s001','files/chunk',{id:textId,offset:0,content:bytes.toString('base64')});
      attachments.push(textId);
    }
    await call('s001','record',{activity,status:'submitted',version:0,doing:'설계와 탐구',learning:'가설을 고침',attachments});
    const review={activity,student:'s001',version:1,status:'approved',feedback:'풀이를 비교함'};
    await call('lead','review',review,404);
    await school('lead','revise',{...review,doing:'변경'},403);
    await school('home','report',{activity,student:'s001'},404);
    await call('owner','review',review);
    reportIds.push(activity);
  }
  assert.equal((await school('home','annual',{student:'s001'})).reports.length,0);
  assert.equal((await school('owner','annual',{student:'s002'})).programs.length,0);
  assert.equal((await school('lead','roster?room='+encodeURIComponent('2학년 전체')))[0].programs,0);
  assert.doesNotMatch(await school('home','download',{student:'s001',room:'2학년 3반',kind:'reports'}),/설계와 탐구/);
  for(const who of ['home','lead','other','s001'])for(const op of ['course-evidence','course-export','course-save'])
    await school(who,op,scope,403);
  for(const who of ['home','other','s001'])await school(who,'course-grade',scope,403);
  await school('owner','course-evidence',{...scope,student:'s003'},403);
  const evidence=await school('owner','course-evidence',scope);
  assert.equal(evidence.reports.length,2);
  await school('admin','key',{key:'mock-school-key',provider:'solar'});
  const request={...scope,area:'교과세특',source:'shared',reportIds};
  await school('lead','preview',request,403);
  await school('lead','generate',{...request,confirm:true},403);
  await school('owner','preview',{...request,area:'진로활동'},400);
  const doc=await school('owner','report-text',{student:'s001',id:textId});
  const combinedText=await school('owner','preview',{...request,documents:[{id:textId,proof:doc.proof,parts:[0]}]});
  assert.equal(combinedText.activities,2);
  assert.match(combinedText.prompt,/다른 사람이나 AI가 쓴 표현/);
  assert.match(combinedText.prompt,/읽기 속도만으로 독해력 향상을 단정하지/);
  assert.match(combinedText.prompt,/원문과 교사 의견/);
  assert.doesNotMatch(combinedText.prompt,/선택 제외 구간/);
  const preview=await school('owner','preview',request);
  assert.equal(preview.activities,2);
  assert.match(preview.prompt,/교과세특/);
  assert.equal(preview.limit,1500);
  await school('owner','course-save',{...scope,revision:c.revision,version:0,body:'가'.repeat(500)+'a'},400);
  assert.equal((await school('owner','course-evidence',scope)).history.length,0);
  // Exercise the paired limit under a rollback without changing the import fixture.
  db.exec('SAVEPOINT paired');
  try{
    const lessons=require('./courses'),staff={role:'teacher',id:'owner'};
    db.prepare("UPDATE courses SET subject='공통수학2' WHERE id=?").run(c.id);
    db.prepare("INSERT INTO courses VALUES('paired-one',?,1,2,'공통수학 1','A','2-3','화1','home',1)").run(year);
    db.prepare("INSERT INTO course_members VALUES('paired-one','s001')").run();
    const old={course:'paired-one',student:scope.student,revision:1};
    lessons.save(db,{id:'home',role:'teacher'},{...old,version:0,body:'이전 학기'});
    lessons.save(db,{id:'home',role:'teacher'},{...old,version:1,body:'가'.repeat(300)});
    assert.deepEqual(lessons.evidence(db,staff,scope).budget,{used:900,limit:600,paired:true});
    assert.throws(()=>lessons.save(db,staff,{...scope,revision:c.revision,version:0,body:'나'.repeat(201)}),/3바이트를 줄여/);
    assert.equal(lessons.save(db,staff,{...scope,revision:c.revision,version:0,body:'나'.repeat(200)}).version,1);
  }finally{db.exec('ROLLBACK TO paired; RELEASE paired');}
  const body='교사가 검토한 내용',record={...scope,revision:c.revision,body,version:0};
  await school('owner','course-save',record);
  await school('owner','course-save',record,409);
  const {id}=await school('owner','generate',{...request,confirm:true,hash:preview.hash},202);
  for(let i=0;i<30&&(await school('owner','job',{id})).state==='running';i++)await new Promise(r=>setTimeout(r,30));
  assert.equal((await school('owner','job',{id})).text,'solar');
  const grade=await school('lead','course-grade',scope);
  assert.equal(grade.classes.length,1);
  assert.equal(grade.classes[0].reports.length,2);
  assert.equal(grade.classes[0].tasks.length,2);
  assert.equal(grade.classes[0].tasks[0].guide,'탐구');
  await school('lead','create',{...req,category:'교과세특',mode:'direct',grade:2,capacity:1,students:['s001']},403);
  assert.equal(grade.classes[0].draft,'solar');
  assert.equal(grade.classes[0].body,body);
  assert.equal((await school('owner','course-export',scope)).rows[1].at(-1),body);
  const snapshot=()=>['records','assignment_files','course_notes','course_drafts'].map(table=>
    db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
  const original=snapshot();
  const initial=await list(),[prior,second]=initial.classes;
  await apply(initial,[{...prior,location:'2-8',slots:'목5',students:[...prior.students,'s003']},second]);
  assert.deepEqual(snapshot(),original);
  assert.equal((await get('s003')).activities.length,0);
  const current=await list(),[first,other]=current.classes;
  assert.equal(first.id,prior.id);
  await apply(current,[{...first,students:['s002']},other],409);
  await apply(current,[{...first,teacher:'home'},other],409);
  await apply(current,[{...first,teacher:'home'},other],200,[first.id]);
  assert.deepEqual(snapshot(),original);
  await school('owner','course-evidence',scope,403);
  await school('owner','job',{id},403);
  assert.equal((await school('home','course-evidence',scope)).history[0].body,body);
  assert.equal((await school('home','annual',{student:'s001'})).reports.length,0);
  db.prepare("DELETE FROM staff_roles WHERE teacher='lead'").run();
  await school('lead','course-grade',scope,403);
  const cycle=require('./year-cycle'),adminUser={id:'admin',role:'admin'};
  cycle.endYear(db,adminUser,{token:cycle.dashboard(db).token,confirm:year+'학년도 종료'});
  assert.equal(require('./courses').list(db,adminUser).classes.length,0);
  assert.throws(()=>require('./courses').evidence(db,{id:'home',role:'teacher'},scope),{status:403});
  const archive=await cycle.manager(db)(adminUser,{op:'archive',year},()=>{},'test');
  assert.ok(archive.rows.some(r=>r.kind==='교과세특'&&r.body===body));
  assert.equal(db.pragma('foreign_key_check').length,0);
});

test('시험 로그인과 외부 AI를 따로 허용하고 운영 키·세션과 분리한다',async t=>{
  const fs=require('node:fs'),store=require('./storage');
  const dir=mkdtempSync(join(tmpdir(),'trial-ai-')),data=join(dir,'data'),trial=join(data,'pilot');
  const prev={...process.env};
  let server,db,school;
  async function stop(){
    if(server&&server.exitCode===null){const done=once(server,'exit');server.kill();await done;}
  }
  t.after(async()=>{
    await stop();db?.close();school?.close();
    for(const k of ['RECORDBOOK_DATA_DIR','RECORDBOOK_DB_KEY_FILE']) {
      if(prev[k]===undefined)delete process.env[k];else process.env[k]=prev[k];
    }
    rmSync(dir,{recursive:true,force:true});
  });
  process.env.RECORDBOOK_DATA_DIR=data;process.env.RECORDBOOK_DB_KEY_FILE=join(dir,'vault','key');
  store.init();school=openDatabase();
  fs.mkdirSync(trial,{mode:0o700});
  store.withKey(k=>store.openKeyed(join(trial,'journal.sqlite'),k,{create:true}).close());
  db=openDatabase(trial);
  const password='local-test-only',changed='replaced-for-test';
  const insert="INSERT INTO accounts VALUES ('admin','관리자','admin',?,0)";
  for(const instance of [school,db])instance.prepare(insert).run(await passwordHash(password));
  const year=db.prepare('SELECT year FROM school_settings').get().year;
  db.prepare("INSERT OR REPLACE INTO yearly_setup VALUES(?,?,?)").run(year,new Date().toISOString(),'admin');
  await addAccount(db,'staff99','가상담임','teacher',[],password,true);
  await addAccount(db,'pupil99','가상학생','student',['1학년 1반'],password,true);
  db.exec("INSERT INTO staff_roles VALUES ('staff99','home','1학년 1반')");
  const codes={staff99:'ABCDEF000001',pupil99:'ABCDEF000002'};
  for(const [id,code] of Object.entries(codes))db.prepare("INSERT INTO year_tickets VALUES(?,?,'code')").run(id,code);
  const oid=randomUUID(),area='자율활동';
  db.prepare('INSERT INTO observations VALUES(?,?,?,?,?,?,?)').run(oid,'pupil99','staff99',area,year+'-05-10','가상학생 pupil99 가상담임 staff99 010-0000-0000 모의 관찰 근거',new Date().toISOString());
  const mock=String.raw`globalThis.fetch=async(url,o)=>{
    if(url!=='https://api.openai.com/v1/responses'||o.headers.Authorization!=='Bearer simulated-trial-only'||o.redirect!=='error'||JSON.parse(o.body).store!==false||
       /pupil99|staff99|가상학생|가상담임|010-0000/.test(o.body)||!o.body.includes('모의 관찰 근거'))throw Error();
    return Response.json({status:'completed',output:[{content:[{type:'output_text',text:'교사 검토용 문장'}]}]});
  }`;
  let base;
  async function start(){
    server=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(mock),'server.js'],{
      cwd:__dirname,env:{...process.env,RECORDBOOK_MODE:'shared',PORT:'0'},stdio:['ignore','pipe','inherit']});
    const [data]=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('시험 서버 기동 실패');})]);
    base=data.toString().match(/http:\/\/[^\s]+/)[0];
  }
  async function call(path,token='',body,expect=200,main=false){
    const response=await fetch(base+(main?'':'trial/')+'api/'+path,{headers:{cookie:token,'content-type':'application/json'},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
    const payload=await response.json();
    assert.equal(response.status,expect,path+' '+(payload.error||''));
    return path==='login'?response.headers.get('set-cookie')?.split(';')[0]:payload;
  }
  await start();
  const admin=await call('login','',{id:'admin',password},200,true);
  const toggle=async(open,externalAI=false)=>{
    const {token}=await call('admin/year',admin,{op:'status'});
    return call('admin/year',admin,{op:'pilot-access',open,externalAI,token,confirm:year+(open?' 시험 로그인 열기':' 시험 로그인 중지')});
  };
  const key={provider:'openai',key:'simulated-trial-only'};
  await call('school/key',admin,{...key,key:'simulated-production-only'},200,true);
  assert.equal((await call('year')).restricted,true);
  await call('login','',{id:'staff99',password,code:codes.staff99},403);
  await toggle(true);
  await call('school/key',admin,key,403);
  await call('login','',{id:'staff99',password},401);
  for(const [id,code] of Object.entries(codes)){
    const who=await call('login','',{id,password,code});
    assert.equal((await call('workspace',who)).passwordChangeRequired,true);
    await call('first-password',who,{password:changed});
    await call('workspace',who,undefined,401);
  }
  const old=await call('login','',{id:'staff99',password:changed});
  await call('school/preview-batch',old,{},403);
  await toggle(false);await call('workspace',old,undefined,401);
  await toggle(true,true);
  assert.equal((await call('year')).trialAI,true);
  const home=await call('login','',{id:'staff99',password:changed});
  const pupil=await call('login','',{id:'pupil99',password:changed});
  assert.equal((await call('workspace',home)).ai.shared,null);
  await call('school/key',pupil,key,403);
  await call('school/key',admin,key);
  assert(!fs.readFileSync(join(data,'school-ai.key')).equals(fs.readFileSync(join(trial,'school-ai.key'))));
  const request={student:'pupil99',source:'shared',items:[{area,reportIds:[],observationIds:[oid]}]};
  await call('school/preview-batch',pupil,request,403);
  assert.equal((await call('school/usage',admin)).trial,true);
  const proof=await call('school/preview-batch',home,request);
  assert.doesNotMatch(proof.items[0].prompt,/pupil99|staff99|가상학생|가상담임|010-0000/);
  request.items[0].hash=proof.items[0].hash;
  await call('school/generate-batch',home,request,409);
  const job=await call('school/generate-batch',home,{...request,confirm:true},202);
  const result=await call('school/job',home,{id:job.id});
  assert.equal(result.items[0].text,'교사 검토용 문장');
  await call('school/key',home,key);
  assert.equal(db.prepare('SELECT count(*) n FROM ai_keys').get().n,2);
  assert.equal(school.prepare('SELECT count(*) n FROM ai_keys').get().n,1);
  await toggle(false);
  await call('workspace',home,undefined,401);await call('workspace',pupil,undefined,401);
  assert.equal((await call('year')).trialAI,false);
  await toggle(true,true);await stop();await start();
  assert.equal((await call('year')).restricted,true);
  assert.equal((await call('year')).trialAI,false);
});

test('AI 사용량은 입력·캐시·추론을 구분하고 단가 변경 전의 추정액과 삭제 계정의 합계를 보존한다',t=>{
  const tmp=mkdtempSync(join(tmpdir(),'ai-meter-'));
  process.env.RECORDBOOK_DATA_DIR=join(tmp,'data');
  process.env.RECORDBOOK_DB_KEY_FILE=join(tmp,'vault','database.key');
  require('./storage').init();
  const db=openDatabase(),meter=require('./ai-usage'),admin={role:'admin'};
  t.after(()=>{db.close();rmSync(tmp,{recursive:true,force:true});});
  db.exec("INSERT INTO accounts VALUES ('a_teacher','시연 교사','teacher','unused',0)");
  const send=(provider,model,usage,date,shared=0)=>{
    const finish=meter.start(db,'a_teacher',{shared,provider,model},false,date);
    finish(true,usage);finish(false,null);
  };
  const yr=Date.UTC(2027,0,1);
  const gemini={usageMetadata:{promptTokenCount:100,cachedContentTokenCount:20,candidatesTokenCount:30,thoughtsTokenCount:10,totalTokenCount:140}};
  send('gemini','gemini-3.6-flash',gemini,yr-1000);
  send('gemini','gemini-3.6-flash',gemini,yr,1);
  send('openai','gpt-5-mini',{usage:{input_tokens:80,output_tokens:40,input_tokens_details:{cached_tokens:20},output_tokens_details:{reasoning_tokens:10}}},yr);
  send('gemini','unpriced',gemini,yr-86400000);
  send('solar','solar-pro-4',{usage:{prompt_tokens:-1,completion_tokens:22}},yr);
  const {rows}=meter.report(db,admin);
  assert.equal(rows.length,5);
  const g=rows.find(r=>r.provider==='gemini'&&r.model!=='unpriced'&&!r.shared);
  assert.deepEqual([g.month,g.input,g.cached,g.output,g.nanos],['2027-01',100,20,40,211500]);
  assert.equal(rows.find(r=>r.shared).nanos,423000);
  assert.equal(rows.find(r=>r.provider==='openai').nanos,95500);
  assert.equal(rows.find(r=>r.provider==='solar').unknown,1);
  assert.equal(rows.find(r=>r.model==='unpriced').unpriced,1);
  assert.equal(rows.find(r=>r.model==='unpriced').input,100);
  assert(!require('./access-control').summary(db,'a_teacher').counts.ai_calls);
  db.exec("DELETE FROM accounts WHERE id='a_teacher'");
  assert(meter.report(db,admin).rows.every(r=>r.id===null&&r.name===null));
  db.exec('UPDATE school_settings SET year=year+1');
  assert.deepEqual(meter.report(db,admin).rows,[]);
});
