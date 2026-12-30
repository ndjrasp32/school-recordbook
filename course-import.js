'use strict';
const {execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const {reject}=require('./account-store');
const courses=require('./courses');

function parse(files){
  return new Promise((resolve,fail)=>{
    const worker=execFile('/usr/bin/python3',['-I','-B',path.join(__dirname,'course-forms.py')],
      {env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},cwd:'/',timeout:20000,killSignal:'SIGKILL',maxBuffer:12*1024**2},(err,out)=>{
        try {
          if(err)throw err;
          resolve(JSON.parse(out));
        }catch{fail(Object.assign(Error('파일 처리 한도를 넘었습니다. 학년별로 나누어 주세요.'),{status:422}));}
      });
    worker.stdin.on('error',()=>{});
    for(const file of files){
      const header=Buffer.alloc(4);
      header.writeUInt32BE(file.length);
      worker.stdin.write(header);
      worker.stdin.write(file);
    }
    worker.stdin.end();
  });
}

// The relay limits individual requests. Keep originals only in bounded,
// session-bound memory and recheck current authority after asynchronous work.
function manager(db){
  const jobs=new Map();
  let active=0;
  function clear(id){
    const row=jobs.get(id);
    if(!row)return;
    jobs.delete(id);
    clearTimeout(row.timer);
    for(const f of row.files)f.fill(0);
  }
  return async function upload(user,data,check,session){
    if(user.role!=='admin')reject(403,'관리자만 사용할 수 있습니다.');
    check();
    if(data.op==='list')return courses.list(db,user);
    if(data.op==='discard')return require('./timetable').discard(db,user,data,courses.list);
    if(data.op==='version')return require('./timetable').review(db,user,data.seq,courses.list(db,user));
    if(data.op==='begin'){
      const {sizes,kind}=data;
      if(!Array.isArray(sizes)||!['files','save'].includes(kind)||
        (kind==='files'?(sizes.length<1||sizes.length>13):sizes.length!==1)||
        sizes.some(s=>!Number.isInteger(s)||s<1||s>8*1024**2)||sizes.reduce((a,b)=>a+b,0)>24*1024**2)
        reject(400,'파일당 8MB, 전체 24MB 이내로 시간표를 선택하세요. 이동수업은 명단 ZIP도 필요합니다.');
      for(const [id,row] of jobs)if(row.session===session)clear(id);
      if(jobs.size+active>=3)reject(429,'다른 업로드를 마친 후 다시 시도하세요.');
      const job=randomUUID();
      jobs.set(job,{kind,session,files:sizes.map(n=>Buffer.alloc(n)),offsets:sizes.map(()=>0),
        timer:setTimeout(clear,600000,job).unref()});
      return {job};
    }
    const row=jobs.get(data.job);
    if(!row||row.session!==session)reject(409,'전송 시간이 지났습니다. 파일을 다시 선택하세요.');
    if(data.op==='cancel'){clear(data.job);return {ok:true};}
    if(data.op==='part'){
      const {index,offset,chunk}=data;
      if(!Number.isInteger(index)||!row.files[index]||row.offsets[index]!==offset||
         typeof chunk!=='string'||!chunk.length||chunk.length>78000)reject(400,'전송 순서를 확인하세요.');
      const bytes=Buffer.from(chunk,'base64');
      if(bytes.toString('base64')!==chunk||offset+bytes.length>row.files[index].length)reject(400,'잘못된 파일 크기입니다.');
      bytes.copy(row.files[index],offset);
      row.offsets[index]+=bytes.length;
      return {offset:row.offsets[index]};
    }
    if(data.op!=='finish'||row.files.some((f,i)=>f.length!==row.offsets[i]))reject(400,'파일 전송을 완료하세요.');
    jobs.delete(data.job);clearTimeout(row.timer);
    active++;
    try {
      if(row.kind==='save'){
        let plan;
        try{plan=JSON.parse(row.files[0].toString('utf8'));}catch{reject(400,'수업반 내용을 다시 확인하세요.');}
        if(!plan||typeof plan!=='object')reject(400,'수업반을 확인하세요.');
        return courses.publish(db,user,plan);
      }
      const parsed=await parse(row.files);
      check();
      if(parsed.error)reject(422,parsed.error);
      if(require('./year-cycle').waiting(db))reject(409,'학년도 시작을 먼저 완료하세요.');
      return courses.match(db,user,parsed);
    } finally {
      active--;
      for(const f of row.files)f.fill(0);
    }
  };
}
module.exports={manager,parse};
