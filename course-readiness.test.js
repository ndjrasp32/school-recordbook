'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {parse}=require('./course-import');
const courses=require('./courses');

// Minimal in-memory XLSX fixtures, using the same timetable notation as the UI.
function files(){
  const output=execFileSync('/usr/bin/python3',['-I','-B','-c',String.raw`
import io,zipfile,base64,json
def book(rows):
    b=io.BytesIO()
    with zipfile.ZipFile(b,'w') as z:
        z.writestr('xl/workbook.xml','<workbook xmlns:r="rel"><sheets><sheet r:id="one"/></sheets></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="one" Target="worksheets/sheet1.xml"/></Relationships>')
        def row(i,cells):
            return '<row>'+''.join('<c t="inlineStr" r="%s%d"><is><t>%s</t></is></c>'%(chr(j+65),i,v) for j,v in enumerate(cells) if v!='')+'</row>'
        z.writestr('xl/worksheets/sheet1.xml','<worksheet><sheetData>'+''.join(row(i,cells) for i,cells in enumerate(rows,1))+'</sheetData></worksheet>')
    return b.getvalue()
def bundle(file,no):
    b=io.BytesIO()
    with zipfile.ZipFile(b,'w') as z:
        z.writestr(file,book([['학년도','학년','반','번호','이름'],[2027,1,2,no,'가상학생']]))
    return b.getvalue()
table=book([['2027학년도 1학기 시간표'],['학 반','','','1-7'],['월',1,'A','기하1'],['','','','교과가상']])
print(json.dumps([base64.b64encode(b).decode() for b in [table,bundle('기하A1_7.xlsx',3),bundle('기하A2_7.xlsx',3),bundle('기하A1_7.xlsx','')]]))
`]);
  return JSON.parse(output).map(s=>Buffer.from(s,'base64'));
}

test('이동수업 파일명과 시간표 분반이 맞아야 배정되며 누락 파일과 행을 안내한다',async()=>{
  const [table,one,two,bad]=files();
  const result=await parse([table,one]);
  assert.equal(result.classes.length,1);
  const [row]=result.classes;
  assert.equal(row.matched,true);
  assert.equal(row.code,'A1');
  assert.equal(row.location,'1-7');
  assert.deepEqual(row.rows,[[2,3,'가상학생']]);
  assert.equal((await parse([table,two])).classes[0].matched,false);
  assert.match((await parse([table])).error,/분반 ZIP/);
  const problem=await parse([table,one,bad]);
  assert.match(problem.error,/ZIP 2.*기하A1_7\.xlsx.*2행/);
  assert.doesNotMatch(problem.error,/가상학생/);
});

test('교과 재업로드 변경 표시, 이전 담당 반 유지, 중지 계정의 신규 배정 금지',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'course-check-'));
  const env={RECORDBOOK_DATA_DIR:path.join(tmp,'data'),RECORDBOOK_DB_KEY_FILE:path.join(tmp,'vault','test.key')};
  const prev=new Map(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  let db;
  t.after(()=>{
    db?.close();
    for(const [k,v] of prev)if(v===undefined)delete process.env[k];else process.env[k]=v;
    fs.rmSync(tmp,{recursive:true,force:true});
  });
  const {openDatabase,addAccount}=require('./account-store');
  require('./storage').init();
  db=openDatabase();
  const a={id:'admin',role:'admin'};
  for(const [id,name] of [['old','기존교사'],['new','교과가상']])
    await addAccount(db,id,name,'teacher',[],randomUUID());
  for(const [id,name,room] of [['one','가상학생',2],['two','가상둘',3]])
    await addAccount(db,id,name,'student',['1-'+room],randomUUID(),false,{number:3});
  const start=courses.list(db,a);
  const row={grade:1,subject:'대수 심화',code:'A1',teacher:'old',students:['two'],slots:'월1',location:'1-7'};
  const save=(snapshot,classes)=>courses.publish(db,a,{...snapshot,term:1,classes,confirm:true});
  save(start,[row]);
  const parsed={year:start.year,term:1,classes:[{grade:1,subject:'대수심화',code:'A1',
    matched:true,rawTeacher:'교과가상',rawSubject:'대수심화1',rows:[[2,3,'가상학생']],slots:'월1',location:'1-7'}]};
  const {incoming}=courses.match(db,a,parsed);
  assert.equal(incoming.length,1);
  assert.equal(incoming[0].subject,row.subject);
  assert.equal(incoming[0].reviewRoster,true);
  assert.equal(incoming[0].reviewTeacher,true);
  db.prepare('INSERT INTO account_holds VALUES (?,?)').run('two',new Date().toISOString());
  const base=courses.list(db,a),next={...row,subject:'정보',code:'B1',slots:'화3',students:['one']};
  assert.throws(()=>save(base,[...base.classes,{...next,students:['two']}]),{status:400});
  assert.throws(()=>save(base,[{...base.classes[0],teacher:'new'}]),{status:400});
  assert.throws(()=>save(base,[...base.classes,{...next,code:row.code,subject:row.subject}]),{status:409});
  assert.equal(save(base,[...base.classes,next]).classes,2);
  const kept=courses.list(db,a).classes.find(c=>c.code==='A1');
  assert.equal(kept.revision,1);
  assert.deepEqual(kept.students,['two']);
  const state=()=>courses.list(db,a),before=state(),teacher={id:'old',role:'teacher'};
  const proposed=before.classes.map(c=>c.code==='B1'?{...c,slots:'금2'}:c);
  const versions=require('./timetable');
  const schedule=(mode,classes,more={})=>courses.publish(db,a,{...state(),term:1,classes,confirm:true,mode,...more});
  const added={...next,subject:'미술',code:'C1',slots:'수1'};
  schedule('draft',[...proposed,added]);
  assert.equal(courses.list(db,teacher).classes.find(c=>c.code==='B1').slots,'화3');
  assert.equal(state().classes.length,2);
  assert.throws(()=>save(before,proposed),{status:409});
  const stage=state();
  assert.throws(()=>versions.review(db,teacher,stage.versions[0].seq,stage),{status:403});
  const plan=versions.review(db,a,stage.versions[0].seq,stage);
  schedule('partial',plan.incoming,{selected:[2]});
  assert.equal(state().classes.length,3);
  assert.equal(state().classes.find(c=>c.code==='B1').slots,'화3');
  const rest=versions.review(db,a,state().versions[0].seq,state());
  assert.equal(rest.incoming.length,3);
  schedule('all',rest.incoming);
  const updated=state().classes.find(c=>c.code==='B1');
  assert.equal(updated.slots,'금2');
  const restore=versions.review(db,a,before.versions[0].seq,state());
  assert.equal(restore.incoming.length,3);
  schedule('all',restore.incoming);
  assert.equal(state().classes.find(c=>c.id===updated.id).slots,'화3');
  db.prepare('INSERT INTO course_drafts VALUES(?,?,?,?,?)').run(updated.id,'one','가상 초안','old',new Date().toISOString());
  assert.throws(()=>schedule('all',state().classes.filter(c=>c.id!==updated.id),{removed:[updated.id]}),{status:409});
  assert.ok(db.prepare('SELECT 1 FROM course_drafts WHERE course=?').get(updated.id));
  schedule('draft',[...state().classes,{...added,subject:'체육',teacher:'',code:'미확인'}]);
  const now=state(),drop={seq:now.versions[0].seq,term:1,confirm:true,token:now.token};
  assert.throws(()=>versions.discard(db,teacher,drop,courses.list),{status:403});
  assert.throws(()=>versions.discard(db,a,{...drop,token:before.token},courses.list),{status:409});
  versions.discard(db,a,drop,courses.list);
  assert.equal(state().versions[0].state,'live');
  assert.equal(state().classes.length,3);
  assert.ok(db.prepare('SELECT 1 FROM course_drafts WHERE course=?').get(updated.id));
});
