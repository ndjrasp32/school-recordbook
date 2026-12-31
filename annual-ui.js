'use strict';

// A single open student's edits live only in memory. Each area retains the
// version editing began from, including when a report is opened and closed.
function studentEditor(initial,{get,post,providers,localTime,lastDay,active,nextStudent}) {
  let data=initial, area=workspace.areas[0], source=workspace.ai.personal?'personal':'shared';
  const student=data.student.id,schoolYear=data.recordRules.schoolYear;
  const buffers=new Map(),picked=new Map(),targets=new Set();
  let filter='',routing=false,generating=false,historyRows=[];
  const areas=workspace.areas;
  const canPick=r=>r.status==='approved'&&!!(r.doing||r.learning||r.feedback||r.next||hasAnswers(r)||included(r).length);
  // File text is opt-in, independent of "select all" for ordinary report fields.
  const documents=new Map();
  let reading=null;
  const available=r=>r.status==='approved' && !['progress','none'].includes(r.fileMode)
    ? (r.attachments||[]).filter(f=>['application/pdf','application/hwp+zip','text/plain'].includes(f.mediaType)):[];
  const included=r=>available(r).filter(f=>documents.has(f.id)).map(f=>documents.get(f.id));
  const forget=r=>{for(const f of r.attachments||[]) documents.delete(f.id);};
  function fileActions(r) {
    if (!data.home || !available(r).length) return '';
    if (!r.categories.some(a=>areas.includes(a))) return '<p class="ed-guidance">기타 활동은 학생부 AI 작성 근거에서 제외됩니다.</p>';
    if (!areas.includes(r.destination)) return '<p class="ed-guidance">학생부 영역을 배정하면 최종 보고서 본문을 선택할 수 있습니다.</p>';
    return `<div class="ed-files"><strong>AI 작성용 첨부 본문</strong>
      ${available(r).map(f=>`<div><span>${h(f.name)}</span>${button('document',documents.has(f.id)?'선택한 본문 확인':'본문 확인','btn btn-outline',`data-id="${h(f.id)}" ${generating||routing?'disabled':''}`)}</div>`).join('')}
      <small>파일 원본은 학교 서버에 남습니다. 직접 확인해 선택한 부분만 AI 작성에 사용합니다.</small></div>`;
  }
  async function inspectDocument(id) {
    if (generating||routing||!data.home) return;
    const r=data.reports.find(row=>available(row).some(f=>f.id===id));
    if (!r||!areas.includes(r.destination)) return;
    const file=available(r).find(f=>f.id===id),prior=documents.get(id);
    const d=open('최종 보고서 본문 확인','<p role="status" data-reading>학교 서버에서 본문을 읽고 있습니다. 스캔 문서는 조금 더 걸릴 수 있습니다.</p>');
    const marker=d.querySelector('[data-reading]');
    reading=null;
    let result;
    try {result=await post('report-text',{student,id});}
    catch(err) {
      if (active()&&marker.isConnected&&d.open) marker.textContent=err.message;
      if (err.status===401) failed(err);
      return;
    }
    if (!active()||!marker.isConnected||!d.open) return;
    const middle=data.reports.filter(t=>idOf(t)===idOf(r)&&t.fileMode==='progress'&&eligible({destination:r.destination,reports:[t]}).length);
    const lengths=result.chunks.map(c=>c.text.length);
    reading={id,r,proof:result.proof,middle,lengths};
    const count=result.chunks.length;
    const checked=prior?.proof===result.proof?prior.parts:
      (prior||lengths.reduce((n,m)=>n+m,0)>48000?[]:null);
    const ocr=result.chunks.some(c=>c.label.includes('문자 인식'));
    marker.outerHTML=`<p class="doc-name">${h(file.name)} · ${count}개 구간</p>
      <p class="ed-guidance">${ocr?'문자 인식 결과에 오류가 있을 수 있습니다. ':''}원문과 대조하고 개인정보나 다른 학생의 내용이 있는 구간은 제외하세요.</p>
      ${result.skipped.length?`<p class="ed-warning">본문을 읽지 못한 페이지 · ${h(result.skipped.join(', '))}</p>`:''}
      <div class="ed-row doc-tools"><small data-doc-size aria-live="polite"></small>${link('parts-all','모두 선택')}${link('parts-none','모두 해제')}</div>
      <div class="doc-sections">${result.chunks.map((c,i)=>`<section>
        <label class="inline-check"><input name="docPart" type="checkbox" value="${i}" ${(!checked||checked.includes(i))?'checked':''}>${i+1}. ${h(c.label)}</label>
        <p>${h(c.text)}</p></section>`).join('')}</div>
      ${middle.length?`<label class="inline-check"><input type="checkbox" name="withMiddle" ${!prior||middle.every(m=>picked.has(m.activity))?'checked':''}>같은 활동의 확정 중간 보고 ${middle.length}건도 근거에 추가</label>`:''}
      <p class="ed-warning">선택한 구간과 최종 보고를 ${h(r.destination)} 근거에 넣습니다. 전송 전 전체 내용을 한 번 더 확인합니다.</p>
      <p class="form-message" role="alert"></p>
      <div class="ed-actions">${prior?sub('doc-remove','첨부 근거 제외'):sub('close','취소')}${button('doc-add','선택한 본문 반영','btn btn-primary')}</div>`;
    updateDocumentSize();
  }
  function updateDocumentSize() {
    const d=modal(),counter=d?.querySelector('[data-doc-size]');
    if (!reading||!counter) return;
    const parts=[...d.querySelectorAll('[name=docPart]:checked')];
    const size=parts.reduce((total,el)=>total+reading.lengths[Number(el.value)],0);
    counter.textContent=parts.length+'개 구간 · '+size.toLocaleString('ko-KR')+'자 선택';
    d.querySelector('.form-message').textContent=size>48000?'한 영역에 사용할 수 있는 전체 근거는 48,000자까지입니다. 필요한 구간만 선택하세요.':'';
    d.querySelector('[data-do=ed-doc-add]').disabled=!size||size>48000;
  }
  function applyDocument(op) {
    const d=modal();
    if (!d?.open || !reading || generating || routing) return;
    const {id,r,proof,middle}=reading;
    if (op==='parts-all'||op==='parts-none') {
      for (const el of d.querySelectorAll('[name=docPart]')) el.checked=op==='parts-all';
      updateDocumentSize();
      return;
    }
    if (op==='doc-remove') {
      documents.delete(id);
      if (!eligible({destination:r.destination,reports:[r]}).length) pick([r.activity],r.destination,false);
    } else {
      const parts=[...d.querySelectorAll('[name=docPart]:checked')].map(el=>Number(el.value));
      if (!parts.length) {d.querySelector('.form-message').textContent='본문 구간을 하나 이상 선택하세요.';return;}
      documents.set(id,{id,proof,parts});
      pick([r.activity],r.destination,true);
      if (d.querySelector('[name=withMiddle]')?.checked) pick(middle.map(t=>t.activity),r.destination,true);
    }
    reading=null;
    d.close();
    refreshPicks();
  }
  const hasAnswers=r=>r.questions?.some(q=>r.answers?.[q.id]?.length);
  const idOf=r=>r.program||r.activity;
  const label=a=>a===areas[2]?'행발':a===areas[0]?'자율':a===areas[1]?'진로':a;
  const keys=['personal','shared'].filter(k=>workspace.ai[k]);
  const section=a=>data.sections.find(s=>s.area===a);
  const short=a=>a===workspace.areas[2]?'행발':a;
  const saved=()=>data.sections.filter(s=>s.body).length;
  const form=()=>root.querySelector('form[data-school=section]');
  const modal=()=>root.querySelector('.annual-modal');
  function buffer(a) {
    if (!buffers.has(a)) {
      const row=section(a);
      buffers.set(a,{text:row?.body||'',version:row?.version||0,extra:false,drafts:[]});
    }
    return buffers.get(a);
  }
  const changed=a=>buffer(a).text!==(section(a)?.body||'');
  const dirty=()=>routing||generating||[...buffers.keys()].some(a=>changed(a)||buffer(a).drafts.length||buffer(a).saving);
  function update(next) {
    if (!next.home) {documents.clear();picked.clear();targets.clear();for(const b of buffers.values()) b.drafts=[];}
    for (const a of buffers.keys()) {
      const b=buffer(a);
      if (!changed(a)&&!b.saving) {
        const saved=next.sections.find(s=>s.area===a);
        if(b.version!==(saved?.version||0)){
          Object.assign(b,{text:saved?.body||'',version:saved?.version||0,ai:false});
          delete b.basis;delete b.before;delete b.beforeBasis;
        }
      }
    }
    for (const old of data.reports) {
      const fresh=next.reports.find(r=>r.activity===old.activity);
      if (!fresh||fresh.status!=='approved'||old.destination!==fresh.destination||old.version!==fresh.version) forget(old);
    }
    const stillValid=new Map([...next.reports.filter(canPick).map(r=>[r.activity,r.destination]),...next.observations.map(n=>[n.id,n.area])]);
    for (const [id,a] of picked) if (stillValid.get(id)!==a) picked.delete(id);
    data=next;
  }
  const button=(op,text,cls='',attr='')=>`<button type="button" data-do="ed-${op}" class="${cls}" ${attr}>${text}</button>`;
  const sub=(op,text)=>button(op,text,'btn btn-outline');
  const link=(op,text)=>button(op,text,'ed-link');
  const date=d=>h(d.slice(5).replace('-','.'));
  const badge=a=>`<span class="ed-kind k${workspace.areas.indexOf(a)}">${h(short(a))}</span>`;
  function noteBody(e){
    const attr=`data-id="${h(e.id)}"`;
    return `<div class="ed-report"><p class="journal-text">${h(e.body)}</p>
      <small>최초 작성 ${h(e.authorName)} · ${h(localTime(e.created))}${e.version>1?`<br>최근 수정 ${h(e.editorName)} · ${h(localTime(e.updated))}`:''}</small>
      ${data.home?`<div class="ed-row">${button('note-edit','관찰 기록 수정','ed-link',attr)}
      ${e.version>1?button('note-history','수정 이력 보기','ed-link',attr):''}</div>`:'<small>담임 관찰 · 조회 전용</small>'}</div>`;
  }
  function reportBody(r) {
    if(r.status==='revising')return `<div class="ed-report"><strong>${h(r.stepLabel||'활동 보고서')}</strong> · 보완 중<p>학생이 다시 제출하면 내용을 확인할 수 있습니다.</p></div>`;
    return `<div class="ed-report"><div class="ed-row"><strong>${h(r.stepLabel||'활동 보고서')}</strong>${tag(r.status)}</div>
    ${[['한 일',r.doing],['배운 점',r.learning],['다음 계획',r.next],[r.status==='returned'?'보완 요청':'검토 의견',r.status==='submitted'?'':r.feedback]].filter(x=>x[1]).map(([k,v])=>`<div><b>${k}</b><p>${h(v)}</p></div>`).join('')}
    ${reportQuestions.review(r)}${r.attachments.length?attachmentList(r.attachments):''}${fileActions(r)}
    <button class="ed-link" type="button" data-do="report" data-id="${h(r.activity)}" data-who="${h(student)}">보고서 열기 →</button></div>`;
  }
  function entries() {
    const groups=new Map(data.programs.map(p=>[p.id,{...p,reports:[]}]));
    for (const r of [...data.reports,...(data.revisions||[])]) {
      const id=idOf(r);
      if (!groups.has(id)) groups.set(id,{...r,id,reports:[]});
      groups.get(id).reports.push(r);
    }
    for (const g of groups.values()) g.reports.sort((a,b)=>(a.position||0)-(b.position||0));
    return [...groups.values(),...data.observations.map(o=>({...o,categories:[o.area],destination:o.area,note:true}))]
      .sort((a,b)=>b.day.localeCompare(a.day));
  }
  function eligible(e) {
    if (!areas.includes(e.destination)) return [];
    if (e.note) return [e.id];
    return e.reports.filter(r=>canPick(r)&&(r.doing||r.learning||r.feedback||r.next||included(r).length||buffer(e.destination).extra)).map(r=>r.activity);
  }
  function grounds(a) {
    const reports=data.reports.filter(r=>r.destination===a&&picked.get(r.activity)===a&&canPick(r));
    const notes=data.observations.filter(n=>n.area===a&&picked.get(n.id)===a);
    return {reports,notes,count:new Set(reports.map(idOf)).size,n:reports.length+notes.length};
  }
  function chosenAreas() {return areas.filter(a=>targets.has(a)&&grounds(a).n);}
  function pick(ids,a,on) {
    for (const id of ids) {
      if (on) picked.set(id,a);
      else {
        picked.delete(id);
        const r=data.reports.find(row=>row.activity===id);
        if (r) forget(r);
      }
    }
    if (on) targets.add(a);
    else if (!grounds(a).n) targets.delete(a);
  }
  function batchBar() {
    const enabled=chosenAreas();
    const controls=areas.map(a=>{
      const g=grounds(a);
      return `<label class="area-pick"><input type="checkbox" name="targetArea" value="${h(a)}" ${targets.has(a)?'checked':''} ${generating?'disabled':''}>
        <strong>${h(label(a))}</strong> <span>${g.count}개${g.notes.length?' · 관찰 '+g.notes.length+'건':''}</span></label>`;
    }).join('');
    const submit=button('preview',generating?'초안 작성 중…':(enabled.length?enabled.length+'개 영역 ':'')+'전송 내용 확인','btn btn-primary',!enabled.length||generating||routing?'disabled':'');
    const hint=!keys.length?'AI 연결 전에도 관찰 기록과 학생부를 직접 작성하고 저장할 수 있습니다.':
      enabled.length?'전송 내용을 확인한 뒤 초안을 만드세요. 편집란에 적용하고 저장해야 학생부에 반영됩니다.':
      picked.size?'선택한 근거가 있는 영역을 체크하세요.':'연간 활동에서 확정 보고서나 관찰 기록을 선택하면 해당 영역이 자동으로 체크됩니다.';
    return `<div class="batch-line"><div class="batch-areas"><b>${icons.spark} AI 작성 영역</b>${controls}</div>
      <div class="batch-go">${keys.length?`<select aria-label="AI 연결" name="source" ${generating?'disabled':''}>${keys.map(k=>`<option value="${k}" ${source===k?'selected':''}>${k==='personal'?'개인':'학교 공용'} · ${h(providers[workspace.ai[k].provider])}</option>`).join('')}</select>${submit}`:
       '<button type="button" class="btn btn-outline" data-panel="ai">AI 연결 설정</button>'}</div></div>
      <div class="batch-help">${generating?'영역별로 순서대로 작성하고 있습니다. 이 화면을 유지하세요.':routing?'기록 영역을 저장하고 있습니다.':
      hint} ${picked.size?link('clear','근거 선택 초기화'):''}</div>`;
  }
  const inView=e=>!filter||(e.destination?e.destination===filter:e.categories.includes(filter));
  function timeline() {
    const all=entries(),show=all.filter(inView);
    const options=[...new Set([...areas,...all.flatMap(e=>e.categories)])];
    const canSelect=data.home&&show.some(e=>eligible(e).length);
    return `<div class="ed-row ed-head"><h2>연간 활동 기록</h2>${data.home?link('note','＋ 관찰 기록 추가'):''}</div>
      <div class="ed-row ed-stats"><span>활동 <b>${show.filter(e=>!e.note).length}</b>　보고서 <b>${show.reduce((n,e)=>n+(e.reports?.filter(r=>r.status!=='revising').length||0),0)}</b>${data.home?'　관찰 <b>'+show.filter(e=>e.note).length+'</b>':''}</span>
      <select aria-label="기록 영역 필터" data-ed-filter><option value="">전체 영역</option>${options.map(a=>`<option value="${h(a)}" ${a===filter?'selected':''}>${h(short(a))}</option>`).join('')}</select></div>
      ${canSelect?`<div class="proof-tools"><span>AI 근거 선택</span>${link('all','목록 전체 선택')}${link('none','해제')}</div>`:''}
      <div class="ed-stream" tabindex="0" aria-label="최근 활동부터 보기">${show.map(e=>{
        const rows=e.reports||[],ids=eligible(e),some=ids.some(id=>picked.get(id)===e.destination);
        const multi=e.categories.length>1&&rows.some(r=>canPick(r)||available(r).length);
        const fileCount=rows.flatMap(included).length;
        const fileHint=data.home&&areas.includes(e.destination)&&rows.some(r=>available(r).length)?`<small class="doc-hint">${fileCount?'첨부 본문 '+fileCount+'개 선택됨':'펼쳐서 첨부 본문 선택'}</small>`:'';
        const state=rows.length===1?tag(rows[0].status):rows.length?`<span class="tag tag-blue">확정 ${rows.filter(r=>r.status==='approved').length}/${rows.length}${rows.some(r=>r.status==='revising')?' · 보완 중':''}</span>`:'<span class="tag tag-gray">미제출</span>';
        const name=e.note?'담임 관찰 기록':e.title;
        const action=data.home?`<div class="pick-side">${ids.length?`<input type="checkbox" name="entry" aria-label="${h(name)} 근거 선택" value="${h(e.id)}" ${ids.every(id=>picked.get(id)===e.destination)?'checked':some?'data-partial':''} ${routing||generating?'disabled':''}>`:''}</div>`:'';
        const destination=multi&&data.home?`<div class="route-line"><label>학생부 배정<select name="destination" data-entry="${h(e.id)}" aria-label="${h(name)} 기록 영역" ${routing||generating?'disabled':''}>
          <option value="">영역 선택</option>${e.categories.map(a=>`<option value="${h(a)}" ${e.destination===a?'selected':''}>${h(short(a))}</option>`).join('')}</select></label>
          <small>${e.destination?'학생별 배정 저장됨':'한 영역을 정해 주세요'}</small></div>`:'';
        return `<div class="entry-wrap ${some?'has-picked':''}" data-key="${h(e.id)}">${action}<div>
          <details class="ed-entry"><summary><time datetime="${h(e.day)}" title="${h(e.day)}">${date(e.day)}</time>
          <span class="ed-event"><strong>${h(name)}</strong>
          <span>${e.categories.map(badge).join('')}<span>${h(e.note?e.authorName:e.teacher)} 교사</span></span>${fileHint}${rows.some(r=>r.amended)?'<small class="sch-late">확정 후 수정 · 학생부 근거 확인</small>':''}</span>
          ${e.note?'<span class="tag tag-gray">관찰</span>':state}<i aria-hidden="true"></i></summary>
          ${e.note?noteBody(e):rows.length?rows.map(r=>`${data.home&&rows.length>1&&ids.includes(r.activity)?`<label class="inline-check round-pick"><input type="checkbox" name="roundPick" value="${h(r.activity)}" ${picked.has(r.activity)?'checked':''} ${routing||generating?'disabled':''}>${h(r.stepLabel)} 근거로 사용</label>`:''}${reportBody(r)}`).join(''):'<div class="ed-report">참여 중이며 제출한 보고서가 없습니다.</div>'}</details>${destination}</div></div>`;
      }).join('')||`<p class="sch-empty">${all.length?'이 영역에 활동 기록이 없습니다. '+link('show-all','전체 영역 보기'):
        data.home?'참여한 활동이 없습니다. 관찰 기록 추가로 학생의 행동을 기록할 수 있습니다.':'참여한 활동이 없습니다.'}</p>`}</div>`;
  }
  function tabs() {
    return areas.map(a=>{
      const b=buffer(a);
      const marker=b.running?'작성 중':b.drafts.length?'새 초안 '+b.drafts.length:b.error?'확인':changed(a)?'수정 중':section(a)?.body?icons.check:'';
      return button('area',h(short(a))+`<span class="ed-mark">${marker}</span>`,'ed-tab',`data-id="${h(a)}" aria-pressed="${area===a}"`);
    }).join('');
  }
  function proofControls() {
    const b=buffer(area),g=grounds(area),reports=data.reports.filter(r=>r.categories.includes(area));
    const candidates=entries().filter(e=>e.destination===area||(!e.destination&&e.categories.includes(area)));
    const hasExtra=reports.some(r=>r.destination===area&&r.status==='approved'&&hasAnswers(r));
    const guide=g.n?'활동은 3개 안팎을 권장하며 개수 제한은 없습니다. 교사 평가도 함께 반영합니다.':
      !candidates.length?'이 영역에 활동 기록이 없습니다.':
      candidates.some(e=>eligible(e).length)?'연간 활동 기록에서 사용할 활동이나 관찰을 선택하세요.':
      candidates.some(e=>!e.destination&&e.reports?.some(r=>r.status==='approved'))?'여러 영역에 해당하는 활동은 먼저 학생부 배정에서 한 영역을 정하세요.':
      reports.some(r=>r.destination===area&&available(r).length)?'활동을 펼쳐 최종 보고서의 본문 확인을 누르고 필요한 구간을 선택하세요.':
      hasExtra?'추가 질문과 답변을 포함한 후 활동을 선택하세요.':'아직 선택할 수 있는 확정 보고서가 없습니다. 담임 관찰 기록도 근거로 쓸 수 있습니다.';
    return `<div class="ed-proof">
      <div class="ed-row"><strong>${h(label(area))} 근거　활동 ${g.count}개 · 관찰 ${g.notes.length}건</strong>${g.n&&keys.length&&!generating&&!routing?link('preview-one','이 영역만 작성'):''}</div>
      <div class="ed-guidance">${guide}</div>
      ${hasExtra?`<label class="inline-check"><input type="checkbox" name="includeExtra" ${b.extra?'checked':''} ${generating?'disabled':''}>추가 질문과 답변도 포함</label>`:''}
      </div>`;
  }
  function status() {
    const b=buffer(area),row=section(area);
    if (b.saving) return '저장 중…';
    if (b.running) return 'AI 초안 작성 중…';
    if (b.drafts.length) return '미적용 초안은 이 학생 화면을 떠나면 사라집니다.';
    if (changed(area)) return b.ai?(b.text===b.original?'AI 초안 · 저장 전':'AI 초안 수정 중 · 저장 전'):'수정 중 · 저장 전';
    const other=areas.filter(a=>a!==area&&(changed(a)||buffer(a).drafts.length));
    const current=row?'저장됨 · '+h(row.editorName)+' · '+h(localTime(row.updated)):'아직 저장된 내용이 없습니다.';
    return current+(other.length?'<br>저장 전 문장 또는 초안 · '+h(other.map(label).join(', ')):'');
  }
  function draftValid(draft,a,info=data) {
    return !!draft.basis?.length&&draft.basis.every(([id,v])=>
      info.reports.some(r=>r.activity===id&&r.version===v&&r.destination===a&&r.status==='approved')||
      info.observations.some(o=>o.id===id&&o.version===v&&o.area===a));
  }
  function sourceTitles(item) {
    const names=new Map();
    for (const r of data.reports) if (item.reportIds.includes(r.activity)) {
      names.set(idOf(r),data.programs.find(p=>p.id===r.program)?.title||r.title);
    }
    return [...names.values(),...(item.documents?.length?['첨부 본문 '+item.documents.length+'개']:[]),...(item.observationIds.length?['담임 관찰 '+item.observationIds.length+'건']:[])].join(' · ');
  }
  function editor() {
    const b=buffer(area),draft=b.drafts[b.index||0];
    return `<div class="ed-row ed-head"><h2>학생부 작성</h2>${link('summary','저장본 보기 '+saved()+' / 3')}</div>
      <div class="ed-tabs" role="group" aria-label="학생부 영역">${tabs()}</div>
      <form data-school="section" data-copy="section" data-pupil="${h(student)}" data-entry="${h(area)}" data-version="${b.version||0}" autocomplete="off">${data.home?proofControls():''}
      ${b.drafts.length?`<section class="ed-proposal">
        <div class="ed-row"><strong>AI 초안 · 적용 전</strong>${b.drafts.length>1?`<select name="draftIndex" aria-label="비교할 초안">${b.drafts.map((d,i)=>`<option value="${i}" ${i===b.index?'selected':''}>초안 ${b.drafts.length-i} · ${h(d.time)}</option>`).join('')}</select>`:''}</div>
        <small class="draft-sources">작성 근거　${h(draft.sources)}</small>
        <p>${h(draft.text)}</p>
        <div class="ed-row">${count(draft.text)}${draft.revised?'<small>한 번 더 다듬은 초안 · 첫 응답은 초안 목록에서 확인하세요.</small>':''}</div>
        ${exceeds(draft.text)||draft.review?'<p class="ed-over" role="status">원문을 그대로 보존했습니다. '+warning(draft.text)+' 교사 평가와 문단 구성을 확인하세요.</p>':''}
        ${draftValid(draft,area)?'':'<p class="ed-over">보고서·관찰 내용이나 배정이 바뀌었습니다. 최신 근거를 확인하고 다시 작성하세요.</p>'}
        <div class="ed-row">${link('discard','초안 버리기')}${draftValid(draft,area)?(b.text?sub('append','기존 문장에 덧붙이기'):'')+sub('apply',b.text?'새 초안으로 바꾸기':'편집란에 적용'):''}</div></section>`:''}
      ${b.conflict?`<section class="ed-proposal" role="alert"><b>다른 교사가 저장한 최신 문장 · ${h(b.conflict.editorName)}</b>
        <p>${h(b.conflict.body)}</p><p>아래 편집란에 내 문장이 남아 있습니다. 비교한 뒤 기준을 선택하세요.</p>
        <div class="ed-row">${link('keep-mine','내 문장 유지 후 편집')}${link('take-latest','최신 문장 불러오기')}</div></section>`:''}
      ${b.basis&&!draftValid(b,area)?'<p class="ed-over" role="alert" data-basis-warning>작성 근거가 달라져 저장할 수 없습니다. 새 초안을 만들거나 편집란을 비우고 직접 다시 작성하세요.</p>':''}
      <input type="hidden" name="basis" value="${h(b.basis?JSON.stringify(b.basis):'')}">
      <div class="ed-who">${h(data.student.name)} · ${h(studentCode(data.student.room,data.student.number)||student)}</div><div class="ed-row ed-label"><label for="ed-body">${h(area===workspace.areas[0]?'자율·자치활동':area)}</label><output for="ed-body" data-ed-count>${count(b.text)}</output></div>
      <textarea id="ed-body" aria-describedby="ed-limit-note" name="body" maxlength="6000" rows="8" required placeholder="${data.home&&keys.length&&grounds(area).n?'직접 작성하거나 위에서 전송 내용을 확인한 뒤 AI 초안을 만들어 보세요.':'근거를 확인하고 이 영역의 학생부 문장을 작성하세요.'}" ${b.saving?'readonly':''}>${h(b.text)}</textarea>
      <div id="ed-limit-note" class="ed-limit-note">${h(handbookLabel(data.recordRules))}<br>한글 3바이트 · 영문·숫자·공백·줄바꿈 1바이트</div>
      <div class="ed-over" role="alert" data-ed-warning>${warning(b.text)}</div>
      <p class="form-message" role="alert">${h(b.error||'')}</p>
      <div class="ed-row ed-foot"><div><span role="status" data-ed-status>${status()}</span>
      ${button('undo','되돌리기','ed-link',(!changed(area)&&b.before===undefined)||b.saving?'hidden':'')} ${section(area)?.version>1?link('history','저장 이력 · 이전 문장 복원'):''}</div>
      <button type="submit" class="btn btn-primary" ${b.saving||!changed(area)||!b.text.trim()||exceeds(b.text)?'disabled':''}>${h(short(area))} 저장</button></div></form>
      ${nextLink()}`;
  }
  function nextLink(){
    const next=nextStudent?.();
    return `<div class="batch-help"><span>학생부는 영역별로 저장합니다.</span>${next?
        `<button type="button" class="ed-link" data-adjacent="${h(next.id)}">다음 학생 · ${h(next.name)} (${h(studentCode(next.room,next.number)||next.id)}) →</button>`:
        link('back','학급 명단으로 돌아가기')}</div>`;
  }
  // Keep the current editor mounted. Switching years must not discard drafts,
  // change AI selections or expose controls for any closed report.
  let yearRequest=0,expiryTimer;
  function yearPicker(){
    if(!data.home||!data.priorYears?.length||panel!=='annual')return '';
    const tab=(key,title)=>button('year',title,'year-choice',`data-year="${key}" aria-pressed="${key==='current'}"`);
    return `<div class="record-years" role="group" aria-label="학생 기록 학년도">
      ${tab('all','전체 학년')}
      ${data.priorYears.map(t=>tab(t.year,h(t.grade)+'학년 <small>'+t.year+'</small>')).join('')}
      ${tab('current',h(data.student.grade)+'학년 <small>올해</small>')}
    </div><section data-year-reader hidden aria-label="학년도별 기록 조회"></section>`;
  }
  function readOnlyYear(info){
    const {term,programs,reports,observations,sections}=info;
    const groups=new Map(programs.map(p=>[p.id,{...p,reports:[]}]));
    for(const r of reports){
      const id=idOf(r);
      if(!groups.has(id))groups.set(id,{...r,reports:[]});
      groups.get(id).reports.push(r);
    }
    function reportText(r){
      return `<div class="ed-report"><div class="ed-row"><strong>${h(r.stepLabel||'활동 보고서')}</strong>${tag(r.status)}</div>
      ${[['한 일',r.doing],['배운 점',r.learning],['다음 계획',r.next],[r.status==='returned'?'보완 요청':'검토 의견',r.status==='submitted'?'':r.feedback]].filter(([,v])=>v)
        .map(([k,v])=>`<div><b>${k}</b><p class="journal-text">${h(v)}</p></div>`).join('')}
      ${reportQuestions.review(r)}
      ${term.current?attachmentList(r.attachments||[]):r.attachments.map(f=>button('prior-file',icons.download+' '+h(f.name)+' · '+fileSize(f.size),'ed-link past-attachment',
        `data-year="${term.year}" data-id="${h(f.id)}" data-name="${h(f.name)}"`)).join('')}</div>`;
    }
    const items=[...groups.values()].sort((a,b)=>b.day.localeCompare(a.day));
    return `<article class="past-term">
      <header><h2>${term.year}학년도 <span>${h(term.room)}${term.number?' '+h(term.number)+'번':''}</span></h2>
        <span>활동 ${items.length} · 보고서 ${reports.length} · 관찰 ${observations.length}</span></header>
      <div class="past-columns"><div><h3>참여 활동</h3>
        ${items.map(p=>`<details><summary><span>${date(p.day)}　${h(p.title)}</span>
        <small>${h(p.destination||p.category)} · ${p.reports.length?'보고서 '+p.reports.length+'건':'제출 기록 없음'}</small></summary>
        ${p.reports.sort((a,b)=>(a.position||0)-(b.position||0)).map(reportText).join('')||'<p>참여 이력만 있습니다.</p>'}</details>`).join('')||'<p>참여한 활동이 없습니다.</p>'}
        <h3>담임 관찰 기록</h3>
        ${observations.map(o=>`<details><summary>${date(o.day)}　${h(short(o.area))} <span class="note-glimpse">${h(o.body.slice(0,45))}${o.body.length>45?'…':''}</span></summary><p class="journal-text">${h(o.body)}</p></details>`).join('')||'<p>저장한 관찰 기록이 없습니다.</p>'}
      </div><div><h3>학생부 저장본</h3>
        ${areas.map(a=>{
          const text=sections.find(s=>s.area===a)?.body;
          return `<details ${text?'open':''}><summary>${h(short(a))}${text?'':' · 기록 없음'}</summary><p class="journal-text">${text?h(text):'저장된 내용이 없습니다.'}</p></details>`;
        }).join('')}
      </div></div></article>`;
  }
  async function showYear(el){
    const key=el.dataset.year,seq=++yearRequest;
    const reader=root.querySelector('[data-year-reader]'),live=root.querySelector('[data-live-year]');
    if(!reader||!live||!data.home)return;
    const pick=k=>root.querySelectorAll('.record-years [data-year]').forEach(b=>b.setAttribute('aria-pressed',String(k===b.dataset.year)));
    const valid=()=>active()&&seq===yearRequest&&reader.isConnected&&panel==='annual';
    clearTimeout(expiryTimer);
    pick(key);
    reader.replaceChildren();
    live.hidden=key!=='current';reader.hidden=!live.hidden;
    if(!live.hidden){
      root.querySelector('.record-years [data-year="current"]')?.focus({preventScroll:true});
      return;
    }
    const back=button('year','올해 기록으로 돌아가기','btn btn-outline','data-year="current"');
    reader.innerHTML=`<div class="past-intro"><div>${sub('back','← 학급 명단')} <b>조회 전용</b></div>${back}</div>
      <p class="past-status" role="status">학년도별 기록을 불러오고 있습니다.</p>`;
    const message=reader.querySelector('.past-status');
    try{
      const years=data.priorYears.filter(t=>key==='all'||String(t.year)===key).reverse();
      const records=await Promise.all(years.map(t=>post('prior-year',{student,year:t.year})));
      if(!valid())return;
      if(!records.length||records.some((r,i)=>r.student!==student||r.term.year!==years[i].year))throw Error('학생과 학년도를 다시 확인하세요.');
      const remaining=Math.min(...records.map(r=>r.remainingMs));
      if(remaining>0&&remaining<=sessionDeadline-Date.now()&&remaining<2147483647)expiryTimer=setTimeout(()=>{
        if(valid()){reader.replaceChildren();reader.innerHTML=back;reader.prepend('보관 기간을 다시 확인해 주세요. ');}
      },remaining);
      if(key==='all')records.unshift({...data,term:{...data.student,year:workspace.school.year,current:true}});
      message.textContent='저장된 내용만 표시합니다. 이전 학년도 기록은 올해 학생부 작성과 AI 근거에 포함되지 않습니다.';
      reader.insertAdjacentHTML('beforeend',records.map(readOnlyYear).join(''));
    }catch(e){
      if(!valid())return;
      message.textContent=e.status===403||e.status===404?'담당 학급과 보관 기간을 확인하세요.':'기록을 불러오지 못했습니다. 학년 버튼을 다시 눌러 주세요.';
      if(e.status===401||e.status===403)throw e;
    }
  }

  function view() {
    return `${yearPicker()}<div data-live-year><div class="ed-toolbar"><div>${sub('back','← 학급 명단')}${link('jump','학생부 직접 작성 ↓')}</div>
      <details class="record-files"><summary>자료 내려받기</summary><div>${sub('csv',icons.download+' 학생부 저장본 CSV')}${link('json','확정 근거 JSON')}</div></details></div>
      ${data.home?'<section class="batch-bar">'+batchBar()+'</section>':
        '<p class="ed-caption">학년부장은 자율·진로·행발을 직접 수정하고 저장할 수 있습니다. 저장된 담임 관찰 기록과 교과세특은 조회만 가능합니다.</p>'}
      <div class="editing-notice" data-editing-banner hidden role="status"></div>
      <section class="ed-spread"><div class="ed-list">${timeline()}</div><div class="ed-editor">${editor()}</div></section>
      <dialog class="q-modal annual-modal" aria-labelledby="ed-modal-title"></dialog></div>`;
  }

  const limit=()=>data.recordRules.limits[area];
  const size=text=>new TextEncoder().encode(text.replace(/\r\n?/g,'\n')).length;
  const exceeds=text=>size(text)>limit();
  const fmt=n=>n.toLocaleString('ko-KR');
  function count(text) {
    return `<span class="${exceeds(text)?'ed-over':''}">${fmt(size(text))} / ${fmt(limit())} 바이트</span>`;
  }
  const warning=text=>exceeds(text)?`${fmt(size(text)-limit())}바이트 초과했습니다. 문장을 줄인 뒤 저장하세요.`:'';
  // Never discard an evaluation or truncate an oversized draft.
  function applyDraft(b,text) {
    b.before=b.text;
    Object.assign(b,{text,original:text,ai:true,error:''});
  }
  function input(el) {
    if(el.name==='basis'){
      const b=buffer(area);
      try{b.basis=el.value?JSON.parse(el.value):undefined;}catch{b.basis=undefined;}
      b.ai=!!b.basis;return;
    }
    if (el.id!=='ed-body') return;
    const f=el.form,b=buffer(area);
    b.text=el.value;
    if(!b.text.trim()){
      if(b.basis){b.error='';f.querySelector('.form-message').textContent='';}
      delete b.basis;b.ai=false;f.elements.basis.value='';
      f.querySelector('[data-basis-warning]')?.remove();
    }
    f.querySelector('[data-ed-count]').innerHTML=count(b.text);
    f.querySelector('[data-ed-warning]').textContent=warning(b.text);
    f.querySelector('[data-ed-status]').innerHTML=status();
    f.querySelector('[data-do=ed-undo]').hidden=!changed(area)&&b.before===undefined;
    f.querySelector('[type=submit]').disabled=b.saving||!changed(area)||!b.text.trim()||exceeds(b.text);
    root.querySelector('.ed-tabs').innerHTML=tabs();
  }
  function refreshList(reset=false) {
    for(const tab of root.querySelectorAll('[data-do="grade-section"]')){
      const on=tab.dataset.id===filter;
      tab.setAttribute('aria-pressed',String(on));
      tab.classList.toggle('btn-primary',on);
      tab.classList.toggle('btn-outline',!on);
    }
    if (!active()||!form()) return;
    const previous=root.querySelector('.ed-stream');
    const y=reset?0:previous.scrollTop;
    const expanded=new Set([...previous.querySelectorAll('.ed-entry[open]')].map(el=>el.closest('[data-key]').dataset.key));
    root.querySelector('.ed-list').innerHTML=timeline();
    const list=root.querySelector('.ed-stream');
    for (const row of list.querySelectorAll('.entry-wrap')) if (expanded.has(row.dataset.key)) row.querySelector('details').open=true;
    for (const check of list.querySelectorAll('[data-partial]')) check.indeterminate=true;
    list.scrollTop=y;
  }
  function refreshPicks() {
    if (!active()||!form()||!data.home) return;
    root.querySelector('.batch-bar').innerHTML=batchBar();
    form().querySelector('.ed-proof').outerHTML=proofControls();
    refreshList();
  }
  async function setDestination(el) {
    const entry=el.dataset.entry,next=el.value,e=entries().find(r=>r.id===entry);
    const previous=e.destination;
    el.value=previous;
    if (generating||routing||next===previous) return;
    if (previous&&!confirm('이 학생의 활동 배정을 변경할까요? 기존 학생부 문장과 이미 만든 초안은 바뀌지 않습니다.')) return;
    routing=true;refreshPicks();
    try {
      await post('destination',{student,entry,area:next,previous});
      if(!active()) return;
      for (const p of data.programs) if (p.id===entry) p.destination=next;
      for (const r of data.reports) if (idOf(r)===entry) {r.destination=next;forget(r);picked.delete(r.activity);}
      if (previous&&!grounds(previous).n) targets.delete(previous);
      if (next) {
        if (filter) filter=next;
        area=next;
        const ids=eligible(entries().find(r=>r.id===entry));
        if (ids.length) pick(ids,next,true);
      }
      notify(next?h(short(next))+'에 배정했습니다.':'영역 배정을 해제했습니다.');
    } catch(err) {if (active()) failed(err);}
    finally {routing=false;redraw();refreshPicks();}
  }
  function change(el) {
    if (el.name==='docPart') {updateDocumentSize();return;}
    if (el.hasAttribute('data-ed-filter')) {
      filter=el.value;
      if(areas.includes(filter)&&area!==filter){area=filter;redraw();}
      refreshList(true);
      root.querySelector('[data-ed-filter]')?.focus({preventScroll:true});
      return;
    }
    if (el.name==='allowRevision') return;
    if (el.name==='confirm') {modal().querySelector('[data-do=ed-generate]').disabled=!el.checked;return;}
    if (el.name==='draftIndex') {buffer(area).index=Number(el.value);redraw();return;}
    if (generating||routing) return;
    if (el.name==='source') {source=el.value;return;}
    if (el.name==='destination') {setDestination(el);return;}
    if (el.name==='targetArea') {
      if (el.checked) {
        targets.add(el.value);area=el.value;filter=area;redraw();refreshList(true);
      } else targets.delete(el.value);
    } else if (el.name==='includeExtra') {
      buffer(area).extra=el.checked;
      if (!el.checked) for(const r of data.reports) if(r.destination===area&&!(r.doing||r.learning||r.next||r.feedback||included(r).length)) picked.delete(r.activity);
    } else if (['entry','roundPick'].includes(el.name)) {
      const e=entries().find(r=>r.id===el.closest('[data-key]').dataset.key);
      pick(el.name==='entry'?eligible(e):[el.value],e.destination,el.checked);
      // Follow the selected evidence without hiding other areas in the full timeline.
      if(el.checked&&area!==e.destination){area=e.destination;redraw();}
    } else return;
    refreshPicks();
    if (['entry','roundPick','targetArea','includeExtra'].includes(el.name)) {
      const replacement=[...root.querySelectorAll('input[name="'+el.name+'"]')].find(input=>input.value===el.value);
      replacement?.focus({preventScroll:true});
    }
  }
  function redraw(a=area) {
    if (!active()||!form()) return;
    if (area===a) {
      const box=form().elements.body;
      const focus=document.activeElement===box;
      const start=box.selectionStart,end=box.selectionEnd,y=box.scrollTop;
      root.querySelector('.ed-editor').innerHTML=editor();
      if (focus) {
        const next=form().elements.body;
        next.focus({preventScroll:true});next.setSelectionRange(start,end);next.scrollTop=y;
      }
    } else root.querySelector('.ed-tabs').innerHTML=tabs();
  }
  function open(title,html) {
    const d=modal();
    d.innerHTML=`<div class="ed-row ed-head"><h2 id="ed-modal-title">${h(title)}</h2>${button('close','×','ed-x','aria-label="닫기"')}</div>${html}`;
    d.oncancel=e=>{if (!canClose()) e.preventDefault();};
    d.onclose=()=>{if(!d.open) d.replaceChildren();};
    d.showModal();
    return d;
  }
  function canClose() {
    const f=modal().querySelector('form[data-school=observation]');
    if(!f)return true;
    const modified=f.elements.body.value!==f.elements.body.defaultValue||f.elements.day.value!==f.elements.day.defaultValue||
      [...f.elements.area.options].some(o=>o.selected!==o.defaultSelected);
    return !f.dataset.busy&&(!modified||confirm('저장하지 않은 관찰 내용을 버릴까요?'));
  }
  function overview() {
    open(data.student.name+' · 학생부 저장본',`<div class="ed-row ed-caption"><span>${workspace.school.year}학년도 · ${h(data.student.room)} · ${h(student)}</span>${sub('csv',icons.download+' 학생부 CSV')}</div>
    <p class="ed-limit-note">${h(handbookLabel(data.recordRules))}</p>
    ${workspace.areas.map(a=>`<article class="ed-final"><div class="ed-row"><h3>${h(a)}</h3>${button('switch','편집 →','ed-link',`data-id="${h(a)}"`)}</div>
    <p>${h(section(a)?.body||'아직 저장된 문장이 없습니다.')}</p>${section(a)?`<small>${fmt(size(section(a).body))} / ${fmt(data.recordRules.limits[a])} 바이트　·　${h(section(a).editorName)} · ${h(localTime(section(a).updated))}</small>`:''}</article>`).join('')}
    ${dirty()?'<p>저장 전 변경 사항은 이 화면과 CSV에 포함되지 않습니다.</p>':''}`);
  }
  function note(id){
    const old=data.observations.find(o=>o.id===id);
    if(!data.home||(id&&!old))return;
    const version=old?.version??data.observations.filter(o=>o.author===workspace.user.id).length;
    open(old?'담임 관찰 기록 수정':'담임 관찰 기록 추가',`<form data-school="observation" data-copy="note" data-pupil="${h(student)}" data-entry="${h(old?.id||'')}" data-version="${version}" autocomplete="off">
      ${old?`<p>최초 작성자 ${h(old.authorName)} · 원문과 이전 수정 이력이 유지됩니다.</p>`:''}
      <div class="sch-pair">
      <label>관찰일<input name="day" type="date" required min="${h(workspace.school.from)}" max="${h(lastDay())}" value="${h(old?.day||defaultActivityDay())}"></label>
      <label>관련 영역<select name="area">${workspace.areas.map(a=>`<option ${(old?.area||area)===a?'selected':''}>${h(a)}</option>`).join('')}</select></label></div>
      <label>관찰 내용<textarea name="body" rows="5" required maxlength="4000" placeholder="관찰한 행동과 상황을 구체적으로 기록하세요.">${h(old?.body||'')}</textarea></label>
      <p class="form-message" role="alert"></p><button class="btn btn-primary" type="submit">${old?'수정 내용 저장':'관찰 기록 저장'}</button></form>`);
  }
  async function noteHistory(el){
    const id=el.dataset.id,before=el.dataset.before;
    const result=await get('history',{student,observation:id,...(before?{before}:{})});
    if(!active()||!el.isConnected||(before?!modal().open:modal().open))return;
    const html=result.rows.map(r=>`<article class="ed-final"><strong>${r.version===1?'원문':'버전 '+r.version} · ${h(r.editorName)}</strong>
      <small> · ${h(localTime(r.updated))}</small><p>${h(r.day)} · ${h(r.area)}</p><p class="journal-text">${h(r.body)}</p></article>`).join('')+
      (result.more?button('note-history','이전 이력 더 보기','ed-link',`data-id="${h(id)}" data-before="${result.rows.at(-1).version}"`):'');
    if(before)el.outerHTML=html;else open(data.student.name+' · 관찰 기록 이력',html);
  }
  async function save(f) {
    const a=area,b=buffer(a);
    if (f.dataset.school==='observation') {
      const fields=Object.fromEntries(new FormData(f));
      f.elements.body.readOnly=true;
      try {
        const id=f.dataset.entry;
        const {observation}=await post('observation',{...fields,student,year:schoolYear,editToken:f.dataset.editToken,...(id?{observation:id,version:Number(f.dataset.version)}:{})});
        if (!active()||!f.isConnected) return;
        if(id){
          data.observations=data.observations.filter(o=>o.id!==id);
          if(picked.has(id)&&picked.get(id)!==observation.area)pick([id],picked.get(id),false);
        }
        data.observations.unshift(observation);
        modal().close();
        filter=area=fields.area;redraw();refreshPicks();
        const entry=[...root.querySelectorAll('.entry-wrap')].find(row=>row.dataset.key===observation.id);
        if(entry){
          entry.querySelector('details').open=true;
          entry.querySelector('[name=entry]')?.focus({preventScroll:true});
          entry.scrollIntoView({block:'nearest'});
        }
        notify('관찰 기록을 저장했습니다. AI 근거로 쓰려면 기록 옆에 체크하세요.');
      } finally {f.elements.body.readOnly=false;}
      return;
    }
    if (b.conflict) {notify('두 문장을 비교한 뒤 기준을 선택하세요.');return;}
    if (b.saving||!changed(a)||exceeds(b.text)) return;
    if(b.basis&&!draftValid(b,a)){notify('최신 근거를 확인해 초안을 다시 만들거나 내용을 지우고 직접 작성하세요.');return;}
    b.saving=true;b.error='';
    f.elements.body.readOnly=true;
    try {
      const {section:row}=await post('section',{student,year:schoolYear,area:a,body:b.text,version:b.version,basis:b.basis,editToken:f.dataset.editToken});
      if (!active()) return;
      data.sections=data.sections.filter(s=>s.area!==a).concat(row);
      Object.assign(b,{version:row.version,text:row.body,ai:false});
      delete b.before;delete b.original;delete b.basis;delete b.beforeBasis;
      notify(short(a)+' 저장 완료');
    } catch(err) {
      if(err.status===409 && active()) {
        const latest=await get('annual',{student});
        if(!active()) return;
        if(b.basis&&!draftValid(b,a,latest)){update(latest);refreshList();refreshPicks();}
        b.conflict=latest.sections.find(s=>s.area===a&&s.version!==b.version);
        if(b.conflict) {b.error='저장본을 비교하세요. 내 문장은 아직 저장되지 않았습니다.';return;}
      }
      b.error=err.message;
      throw err;
    } finally {
      b.saving=false;
      redraw(a);
      if (active()&&form()) root.querySelector('[data-do=ed-summary]').textContent='저장본 보기 '+saved()+' / 3';
    }
  }
  let pending;
  function payload(which) {
    return {student,source,items:which.map(a=>{
      const {reports,notes}=grounds(a);
      return {area:a,includeExtra:buffer(a).extra,reportIds:reports.map(r=>r.activity),observationIds:notes.map(r=>r.id),documents:reports.flatMap(included)};
    })};
  }
  async function preview(only=false) {
    if (generating||routing||!data.home) return;
    if (!keys.length) throw Error('AI 연결 설정에서 공용 또는 개인 키를 먼저 등록하세요.');
    const which=only?[area]:chosenAreas();
    if (!which.length||which.some(a=>!grounds(a).n)) throw Error('먼저 사용할 근거를 선택하세요.');
    const params=payload(which),before=form(),snapshot=JSON.stringify(params);
    const proof=await post('preview-batch',params);
    if (!active()||!before.isConnected||modal().open||generating||routing||
      snapshot!==JSON.stringify(payload(only?[area]:chosenAreas()))) return;
    pending={...params,items:params.items.map((r,i)=>({...r,hash:proof.items[i].hash,basis:proof.items[i].basis}))};
    const p=proof.items[0];
    open('AI 전송 내용 확인 · '+which.length+'개 영역',`<div class="ed-row ed-caption"><strong>${h(providers[p.provider])} · ${h(p.model)}</strong><span>기본 ${which.length}회 요청</span></div>
      ${proof.items.map((r,i)=>`<section class="batch-preview"><h3>${h(r.area)}</h3><small>활동 ${r.activities}개 · 보고서 ${r.reports}건 · 첨부 본문 ${r.documents}개 · 관찰 ${r.notes}건 · 전송할 글 ${r.prompt.length.toLocaleString('ko-KR')}자</small>
        <div class="draft-sources">선택 근거　${h(sourceTitles(params.items[i]))}</div>
        <pre tabindex="0">${h(r.prompt)}</pre>
        <details><summary>분량·형식 보정 시 추가 지시문</summary><p>${h(r.retryInstruction)}</p></details></section>`).join('')}
      ${workspace.trial?'<p class="ed-warning">시험 중 실제 외부 AI를 사용합니다. 가상 기록만 선택하세요. 영역별로 비용이 발생할 수 있습니다.</p>':''}
      <p class="ed-warning">위에 표시된 글과 직접 선택한 첨부 본문만 외부 AI에 보냅니다. 첨부 원본과 기존 학생부 문장은 보내지 않습니다. 이름·연락처 등이 남아 있으면 취소한 뒤 해당 구간을 제외하세요.</p>
      <label class="inline-check"><input type="checkbox" name="allowRevision" checked>한도 초과, 160자 초과 문장, 별도 문단·평가 제목이 있으면 같은 근거로 한 번 더 작성</label>
      <small>선택하면 영역별로 최대 1회 추가 비용이 발생합니다. 첫 응답은 다시 전송하지 않습니다.</small>
      <label class="inline-check"><input type="checkbox" name="confirm">모든 영역의 전송 내용과 개인정보를 확인했습니다.</label>
      <p class="form-message" role="alert"></p>
      <div class="ed-actions">${sub('close','취소')}${button('generate',icons.spark+' '+which.length+'개 영역 초안 생성','btn btn-primary','disabled')}</div>`);
  }
  async function generate() {
    const d=modal(),request=pending;
    if (!request||!d.open||!d.querySelector('[name=confirm]')?.checked||generating||routing) return;
    request.allowRevision=d.querySelector('[name=allowRevision]').checked;
    pending=null;generating=true;
    const which=request.items.map(r=>r.area);
    for (const a of which) Object.assign(buffer(a),{running:true,error:''});
    d.close();
    if (!which.includes(area)) area=which[0];
    redraw();refreshPicks();
    try {
      const {id}=await post('generate-batch',{...request,confirm:true});
      while(active()) {
        await new Promise(r=>setTimeout(r,1200));
        if (!active()) return;
        const job=await get('job',{id});
        if (!active()) return;
        for (const item of job.items||[]) {
          const b=buffer(item.area);
          if (!b.running||!['done','failed'].includes(item.state)) continue;
          b.running=false;
          if (item.state==='done') {
            const original=request.items.find(r=>r.area===item.area);
            const meta={basis:original.basis,sources:sourceTitles(original),time:new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'})};
            if(item.original)b.drafts.unshift({...meta,text:item.original});
            b.drafts.unshift({...meta,text:item.text,revised:item.revised,review:item.review});
            b.index=0;
          } else b.error=item.reason==='changed'?'배정 또는 근거가 변경되었습니다. 다시 확인하세요.':'초안을 만들지 못했습니다. 키와 모델, 사용 한도를 확인하세요.';
          redraw(item.area);
        }
        if (job.state==='running') continue;
        if (job.state!=='done') throw Error('초안 요청 상태를 확인할 수 없습니다.');
        const ok=job.items.filter(i=>i.state==='done').length;
        notify('초안 '+ok+'개 도착'+(ok<which.length?' · 실패 '+(which.length-ok)+'개':'')+' · 기존 문장은 유지됩니다.');
        return;
      }
    } catch(e) {
      if (!active()) return;
      for (const a of which) if (buffer(a).running) buffer(a).error=e.message;
      failed(e);
    } finally {
      generating=false;
      for (const a of which) buffer(a).running=false;
      if (active()) {redraw();refreshPicks();}
    }
  }
  async function history(more=false) {
    const a=area,params={student,area:a};
    if (more) params.before=historyRows.at(-1).version;
    const data=await get('history',params);
    if (!active()||!form()||area!==a||(!more&&modal().open)||(more&&!modal().open)) return;
    historyRows=more?[...historyRows,...data.rows]:data.rows;
    const rows=data.rows.map(r=>`<article class="ed-final"><div class="ed-row"><strong>버전 ${r.version} · ${h(r.editorName)}</strong><small>${h(localTime(r.updated))}</small></div>
      <p>${h(r.body)}</p>${button('restore','편집란에 불러오기','ed-link',`data-id="${r.version}"`)}</article>`).join('');
    const tail=data.more?sub('older','이전 기록 더 보기'):'';
    if (more) modal().querySelector('[data-do=ed-older]').outerHTML=rows+tail;
    else open(short(a)+' · 이전 저장본',`<p class="ed-caption">불러와도 현재 저장본은 유지됩니다. 검토 후 저장하면 새 버전이 됩니다.</p>${rows||'<p>이전 저장본이 없습니다.</p>'}${tail}`);
  }
  async function download(kind) {
    if(kind==='csv'){
      if(areas.some(a=>buffer(a).saving))return notify('저장이 끝난 뒤 내려받아 주세요.');
      if(areas.some(a=>changed(a)||buffer(a).drafts.length)&&
        !confirm('저장 전 문장과 미적용 초안은 CSV에 포함되지 않습니다. 마지막으로 저장한 내용만 내려받을까요?'))return;
    }
    await privateDownload(kind==='json'?'evidence':'download',{student,room:data.student.room},
      kind==='json'?'확정근거.json':'학생부.csv',active);
  }
  async function action(el) {
    const op=el.dataset.do.slice(3),b=buffer(area);
    if(op==='year')return showYear(el);
    if(op==='prior-file'){
      const {year,id,name}=el.dataset;
      if(!confirm('학생의 이전 학년도 첨부파일을 내려받습니다. 안전한 개인 저장 위치를 사용하세요.'))return;
      return privateDownload('prior-file',{student,year,id},name,()=>active()&&el.isConnected);
    }
    if(['keep-mine','take-latest'].includes(op)&&b.conflict) {
      const latest=b.conflict;
      data.sections=data.sections.filter(s=>s.area!==area).concat(latest);
      if(op==='take-latest'){b.before=b.text;b.beforeBasis=b.basis;delete b.basis;b.text=latest.body;b.ai=false;}
      b.version=latest.version;b.error='';delete b.conflict;
      redraw();return;
    }
    if(op==='latest'){
      const f=el.closest('form'),id=f.dataset.school==='observation'?f.dataset.entry:null;
      const fresh=await get('annual',{student});
      if(!active()||!el.isConnected)return;
      if(id&&!canClose())return;
      const pending=changed(area);
      update(fresh);
      if(pending&&section(area)?.version!==b.version)b.conflict=section(area);
      if(id)modal().close();
      redraw();refreshList();refreshPicks();
      if(id&&fresh.observations.some(o=>o.id===id))note(id);
      return;
    }
    if (op==='close'&&canClose()) modal().close();
    if (op==='document') return inspectDocument(el.dataset.id);
    if (['doc-add','doc-remove','parts-all','parts-none'].includes(op)) return applyDocument(op);
    if (op==='summary') overview();
    if (op==='note') note();
    if (op==='note-edit')note(el.dataset.id);
    if (op==='note-history')return noteHistory(el);
    if (op==='jump') form().elements.body.focus();
    if (op==='show-all') {
      filter='';refreshList(true);
      root.querySelector('[data-ed-filter]')?.focus({preventScroll:true});
    }
    if (op==='json'||op==='csv') await download(op);
    if (op==='switch'||op==='area') {
      if (op==='switch') modal().close();
      area=el.dataset.id;filter=area;
      redraw();refreshList(true);
      if (op==='switch') root.querySelector('.ed-editor').scrollIntoView({block:'nearest'});
      root.querySelector('.ed-tab[aria-pressed=true]').focus({preventScroll:true});
    }
    if (['all','none','clear'].includes(op)&&!generating&&!routing) {
      if (op==='clear') {documents.clear();picked.clear();targets.clear();}
      else for (const entry of entries()) {
        if (!inView(entry)) continue;
        const ids=eligible(entry);
        if (ids.length) pick(ids,entry.destination,op==='all');
      }
      refreshPicks();
    }
    if (op==='preview'||op==='preview-one') await preview(op==='preview-one');
    if (op==='generate') await generate();
    if (op==='history'||op==='older') await history(op==='older');
    if (op==='restore'&&!b.saving) {
      const row=historyRows.find(r=>r.version===Number(el.dataset.id));
      if (row&&(!changed(area)||confirm('편집 중인 문장을 이전 저장본으로 바꿀까요?'))) {
        b.before=b.text;b.beforeBasis=b.basis;delete b.basis;b.text=row.body;b.ai=false;b.error='';modal().close();redraw();
      }
    }
    if (op==='discard'&&b.drafts.length&&confirm('선택한 AI 초안만 버릴까요?')) {
      b.drafts.splice(b.index,1);b.index=0;redraw();
    }
    if ((op==='apply'||op==='append')&&!b.saving&&b.drafts.length) {
      const draft=b.drafts[b.index];
      if (routing||!draftValid(draft,area)) return;
      const a=area,previousText=b.text,latest=await get('annual',{student});
      if(!active()||!el.isConnected||area!==a||b.text!==previousText||b.drafts[b.index||0]!==draft)return;
      if(!latest.home){await checkAccess(true);return;}
      const outdated=!draftValid(draft,a,latest)||(op==='append'&&b.basis&&!draftValid(b,a,latest));
      if(outdated){
        update(latest);redraw();refreshList();refreshPicks();
        notify('초안의 근거가 변경되었습니다. 최신 기록을 확인하세요.');return;
      }
      if(op==='apply'&&b.text&&!confirm('편집란을 새 초안으로 바꿀까요? 저장 전까지 되돌릴 수 있습니다.'))return;
      b.beforeBasis=b.basis;
      if (op==='append') {
        b.before=b.text;
        b.text=[b.text.trimEnd(),draft.text.trim()].filter(Boolean).join(' ');
        b.original=b.text;b.ai=true;b.error='';
      } else {
        applyDraft(b,draft.text);
      }
      b.basis=op==='append'?[...new Map([...(b.basis||[]),...draft.basis])]:draft.basis;
      b.drafts.splice(b.index,1);b.index=0;
      redraw();
    }
    if (op==='undo'&&!b.saving&&confirm('저장하지 않은 변경을 되돌릴까요?')) {
      b.text=b.before??section(area)?.body??'';delete b.before;b.basis=b.beforeBasis;delete b.beforeBasis;b.ai=!!b.basis;b.error='';redraw();
    }
  }
  return {view,update,dirty,input,change,action,save,nextLink,
    selectSection:(a,f=a)=>{area=a;filter=f;},section:()=>filter,writingArea:()=>area};
}
