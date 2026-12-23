'use strict';
const {reject}=require('./account-store');

// One row per outbound request, including revisions. No student, prompt, key,
// document, draft, provider error text or external request identifiers.
function migrate(db){
  db.exec(`CREATE TABLE IF NOT EXISTS ai_calls(
    seq INTEGER PRIMARY KEY AUTOINCREMENT, year INTEGER NOT NULL, month TEXT NOT NULL,
    teacher TEXT REFERENCES accounts(id) ON DELETE SET NULL, shared INTEGER NOT NULL,
    provider TEXT NOT NULL, model TEXT NOT NULL, revision INTEGER NOT NULL,
    success INTEGER, input INTEGER, cached INTEGER, output INTEGER, nanos INTEGER
  );
  CREATE INDEX IF NOT EXISTS ai_calls_by_year ON ai_calls(year,month,teacher);
  PRAGMA user_version=14;`);
}
// Standard text generation, USD per million ordinary input / cached input /
// output tokens. Freeze the estimated charge per request when it is made.
// Unlisted models are unpriced, never silently billed as the default model.
function rates(provider,model,time){
  switch(provider+'/'+model){
    case 'solar/solar-pro-4':return [.15,.03,.60];
    case 'gemini/gemini-3.6-flash':return time<Date.UTC(2027,0,1)?[.75,.075,3.75]:[1.50,.15,7.50];
    case 'openai/gpt-5-mini':return [.25,.025,2];
    default:return null;
  }
}
const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=1e9;
function tokens(provider,response){
  const u=response?.usageMetadata, v=response?.usage;
  let input,output,cached;
  if(provider==='gemini'){
    input=u?.promptTokenCount;
    cached=u?.cachedContentTokenCount??0;
    const thoughts=u?.thoughtsTokenCount??0;
    if(!count(thoughts)||!count(u?.toolUsePromptTokenCount??0))return null;
    if(count(u?.candidatesTokenCount))output=u.candidatesTokenCount+thoughts;
    else if(count(u?.totalTokenCount))output=u.totalTokenCount-input-(u.toolUsePromptTokenCount??0);
    if(count(input))input+=u?.toolUsePromptTokenCount??0;
  }else if(provider==='solar'){
    input=v?.prompt_tokens;output=v?.completion_tokens;
    cached=v?.prompt_tokens_details?.cached_tokens??v?.cached_tokens??0;
  }else if(provider==='openai'){
    input=v?.input_tokens;output=v?.output_tokens;cached=v?.input_tokens_details?.cached_tokens??0;
  }
  return count(input)&&count(output)&&count(cached)&&cached<=input?{input,cached,output}:null;
}
function start(db,teacher,{shared,provider,model},revision,time=Date.now()){
  const month=new Date(time+9*3600000).toISOString().slice(0,7);
  const seq=db.prepare(`INSERT INTO ai_calls(year,month,teacher,shared,provider,model,revision)
    VALUES ((SELECT year FROM school_settings),?,?,?,?,?,?)`).run(month,teacher,shared,provider,model,+revision).lastInsertRowid;
  const price=rates(provider,model,time);
  return (success,response)=>{
    const usage=tokens(provider,response);
    const {input=null,cached=null,output=null}=usage||{};
    const nanos=usage&&price?Math.round(1000*((input-cached)*price[0]+cached*price[1]+output*price[2])):null;
    db.prepare('UPDATE ai_calls SET success=?,input=?,cached=?,output=?,nanos=? WHERE seq=? AND success IS NULL')
      .run(+success,input,cached,output,nanos,seq);
  };
}
function report(db,user){
  if(user.role!=='admin')reject(403,'관리자만 AI 사용량을 확인할 수 있습니다.');
  const {year}=db.prepare('SELECT year FROM school_settings').get();
  const rows=db.prepare(`SELECT c.teacher id,a.name,c.month,c.shared,c.provider,c.model,
    count(*) calls,sum(c.revision) revisions,count(*)-count(c.input) unknown,
    count(*)-count(c.nanos) unpriced,total(c.input) input,total(c.cached) cached,
    total(c.output) output,total(c.nanos) nanos,total(c.success=0) failed,
    total(c.success IS NULL) pending FROM ai_calls c LEFT JOIN accounts a ON a.id=c.teacher
    WHERE c.year=? GROUP BY c.teacher,c.month,c.shared,c.provider,c.model ORDER BY c.month DESC,a.name,c.teacher`).all(year);
  return {year,rows};
}
module.exports={migrate,start,report};
