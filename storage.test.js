'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {init,verify,backup,appDatabase,openKeyed,keyFile}=require('./storage');
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'recordbook-store-'));
  const old={...process.env};
  t.after(()=>{for(const k of ['RECORDBOOK_DATA_DIR','RECORDBOOK_DB_KEY_FILE'])if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];fs.rmSync(dir,{recursive:true,force:true});});
  process.env.RECORDBOOK_DATA_DIR=path.join(dir,'data');
  process.env.RECORDBOOK_DB_KEY_FILE=path.join(dir,'secret','database.key');
  return {dir,file:path.join(dir,'data','journal.sqlite')};
}
test('새 DB의 키는 독립 생성하며 키 분실, 권한 오류, 잘못된 키와 재초기화를 차단한다',t=>{
  const {file,dir}=fixture(t);
  const good=keyFile();
  process.env.RECORDBOOK_DB_KEY_FILE=path.join(dir,'data','bad.key');
  assert.throws(()=>init());assert.ok(!fs.existsSync(file));
  process.env.RECORDBOOK_DB_KEY_FILE=good;
  init();const key=fs.readFileSync(good);
  assert.equal(key.length,32);assert.equal(fs.statSync(good).mode&0o777,0o600);
  const original=fs.readFileSync(file);
  assert.throws(()=>init());
  assert.throws(()=>openKeyed(file,crypto.randomBytes(32)));
  const plain=new (require('node:sqlite').DatabaseSync)(file,{readOnly:true});
  try{assert.throws(()=>plain.prepare('SELECT count(*) FROM sqlite_schema').get());}finally{plain.close();}
  fs.chmodSync(good,0o644);assert.throws(()=>appDatabase(file));fs.chmodSync(good,0o600);
  fs.unlinkSync(good);assert.throws(()=>appDatabase(file));assert.throws(()=>init());
  assert.ok(!fs.existsSync(good));assert.deepEqual(fs.readFileSync(file),original);
  fs.writeFileSync(good,key,{mode:0o600});verify();
});
test('강제 종료 뒤 WAL에서 문장과 과제물 복구, 암호화 백업 별도 경로 검증',t=>{
  const {dir,file}=fixture(t);init();
  const runner=String.raw`
    const db=require('./storage').appDatabase(process.argv[1]);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE work (note TEXT, payload BLOB)');
    const bytes=Buffer.alloc(65536,73);db.prepare('INSERT INTO work VALUES(?,?)').run('SYNTHETIC-ENCRYPTION-CHECK',bytes);
    process.exit(0);`
  const child=spawnSync(process.execPath,['-e',runner,file],{cwd:__dirname});
  assert.equal(child.status,0);
  for(const suffix of ['','-wal','-shm']){
    const raw=fs.readFileSync(file+suffix);assert.ok(raw.length);
    assert.ok(!raw.includes('SYNTHETIC-ENCRYPTION-CHECK')&&!raw.includes(Buffer.alloc(100,73)));
  }
  const copy=path.join(dir,'recovery.sqlite');
  const live=appDatabase(file);
  try{backup(copy);assert.throws(()=>backup(copy));}finally{live.close();}
  assert.ok(!fs.readFileSync(copy).includes('SQLite format 3'));
  const db=appDatabase(copy);
  try{
    const row=db.prepare('SELECT * FROM work').get();
    assert.equal(row.note,'SYNTHETIC-ENCRYPTION-CHECK');
    assert.deepEqual(row.payload,Buffer.alloc(65536,73));
  }finally{db.close();}
});

