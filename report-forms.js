'use strict';
const {field,reject}=require('./account-store');

// Each round keeps its original questions. A later change to the template must
// never silently reinterpret a submitted answer or add a requirement to a draft.
const types=['short','long','single','multi','select','date'];
const choiceTypes=['single','multi','select'];
function normalize(value=[],rounds) {
  if (!Array.isArray(value)||value.length>12) reject(400,'추가 질문은 최대 12개입니다.');
  const result=value.map((q,i)=>{
    if (!q||!types.includes(q.type)||typeof q.required!=='boolean') reject(400,'질문 형식과 필수 여부를 확인하세요.');
    const label=field(q.label,200);
    const scope=q.scope??'all';
    if (!['all','final',...Array.from({length:rounds-1},(_,j)=>String(j+1))].includes(scope))
      reject(400,'질문을 표시할 보고 회차를 확인하세요.');
    let options=[];
    if (choiceTypes.includes(q.type)) {
      if (!Array.isArray(q.options)||q.options.length<2||q.options.length>15) reject(400,'선택지는 2~15개를 입력하세요.');
      options=q.options.map(v=>field(v,100));
      if (new Set(options).size!==options.length) reject(400,'중복된 선택지를 수정하세요.');
    }
    return {id:'q'+(i+1),label,type:q.type,scope,required:q.required,options};
  });
  if (Buffer.byteLength(JSON.stringify(result))>40000) reject(400,'질문과 선택지의 전체 길이를 줄여 주세요.');
  return result;
}
function install(db,activity,questions,position,rounds) {
  const scope=position===rounds?'final':String(position);
  const applicable=questions.filter(q=>q.scope==='all'||q.scope===scope);
  if (applicable.length) db.prepare('INSERT INTO report_forms VALUES (?,?)').run(activity,JSON.stringify(applicable));
}
function questions(db,activity) {
  return JSON.parse(db.prepare('SELECT questions FROM report_forms WHERE activity=?').get(activity)?.questions||'[]');
}
function answers(db,activity,student) {
  return JSON.parse(db.prepare('SELECT answers FROM report_answers WHERE activity=? AND student=?').get(activity,student)?.answers||'{}');
}
function normalizeAnswers(form,value,submitted) {
  if (value===undefined && form.length) reject(409,'추가 질문을 불러오려면 새로고침해 주세요.');
  if (value===undefined) return {};
  if (!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(id=>!form.some(q=>q.id===id)))
    reject(400,'해당 회차의 질문만 답할 수 있습니다.');
  const output={};
  for (const q of form) {
    const v=value[q.id];
    const invalid=()=>reject(400,'답변 형식을 확인하세요. '+q.label);
    let answer;
    if (q.type==='multi') {
      const selected=v===undefined?[]:v;
      if (!Array.isArray(selected)||selected.length>q.options.length||new Set(selected).size!==selected.length||
        selected.some(o=>!q.options.includes(o))) invalid();
      answer=q.options.filter(o=>selected.includes(o));
    } else {
      answer=field(v===undefined?'':v,q.type==='long'?1500:200,false);
      if (answer&&choiceTypes.includes(q.type)&&!q.options.includes(answer)) invalid();
      if (q.type==='date'&&answer&&(!/^\d{4}-\d\d-\d\d$/.test(answer)||!Number.isFinite(Date.parse(answer))||
          new Date(answer).toISOString().slice(0,10)!==answer)) invalid();
    }
    if (submitted&&q.required&&!answer.length) reject(400,'필수 질문에 답해 주세요. '+q.label);
    output[q.id]=answer;
  }
  return output;
}
function hasAnswers(values){
  return Object.values(values).some(v=>Array.isArray(v)?v.length>0:!!String(v??'').trim());
}
function save(db,activity,student,result) {
  if (Object.keys(result).length)
    db.prepare('INSERT INTO report_answers VALUES (?,?,?) ON CONFLICT(activity,student) DO UPDATE SET answers=excluded.answers')
      .run(activity,student,JSON.stringify(result));
}
function populate(db,rows) {
  const read=db.prepare('SELECT f.questions,a.answers FROM report_forms f LEFT JOIN report_answers a ON a.activity=f.activity AND a.student=? WHERE f.activity=?');
  for (const r of rows) {
    const data=read.get(r.student,r.activity);
    if (data) {
      r.questions=JSON.parse(data.questions);
      r.answers=JSON.parse(data.answers||'{}');
    }
  }
}
function pairs(row) {
  return (row.questions||[]).map(q=>({question:q.label,answer:row.answers?.[q.id]??''}));
}
function asText(v) {return Array.isArray(v)?v.join(' / '):v;}
function summary(row) {
  return pairs(row).map(p=>p.question+' — '+asText(p.answer)).join('\n');
}

// Only the activity owner can collect the whole cohort. A homeroom teacher
// and a grade lead continue to use the narrower annual roster export.
function collect(db,user,activity) {
  if (user.role!=='teacher') reject(403,'활동 개설 교사만 사용할 수 있습니다.');
  const task=db.prepare('SELECT p.title,s.label,s.program FROM program_steps s JOIN active_programs p ON p.id=s.program WHERE p.owner=? AND s.activity=?')
    .get(user.id,field(activity,80));
  if (!task) reject(404,'운영 중인 회차를 찾을 수 없습니다.');
  const form=questions(db,activity);
  const rows=db.prepare(`SELECT m.room,s.id,s.name,
    CASE WHEN pending.activity IS NOT NULL THEN 'revising' ELSE r.status END status,r.doing,r.learning,r.next,r.feedback,a.answers
    FROM live_participants p JOIN accounts s ON s.id=p.student JOIN memberships m ON m.account=s.id
    LEFT JOIN school_rooms c ON c.room=m.room LEFT JOIN student_profiles sp ON sp.account=s.id
    LEFT JOIN records r ON r.student=s.id AND r.activity=? AND r.status!='draft'
    LEFT JOIN records pending ON pending.student=s.id AND pending.activity=? AND pending.status='draft' AND pending.reviewer IS NOT NULL
    LEFT JOIN report_answers a ON a.activity=r.activity AND a.student=r.student
    WHERE p.program=? AND p.state='accepted' ORDER BY c.grade,c.num,sp.number,s.id`).all(activity,activity,task.program);
  return [['활동','회차','학급','학생 아이디','이름','제출 상태','한 일','배운 점','다음 계획',...form.map(q=>q.label),'검토 의견'],
    ...rows.map(r=>{
      const data=JSON.parse(r.answers||'{}');
      return [task.title,task.label,r.room,r.id,r.name,{approved:'확정',submitted:'검토 대기',returned:'보완 요청',revising:'보완 중'}[r.status]||'미제출',
        r.doing,r.learning,r.next,...form.map(q=>asText(data[q.id])),r.status==='submitted'?'':r.feedback];
    })];
}
module.exports={hasAnswers,normalize,install,questions,answers,normalizeAnswers,save,populate,pairs,summary,collect};

