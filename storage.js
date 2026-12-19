'use strict';
// Plain SQLite is accepted only by the explicit offline migration tool.
// Never interpolate a key into SQL, environment values or command arguments.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto');
const Database=require('better-sqlite3-multiple-ciphers');
process.umask(0o077);
const dataDir=()=>path.resolve(process.env.RECORDBOOK_DATA_DIR||path.join(__dirname,'data'));
const database=()=>path.join(dataDir(),'journal.sqlite');
const keyFile=()=>process.env.RECORDBOOK_DB_KEY_FILE||path.join(os.homedir(),'.config','recordbook','database.key');
function insist(ok,msg='저장소 검증 실패'){if(!ok)throw Error(msg);}
function secureFile(f) {
  const m=fs.lstatSync(f);
  insist(m.isFile()&&m.uid===process.getuid()&&m.nlink===1&&(m.mode&0o077)===0,'파일 소유자와 권한을 확인하세요.');
  return m;
}
function checkLocation(f,create=false) {
  insist(path.isAbsolute(f),'키 파일은 절대 경로로 지정하세요.');
  const d=path.dirname(f);
  if(create)fs.mkdirSync(d,{recursive:true,mode:0o700});
  const s=fs.statSync(d);
  insist(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&fs.realpathSync(d)===d,'키 폴더는 소유자 전용 실제 경로여야 합니다.');
  const k=path.join(fs.realpathSync(d),path.basename(f));
  for(const root of [fs.realpathSync(__dirname),fs.realpathSync(dataDir())])
    insist(!k.startsWith(root+path.sep),'키는 소스와 데이터 폴더 밖에 보관하세요.');
}
function syncFile(f) {
  const fd=fs.openSync(f,'r');
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function createKey(f=keyFile()) {
  checkLocation(f,true);
  const key=crypto.randomBytes(32);
  try{
    fs.writeFileSync(f,key,{mode:0o600,flag:'wx',flush:true});
    syncFile(path.dirname(f));
  }finally{key.fill(0);}
}
function withKey(fn,f=keyFile()) {
  checkLocation(f);
  insist(secureFile(f).size===32,'DB 키 파일을 확인하세요.');
  const key=fs.readFileSync(f,{flag:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW});
  try{return fn(key);}finally{key.fill(0);}
}
function configure(db) {
  db.pragma("cipher='sqlcipher'");
  db.pragma('legacy=4');
  for(const [key,value] of Object.entries({cipher:'sqlcipher',legacy:4,hmac_use:1,kdf_iter:256000,hmac_algorithm:2}))
    insist(String(db.pragma(key,{simple:true}))===String(value),'DB 암호화 모드 확인 실패');
}
function openKeyed(file,key,{create=false,readonly=false}={}) {
  insist(Buffer.isBuffer(key)&&key.length===32,'DB 키가 필요합니다.');
  if(create)fs.closeSync(fs.openSync(file,'wx',0o600));
  const meta=secureFile(file);
  insist(create||meta.size>0,'빈 DB입니다. 기존 저장소를 확인하세요.');
  const db=new Database(file,{fileMustExist:true,readonly});
  try {
    configure(db);db.key(key);
    db.exec('PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;');
    db.prepare('SELECT count(*) FROM sqlite_schema').get();
    if(!readonly)db.exec('PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;');
    if(create)db.pragma('user_version=0');
    return db;
  }catch(err){db.close();throw err;}
}
function appDatabase(file) {
  insist(fs.existsSync(file)&&fs.existsSync(keyFile()),'암호화 DB 또는 키가 없습니다. 신규 설치만 node storage.js init을 실행하세요.');
  return withKey(k=>openKeyed(file,k));
}
function integrity(db) {
  insist(db.pragma('integrity_check',{simple:true})==='ok'&&!db.pragma('foreign_key_check').length,'DB 무결성 검사 실패');
}
function verify(file=database(),keyPath=keyFile()) {
  return withKey(k=>{
    const db=openKeyed(file,k,{readonly:true});
    try{integrity(db);return db.pragma('user_version',{simple:true});}finally{db.close();}
  },keyPath);
}
function init(){
  const f=database();
  fs.mkdirSync(dataDir(),{recursive:true,mode:0o700});
  insist(!fs.existsSync(f)&&!fs.existsSync(keyFile()),'기존 DB 또는 키가 있습니다. 덮어쓰지 않습니다.');
  createKey();
  withKey(k=>openKeyed(f,k,{create:true}).close());
  verify(f);
}
// Compare all tables, schema, row order, data types and BLOB bytes without logging any record.
function fingerprint(db) {
  integrity(db);
  const h=crypto.createHash('sha256');
  function add(value) {
    const b=Buffer.isBuffer(value)?value:Buffer.from(String(value));
    h.update((value===null?'null':Buffer.isBuffer(value)?'blob':typeof value)+'/'+b.length+'/');h.update(b);
  }
  for(const k of ['user_version','application_id','encoding'])add(db.pragma(k,{simple:true}));
  for(const item of db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all()){
    for(const v of Object.values(item))add(v);
    if(item.type!=='table')continue;
    const name='"'+item.name.replaceAll('"','""')+'"';
    const q=/WITHOUT\s+ROWID/i.test(item.sql)?'SELECT * FROM '+name:'SELECT rowid,* FROM '+name+' ORDER BY rowid';
    for (const row of db.prepare(q).safeIntegers().raw().iterate())for(const v of row)add(v);
  }
  return h.digest('hex');
}
function sealedCopy(source,out,key) {
  // The caller provides an offline, checkpointed source. Plain copies stay in tmpfs.
  insist(!fs.existsSync(out),'목적지 파일이 이미 있습니다.');
  insist(fs.statfsSync('/dev/shm').type===0x01021994,'메모리 작업 폴더가 필요합니다.');
  const temp=fs.mkdtempSync('/dev/shm/recordbook-convert-');
  const f=path.join(temp,'copy.sqlite');
  try {
    fs.copyFileSync(source,f,fs.constants.COPYFILE_EXCL);fs.chmodSync(f,0o600);
    const db=new Database(f,{fileMustExist:true});let before;
    try {
      db.exec('PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON');
      insist(db.pragma('journal_mode=DELETE',{simple:true})==='delete');
      before=fingerprint(db);
      configure(db);db.rekey(key);
    }finally{db.close();}
    const check=openKeyed(f,key,{readonly:true});
    try{insist(fingerprint(check)===before,'암호화 사본이 원본과 다릅니다.');}finally{check.close();}
    fs.copyFileSync(f,out,fs.constants.COPYFILE_EXCL);syncFile(out);
    const stored=openKeyed(out,key,{readonly:true});
    try{insist(fingerprint(stored)===before,'저장된 사본 확인 실패');}finally{stored.close();}
    return before;
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
function migrate(){
  const file=database();secureFile(file);
  const raw=new Database(file,{fileMustExist:true});
  let before;
  try{
    raw.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;');
    insist(raw.prepare("SELECT 1 FROM sqlite_schema WHERE name='accounts'").get(),'기존 활동기록장 DB를 확인하세요.');
    insist(raw.pragma('journal_mode=DELETE',{simple:true})==='delete','기존 서버를 정지하세요.');
    before=fingerprint(raw);
  }finally{raw.close();}
  if(!fs.existsSync(keyFile()))createKey();
  const staged=file+'.'+crypto.randomUUID()+'.new';
  try{
    withKey(key=>insist(sealedCopy(file,staged,key)===before));
    insist(!['-wal','-shm','-journal'].some(s=>fs.existsSync(file+s)),'실행 중인 DB를 확인하세요.');
    fs.renameSync(staged,file);syncFile(path.dirname(file));
  }finally{fs.rmSync(staged,{force:true});}
}
function backup(dest) {
  insist(dest&&path.isAbsolute(dest)&&!fs.existsSync(dest),'새 백업 파일의 절대 경로를 지정하세요.');
  const db=appDatabase(database());
  try{
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.exec('BEGIN IMMEDIATE');
    const wal=database()+'-wal';
    insist(!fs.existsSync(wal)||!fs.statSync(wal).size,'쓰기 작업 종료 후 다시 시도하세요.');
    fs.copyFileSync(database(),dest,fs.constants.COPYFILE_EXCL);
    syncFile(dest);
    db.exec('COMMIT');
  }finally{db.close();}
  verify(dest);syncFile(path.dirname(dest));
}
if(require.main===module){
  try {
    const cmd=process.argv[2],file=process.argv[3];
    if(cmd==='init'&&!file){init();console.log('암호화 DB 생성 완료 · 키 파일',keyFile());}
    else if(cmd==='migrate'&&!file){migrate();console.log('암호화 전환 완료 · 키 파일',keyFile());}
    else if(cmd==='verify'){verify(file);console.log('암호화 DB 열기 및 무결성 검사 통과');}
    else if(cmd==='backup'){backup(file);console.log('암호화 백업 및 검증 완료');}
    else throw Error('사용법  node storage.js init | migrate | verify [파일] | backup /경로/새파일');
  } catch(e){console.error('저장소 작업 중단 ·',e.message);process.exitCode=1;}
}
module.exports={appDatabase,openKeyed,init,createKey,verify,withKey,sealedCopy,backup,migrate,fingerprint,keyFile};

