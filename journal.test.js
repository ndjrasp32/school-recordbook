const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync, readFileSync, existsSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { initializeAdmin, firstLoginFile } = require('./account-store');
const { openDatabase, addAccount } = require('./journal');

test('두 학급에서 학생 기록 제출, 보완, 확정 및 내보내기', async context => {
  const dir = mkdtempSync(path.join(tmpdir(), 'recordbook-test-'));
  process.env.RECORDBOOK_DATA_DIR = require('node:path').join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE = require('node:path').join(dir,'vault','database.key');
  require('./storage').init();
  const pw = 'temporary-test-password';
  let server;
  let base;
  async function start(mode = 'shared') {
    server = spawn(process.execPath, ['server.js'], {
      cwd: __dirname, env: { ...process.env, PORT: '0', RECORDBOOK_MODE: mode },
      stdio: ['ignore', 'pipe', 'inherit']
    });
    const [data] = await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw new Error('서버 기동 실패'); })]);
    base = data.toString().match(/http:\/\/[^\s]+/)[0];
  }
  async function stop() {
    if (server && server.exitCode === null && !server.signalCode) {
      const exit = once(server,'exit');
      server.kill();
      await exit;
    }
  }
  async function request(route, cookie = '', data) {
    const headers = { cookie };
    const options = { headers };
    if (data) {
      headers['content-type'] = 'application/json';
      Object.assign(options, { method: 'POST', body: JSON.stringify(data) });
    }
    return fetch(base + route, options);
  }
  async function signin(id, password = pw) {
    const res = await request('api/login','',{id,password});
    assert.equal(res.status,200);
    const cookie = res.headers.get('set-cookie');
    assert.match(cookie,/Path=\/recordbook\/; HttpOnly/);
    return cookie.split(';')[0];
  }
  try {
    const db = openDatabase();
    for (const [id,role,room] of [['teacher','teacher','1학년 1반'],['otherTeacher','teacher','1학년 2반'],['first','student','1학년 1반'],['second','student','1학년 1반'],['other','student','1학년 2반']])
      await addAccount(db,id,id,role,[room],pw);
    await initializeAdmin(db);
    await assert.rejects(initializeAdmin(db), /이미 등록/);
    const adminFile = firstLoginFile();
    assert.equal(statSync(adminFile).mode & 0o777, 0o600);
    const initial = readFileSync(adminFile,'utf8').trim();
    db.close();
    await start();
    assert.equal((await fetch(base.slice(0,-1),{redirect:'manual'})).status,308);
    for (const resource of ['', 'entry.js','ui-common.js','styles.css','campus.svg']) {
      assert.equal((await request(resource)).status,200);
    }
    const page=await request('');
    assert.match(page.headers.get('cache-control'),/no-store/);
    const html=await page.text(),release=require('./package.json').version;
    assert.match(page.headers.get('content-security-policy'),/script-src 'self';/);
    assert.doesNotMatch(html,/<script>|<link rel="stylesheet"|src="entry.js/);
    assert.ok(html.includes('<script src="start.js?v='+release+'" fetchpriority="high" defer></script>'));
    assert.ok(!html.includes('data-session'));
    assert.ok(html.includes('id="login" method="post"'));
    assert.ok(html.includes('?v='+release));
    assert.doesNotMatch(html,/accessStamp|admin-first-login|temporary-test-password/);
    for (const asset of ['start.js','entry.js','ui-common.js','school-ui.js','annual-ui.js','styles.css','campus.svg']) {
      const res=await request(asset+'?v='+release);
      assert.equal(res.status,200);
      assert.match(res.headers.get('cache-control'),/private, max-age=31536000, immutable/);
      assert.doesNotMatch((await request(asset)).headers.get('cache-control'),/immutable/);
      const old=await request(asset+'?v=0.0.1');
      assert.equal(old.status,409);
      assert.match(old.headers.get('cache-control'),/no-store/);
    }
    for(const name of ['api/year','api/workspace','api/access-state','api/school/planner','api/admin/accounts']) {
      assert.match((await request(name+'?v='+release)).headers.get('cache-control'),/no-store/);
    }
    assert.equal((await request('api/workspace')).status,401);
    const t = await signin('teacher'), s = await signin('first'), peer = await signin('second');
    const otherT = await signin('otherTeacher'), other = await signin('other');
    const signedPage=await request('',s);
    assert.match(signedPage.headers.get('cache-control'),/no-store/);
    const shell=await signedPage.text();
    assert.ok(!shell.includes(s.split('=')[1]));
    assert.match(shell,/<body data-session>/);
    assert.doesNotMatch(shell,/accessStamp|temporary-test-password/);
    for(const file of ['start.js','entry.js','styles.css']) {
      const asset=file+'?v='+release;
      assert.equal(await (await request(asset,s)).text(),await (await request(asset)).text());
    }
    assert.match((await request('api/access-state?v='+release,s)).headers.get('cache-control'),/no-store/);
    assert.match((await request('api/workspace?view=dashboard',s)).headers.get('cache-control'),/no-store/);
    const pending = await signin('admin',initial);
    const create = {id:'web-teacher',name:'교사',role:'teacher',rooms:['1학년 1반','1학년 2반'],password:'testpass'};
    assert.equal((await (await request('api/workspace',pending)).json()).passwordChangeRequired,true);
    assert.equal((await request('api/admin/accounts',pending,create)).status,403);
    assert.equal((await request('api/first-password',pending,{password:initial})).status,400);
    assert.equal((await request('api/first-password',pending,{password:'1234567'})).status,400);
    const newAdminPassword = 'admin-pw';
    assert.equal((await request('api/first-password',pending,{password:newAdminPassword})).status,200);
    assert.equal((await request('api/workspace',pending)).status,401);
    assert.equal(existsSync(adminFile),false);
    assert.equal((await request('api/login','',{id:'admin',password:initial})).status,401);
    const admin = await signin('admin',newAdminPassword);
    assert.equal((await request('api/admin/accounts','',create)).status,401);
    for (const cookie of [t,s]) {
      assert.equal((await request('api/admin/accounts',cookie,create)).status,403);
      assert.equal((await request('api/admin/rooms',cookie,{id:'first',rooms:['1학년 2반'],previousRooms:['1학년 1반']})).status,403);
    }
    assert.equal((await request('api/admin/accounts',admin,{...create,role:'admin'})).status,400);
    assert.equal((await request('api/admin/accounts',admin,{...create,password:'1234567'})).status,400);
    assert.equal((await request('api/admin/accounts',admin,create)).status,201);
    assert.equal((await request('api/admin/accounts',admin,create)).status,409);
    const issued = {...create,id:'web-student',role:'student'};
    assert.equal((await request('api/admin/accounts',admin,issued)).status,400);
    assert.equal((await request('api/admin/accounts',admin,{...issued,rooms:['1학년 2반']})).status,201);
    const webStudent = await signin('web-student',create.password);
    assert.equal((await request('api/record',webStudent,{})).status,403);
    assert.equal((await request('api/first-password',webStudent,{password:'new-student-test-password'})).status,200);
    const newStudent = await signin('web-student','new-student-test-password');
    assert.deepEqual((await (await request('api/workspace',newStudent)).json()).rooms,['1학년 2반']);
    const accountList = await (await request('api/workspace',admin)).json();
    assert.equal(accountList.records,undefined);
    assert.deepEqual(accountList.accounts.find(a=>a.id==='web-teacher'),{id:'web-teacher',name:'교사',role:'teacher',rooms:['1학년 1반','1학년 2반'],subjects:[]});
    assert.equal((await request('api/export.csv',admin)).status,403);
    const template = await request('api/student-template.csv');
    assert.match(template.headers.get('content-disposition'),/attachment/);
    const file = Buffer.from(await template.arrayBuffer());
    assert.equal(file.subarray(0,3).toString('hex'),'efbbbf');
    const header = file.toString('utf8');
    const body = header + '00102,"테스트, 가",1,2,02,010-0000-0000\r\n00110,테스트 나,1,2,10,\r\n';
    const bulk = (cookie,csv) => request('api/admin/import-students',cookie,{csv});
    const reset = (cookie,id) => request('api/admin/reset-student',cookie,{id});
    for (const [cookie,code] of [['',401],[t,403],[s,403]]) {
      assert.equal((await bulk(cookie,body)).status,code);
      assert.equal((await reset(cookie,'00102')).status,code);
    }
    assert.equal((await bulk(admin,header+'00102,가,1,2,2,\n00102,나,1,2,3,')).status,400);
    assert.equal((await bulk(admin,header+'00102,가,1,2,2,\n00110,나,1,2,0,')).status,400);
    assert.equal((await bulk(admin,header+'00102,가,1,2,2,\nadmin,나,1,2,3,')).status,409);
    for(const role of ['teacher','student']){
      const route='api/admin/'+role+'-template.xlsx';
      assert.equal((await request(route,t)).status,403);
      assert.equal((await request(route,s)).status,403);
      const sheet=await request(route,admin);
      assert.equal(sheet.status,200);
      assert.deepEqual(Buffer.from(await sheet.arrayBuffer()),readFileSync(path.join(__dirname,role+'-template.xlsx')));
    }
    const rosterPreview=await request('api/admin/import-students',admin,{csv:body,preview:true});
    assert.equal(rosterPreview.status,200);
    const checked=await rosterPreview.json();
    assert.equal(checked.rows.length,2);
    assert.doesNotMatch(JSON.stringify(checked),/010-0000|password|phone|issued/i);
    assert.equal((await request('api/admin/import-students',admin,{csv:body,year:0,preview:true})).status,409);
    const result = await bulk(admin,body);
    assert.equal(result.status,201);
    const {issued: [one,two]} = await result.json();
    assert.match(one.password,/^[A-Z2-9]{8}$/);
    assert.notEqual(one.password,two.password);
    assert.equal((await bulk(admin,body)).status,409);
    const directory = (await (await request('api/workspace',admin)).json()).accounts;
    assert.deepEqual(directory.find(a=>a.id===one.id),{id:'00102',name:'테스트, 가',role:'student',rooms:['1학년 2반'],number:2});
    const held = await signin(one.id,one.password);
    assert.equal((await bulk(held,body)).status,403);
    assert.equal((await request('api/first-password',held,{password:'student1'})).status,200);
    const changedStudent = await signin(one.id,'student1');
    const otherStudent = await signin(two.id,two.password);
    assert.equal((await reset(admin,'admin')).status,404);
    assert.equal((await reset(admin,'teacher')).status,404);
    const response = await reset(admin,one.id);
    assert.equal(response.status,200);
    const fresh = (await response.json()).issued[0];
    assert.equal(fresh.id,one.id);
    assert.equal((await request('api/workspace',changedStudent)).status,401);
    assert.equal((await request('api/workspace',otherStudent)).status,200);
    assert.equal((await request('api/login','',{id:one.id,password:'student1'})).status,401);
    const renewed = await signin(one.id,fresh.password);
    assert.deepEqual(Object.keys(await (await request('api/workspace',renewed)).json()).sort(),['passwordChangeRequired','user']);
    assert.equal((await request('api/activity',renewed,{})).status,403);
    assert.equal((await request('api/first-password',renewed,{password:'student2'})).status,200);
    assert.doesNotMatch(await (await request('api/workspace',await signin(one.id,'student2'))).text(),/010-0000-0000/);
    await context.test('계정 중지·재개·안전 삭제와 재인증, 정보 최소화 및 반 번호 검증',async()=>{
      const post=(path,data,c=admin)=>request('api/admin/'+path,c,data);
      const summary=async id=>(await post('summary',{id})).json();
      const act=async(id,action)=>post('lifecycle',{id,action,confirm:id,expected:await summary(id)});
      assert.equal((await post('detail',{id:one.id},t)).status,403);
      assert.equal((await (await post('detail',{id:one.id})).json()).phone,'010-0000-0000');
      assert.equal((await post('summary',{id:'admin'})).status,404);
      assert.equal((await post('accounts',{...issued,id:'badclass',rooms:['2반']})).status,400);
      assert.equal((await post('accounts',{...issued,id:'newseat',rooms:['1-2'],profile:{number:'02'}})).status,409);
      assert.equal((await bulk(admin,header+'xx01,가,1,3,5,\nxx02,나,1,3,05,')).status,409);
      assert.equal((await post('rooms',{id:one.id,rooms:['1-2'],previousRooms:['1학년 2반'],profile:{number:10},previousProfile:{number:2,phone:'010-0000-0000'}})).status,409);
      assert.equal((await act('web-student','delete')).status,409);
      assert.equal((await act('web-student','pause')).status,200);
      assert.equal((await request('api/workspace',newStudent)).status,401);
      assert.equal((await request('api/login','',{id:'web-student',password:'new-student-test-password'})).status,401);
      assert.equal((await act('web-student','resume')).status,200);
      const resumed=await signin('web-student','new-student-test-password');
      assert.equal((await act('web-student','pause')).status,200);
      assert.equal((await act('web-student','delete')).status,200);
      assert.equal((await request('api/workspace',resumed)).status,401);
      assert.equal((await post('summary',{id:'web-student'})).status,404);
      const result=await post('reset-teacher',{id:'web-teacher'});
      assert.equal(result.status,200);
      const fresh=(await result.json()).issued[0];
      const pending=await signin(fresh.id,fresh.password);
      assert.equal((await (await request('api/workspace',pending)).json()).passwordChangeRequired,true);
      assert.equal((await request('api/first-password',pending,{password:'teacher-test2'})).status,200);
      const audit=await (await post('audit',{})).text();
      assert.ok(audit.includes('계정 영구 삭제')&&!audit.includes(fresh.password)&&!audit.includes('010-0000'));
      assert.equal((await post('audit',{},t)).status,403);
    });
    const transfer = {id:one.id,rooms:['2학년 1반'],previousRooms:['1학년 2반'],previousProfile:{number:2,phone:'010-0000-0000'},profile:{number:4,phone:''}};
    assert.equal((await request('api/admin/rooms',admin,transfer)).status,200);
    assert.equal((await request('api/admin/rooms',admin,transfer)).status,409);
    const activity = {room:'1학년 1반',title:'환경 관찰',guide:'배운 점을 적어 보세요',category:'자율활동',day:'2027-05-03'};
    assert.equal((await request('api/activity',t,{...activity,day:'2027-02-28'})).status,400);
    assert.equal((await request('api/activity',t,{...activity,day:'2028-03-01'})).status,400);
    const created=await request('api/activity',t,activity);
    assert.equal(created.status,200);
    const get = async cookie => (await request('api/workspace',cookie)).json();
    const id = (await get(s)).activities[0].id;
    assert.deepEqual(await created.json(),{ok:true,id});
    assert.deepEqual((await get(other)).activities,[]);
    assert.deepEqual((await get(s)).roster,[]);
    const record = {activity:id,version:0,status:'draft',doing:'관찰',learning:'배움',next:''};
    assert.equal((await request('api/record',s,{...record,doing:'   ',learning:''})).status,400);
    assert.deepEqual((await get(s)).records,[]);
    assert.equal((await request('api/record',s,record)).status,200);
    assert.deepEqual((await get(t)).records,[]);
    record.version = 1;
    record.status = 'submitted';
    assert.equal((await request('api/record',s,record)).status,200);
    assert.deepEqual((await get(peer)).records,[]);
    assert.deepEqual((await get(otherT)).records,[]);
    const review = {activity:id,student:'first',version:2,status:'returned',feedback:'사례를 하나 더 적어주세요'};
    assert.equal((await request('api/review',otherT,review)).status,404);
    assert.equal((await request('api/review',t,review)).status,200);
    assert.equal((await get(s)).records[0].feedback, review.feedback);
    assert.equal((await request('api/record',s,record)).status,409);
    Object.assign(record,{version:3,doing:'추가 사례'});
    assert.equal((await request('api/record',s,record)).status,200);
    assert.equal((await get(s)).records[0].feedback,'');
    assert.equal((await request('api/review',t,{...review,version:4,status:'approved'})).status,409);
    Object.assign(review,{version:4,status:'approved',feedback:'관찰 내용을 확인함'});
    assert.equal((await request('api/review',t,review)).status,200);
    assert.equal((await request('api/record',s,{...record,version:5})).status,409);
    assert.equal((await request('api/export.csv',s)).status,403);
    assert.match(await (await request('api/export.csv?student=first',t)).text(),/추가 사례/);
    assert.doesNotMatch(await (await request('api/export.csv?student=second',t)).text(),/추가 사례/);
    assert.doesNotMatch(await (await request('api/export.csv',otherT)).text(),/추가 사례/);
    await stop();
    await start();
    assert.equal((await get(t)).records[0].status,'approved');
    assert.deepEqual((await get(t)).records[0].requests,['사례를 하나 더 적어주세요']);
    assert.equal((await get(s)).records[0].feedback,'관찰 내용을 확인함');
    assert.doesNotMatch(await (await request('api/export.csv?student=first',t)).text(),/사례를 하나 더/);
    await context.test('학급 자료는 개설자와 지정된 공동 검토자만 조회 및 반출',async()=>{
      const peer=await signin('web-teacher','teacher-test2');
      assert.equal((await get(peer)).activities.length,0);
      const set=(teachers,previous,c=t)=>request('api/school/reviewers',c,{activity:id,teachers,previous});
      assert.equal((await set(['web-teacher'],[],peer)).status,403);
      assert.equal((await set(['web-teacher'],[])).status,200);
      assert.equal((await get(peer)).records[0].status,'approved');
      assert.equal((await set([],['web-teacher'])).status,200);
      assert.deepEqual((await get(peer)).records,[]);
      assert.doesNotMatch(await (await request('api/export.csv',peer)).text(),/환경 관찰/);
      assert.ok((await (await request('api/admin/summary',admin,{id:'first'})).json()).links>0);
    });
    const move = (id,previousRooms,rooms) => request('api/admin/rooms',admin,{id,previousRooms,rooms});
    const rights=async cookie=>{
      const response=await request('api/access-state',cookie);
      assert.equal(response.status,200);
      assert.match(response.headers.get('cache-control'),/no-store/);
      const result=await response.json();
      const view=await get(cookie);
      assert.deepEqual(Object.keys(result),view.user.role==='teacher'?['stamp','rosterStamp']:['stamp']);
      assert.equal(result.rosterStamp,view.rosterStamp);
      assert.ok(result.stamp);
      assert.equal(result.stamp,(await get(cookie)).accessStamp);
      return result.stamp;
    };
    assert.equal((await request('api/access-state')).status,401);
    const beforeTeacher=await rights(t),beforeStudent=await rights(s);
    assert.equal((await move('teacher',['1학년 1반'],['1학년 2반'])).status,200);
    assert.notEqual(await rights(t),beforeTeacher);
    assert.equal(await rights(s),beforeStudent);
    assert.equal((await move('teacher',['1학년 1반'],['1학년 3반'])).status,409);
    assert.deepEqual((await get(t)).records,[]);
    assert.equal((await move('teacher',['1학년 2반'],['1학년 1반','1학년 2반'])).status,200);
    assert.equal((await move('first',['1학년 1반'],['1학년 2반'])).status,200);
    assert.notEqual(await rights(s),beforeStudent);
    assert.deepEqual((await get(t)).records,[]);
    assert.deepEqual((await get(otherT)).records,[]);
    assert.equal((await get(s)).records[0].status,'approved');
    assert.equal((await get(s)).activities[0].id,id);
    assert.equal((await request('api/record',s,{...record,version:5})).status,404);
    assert.equal((await request('api/review',t,{...review,version:5})).status,404);
    assert.equal((await move('admin',[],['1학년 1반'])).status,404);
    assert.equal((await request('api/logout',s,{})).status,200);
    assert.equal((await request('api/access-state',s)).status,401);
    assert.equal((await request('api/workspace',s)).status,401);
    await context.test('교사 명단의 원자적 발급, 담당 반·교과목과 확정 기록 보존', async () => {
      const template = await request('api/teacher-template.csv');
      assert.equal(template.status,200);
      assert.match(template.headers.get('content-disposition'),/school-teachers.csv/);
      const bytes = Buffer.from(await template.arrayBuffer());
      assert.equal(bytes.subarray(0,3).toString('hex'),'efbbbf');
      const heading = bytes.toString('utf8');
      assert.equal(heading, '\uFEFF교사아이디,이름,담당반,교과목\r\n');
      const teachers = (cookie,csv) => request('api/admin/import-teachers', cookie, {csv, role:'admin'});
      const rows = 'dept-01,"예시, 교사",1-1 | 1-2 | 1-1,국어 | 독서 | 국어\r\ndept-02,다른 예시 교사,1-3,\r\n';
      for (const [cookie,code] of [['',401],[t,403],[peer,403],[otherStudent,403]]) {
        assert.equal((await teachers(cookie,heading+rows)).status,code);
      }
      const preview=await request('api/admin/import-teachers',admin,{csv:heading+rows,preview:true});
      assert.equal(preview.status,200);
      assert.deepEqual((await preview.json()).rows.map(r=>r.subjects),[['국어','독서'],[]]);
      assert.equal((await teachers(admin,header+rows)).status,400);
      assert.equal((await bulk(admin,heading+rows)).status,400);
      for (const [bad,code] of [
        ['dept-01,첫째,1-1,국어\r\ndept-01,둘째,1-2,영어',400],
        ['dept-01,첫째,1-1,국어\r\nfirst,기존 학생,1-2,',409],
        ['dept-01,첫째,1-1,국어\r\ndept-02,둘째,1-1||1-2,영어',400],
        ['dept-01,첫째,1-1,국어\r\ndept-02,둘째,1-2,독서||영어',400],
      ]) {
        const invalid = await teachers(admin,heading+bad);
        assert.equal(invalid.status,code);
        assert.match((await invalid.json()).error,/3행/);
        assert.ok(!(await get(admin)).accounts.some(row=>row.id==='dept-01'));
      }
      const responses = await Promise.all([teachers(admin,heading+rows),teachers(admin,heading+rows)]);
      assert.deepEqual(responses.map(r=>r.status).sort(),[201,409]);
      const {issued:[firstTeacher,secondTeacher]} = await responses.find(r=>r.status===201).json();
      assert.equal(firstTeacher.password.length,8);
      assert.notEqual(firstTeacher.password,secondTeacher.password);
      const dir = (await get(admin)).accounts;
      assert.deepEqual(dir.find(a=>a.id===firstTeacher.id),{id:'dept-01',name:'예시, 교사',role:'teacher',rooms:['1학년 1반','1학년 2반'],subjects:['국어','독서']});
      assert.deepEqual(dir.find(a=>a.id===secondTeacher.id).subjects,[]);
      const firstSession = await signin(firstTeacher.id,firstTeacher.password);
      assert.equal((await get(firstSession)).passwordChangeRequired,true);
      assert.equal((await request('api/activity',firstSession,{})).status,403);
      assert.equal((await request('api/first-password',firstSession,{password:'teach-pw'})).status,200);
      const instructor = await signin(firstTeacher.id,'teach-pw');
      assert.deepEqual((await get(instructor)).subjects,['국어','독서']);
      const lesson = {...activity,title:'독서 수업',subject:'독서'};
      assert.equal((await request('api/activity',instructor,{...lesson,room:'1학년 3반'})).status,403);
      assert.equal((await request('api/activity',instructor,{...lesson,subject:'과학'})).status,400);
      assert.equal((await request('api/activity',instructor,lesson)).status,200);
      const saved = (await get(peer)).activities.find(a=>a.title===lesson.title);
      assert.equal(saved.subject,'독서');
      assert.equal((await request('api/record',peer,{...record,activity:saved.id,version:0})).status,200);
      assert.equal((await request('api/review',instructor,{...review,activity:saved.id,student:'second',version:1})).status,200);
      const reassignment = {id:firstTeacher.id, rooms:['1학년 1반'], previousRooms:['1학년 1반','1학년 2반'], subjects:['국어','화법'], previousSubjects:['국어','독서']};
      assert.equal((await request('api/admin/rooms',admin,reassignment)).status,200);
      assert.equal((await request('api/admin/rooms',admin,{...reassignment,rooms:['1학년 3반'],previousRooms:['1학년 1반']})).status,409);
      assert.deepEqual((await get(instructor)).rooms,['1학년 1반']);
      assert.deepEqual((await get(instructor)).subjects,['국어','화법']);
      const csv = await (await request('api/export.csv?student=second',instructor)).text();
      assert.match(csv,/"교과목"\r\n/);
      assert.match(csv,/"독서"$/);
      assert.equal((await request('api/admin/accounts',admin,{...create,id:'manual-subject',subjects:['수학']})).status,201);
      assert.deepEqual((await get(admin)).accounts.find(a=>a.id==='manual-subject').subjects,['수학']);
    });
    await context.test('과제물 전송·수정·다운로드 권한과 확정 세특 자료', async () => {
      const {randomUUID,randomBytes,createHash} = require('node:crypto');
      const title = '과제물 검증 활동';
      assert.equal((await request('api/activity',t,{...activity,title,category:'교과세특'})).status,403);
      // Retain access to assignments created before course rosters existed.
      const legacy=openDatabase();
      try{legacy.prepare('INSERT INTO activities(id,owner,room,title,category,day,guide,subject) VALUES (?,?,?,?,?,?,?,?)')
        .run(randomUUID(),'teacher',activity.room,title,'교과세특',activity.day,activity.guide,'');}
      finally{legacy.close();}
      const task = (await get(peer)).activities.find(a => a.title===title).id;
      assert.equal((await request('api/admin/accounts',admin,{...create,id:'classmate',role:'student',rooms:['1학년 1반']})).status,201);
      const temp = await signin('classmate',create.password);
      assert.equal((await request('api/first-password',temp,{password:'changed-pw'})).status,200);
      const classmate = await signin('classmate','changed-pw');
      const save = (version,status,attachments,extra={}) => request('api/record',peer,{
        activity:task,version,status,doing:'',learning:'',next:'',attachments,...extra
      });
      const evidence = (cookie,student='second') => request('api/ai-evidence?student='+student,cookie);
      const approvedTask = async () => (await (await evidence(t)).json()).records.find(r => r.activity.id===task);
      const chunkSize = (await get(peer)).fileLimits.chunkBytes;
      const bytes = randomBytes(2*chunkSize+17);bytes.writeUInt32BE(0x504b0304);
      const file = {id:randomUUID(),activity:task,name:'모둠 활동.hwpx',size:bytes.length};
      const init = (meta=file,cookie=peer) => request('api/files/start',cookie,meta);
      const send = (id,offset,data,cookie=peer) => request('api/files/chunk',cookie,{id,offset,content:data.toString('base64')});
      const download = (cookie, id=file.id) => request('api/files/'+id,cookie);
      for (const [cookie,code] of [['',401],[admin,403],[t,403],[other,404]]) assert.equal((await init(file,cookie)).status,code);
      for (const meta of [{name:'자료.exe'},{name:'실행.cmd.pdf'},{size:0},{size:26*1024*1024},{name:'a/b.pdf'}]) assert.equal((await init({...file,...meta})).status,400);
      assert.equal((await init()).status,200);
      assert.equal((await send(file.id,0,Buffer.alloc(chunkSize))).status,400);
      assert.equal((await send(file.id,chunkSize,bytes.subarray(chunkSize,2*chunkSize))).status,409);
      assert.equal((await send(file.id,0,bytes.subarray(0,20))).status,400);
      assert.equal((await send(file.id,0,bytes.subarray(0,chunkSize),other)).status,404);
      for (const offset of [0,0,chunkSize]) {
        assert.equal((await send(file.id,offset,bytes.subarray(offset,offset+chunkSize))).status,200);
      }
      assert.equal((await send(file.id,0,randomBytes(chunkSize))).status,409);
      assert.equal((await save(0,'submitted',[file.id])).status,409);
      assert.equal((await (await init()).json()).offset,2*chunkSize);
      assert.equal((await send(file.id,2*chunkSize,bytes.subarray(2*chunkSize))).status,200);
      assert.equal((await download(peer)).status,404);
      assert.equal((await save(0,'draft',[file.id])).status,200);
      assert.equal((await download(t)).status,404);
      assert.equal((await download(peer)).status,200);
      const borrow = await request('api/record',classmate,{activity:task,version:0,status:'submitted',attachments:[file.id]});
      assert.equal(borrow.status,409);
      assert.equal((await save(1,'submitted',[])).status,400);
      assert.equal((await download(peer)).status,200); // Removal rolled back with invalid text.
      assert.equal((await save(0,'draft',[])).status,409);
      assert.equal((await save(1,'submitted',undefined)).status,200); // Older client keeps attachments.
      assert.equal((await init({...file,id:randomUUID()})).status,409);
      for (const [cookie,code] of [['',401],[admin,404],[classmate,404],[other,404],[otherT,404]]) assert.equal((await download(cookie)).status,code);
      const original = await download(t);
      assert.equal(original.status,200);
      assert.match(original.headers.get('content-disposition'),/attachment;.*filename\*/);
      assert.equal(original.headers.get('content-type'),'application/octet-stream');
      assert.deepEqual(Buffer.from(await original.arrayBuffer()),bytes);
      assert.equal(await approvedTask(),undefined);
      for (const [cookie,code] of [[peer,403],[admin,403],[otherT,404],['',401]]) assert.equal((await evidence(cookie)).status,code);
      const reviewFile = (version,status,finalReview=false) => request('api/review',t,{activity:task,version,status,student:'second',feedback:'파일 검토 완료',finalReview});
      assert.equal((await reviewFile(2,'returned')).status,200);
      assert.equal(await approvedTask(),undefined);
      const second = {...file,id:randomUUID(),size:3,name:'보충 자료.xyz'};
      assert.equal((await init(second)).status,200);
      assert.equal((await send(second.id,0,Buffer.from('xyz'))).status,200);
      assert.equal((await save(3,'submitted',[second.id,second.id])).status,400);
      assert.equal((await save(3,'submitted',Array.from({length:6},() => randomUUID()))).status,400);
      assert.equal((await save(3,'submitted',[file.id,randomUUID()])).status,409);
      assert.equal((await save(3,'submitted',[second.id])).status,200);
      assert.equal((await download(peer)).status,404);
      assert.equal((await reviewFile(4,'approved')).status,409);
      assert.equal((await reviewFile(4,'approved',true)).status,200);
      await stop(); await start();
      const r = await approvedTask();
      assert.equal(r.review.feedback,'파일 검토 완료');
      assert.equal(r.activity.category,'교과세특');
      assert.deepEqual(r.attachments,[{id:second.id,name:second.name,size:3,mediaType:'application/octet-stream',
        sha256:createHash('sha256').update('xyz').digest('hex'),downloadPath:'/recordbook/api/files/'+second.id}]);
      const persisted = await request(r.attachments[0].downloadPath.slice('/recordbook/'.length),t);
      assert.equal(await persisted.text(),'xyz');
      assert.equal((await save(5,'draft',[])).status,409);
      assert.equal((await move('second',['1학년 1반'],['1학년 2반'])).status,200);
      assert.equal((await download(peer,second.id)).status,200);
      for (const cookie of [t,otherT]) assert.equal((await download(cookie,second.id)).status,404);
      assert.equal(await approvedTask(),undefined);
    });
    await context.test('대용량 전송 재개, 본문 한도, 중복 응답과 원본 일치', async () => {
      const {randomUUID, randomBytes, createHash} = require('node:crypto');
      const title = '전송 재시도 검증';
      const pupil = await signin('classmate','changed-pw');
      assert.equal((await request('api/activity',t,{...activity,title})).status,200);
      const task = (await get(pupil)).activities.find(a => a.title === title).id;
      const limit = (await get(pupil)).fileLimits.partBytes;
      assert.equal(limit,2*1024*1024);
      const bytes = randomBytes(2*limit+111);bytes.writeUInt32BE(0x504b0304);
      const id = randomUUID();
      const meta = {activity:task,id,name:'원본.hwpx',binary:true,size:bytes.length};
      const startFile = () => request('api/files/start',pupil,meta);
      const sendPart = (offset,body,cookie=pupil,site='same-origin') => fetch(
        base+'api/files/part?id='+id+'&offset='+offset,
        {method:'POST', headers:{'content-type':'application/octet-stream',cookie,'sec-fetch-site':site},body});
      assert.equal((await startFile()).status,200);
      const firstPart = bytes.subarray(0,limit);
      assert.equal((await sendPart(0,firstPart,'')).status,401);
      assert.equal((await sendPart(0,firstPart,other)).status,404);
      assert.equal((await sendPart(0,firstPart,pupil,'cross-site')).status,403);
      assert.equal((await sendPart(0,bytes.subarray(0,limit+1))).status,413);
      assert.equal((await sendPart(limit,firstPart)).status,409);
      assert.equal((await sendPart(0,firstPart)).status,200);
      assert.equal((await sendPart(0,firstPart)).status,200);
      assert.equal((await sendPart(0,randomBytes(limit))).status,409);
      await stop(); await start();
      const secondPart = bytes.subarray(limit,2*limit);
      assert.equal((await sendPart(limit,secondPart)).status,428);
      assert.equal((await (await startFile()).json()).offset,limit);
      assert.equal((await sendPart(limit,secondPart)).status,200);
      assert.equal((await sendPart(2*limit,bytes.subarray(2*limit))).status,200);
      const receipt = await (await startFile()).json();
      assert.equal(receipt.sha256,createHash('sha256').update(bytes).digest('hex'));
      const save = {activity:task,version:0,status:'submitted',attachments:[id],returnWorkspace:true};
      for (let i=0;i<2;i++) {
        const response = await request('api/record',pupil,save);
        assert.equal(response.status,200);
        assert.equal((await response.json()).records.find(r=>r.activity === task).version,1);
      }
      assert.equal((await request('api/record',pupil,{...save,doing:'다른 내용'})).status,409);
      const downloaded = await request('api/files/'+id,t);
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),bytes);
    });
    await context.test('보존 대상은 삭제 차단, 중지된 교사 활동 인계와 다운로드 감사',async()=>{
      const manage=async(id,action,to)=>{
        const expected=await (await request('api/admin/summary',admin,{id})).json();
        return request('api/admin/lifecycle',admin,{id,confirm:id,expected,action,to});
      };
      const audit=await (await request('api/admin/audit',admin,{})).json();
      assert.ok(audit.rows.some(r=>r.action==='과제물 다운로드'&&r.result===200&&r.actor==='teacher'));
      assert.ok(audit.rows.some(r=>r.action==='과제물 다운로드'&&r.result>=400));
      assert.equal((await manage('first','pause')).status,200);
      assert.equal((await manage('first','delete')).status,409);
      assert.equal((await manage('teacher','pause')).status,200);
      assert.equal((await request('api/workspace',t)).status,401);
      assert.equal((await manage('teacher','handover','otherTeacher')).status,409);
      assert.equal((await manage('teacher','handover','web-teacher')).status,200);
      assert.ok((await get(await signin('web-teacher','teacher-test2'))).activities.some(a=>a.id===id));
      assert.equal((await manage('teacher','delete')).status,409);
    });
    await stop();
    await start();
    assert.equal((await request('api/demo/session')).status,401);
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('기존 계정·수업·기록·세션의 참조를 유지하며 DB를 한 번만 갱신한다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'recordbook-legacy-'));
  process.env.RECORDBOOK_DATA_DIR = require('node:path').join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE = require('node:path').join(dir,'vault','database.key');
  require('node:fs').mkdirSync(process.env.RECORDBOOK_DATA_DIR,{mode:0o700});
  try {
    const old = new DatabaseSync(path.join(process.env.RECORDBOOK_DATA_DIR,'journal.sqlite'));
    old.exec(`CREATE TABLE accounts (id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('student','teacher')),hash TEXT NOT NULL);
      CREATE TABLE memberships (account TEXT REFERENCES accounts,room TEXT NOT NULL,PRIMARY KEY(account,room));
      CREATE TABLE sessions (digest TEXT PRIMARY KEY,account TEXT REFERENCES accounts,expires INTEGER NOT NULL);
      CREATE TABLE activities (id TEXT PRIMARY KEY,owner TEXT REFERENCES accounts,room TEXT,title TEXT,category TEXT,day TEXT,guide TEXT);
      CREATE TABLE records (activity TEXT REFERENCES activities,student TEXT REFERENCES accounts,version INTEGER,status TEXT,doing TEXT,learning TEXT,next TEXT,feedback TEXT,reviewer TEXT REFERENCES accounts,updated TEXT,PRIMARY KEY(activity,student));
      INSERT INTO accounts VALUES ('t','교사','teacher','keep-teacher-hash'),('s','학생','student','keep-student-hash');
      INSERT INTO memberships VALUES ('t','1학년 1반'),('s','1학년 1반');
      INSERT INTO sessions VALUES ('old-session','s',1234);
      INSERT INTO activities VALUES ('task','t','1학년 1반','활동','자율활동','2027-03-05','안내');
      INSERT INTO records VALUES ('task','s',3,'approved','작성','학습','','확인','t','기존 일시');`);
    const tables = ['memberships','sessions','activities','records'];
    const snapshot = db => tables.map(table => {
      const columns = table === 'activities' ? 'id,owner,room,title,category,day,guide' : '*';
      return db.prepare('SELECT '+columns+' FROM '+table+' ORDER BY rowid').all();
    });
    const before = snapshot(old).map(rows=>rows.map(r=>({...r})));
    old.close();
    require('./storage').migrate();
    for (let i=0;i<2;i++) {
      const db = openDatabase();
      assert.equal(db.prepare('PRAGMA user_version').get().user_version,19);
      assert.equal(db.prepare("SELECT subject FROM activities WHERE id='task'").get().subject,'');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
      assert.deepEqual(snapshot(db),before);
      assert.deepEqual({...db.prepare("SELECT hash,must_change_password FROM accounts WHERE id='s'").get()},{hash:'keep-student-hash',must_change_password:0});
      db.close();
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('전송 대기는 접수 순서대로 진행되고 한 파일의 재시도는 한 자리만 쓴다', async () => {
  const {createUploadQueue} = require('./upload-queue');
  const queue = createUploadQueue(1,500,40);
  assert.ok(await queue.acquire('one'));
  const second = queue.acquire('two');
  const repeat = queue.acquire('two');
  const third = queue.acquire('three');
  queue.release('one');
  assert.ok(await second);
  assert.ok(await repeat);
  assert.equal(await third,false);
  queue.release('two');
  assert.ok(await queue.acquire('three'));
  queue.release('three');
});

test('학급 확정 자료는 담임 화면 없이 내려받고, 이동 실패나 새 입력이 있으면 기존 화면을 유지한다',async()=>{
  const vm=require('node:vm');
  const events={},noop=()=>{},downloads=[],initial={accessStamp:'same',school:{year:2027},user:{role:'teacher'}};
  let resets=0,focus=0,offline=true,duringFetch;
  const app=vm.createContext({
    root:{addEventListener:(name,fn)=>{(events[name]??=[]).push(fn);},querySelector:()=>({focus:()=>focus++})},
    window:{addEventListener:noop,scrollTo:noop},document:{addEventListener:noop,body:{append:noop},
      createElement:()=>({addEventListener:noop,setAttribute:noop,querySelector:()=>({}),click:noop})},
    URL:{createObjectURL:()=> 'blob:test'},setTimeout:noop,clearTimeout:noop,setInterval:noop,clearInterval:noop,
    workspace:initial,loadMenu:noop,loadAsset:noop,notify:noop,
    schoolUI:{reset:()=>resets++,tabs:()=>[['annual'],['courses']],preparePanel:noop},
    courseUI:{prepareView:noop},fetch:async(url,options)=>{
      downloads.push([url,options.method,options.cache]);return {ok:true,blob:async()=>({})};
    },
    api:async path=>{
      if(path==='workspace')return {...initial};
      assert.equal(path,'school/courses');
      if(offline)throw Error('offline');
      duringFetch?.();
      return {classes:[]};
    }
  });
  vm.runInContext(readFileSync(path.join(__dirname,'journal-ui.js'),'utf8'),app);
  vm.runInContext("panel='annual';render=()=>{}",app);
  for(const kind of ['export','evidence'])await app.privateDownload(kind,{student:'s'},'test',()=>true);
  assert.deepEqual(downloads,[['api/school/export','POST','no-store'],['api/school/evidence','POST','no-store']]);
  const button={dataset:{},setAttribute:noop,removeAttribute:noop,isConnected:true};
  await assert.rejects(app.navigate(button,'courses'),/offline/);
  assert.equal(vm.runInContext('panel',app),'annual');
  offline=false;
  duringFetch=()=>events.input[0]();
  await app.navigate(button,'courses');
  assert.equal(resets,0);
  assert.equal(app.workspace,initial);
  duringFetch=null;
  await app.navigate(button,'courses');
  assert.equal(vm.runInContext('panel',app),'courses');
  assert.equal(resets,1);
  assert.equal(focus,1);
});

test('교과세특 새로고침은 배정과 확정 근거를 재확인하며 AI 동의를 재사용하지 않는다',async()=>{
  const vm=require('node:vm');
  const app=vm.createContext({document:{addEventListener(){}},api:async(path,request)=>{
    assert.equal(path,'school/course-evidence');
    assert.equal(request.student,'s');
    return {student:{id:'s'},history:[{body:'최신 저장본'}],reports:[{activity:'active',attachments:[{id:'kept'}]}]};
  }});
  const courses=vm.runInContext(readFileSync(path.join(__dirname,'course-ui.js'),'utf8')+'\ncourseUI',app);
  courses.installView({id:'c',info:{student:{id:'s'}},picked:new Set(['active','removed']),
    docs:new Map([['kept',{}],['removed',{}]]),preview:{hash:'old'},source:'personal',extra:true});
  const data={courseData:{classes:[{id:'c',students:[{id:'s'}]}]},ai:{shared:{}}};
  const back={id:'c',owner:'staff',year:2027,studentQuery:'가상',page:1,revision:3,term:1};
  const scope={school:{year:2027},user:{id:'staff'},courseData:{classes:[{id:'c',revision:3,term:1,students:[]}]}};
  const restore=()=>courses.prepareView(scope,{courseId:'c',courseBack:back});
  assert.equal((await restore()).studentQuery,'가상');
  assert.equal((await restore()).page,1);
  scope.courseData.classes[0].revision++;
  assert.equal((await restore()).studentQuery,undefined);
  const next=await courses.prepareView(data,{reload:true});
  assert.deepEqual([...next.picked],['active']);
  assert.deepEqual([...next.docs.keys()],['kept']);
  assert.equal(next.source,'shared');
  assert.equal(next.preview,null);
  assert.equal(next.body,'최신 저장본');
  data.courseData.classes[0].students=[];
  assert.equal((await courses.prepareView(data,{reload:true})).info,undefined);
  data.courseData.classes=[];
  assert.equal((await courses.prepareView(data,{reload:true})).id,undefined);
});
