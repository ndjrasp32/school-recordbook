'use strict';
const courseUI=(()=>{
  let s={};
  const reset=()=>{s={};};
  const requestEdited=()=>s.compose&&!!root.querySelector('form[data-course-form="request"][data-home-edit]');
  const dirty=()=>!!(s.plan||s.editor||s.busy||requestEdited()||s.info&&s.body!==(s.info.history[0]?.body||''));
  const admin=data=>api('admin/courses',data,60000);
  const post=(op,data)=>api('school/'+op,data);
  const box=html=>`<section class="panel journal-panel cr-block">${html}</section>`;
  const btn=(op,label,id='',primary=false)=>`<button type="button" class="btn btn-${primary?'primary':'outline'}" data-course="${op}" data-id="${h(id)}">${h(label)}</button>`;
  const save=label=>`<button class="btn btn-primary" type="submit">${label}</button>`;
  const option=(id,label,current)=>`<option value="${h(id)}" ${id===current?'selected':''}>${h(label)}</option>`;
  const line=html=>`<div class="cr-line">${html}</div>`;
  const msg='<p role="status" class="form-message"></p>';
  const wrap=(head,body)=>`<div class="sch-scroll"><table><thead><tr>${head.map(t=>'<th>'+t+'</th>').join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  const person=a=>`${a.grade}-${a.room} · ${a.number}번　${a.name} (${a.id})`;
  const crName=c=>`${c.subject} ${c.code} · ${c.term}학기`;
  const data=()=>s.plan||workspace.courseData;
  function draftFor(d,term){
    const last=d.versions?.find(v=>v.term===term);
    return last?.state==='draft'?last:null;
  }
  const term=()=>s.term||data().term||data().versions?.find(v=>draftFor(data(),v.term)===v)?.term||data().classes.at(-1)?.term||1;
  const sections=()=>data().incoming||data().classes.filter(c=>c.term===term());
  const me=()=>workspace.courseData.classes.find(c=>c.id===s.id);
  const selectedStudent=()=>s.info?.student.id;
  const time=t=>new Date(t).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'});
  const launch=(panel,label)=>`<button type="button" class="btn btn-outline" data-panel="${panel}">${label}</button>`;
  const classIndex=new WeakMap();
  function previous(c){
    if(!c.id)return;
    const rows=data().classes;
    if(!classIndex.has(rows))classIndex.set(rows,new Map(rows.map(a=>[a.id,a])));
    return classIndex.get(rows).get(c.id);
  }
  const sameRoster=(a,b)=>a.length===b.length&&a.every(id=>b.includes(id));
  const recordKey=a=>a.number?a.grade+String(a.room).padStart(2,'0')+String(a.number).padStart(2,'0'):'';
  const queryBox=(key,label,hint,extra='')=>`<div class="cr-tools">
    <input type="search" aria-label="${label}" data-cr-find="${key}" value="${h(s[key]||'')}" placeholder="${hint}">
    ${extra}<button type="button" class="btn btn-outline" data-course="clear-filter" hidden>조건 해제</button>
    <small role="status" data-cr-count></small></div>`;
  const tidy=text=>text.toLowerCase().normalize().replace(/\s/g,'');
  function studentMatches(a,query){
    return !query||[a.grade+'-'+a.room,a.number,a.name,a.id,recordKey(a),a.saved?'저장됨':'미작성',a.paused?'계정 중지':'']
      .some(v=>tidy(String(v??'')).includes(query));
  }
  function filterRows(){
    const input=root.querySelector('[data-cr-find]');
    if(!input)return;
    const query=tidy(input.value),issues=!!root.querySelector('[data-cr-issues]')?.checked;
    s[input.dataset.crFind]=input.value;
    s.issues=issues;
    const rows=root.querySelectorAll('[data-cr-row]');
    s.onlyChanges=!!root.querySelector('[data-cr-changes]')?.checked;
    const people=input.dataset.crFind==='studentQuery'?me()?.students:null;
    const matches=[...rows].filter((row,i)=>(people?studentMatches(people[i],query):tidy(row.textContent+' '+row.dataset.crRow).includes(query))&&
      (!issues||row.querySelector('.cr-warn'))&&(!s.onlyChanges||row.dataset.crChanged==='1'));
    const count=matches.length,size=60,pages=Math.ceil(count/size);
    s.page=Math.max(0,Math.min(s.page||0,pages-1));
    const visible=new Set(matches.slice(s.page*size,(s.page+1)*size));
    for(const row of rows)row.hidden=!visible.has(row);
    root.querySelector('.cr-pagination')?.remove();
    if(pages>1){
      const nav=document.createElement('nav');
      nav.className='cr-pagination';nav.setAttribute('aria-label','목록 페이지');
      nav.innerHTML=(s.page?btn('page','이전',s.page-1):'')+'<span>'+(s.page+1)+' / '+pages+'쪽 · 총 '+count+'개</span>'+
        (s.page+1<pages?btn('page','다음',s.page+1):'');
      input.closest('.cr-tools').after(nav);
    }
    root.querySelector('[data-course="clear-filter"]').hidden=!query&&!issues&&!s.onlyChanges;
    root.querySelector('[data-cr-count]').textContent=query||issues||s.onlyChanges?(count?count+' / '+rows.length+'개 표시':'조건에 맞는 항목이 없습니다.'):'';
  }
  function view(){
    if(workspace.yearPending)return box('학년도 관리에서 명단 등록과 학년도 시작을 먼저 완료하세요.'+
      (workspace.user.role==='admin'?line(launch('placement','학년도 관리 열기')):''));
    if(!workspace.courseData)return box('배정 정보를 다시 불러와 주세요.');
    return `<div class="school-ui cr">${workspace.user.role==='admin'?(s.editor?edit():overview()):teaching()}</div>`;
  }
  function validate(rows){
    const problems=rows.map(()=>new Set()),seen=new Map(),groups=new Map();
    const students=new Map(data().students.map(x=>[x.id,x])),teachers=new Set(data().teachers.map(x=>x.id));
    function detect(key,i,text){
      const k=JSON.stringify(key);
      if(seen.has(k)){problems[i].add(text);problems[seen.get(k)].add(text);}
      else seen.set(k,i);
    }
    rows.forEach((c,i)=>{
      const old=previous(c);
      const unchanged=old&&['grade','subject','code','location','slots','teacher'].every(k=>old[k]===c[k])&&sameRoster(old.students,c.students);
      if(!unchanged&&!teachers.has(c.teacher))problems[i].add('교사 확인');
      if(c.needsReview)problems[i].add('배정 확인');
      if(!/^[A-Z가-힣0-9_-]{1,20}$/.test(c.code))problems[i].add('분반 기호 확인');
      if(c.reviewRoster)problems[i].add('수강생 변경');
      if(c.reviewTeacher)problems[i].add('담당 교사 변경');
      if(c.candidate)problems[i].add(c.groups.length?'혼합 교시 확인':'원반 명단 변경');
      if(!c.students.length&&!old)problems[i].add('명단 없음');
      if(c.missing?.length)problems[i].add('미연결 '+c.missing.length+'명');
      detect([c.grade,c.subject.replace(/\s/g,''),c.code.toUpperCase()],i,'분반 중복');
      if(c.teacher&&c.students.length){
        const key=JSON.stringify([c.grade,c.subject.replace(/\s/g,''),c.teacher,[...c.students].sort()]);
        const prior=groups.get(key);
        if(prior&&(!unchanged||!prior.unchanged)){
          if(!unchanged)problems[i].add('동일 교사·명단 중복');
          if(!prior.unchanged)problems[prior.i].add('동일 교사·명단 중복');
        }
        groups.set(key,{i,unchanged});
      }
      if(!unchanged)for(const a of c.students)if(students.get(a)?.grade!==c.grade)problems[i].add('계정·학년 확인');
    });
    return problems;
  }
  function delta(c,staff,people){
    const old=previous(c);
    if(!old)return '<strong>신규 수업반</strong>';
    const diff=[];
    for(const [key,label] of [['grade','학년'],['subject','과목'],['code','분반']]){
      if(c[key]!==old[key])diff.push(h(label+' '+old[key]+' → '+c[key]));
    }
    if(c.teacher!==old.teacher)diff.push('<strong>'+h('담당 '+(staff.get(old.teacher)||old.teacher)+' → '+(staff.get(c.teacher)||'확인 필요'))+'</strong>');
    const changes=[['추가',c.students.filter(id=>!old.students.includes(id))],['제외',old.students.filter(id=>!c.students.includes(id))]];
    for(const [title,ids] of changes)if(ids.length)diff.push(`<details><summary>${title} ${ids.length}명</summary>${ids.map(id=>h(people.has(id)?person(people.get(id)):id)).join(', ')}</details>`);
    return diff.join('<br>');
  }
  function versions(d){
    const versions=d.versions.filter(v=>v.term===term());
    if(!versions.length)return '';
    const latest=versions[0];
    const label=v=>`${v.state==='live'?'확정':v.state==='before'?'도입 전':'임시'} #${v.seq} · ${time(v.at)} · ${v.size}개 반`;
    return box(`<div class="cr-head"><h2>${term()}학기 수업반 배정 이력</h2>${btn('version',latest.state==='draft'?'배정안 이어서 검토':'최근 확정본 검토',latest.seq,latest.state==='draft')}</div>
      <p class="cr-version-note">${h(label(latest))}${latest.state==='draft'?'　관리자에게만 보입니다. 기존 확정 수업은 그대로 운영됩니다.':''}</p>
      ${latest.state==='draft'?line(btn('drop-plan','미확정 배정안 삭제',latest.seq)):''}
      <details class="cr-versions"><summary>이전 버전 비교 · 복원</summary>
      <p>이전 배정과 현재 확정본을 비교합니다. 이후 추가된 수업반과 작성한 기록은 유지합니다. 검토 후 확정해야 반영됩니다.</p>
      ${line(`<label>버전 선택<select data-cr-version>${versions.map(v=>option(v.seq,label(v),latest.seq)).join('')}</select></label>`+btn('version','비교 열기'))}</details>`);
  }
  function overview(){
    const d=data(),rows=sections(),checks=validate(rows),count=checks.filter(x=>x.size).length;
    if(!count)s.issues=false;
    const staff=new Map(d.teachers.map(a=>[a.id,a.name]));
    const ready=d.teachers.length&&d.students.length;
    const available=new Set(d.students.map(a=>a.id));
    const retained=c=>c.id&&(!staff.has(c.teacher)||c.students.some(id=>!available.has(id)));
    const people=new Map(d.students.map(a=>[a.id,a]));
    const differences=rows.map(c=>s.plan?delta(c,staff,people):'');
    // Saved versions store stable assignment fields, not the original parser
    // flags. A classroom number alone cannot distinguish a mixed section.
    const kind=c=>c.homeRoom||/^원반\d+-\d+$/.test(c.code)?'원반':
      c.source&&!c.restored?'이동수업':c.restored?'저장 분반':c.id?'기존':'신규';
    const changes=differences.filter(Boolean).length;
    const eligible=rows.filter((c,i)=>differences[i]&&!checks[i].size).length;
    const omitted=rows.filter(c=>c.omitted);
    const terms=line([1,2].map(v=>btn('term',v+'학기'+(draftFor(d,v)?' · 검토 중':''),v,v===term())).join(''));
    const top=s.plan?box(`<h2>${term()}학기 적용 전 검토${d.restoring?' · 버전 #'+d.restoring:''}</h2>
      <p class="year-totals"><b>신규 ${rows.filter(c=>!c.id).length}개</b><b>변경 ${rows.filter((c,i)=>c.id&&differences[i]).length}개</b><span>동일 ${rows.length-changes-omitted.length}개</span><span>파일 누락 · 유지 ${omitted.length}개</span></p><p>${d.duplicates?'동일한 명단 '+d.duplicates+'개를 중복에서 제외했습니다. ':''}파일에 없는 기존 수업반도 유지됩니다. 수업반·담당 교사와 수강 인원을 확인하세요.</p>
      <p class="year-totals">${['원반','이동수업','저장 분반','기존','신규'].map(label=>{
        const n=rows.filter(c=>kind(c)===label).length;
        return n?`<span>${label} ${n}개</span>`:'';
      }).join('')}</p>
      ${omitted.length?'<details class="cr-proof"><summary>파일에 없는 기존 수업반 '+omitted.length+'개 · 배정 유지</summary><p>'+omitted.map(c=>h(c.subject+' '+c.code)).join(' · ')+'</p></details>':''}
      ${d.skipped?.length?'<p class="cr-warn">명단이 없어 새로 배정하지 않은 그룹 · '+d.skipped.map(a=>h(a.grade+'학년 '+a.band+' ('+a.count+'개 교실)')).join(', ')+'<br>이동수업을 배정하려면 해당 그룹의 분반 ZIP도 함께 올리세요.</p>':''}
      <p>검토 중인 배정안은 관리자만 볼 수 있습니다. 확인이 끝난 반부터 확정하면 나머지는 자동으로 보관됩니다.</p>
      <p>정식 인계 시 이전 보고서와 교과세특 열람 권한이 새 담당자에게 넘어갑니다. 새 수강생에게 과거 과제를 소급 배정하지 않습니다. 수업반을 옮길 때 기존 보고서와 교과세특은 원래 수업의 ‘이전 수강생 기록’에서 확인할 수 있습니다. 소속 학급과 로그인은 유지됩니다.</p>
      ${count?`<p class="cr-warn">확인할 수업반이 ${count}개 있습니다. 아래에서 ‘확인 필요’만 골라 편집한 뒤 검토 목록에 반영하세요.</p>`:''}
      ${d.removed.length?`<p class="cr-warn">적용하면 기존 수업반 ${d.removed.length}개가 삭제됩니다.</p>`:''}
      ${line(btn('discard','검토 취소')+`<button type="button" class="btn btn-outline" data-course="draft" ${d.removed.length||!rows.length?'disabled':''}>배정안 임시 저장</button>
      <button type="button" class="btn btn-outline" data-course="partial" ${d.removed.length||!eligible?'disabled':''}>선택한 반만 확정</button>
      ${count&&eligible&&!d.removed.length?btn('ready','확인된 '+eligible+'개 반 먼저 확정','',true):''}
      <button type="button" class="btn btn-primary" data-course="apply"  ${count||(!changes&&!d.removed.length)?'disabled':''}>전체 확정 · ${rows.length}개 반</button>`)}`):
      terms+versions(d)+box(`<h2>학기 초 수업반 배정</h2>
      <p>시간표는 과목·분반과 교사를 찾는 데만 씁니다. 확정 후 결보강이나 교시·교실 변경은 반영할 필요가 없습니다. 시간표 없이 아래에서 수업반을 추가할 수도 있습니다.</p>
      <p>${d.year}학년도 · 연결 가능한 교사 ${d.teachers.length}명 · 학급과 번호가 있는 학생 ${d.students.length}명</p>
      ${ready?'':`<p class="cr-warn">먼저 교사와 학생 계정을 등록하고 학생의 학급과 번호를 확인하세요.</p>${line(launch('placement','학년도 관리')+launch('accounts','계정 관리'))}`}
      <p>원반은 시간표의 학반과 현재 학급 명단을 연결합니다. 이동수업은 분반 ZIP의 명단만 사용합니다. 소속 학급과 담임은 바뀌지 않습니다.</p>
      <form data-course-form="import"><div class="sch-pair"><label>전체 학반 시간표 · XLSX<input name="table" type="file" accept=".xlsx" required></label>
      <label>이동수업이 있으면 분반 ZIP도 선택<input name="lists" type="file" accept=".zip" multiple></label></div>
      <p>시간표의 학년도와 학기를 읽어 미리 보여 드립니다. ZIP은 최대 12개까지 함께 선택하세요. 검토 후 적용할 때만 수업반이 바뀝니다.</p>
      <details><summary>파일 형식과 연결 기준</summary><p>시간표 첫 시트에 학년도·학기, 학반 행과 학년-반 열을 넣으세요. 이동수업은 학년 첫 반 앞 열에 그룹 기호가 필요합니다. 그룹이 비어 있는 교시는 원반으로 읽습니다. 창체·공강 등은 제외합니다. 교시별 과목 바로 아래에 교사 이름을 넣으세요.</p>
      <p>ZIP에는 과목명과 그룹, 분반, 수업 장소로 이름 붙인 XLSX를 담습니다. 예를 들어 기하A1_7.xlsx는 A그룹 1분반, 7반 교실입니다. 첫 행에는 학년도, 학년, 반, 번호와 성명(또는 이름)이 필요합니다. 반과 번호는 학생의 소속 학급 기준입니다.</p>
      <p>파일당 8MB, 합계 24MB까지 가능합니다. 일치하는 이름이 여러 개이거나 시간표와 과목명이 다르면 직접 연결하세요.</p></details>
      ${line(save('자동 매칭 미리보기')+msg)}</form>`);
    return top+box(`<div class="cr-head"><h2>${term()}학기 ${s.plan?'검토할':'확정된'} 수업반 <span>${rows.length}개</span></h2>
      ${line(btn('edit','＋ 수업반 추가',-1))}</div>
      ${queryBox('classQuery','수업반 검색','과목·교사·분반 검색',`<label class="cr-check"><input type="checkbox" data-cr-issues ${s.issues?'checked':''}> 확인 필요 ${count}개만 보기</label>${s.plan?`<label class="cr-check"><input type="checkbox" data-cr-changes ${s.onlyChanges?'checked':''}>변경된 반만 보기 · ${changes}개</label>`:''}`)}
      ${rows.length?wrap(['과목 · 분반','담당 교사','수강생','확인','수정'],rows.map((c,i)=>`<tr class="task-row course-admin" data-cr-row data-cr-changed="${differences[i]?1:0}">
      <td><b>${h(c.subject)} ${h(c.code)}</b><br>${c.grade}학년 · ${kind(c)}${c.omitted?" · 파일 누락, 기존 유지":""}
      ${differences[i]?`<div class="cr-delta">${differences[i]}</div>${checks[i].size?'':'<label class="cr-check"><input type="checkbox" data-cr-select="'+i+'" '+(c.chosen?'checked':'')+'>우선 확정</label>'}`:''}</td>
      <td data-label="담당">${h(staff.get(c.teacher)||c.rawTeacher||'미배정')}</td><td data-label="수강생">${c.students.length}명${c.suspended?` · 중지 ${c.suspended}명`:''}${c.former?` · 이전 ${c.former}명`:''}</td>
      <td data-label="상태">${checks[i].size?`<span class="cr-warn">${h([...checks[i]].join(' · '))}</span>`:retained(c)?'기존 유지 · 계정 확인':'<span class="cr-ok">확인됨</span>'}</td><td>${btn('edit','편집',i)}</td></tr>`).join('')):'<p class="sch-empty">시간표와 명단을 올리거나 수업반을 직접 추가하세요.</p>'}`);
  }
  function plan(){
    if(s.plan)return;
    const semester=term();
    s.plan={...data(),term:semester,incoming:structuredClone(sections()),removed:[]};
  }
  function edit(){
    const c=s.editor,d=data(),group=new Map(d.students.map(a=>[a.id,a]));
    const old=previous(c),added=old?c.students.filter(id=>!old.students.includes(id)):[],removed=old?old.students.filter(id=>!c.students.includes(id)):[];
    const people=ids=>ids.map(id=>h(group.has(id)?person(group.get(id)):id)).join(', ')||'없음';
    const input=(label,key,max)=>`<label>${label}<input name="${key}" maxlength="${max}" value="${h(c[key])}" required></label>`;
    return box(`<div class="cr-head"><h2>${term()}학기 수업반 편집</h2>${btn('cancel-edit','목록으로')}</div>
      <form data-course-form="edit">
      <div class="cr-grid"><label>수강 학년<select name="grade">${workspace.school.counts.map((_,n)=>option(n+1,n+1+'학년',c.grade)).join('')}</select></label>
      ${input('과목','subject',80)}${input('분반 기호 · 예시 A1','code',20)}

      <label>담당 교사<select name="teacher" required>${option('','교사 선택',c.teacher)+d.teachers.map(t=>option(t.id,t.name+' ('+t.id+')',c.teacher)).join('')}</select></label></div>
      ${c.source?`<p>최초 매칭 자료　${h(c.location||'')} · ${h(c.rawSubject||'과목 미확인')} · ${h(c.rawTeacher||'교사 미확인')}</p>`:''}
      ${old?`<div class="cr-proof"><b>기존 배정 · ${h(old.subject)} ${h(old.code)} · ${h(d.teachers.find(t=>t.id===old.teacher)?.name||'계정 확인')} (${h(old.teacher)}) · ${old.students.length}명</b>
      ${added.length||removed.length?`<p>추가 ${added.length}명　${people(added)}</p><p>제외 ${removed.length}명　${people(removed)}</p>`:''}
      ${c.source?btn('keep-prior','기존 배정 유지'):''}${old.teacher!==c.teacher?btn('keep-teacher','기존 담당자 유지'):''}</div>`:''}
      ${c.candidate?`<div class="cr-proof"><b>${c.groups.length?h(c.groups.join(', '))+'그룹 시간에 분반 명단이 없는 교실입니다.':'기존 수강생과 현재 학급 명단이 다릅니다.'}</b>
      <p>실제 원반 수업인지 확인하세요. 이동수업이라면 명단을 추가하거나 이 수업반을 제외하고 ZIP을 다시 올리세요.</p>
      ${btn('use-home',c.location+' 원반 '+c.candidate.length+'명 불러오기')}</div>`:''}
      <h3>수강생 ${c.students.length}명</h3><p>학생 옆의 학급은 소속 학급입니다. 수강생을 변경해도 소속 학급은 바뀌지 않습니다.</p>
      ${(c.missing||[]).map((m,i)=>`<div class="cr-missing">${h(m.room+'반 '+m.number+'번 '+m.name)} · 미연결
        ${btn('resolve','대상 찾기',i)}${btn('exclude','이 행 제외',i)}</div>`).join('')}
      <label>${s.resolve!=null?'미연결 학생 '+h(c.missing[s.resolve].name)+'의 계정 선택':'수강생 추가'}<input type="search" data-cr-search placeholder="이름·학번·아이디 검색"></label>
      <div data-cr-hits></div><div class="cr-chips">${c.students.map((a,i)=>btn('remove',(group.has(a)?person(group.get(a)):a+' · 계정 확인')+' ×',i)).join('')}</div>
      ${line(save('검토 목록에 반영')+btn('cancel-edit','취소')+(s.index>=0?btn('remove-class',old?'기존 수업반 삭제 예약':'이 수업반 제외'):'')+msg)}</form>`);
  }
  function search(input){
    const q=input.value.trim().toLowerCase(),c=s.editor;
    root.querySelector('[data-cr-hits]').innerHTML=q?data().students.filter(a=>a.grade===c.grade&&!c.students.includes(a.id)&&
      (person(a)+' '+a.grade+String(a.room).padStart(2,'0')+String(a.number).padStart(2,'0')).toLowerCase().includes(q))
      .slice(0,25).map(a=>btn('add',person(a),a.id)).join('')||'<p>일치하는 미등록 수강생이 없습니다.</p>':'';
  }
  async function transfer(kind,files,note){
    const current=s;
    const {job}=await admin({op:'begin',kind,sizes:files.map(f=>f.size)});
    try{
      for(let i=0;i<files.length;i++){
        const f=files[i];
        for(let offset=0;offset<f.size;offset+=55296){
          if(current!==s)throw Error('전송을 취소했습니다.');
          if(note)note.textContent=`${i+1} / ${files.length} 파일 · ${Math.floor(100*offset/f.size)}%`;
          const b=new Uint8Array(await f.slice(offset,offset+55296).arrayBuffer());
          await admin({op:'part',job,index:i,offset,chunk:btoa(String.fromCharCode(...b))});
        }
      }
      if(current!==s)throw Error('전송을 취소했습니다.');
      if(note)note.textContent='명단과 시간표를 대조하는 중입니다.';
      return await admin({op:'finish',job});
    }catch(e){await admin({op:'cancel',job}).catch(()=>{});throw e;}
  }


  const lessonSummary=c=>`<p>${c.term}학기 · ${c.grade}학년 · 수강생 ${c.students.length}명</p>`;
  function teaching(){
    const c=me(),classes=data().classes;
    if(!c)return box(`<h2>담당 수업반 <span>${classes.length}개</span></h2>
      ${classes.length?'<p>‘교과 활동 개설’로 보고서를 받습니다. 제출 확인과 교과세특 작성은 ‘수업 열기’에서 하세요.</p>'+queryBox('classQuery','담당 수업반 검색','학기·과목·분반 검색'):''}
      ${classes.length?wrap(['학기','과목 · 분반','수강생','수합 활동','교과세특 저장',''],classes.map(a=>`<tr class="task-row course-list" data-cr-row>
        <td data-label="">${a.term}학기</td><td><b>${h(a.subject)} ${h(a.code)}</b><br>${a.grade}학년</td>
        <td data-label="수강생">${a.students.length}명</td><td data-label="수합">${a.work.length}건${a.work.some(w=>w.waiting)?` <span class="cr-warn">검토 대기 ${a.work.reduce((n,w)=>n+w.waiting,0)}건</span>`:''}</td><td data-label="저장">${a.saved} / ${a.students.length}명</td><td><div class="cr-line cr-lesson-actions">
          ${a.students.length?btn('new-request','교과 활동 개설',a.id,true):''}${btn('open','수업 열기',a.id)}
        </div></td></tr>`).join('')):
        '<p>아직 배정된 수업반이 없습니다. 관리자가 교과 수업반에 담당 교사와 수강생을 등록하면 여기에 표시됩니다.</p>'}`);
    if(s.former)return box(`<div class="cr-head"><h2>${h(c.subject+' '+c.code)} · 이전 수강생 기록</h2>${btn('back','수업반으로')}</div>
      <p>이전 제출 보고서와 마지막으로 저장한 교과세특입니다. 현재 수업 담당자만 첨부파일을 내려받을 수 있습니다. 수정과 새 수합은 불가합니다.</p>
      ${s.former.map(a=>`<details class="cr-report"><summary>${h([a.room,a.number?a.number+'번':'',a.name,a.student].filter(Boolean).join(' · '))}　보고서 ${a.reports.length}건</summary>
      <p><b>교과세특</b><br>${h(a.body||'저장된 내용 없음')}</p>${a.reports.map(r=>report(r)).join('')}</details>`).join('')}`);
    if(s.info)return writer(c);
    if(s.compose){
      const end=schoolUI.lastDay(),today=defaultActivityDay();
      const day=c.term===2&&today===workspace.school.from?workspace.school.year+'-09-01':today;
      const due=new Date(Math.min(Date.parse(day)+7*86400000,Date.parse(end))).toISOString().slice(0,10)+'T17:00';
      return box(`<div class="cr-head"><h2>${h(c.subject+' '+c.code)} · 교과 활동 개설</h2>${btn('back',s.listOrigin?'수업반 목록으로':'수업반으로')}</div>${lessonSummary(c)}
        <p>기본은 최종 보고 1회입니다. 중간 보고가 필요하면 횟수를 선택하세요.</p>
        <form data-course-form="request"><label>활동명<input name="title" placeholder="탐구 과정과 결과 돌아보기" maxlength="100" required></label>
        <label>학생 안내<textarea name="guide" rows="3" maxlength="4000" placeholder="제출할 자료와 평가 기준을 적어 주세요." required></textarea></label>
        <div class="cr-grid"><label>활동일<input name="day" type="date" required min="${workspace.school.from}" max="${end}" value="${day}"></label>
        <label>최종 마감 · 한국 시간<input type="datetime-local" name="finalDue" required value="${due}" max="${end}T23:59"></label>
        <label>최종 보고서 첨부<select name="fileMode"><option value="optional">선택</option><option value="required">필수</option><option value="none">받지 않음</option></select></label></div>
        ${schoolUI.roundPicker()}
        <details><summary>최종 보고에 질문 추가 (선택)</summary>
        <label>최종 보고에 추가할 질문 · 한 줄에 한 문항<textarea name="questions" rows="3" placeholder="처음 세운 가설을 어떤 이유로 수정했나요?"></textarea></label></details>
        <p>이 수업반의 수강생 ${c.students.length}명에게만 제출 일정이 공개됩니다.</p>${line(save('수합 시작')+btn('back','취소')+msg)}</form>`);
    }
    return box(`<div class="cr-head"><h2>${h(c.subject+' '+c.code)}</h2>${btn('all','전체 수업반')}</div>${lessonSummary(c)}
      ${c.suspended?`<p>계정이 중지된 ${c.suspended}명은 현재 수강생 수와 새 수합에서 제외했습니다.</p>`:''}
      ${c.former?btn('former','이전 수강생 기록 · '+c.former+'명'):''}
      <div class="cr-head"><h3>수합 활동 ${c.work.length}건</h3>${c.students.length?btn('compose','＋ 교과 활동 개설','',true):'<p>활동을 개설할 수 있는 수강생이 없습니다.</p>'}</div>
      ${c.work.length?'<p>‘제출 검토’에서 학생의 제출 상태를 눌러 보고서를 확인하고 기록을 확정하세요.</p>':''}
      ${c.work.length?wrap(['활동','최종 마감','검토 대기','확정 보고서',''],c.work.map(w=>`<tr class="task-row course-work">
      <td>${h(w.title)}</td><td data-label="마감">${h(w.due.replace('T',' '))}</td><td data-label="대기"><b class="${w.waiting?'cr-warn':''}">${w.waiting}건</b></td>
      <td data-label="확정">${w.approved}건</td><td>${btn('review','제출 검토',w.id,!!w.waiting)}</td></tr>`).join('')):'<p>이 수업반에 보고서를 받으려면 활동을 개설하세요. 수합을 시작하면 수강생의 제출 캘린더에 마감이 표시됩니다.</p>'}`)+
      box(`<div class="cr-head"><h2>학생별 교과세특</h2>${btn('csv','저장본 CSV')}</div>
      <p>학생의 ‘근거 · 작성’을 눌러 직접 입력하거나 이 수업에서 확정한 보고서를 참고하세요. 소속 학급은 학생의 원래 반입니다.</p>
      ${queryBox('studentQuery','수강생 검색','이름·학번·아이디·소속 학급 검색')}
      ${wrap(['소속 학급','번호','학생','아이디','저장 상태',''],c.students.map(a=>`<tr class="task-row course-people" data-cr-row="${h(recordKey(a))}">
      <td data-label="학급">${h(a.grade+'-'+a.room)}</td><td data-label="번호">${h(a.number)}</td><td><b>${h(a.name)}</b></td><td data-label="아이디">${h(a.id)}</td>
      <td>${a.saved?'<span class="cr-ok">저장됨</span>':'미작성'}${a.paused?' · 계정 중지':''}</td><td>${btn('student','근거 · 작성',a.id)}</td></tr>`).join(''))}`);
  }
  function report(r,readOnly=false){
    return `<details class="cr-report"><summary>${h(r.title)}　·　${h(r.day)}　${h(states[r.status])}</summary>
      ${[['한 일',r.doing],['배운 점',r.learning],['향후 계획',r.next],[r.status==='returned'?'보완 요청':'교사 평가',r.status==='submitted'?'':r.feedback]].filter(x=>x[1]).map(([k,v])=>`<p><b>${k}</b><br>${h(v)}</p>`).join('')}
      ${reportQuestions.review(r)}${r.attachments?.length?readOnly?'<p>첨부 '+r.attachments.length+'개</p>':attachmentList(r.attachments):''}</details>`;
  }
  function documentParts(r){
    return (r.attachments||[]).filter(f=>['application/pdf','application/hwp+zip','text/plain'].includes(f.mediaType)).map(f=>{
      const d=s.docs.get(f.id);
      if(!d)return btn('extract','본문 선택 · '+f.name,f.id);
      return `<details open class="cr-parts"><summary>${h(f.name)} · 전송할 구간 선택</summary>
        ${d.chunks.map((p,i)=>`<label class="cr-check"><input type="checkbox" data-cr-doc="${h(f.id)}" value="${i}" ${d.parts.has(i)?'checked':''}><span><b>${h(p.label)}</b><br>${h(p.text)}</span></label>`).join('')}
        ${d.skipped?'<p>처리 한도로 일부 내용을 생략했습니다.</p>':''}</details>`;
    }).join('');
  }
  function budgetText(text){
    const n=new TextEncoder().encode(text.replace(/\r\n?/g,'\n')).length,max=s.info.budget.limit;
    return `${n.toLocaleString('ko-KR')} / ${max.toLocaleString('ko-KR')}바이트`+
      (n>max?' · '+(n-max)+'바이트 초과':'');
  }
  function writer(c){
    const {student:a,reports,history,draft}=s.info,keys=['personal','shared'].filter(k=>workspace.ai[k]);
    const proof=s.preview;
    const index=c.students.findIndex(student=>student.id===a.id);
    const query=tidy(s.studentQuery||'');
    const next=index<0?null:c.students.slice(index+1).find(person=>studentMatches(person,query));
    const stamp=v=>v.updated?' · '+h(time(v.updated)):'';
    const ai=workspace.trial&&!workspace.trialAI?'<p>시험 공간에서는 외부 AI 전송이 꺼져 있습니다.</p>':!keys.length?
      '<p>AI 초안이 필요하면 학교 공용 키를 요청하거나 개인 키를 등록하세요.</p>'+line(launch('ai','내 AI 설정')):
      `<label class="cr-check"><input type="checkbox" data-cr-extra ${s.extra?'checked':''}>추가 질문과 답변 포함</label>
      <label>AI 연결<select data-cr-source>${keys.map(k=>option(k,(k==='shared'?'학교 공용':'내 키')+' · '+workspace.ai[k].model,s.source)).join('')}</select></label>
      ${btn('preview','AI 전송 내용 확인','',true)}
      ${proof?`<div class="cr-proof"><h3>전송 전 확인 · ${h(proof.model)}</h3><p>보고서 ${proof.reports}건 · 첨부 ${proof.documents}개</p>
      <pre>${h(proof.prompt)}</pre>${workspace.trial?'<p class="ed-warning">시험 중 실제 외부 AI를 사용합니다. 가상 기록만 선택하세요. 요청 비용이 발생할 수 있습니다.</p>':''}<p>개인정보가 남아 있는지 확인하세요. 원본 파일은 보내지 않습니다. 최근 AI 초안은 담당 학년부장도 볼 수 있습니다.</p>
      <details><summary>분량·형식 보정 시 추가 지시문</summary><p>${h(proof.retryInstruction)}</p></details>
      <label class="cr-check"><input type="checkbox" data-cr-revise checked>한도 초과, 160자 초과 문장, 별도 문단·평가 제목이 있으면 같은 근거로 한 번 더 작성</label>
      <small>선택하면 최대 1회 추가 비용이 발생합니다. 첫 응답은 다시 전송하지 않습니다.</small>
      <label class="cr-check"><input type="checkbox" data-cr-confirm>위 내용을 선택한 외부 AI에 보내는 데 동의합니다.</label>
      ${btn('generate','교과세특 초안 만들기','',true)}</div>`:''}`;
    return box(`<div class="cr-head"><h2>${h(a.name)} · ${h(c.subject+' '+c.code)}</h2>${btn('back','수업반으로')}</div>
      <div class="cr-head"><p>소속 ${h(a.room)} ${a.number}번　·　${c.term}학기</p>${btn('focus-body','교과세특 직접 작성')}</div>`)+
      `<div class="cr-split">${box(`<h2>수업 근거 <span>확정 ${reports.length}건</span></h2>
        ${reports.length?`<p>이번 수업반에서 확정한 보고서를 골라 주세요. PDF·HWPX·TXT는 직접 선택한 본문만 포함합니다.</p>
        ${line(btn('pick','모두 선택')+btn('clear','선택 해제'))}
        ${reports.map(r=>`<div class="cr-item"><div><input type="checkbox" aria-label="${h(r.title)} 선택" data-cr-pick="${h(r.activity)}" ${s.picked.has(r.activity)?'checked':''}>${report(r)}</div>${documentParts(r)}</div>`).join('')}${ai}`:
        `<p>아직 확정된 보고서가 없습니다. 교사가 관찰한 내용은 바로 작성할 수 있습니다.</p>
        ${c.work.length?'<p>제출된 보고서는 수업반에서 검토한 뒤 기록을 확정하세요.</p>':''}
        ${c.work.length?btn('back','수업반에서 제출 확인'):btn('compose','교과 활동 개설')}`}`)}
      ${box(`<h2>교과세특 작성</h2>
        ${s.info.budget.paired?`<p>공통과목 1·2 합산 1,500바이트 · 다른 수업의 저장본 ${s.info.budget.used.toLocaleString('ko-KR')}바이트 사용</p>`:''}${draft?`<div class="cr-draft"><h3>최근 AI 초안 · 미검토 원문</h3><p>${h(draft.body)}</p><small>${budgetText(draft.body)}</small>
        ${draft.original?`<details><summary>다듬기 전 첫 응답 · 화면 이동 전 확인</summary><p>${h(draft.original)}</p></details>`:''}
        ${draft.review?'<p class="ed-over">첫 응답을 보존했습니다. 분량과 교사 평가를 직접 확인하세요.</p>':''}
        ${line(btn('take','편집창에 넣기')+btn('append','뒤에 추가'))}</div>`:''}
        <form data-course-form="save" data-copy="course" data-pupil="${h(selectedStudent())}" data-entry="${h(s.id)}" data-version="${history[0]?.version||0}"><label>${history.length?'저장본 v'+history[0].version+stamp(history[0]):'교사 작성 문장'}
        <textarea rows="10" maxlength="6000" name="body" data-cr-body placeholder="수업에서 관찰한 탐구 과정과 학생의 성장을 적어 주세요." required>${h(s.body)}</textarea></label>
        ${line(save('검토한 문장 저장')+`<span data-cr-bytes aria-live="polite" class="${new TextEncoder().encode(s.body).length>s.info.budget.limit?'ed-over':''}">${budgetText(s.body)}</span>`+msg)}</form>
        ${history.length?`<details><summary>저장 이력 ${history.length}개</summary>${history.map(v=>`<p><b>v${v.version}${stamp(v)}</b><br>${h(v.body)}</p>${btn('prior','편집창으로 복사',v.version)}`).join('')}</details>`:''}
        ${line(btn('roster',query?'검색 결과로 돌아가기':'학생 목록')+(next?btn('student','다음 학생 · '+next.name+' ('+recordKey(next)+')',next.id):''))}`)}</div>`;
  }
  function gradeBar(current){
    return `<div class="cr-line cr-tabs" aria-label="학년부장 영역별 조회">${[...workspace.areas,'교과세특'].map((a,i)=>`<button type="button" data-do="grade-section" data-id="${h(a)}" aria-pressed="${a===current}" class="btn btn-${a===current?'primary':'outline'}">${['자율','진로','행발','교과세특'][i]}</button>`).join('')}</div>`;
  }
  function gradeView(classes){
    const subjects=[...new Set(classes.map(c=>c.subject))];
    return `<div class="cr">${box(`<div class="cr-head"><h2>교과세특 · 조회 전용</h2><button type="button" class="btn btn-outline" data-do="ed-back">학급 명단</button></div>
      ${classes.length?`<div class="sch-pair"><label>과목<select data-cr-subject><option value="">모든 과목</option>${subjects.map(a=>option(a,a)).join('')}</select></label>
      <label>학기 · 수업반<select data-cr-class><option value="">전체 수업반</option>${classes.map((c,i)=>`<option value="${i}" data-subject="${h(c.subject)}">${h(c.legacy?c.subject+' · 이전 활동':crName(c)+(c.former?' · 이전 수업':''))} · ${h(c.teacher)}</option>`).join('')}</select></label></div>`:'<p>교과 수강 내역과 제출 기록이 없습니다.</p>'}`)}
      ${classes.map((c,i)=>`<section class="panel journal-panel cr-block" data-cr-lesson="${i}" data-subject="${h(c.subject)}">
      <h3>${h(c.legacy?c.subject+' · 이전 활동':crName(c)+(c.former?' · 이전 수업':''))}　·　${h(c.teacher)} 교사</h3>
      <div class="cr-split"><div><b>교사 저장본</b><p>${h(c.body||'저장된 문장이 없습니다.')}</p></div><div class="cr-draft"><b>최근 AI 초안 · 미검토 원문</b>
      <p>${h(c.draft||'생성된 초안이 없습니다.')}</p></div></div>
      ${c.tasks?.length?`<h3>활동 안내 · 회차 ${c.tasks.length}건</h3>${c.tasks.map(t=>`<details><summary>${h(t.title+' · '+t.label)} · ${h(t.deadline.replace('T',' '))} 마감</summary><p>${h(t.guide)}</p>${t.questions.map(q=>'<p>추가 질문　'+h(q)+'</p>').join('')}</details>`).join('')}`:''}
      <h3>제출 보고서 ${c.reports.length}건</h3>${c.reports.map(r=>report(r,true)).join('')}</section>`).join('')}</div>`;
  }


  function syncEdit(form){
    const {subject,grade,code,teacher}=Object.fromEntries(new FormData(form));
    Object.assign(s.editor,{subject:subject.trim(),grade:+grade,code:code.trim().toUpperCase(),teacher});
  }
  function redraw(top=false){
    render();
    if(top)window.scrollTo(0,0);
  }
  async function submit(form){
    if(s.busy)return;
    const current=s,op=form.dataset.courseForm,f=new FormData(form),v=Object.fromEntries(f);
    const button=form.querySelector('button[type=submit]'),note=form.querySelector('.form-message');
    if(button)button.disabled=true;
    current.busy=true;
    try{
      if(op==='import'){
        if(!data().teachers.length||!data().students.length)throw Error('교사와 학생 계정, 학급과 번호를 먼저 등록하세요.');
        if(f.getAll('lists').filter(file=>file.size||file.name).length>12)throw Error('분반 ZIP은 한 번에 12개까지 선택하세요.');
        const result=await transfer('files',[v.table,...f.getAll('lists').filter(file=>file.size||file.name)],note);
        if(current!==s)return;
        s.plan={...result,removed:[]};s.term=result.term;s.classQuery='';s.issues=false;s.onlyChanges=false;s.page=0;
        redraw(true);
      }
      if(op==='edit'){
        syncEdit(form);
        const old=previous(s.editor);
        if(!/^[A-Z가-힣0-9_-]{1,20}$/.test(s.editor.code))throw Error('분반 기호는 공백 없이 한글, 영문, 숫자, - 또는 _를 사용하세요.');
        if(!s.editor.subject)throw Error('과목을 입력하세요.');
        if(old&&(old.requests||old.saved||old.drafts||old.former)&&(old.grade!==s.editor.grade||old.subject!==s.editor.subject))
          throw Error('수합을 시작한 수업반의 학년과 과목은 바꿀 수 없습니다.');
        if(s.editor.candidate&&!s.editor.students.length)throw Error('수강 명단을 확인하거나 수업반을 제외하세요.');
        plan();
        delete s.editor.candidate;
        delete s.editor.reviewRoster;delete s.editor.reviewTeacher;delete s.editor.needsReview;delete s.editor.omitted;
        if(s.index===-1)s.plan.incoming.push(s.editor);
        else s.plan.incoming[s.index]=s.editor;
        s.editor=null;redraw(true);
      }
      if(op==='request'){
        if(!schoolUI.checkSchedule(form))return;
        const c=me();
        const steps=[...f.getAll('middle'),v.finalDue].map(deadline=>({deadline}));
        const questions=v.questions.split(/\r?\n/).map(q=>q.trim()).filter(Boolean).map(label=>({type:'long',label,scope:'final',required:false}));
        const created=await submitActivity(form,'school/course-request',{course:c.id,revision:c.revision,title:v.title,guide:v.guide,day:v.day,fileMode:v.fileMode,questions,steps});
        if(current!==s)return;
        // A committed request must not become a second submission if a follow-up read fails.
        c.work.unshift({id:created.id,title:c.subject+' '+c.code+' · '+v.title.trim(),day:v.day,due:v.finalDue,waiting:0,approved:0});
        s.compose=false;delete s.listOrigin;redraw(true);notify('수강생에게 제출 일정을 공개했습니다.');
      }
      if(op==='save'){
        const info=s.info;
        const body=v.body.trim().replace(/\r\n?/g,'\n');
        if(body===info.history[0]?.body){notify('이미 저장된 문장입니다.');return;}
        const saved=await post('course-save',{course:s.id,student:selectedStudent(),revision:info.course.revision,version:info.history[0]?.version||0,body});
        if(current!==s)return;
        const c=me(),a=c.students.find(a=>a.id===selectedStudent());
        if(!a.saved){a.saved=1;c.saved++;}
        // Preserve edits made while the save was in flight and keep the selected evidence.
        info.history.unshift({version:saved.version,body});
        if(s.body===v.body)s.body=body;
        s.preview=null;redraw();
        notify(s.body===body?'교과세특을 저장했습니다.':'저장 후 추가로 입력한 문장이 있습니다. 다시 저장하세요.');
      }
    }catch(e){if(current===s){if(note)note.textContent=e.message;failed(e);}}
    finally{current.busy=false;if(button)button.disabled=false;}
  }
  function evidenceView(info,ai){
    return {info,body:info.history[0]?.body||'',picked:new Set(),docs:new Map(),extra:false,
      source:ai.personal?'personal':'shared',preview:null};
  }
  async function openEvidence(student){
    const current=s,body=s.body,info=await post('course-evidence',{course:s.id,student});
    if(current!==s)return;
    if(s.body!==body){notify('입력 중인 문장이 있어 학생을 전환하지 않았습니다.');return;}
    Object.assign(s,evidenceView(info,workspace.ai));
    redraw(true);
  }
  // Only restore the current in-memory selection after rechecking assignment
  // and approval. Never reuse an AI preview, consent or a previous draft body.
  async function prepareView(result,{reload,courseId,courseBack}){
    const old=s,id=reload?old.id:courseId;
    const c=result.courseData.classes.find(c=>c.id===id);
    if(!c)return {};
    const student=reload&&old.info?.student.id;
    if(!student||!c.students.some(a=>a.id===student)){
      const back=reload?old:courseBack;
      if(!back||back.id!==id||(!reload&&(back.term!==c.term||back.year!==result.school.year||
          back.owner!==result.user.id||back.revision!==c.revision)))return {id};
      return {id,studentQuery:back.studentQuery,classQuery:back.classQuery,page:back.page};
    }
    const info=await post('course-evidence',{course:id,student});
    const next={id,...evidenceView(info,result.ai),extra:old.extra,studentQuery:old.studentQuery,classQuery:old.classQuery};
    if(result.ai[old.source])next.source=old.source;
    for(const r of info.reports){
      if(old.picked.has(r.activity))next.picked.add(r.activity);
      for(const file of r.attachments||[]){
        const doc=old.docs.get(file.id);
        if(doc)next.docs.set(file.id,doc);
      }
    }
    return next;
  }
  function sameAssignment(fresh){
    if(!s.id)return true;
    const current=me(),course=fresh.classes.find(c=>c.id===s.id);
    if(!current||!course||course.revision!==current.revision)return false;
    const student=selectedStudent();
    return !student||course.students.some(p=>p.id===student);
  }
  function payload(){
    const documents=[];
    for(const r of s.info.reports)if(s.picked.has(r.activity))for(const f of r.attachments||[]){
      const d=s.docs.get(f.id);
      if(d?.parts.size)documents.push({id:f.id,proof:d.proof,parts:[...d.parts].sort((a,b)=>a-b)});
    }
    return {course:s.id,student:selectedStudent(),area:'교과세특',source:s.source,includeExtra:s.extra,
      reportIds:[...s.picked],observationIds:[],documents};
  }
  async function action(b){
    if(s.busy)return;
    const current=s,{course:op,id}=b.dataset;
    current.busy=true;b.disabled=true;
    try{
      if(op==='drop-plan'){
        const d=data(),semester=term();
        if(!confirm(semester+'학기 임시 배정안을 지울까요? 확정된 수업반과 보고서, 교과세특은 유지됩니다.'))return;
        await admin({op:'discard',token:d.token,seq:Number(id),term:semester,confirm:true});
        if(current!==s)return;
        s={term:semester};await refresh();notify('미확정 배정안을 지웠습니다.');return;
      }
      if(op==='version'){
        const seq=Number(id||root.querySelector('[data-cr-version]').value);
        const result=await admin({op:'version',seq});
        if(current!==s)return;
        s.plan={...result,removed:[]};s.term=result.term;s.classQuery='';s.issues=false;s.onlyChanges=false;s.page=0;
        return redraw(true);
      }
      if(op==='keep-teacher'){
        syncEdit(b.form);
        s.editor.teacher=previous(s.editor).teacher;
        delete s.editor.reviewTeacher;return redraw();
      }
      if(op==='term'){s.term=+id;s.classQuery='';s.issues=false;s.page=0;return redraw();}
      if(op==='page'){
        s.page=+id;filterRows();root.querySelector('[data-cr-find]').focus();return;
      }
      if(op==='clear-filter'){
        s.page=0;
        root.querySelector('[data-cr-find]').value='';
        const box=root.querySelector('[data-cr-issues]');
        if(box)box.checked=false;
        const changed=root.querySelector('[data-cr-changes]');if(changed)changed.checked=false;
        filterRows();root.querySelector('[data-cr-find]').focus();return;
      }
      if(op==='edit'){
        s.index=+id;s.resolve=null;
        s.editor=+id===-1?{grade:1,term:term(),subject:'',code:'',location:'',slots:'',teacher:'',students:[],missing:[]}:structuredClone(sections()[+id]);
        s.baseline=JSON.stringify(s.editor);
        return redraw(true);
      }
      if(op==='use-home'){
        const c=s.editor;
        if(+b.form.elements.grade.value!==c.grade)
          throw Error('가져올 명단의 원래 학년과 반을 확인하세요.');
        if(c.students.length&&!confirm('현재 편집 중인 수강생을 원반 명단으로 교체할까요?'))return;
        syncEdit(b.form);
        c.students=[...c.candidate];delete c.candidate;
        return redraw();
      }
      if(op==='cancel-edit'){
        syncEdit(root.querySelector('[data-course-form="edit"]'));
        if(s.baseline!==JSON.stringify(s.editor)&&!confirm('이번 편집 내용을 버리고 목록으로 돌아갈까요?'))return;
        s.editor=null;return redraw(true);
      }
      if(op==='keep-prior'){
        const old=previous(s.editor);
        if(old&&confirm('이 수업반만 업로드 전 담당 교사와 수강 명단으로 되돌릴까요?')){
          s.plan.incoming[s.index]=structuredClone(old);s.editor=null;redraw(true);
        }
        return;
      }
      if(op==='discard'){
        if(confirm('검토 중인 변경 사항을 버릴까요?')){reset();await refresh();}
        return;
      }
      if(op==='remove-class'){
        const old=previous(s.editor);
        if(old&&(old.requests||old.saved||old.drafts||old.former))throw Error('수합 활동이나 저장 기록이 있는 수업반은 삭제할 수 없습니다.');
        if(!confirm(old?'검토 결과를 적용하면 기존 수업반이 삭제됩니다. 삭제 목록에 넣을까요?':'이 수업반을 이번 적용 목록에서 제외할까요?'))return;
        plan();
        const [row]=s.plan.incoming.splice(s.index,1);
        if(row.id)s.plan.removed.push(row.id);
        s.editor=null;return redraw(true);
      }
      if(['add','remove','exclude','resolve'].includes(op)){
        syncEdit(b.form);
        const c=s.editor;
        if(op==='resolve'){
          s.resolve=+id;redraw();
          const input=root.querySelector('[data-cr-search]');
          input.value=c.missing[+id].name;input.focus();search(input);return;
        }
        if(op==='add'&&!c.students.includes(id)){
          c.students.push(id);
          if(s.resolve!=null)c.missing.splice(s.resolve,1);
        }
        if(op==='remove')c.students.splice(+id,1);
        if(op==='exclude'&&confirm('이 행을 수강 명단에서 제외할까요?'))c.missing.splice(+id,1);
        s.resolve=null;return redraw();
      }
      if(['apply','draft','partial','ready'].includes(op)){
        const d=s.plan,mode=op==='apply'?'all':op==='ready'?'partial':op;
        const checks=validate(sections());
        if(mode==='all'&&checks.some(a=>a.size))throw Error('확인할 항목을 먼저 수정하세요.');
        const staff=new Map(d.teachers.map(a=>[a.id,a.name])),people=new Map(d.students.map(a=>[a.id,a]));
        const classes=d.incoming.map(c=>{
          const {id,grade,subject,code,location,slots,teacher,students,homeRoom,missing,candidate,groups,rawTeacher,rawSubject,reviewTeacher,reviewRoster,omitted,needsReview}=c;
          return {id,grade,subject,code,location,slots,teacher,students,homeRoom,missing,candidate,groups,rawTeacher,rawSubject,reviewTeacher,reviewRoster,omitted,needsReview};
        });
        const selected=d.incoming.flatMap((c,i)=>!checks[i].size&&delta(c,staff,people)&&(op==='ready'||c.chosen)?[i]:[]);
        if(mode==='partial'&&!selected.length)throw Error('변경 내역 아래에서 우선 확정할 수업반을 선택하세요.');
        const handoffs=classes.filter((c,i)=>c.id&&previous(c).teacher!==c.teacher&&(mode!=='partial'||selected.includes(i))).map(c=>c.id);
        const prior=draftFor(d,d.term);
        if(prior&&prior.seq!==d.restoring&&!confirm('이 학기에 검토 중인 다른 배정안이 있습니다. 이번 작업으로 이전 미확정 배정안을 교체할까요?'))return;
        const scope=mode==='partial'?selected.length+'개 반만 확정':mode==='draft'?'임시 저장':classes.length+'개 반 전체 확정';
        if(!confirm(`${d.year}학년도 ${d.term}학기 수업반 배정을 ${scope}할까요?\n${mode==='draft'?'교사와 학생의 현재 배정은 바뀌지 않습니다.':'수업반 삭제 '+d.removed.length+'건 · 기존 작성 기록은 보존됩니다.'}`))return;
        if(mode!=='draft'&&handoffs.length&&!confirm('정식 담당 교사 변경 '+handoffs.length+'건의 기존 보고서와 교과세특 권한을 인계할까요? 대강이나 일시 교체라면 취소하세요.'))return;
        const moving=mode==='draft'?[]:classes.flatMap((c,i)=>{
          if(!c.id||(mode==='partial'&&!selected.includes(i)))return [];
          const next=new Set(c.students),removed=previous(c).students.filter(id=>!next.has(id));
          return removed.length?[c.subject+' '+c.code+' · '+removed.length+'명'+(!next.size?' (남는 학생 없음)':'')]:[];
        });
        const archiveChanges=moving.length>0;
        if(archiveChanges&&!confirm('다음 수업반에서 제외할 학생 수를 확인하세요.\n'+moving.slice(0,8).join('\n')+
          (moving.length>8?'\n외 '+(moving.length-8)+'개 수업반':'')+
          '\n\n기존 보고서와 교과세특은 원래 수업에 보관합니다. 새 반의 과거 과제는 배정되지 않습니다. 변경할까요?'))return;
        const reply=await transfer('save',[new Blob([JSON.stringify({token:d.token,year:d.year,term:d.term,classes,removed:d.removed,confirm:true,mode,selected,handoffs,archiveChanges})])]);
        if(current!==s)return;
        s={term:d.term};await refresh();notify(reply.draft?'배정안을 저장했습니다. 교사와 학생의 배정은 그대로입니다.':`${reply.confirmed}개 반 확정 · 현재 수강 배정 ${reply.total}건`);return;
      }
      if(op==='return-class'){
        if(!schoolUI.canLeave())return;
        const courseBack=schoolUI.courseReturn();
        if(await navigate(b,'courses',{courseId:id,courseBack})&&panel==='courses'&&s.id===id&&courseBack?.id===id&&
           courseBack.revision===me()?.revision&&courseBack.year===workspace.school.year&&courseBack.term===me()?.term){
          window.scrollTo(0,courseBack.scroll);
        }
        return;
      }
      if(op==='former'){
        const result=await post('course-former',{course:s.id});
        if(s!==current)return;
        s.former=result.students;return redraw(true);
      }
      if(op==='open'||op==='new-request'){
        const lesson=data().classes.find(c=>c.id===id);
        if(!lesson||op==='new-request'&&!lesson.students.length)return notify('배정된 수업반과 수강생을 다시 확인하세요.');
        const listOrigin=op==='new-request'?{page:s.page,scroll:window.scrollY}:null;
        s={id,classQuery:s.classQuery,studentQuery:'',compose:!!listOrigin,listOrigin};
        redraw(true);
        if(listOrigin)root.querySelector('[data-course-form="request"] [name=title]')?.focus({preventScroll:true});
        return;
      }
      if(op==='all'){s={classQuery:s.classQuery};return redraw(true);}
      if(op==='back'||op==='roster'||op==='compose'){
        if((s.info&&s.body!==(s.info.history[0]?.body||'')||requestEdited())&&!confirm('저장하지 않은 내용을 버리고 이동할까요?'))return;
        if(op==='back'&&s.listOrigin){
          const {page,scroll}=s.listOrigin,lesson=s.id;
          s={classQuery:s.classQuery,page};
          redraw();
          const button=[...root.querySelectorAll('[data-course="new-request"]')].find(el=>el.dataset.id===lesson);
          button?.focus({preventScroll:true});
          window.scrollTo(0,scroll);
          return;
        }
        s={id:s.id,classQuery:s.classQuery,studentQuery:s.studentQuery,compose:op==='compose'};
        redraw(true);
        if(op==='roster')root.querySelector('[data-cr-find="studentQuery"]').focus();
        return;
      }
      if(op==='review'){
        // Carry only navigation state. The roster itself is reloaded with current permissions.
        const c=me(),back={id:c.id,term:c.term,revision:c.revision,year:workspace.school.year,owner:workspace.user.id,
          studentQuery:s.studentQuery,classQuery:s.classQuery,page:s.page,scroll:window.scrollY};
        if(await navigate(b,'programs')&&panel==='programs')await schoolUI.loadProgram(id,'',back);
        return;
      }
      if(op==='csv'){
        if(!confirm('학생 정보와 최근 저장본이 포함된 CSV를 내려받을까요?'))return;
        const {rows}=await post('course-export',{course:s.id});
        await loadAsset('year-ui.js');
        if(current===s)yearUI.csv('교과세특-'+data().year+'-'+me().code,rows);
        return;
      }
      if(op==='focus-body'){
        const field=root.querySelector('[data-cr-body]');
        field.focus({preventScroll:true});field.scrollIntoView({block:'center'});return;
      }
      if(op==='student'){
        if(s.info&&s.body!==(s.info.history[0]?.body||'')&&!confirm('저장하지 않은 문장을 버리고 다음 학생으로 이동할까요?'))return;
        return await openEvidence(id);
      }
      if(op==='pick'||op==='clear'){
        s.picked=new Set(op==='pick'?s.info.reports.map(r=>r.activity):[]);s.preview=null;return redraw();
      }
      if(op==='extract'){
        const d=await post('report-text',{student:selectedStudent(),id});
        if(current!==s)return;
        s.docs.set(id,{...d,parts:new Set()});s.preview=null;return redraw();
      }
      if(op==='preview'){
        if(!s.picked.size)throw Error('확정된 보고서를 하나 이상 선택하세요.');
        const request=payload(),proof=await post('preview',request);
        if(current!==s||JSON.stringify(payload())!==JSON.stringify(request))return;
        s.preview=proof;redraw();root.querySelector('.cr-proof').scrollIntoView({block:'nearest'});return;
      }
      if(op==='generate'){
        if(!root.querySelector('[data-cr-confirm]')?.checked)throw Error('전송 내용 확인 후 동의해 주세요.');
        b.textContent='초안 생성 중…';
        const allowRevision=root.querySelector('[data-cr-revise]').checked;
        const result=await post('generate',{...payload(),hash:s.preview.hash,confirm:true,allowRevision});
        for(let i=0;i<(allowRevision?200:105)&&current===s;i++){
          await new Promise(resolve=>setTimeout(resolve,1000));
          if(current!==s)return;
          const job=await post('job',{id:result.id});
          if(current!==s)return;
          if(job.state==='done'){
            s.info.draft={body:job.text,original:job.original,review:job.review};s.preview=null;redraw();notify('새 초안을 저장했습니다. 편집 중인 문장은 유지됩니다.');return;
          }
          if(job.state==='failed')throw Error('초안 생성에 실패했습니다. 연결과 배정을 확인하세요.');
        }
        if(current===s)throw Error('응답이 늦어지고 있습니다. 잠시 뒤 학생 기록을 다시 확인하세요.');
      }
      if(['take','append','prior'].includes(op)){
        const body=op==='prior'?s.info.history.find(v=>v.version===+id).body:s.info.draft.body;
        if(op!=='append'&&s.body.trim()&&!confirm('현재 편집창의 문장을 바꿀까요? 저장 이력은 유지됩니다.'))return;
        s.body=op==='append'?[s.body,body].filter(Boolean).join('\n'):body;
        redraw();root.querySelector('[data-cr-body]').focus();
      }
    }finally{current.busy=false;b.disabled=false;if(op==='generate')b.textContent='교과세특 초안 만들기';}
  }
  document.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!e.isComposing&&e.target.matches('[data-cr-search]')){
      e.preventDefault();
      root.querySelector('[data-cr-hits] button')?.focus();
    }
  });
  document.addEventListener('input',e=>{
    const el=e.target;
    if(el.matches('[data-cr-body]')){
      s.body=el.value;
      const counter=root.querySelector('[data-cr-bytes]');
      counter.textContent=budgetText(s.body);
      counter.classList.toggle('ed-over',new TextEncoder().encode(s.body).length>s.info.budget.limit);
    }
    if(el.matches('[data-cr-search]')){syncEdit(el.form);search(el);}
    if(el.matches('[data-cr-find],[data-cr-issues],[data-cr-changes]')){s.page=0;filterRows();}
    if(el.matches('[data-cr-select]'))sections()[+el.dataset.crSelect].chosen=el.checked;
  });
  document.addEventListener('change',e=>{
    const el=e.target;
    if(el.matches('[data-cr-subject],[data-cr-class]')){
      const subject=root.querySelector('[data-cr-subject]').value,section=root.querySelector('[data-cr-class]');
      if(el!==section)section.value='';
      for(const o of section.options)o.hidden=!!(o.value&&subject&&o.dataset.subject!==subject);
      root.querySelectorAll('[data-cr-lesson]').forEach(row=>row.hidden=!!((subject&&subject!==row.dataset.subject)||(section.value&&section.value!==row.dataset.crLesson)));
    }
    if(el.matches('[data-course-form="edit"] [name=grade]')){
      syncEdit(el.form);search(root.querySelector('[data-cr-search]'));
    }
    if(!el.matches('[data-cr-pick],[data-cr-doc],[data-cr-source],[data-cr-extra]'))return;
    if(el.hasAttribute('data-cr-pick'))s.picked[el.checked?'add':'delete'](el.dataset.crPick);
    if(el.hasAttribute('data-cr-doc')){
      s.docs.get(el.dataset.crDoc).parts[el.checked?'add':'delete'](+el.value);
      if(el.checked){
        const check=el.closest('.cr-item').querySelector('[data-cr-pick]');
        check.checked=true;s.picked.add(check.dataset.crPick);
      }
    }
    if(el.hasAttribute('data-cr-source'))s.source=el.value;
    if(el.hasAttribute('data-cr-extra'))s.extra=el.checked;
    s.preview=null;root.querySelector('.cr-proof')?.remove();
  });
  return {view,filterRows,dirty,reset,submit,action,gradeBar,gradeView,prepareView,sameAssignment,installView:next=>{s=next;}};
})();
