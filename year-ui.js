'use strict';
const yearUI=(()=>{
  let preview=null,job='',links={},epoch=0;
  const send=(op,fields={})=>api('admin/year',{op,...fields},45000);
  function reset(){
    if(job&&workspace?.user.role==='admin')send('cancel',{job}).catch(()=>{});
    preview=null;job='';links={};epoch++;
  }
  const message='<p role="status" class="form-message"></p>';
  const actionButton=(id,text,year='')=>`<button type="button" class="btn btn-outline" data-year-action="${id}" data-year="${year}">${text}</button>`;
  const submitButton=text=>`<button type="submit" class="btn btn-primary">${text}</button>`;
  const section=(content)=>'<section class="panel journal-panel year-block">'+content+'</section>';
  const seat=s=>s.grade+'학년 '+s.room+'반 '+s.number+'번';
  const duties=t=>[...t.home.map(([g,c])=>g+'-'+c+' 담임'),...t.lead.map(g=>g+'학년부장')].join(' · ')||'활동교사';
  const table=(head,rows,label)=>placementUI.searchable(`<div class="sch-scroll placement-table" tabindex="0"><table><thead><tr>${head.map(x=>'<th scope="col">'+h(x)+'</th>').join('')}</tr></thead><tbody>${rows.map(row=>'<tr>'+row.map((v,i)=>'<td data-col="'+h(head[i])+'">'+h(String(v??''))+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`,label,rows.length);
  function wizard(d){
    const active=d.active,ready=workspace.placement?.canClose&&d.planned;
    const total=d.counts.reduce((a,b)=>a+b,0);
    const plan=workspace.placement;
    const go=(key,text)=>`<button type="button" class="btn btn-outline" data-placement="${key}">${text}</button>`;
    const step=(title,detail,done)=>`<li class="${done?'done':''}"><b>${title}</b><span>${detail}</span></li>`;
    return section(`<div class="place-row"><h2>학년도 개설 마법사</h2><span class="year-step">${d.year}학년도</span></div>
      <ol class="year-path">
       ${step('학생 명단',d.pupils?d.pupils+'명 등록':'전체 명렬표 준비',!!d.pupils)}
       ${step('교사와 담당 반',d.homes+' / '+total+'개 반 담임 배정',d.homes===total)}
       ${step('학년도 상태',d.phase,active&&d.phase==='운영 중')}
       ${step('교과 수업반',d.timetable.map(c=>c.term+'학기 '+c.n+'반 확정').join(' · ')+(d.provisional.length?'　'+d.provisional.join('·')+'학기 검토 중':'')||'학기 초 별도 배정',d.timetable.length>0&&!d.provisional.length)}
      </ol>
      ${active?`<p>담임·일반 활동은 교과 배정 전에도 시작할 수 있습니다. 교과 수업반은 학기 초에 한 번 연결하세요. 일시적인 시간표 변경은 등록할 필요가 없습니다.</p>
        <div class="sch-line"><button type="button" class="btn btn-primary" data-panel="courses">${d.provisional.length?d.provisional[0]+'학기 수업반 배정 이어하기':'교과 수업반 배정'}</button><button class="btn btn-outline" type="button" data-panel="roles">교사 권한 확인</button></div>
        <details ${d.planned?'open':''} class="year-next"><summary>${d.year+1}학년도 준비 · 진급과 신입생을 함께 등록</summary>
        <p>① 반배정표에서 이전 학년·반·번호와 이름을 대조해 배정안을 저장합니다. ② 새 신입생 명단과 업무분장을 올립니다. ③ 전체 명단을 확인하고 마감과 개설을 한 번에 확정합니다.</p>
        <div class="sch-line">${go('promote','반배정표 양식 · 업로드')}${go('review','배정 확인 · '+plan.ready+'명 배정 / '+plan.missing+'명 확인')}</div>
        ${ready?advancePanel(d):'<p>졸업 예정자를 제외한 학생의 배정안을 모두 저장하면 다음 단계가 열립니다. 전출·유급 또는 학급 수 변경이 있으면 전체 명단 방식을 검토하세요.</p>'}</details>`:
        '<p>전 학년 명렬표와 업무분장으로 시작하세요. 미리 등록한 학생은 기존 계정과 대조합니다. 교과 수업반은 개설 후 따로 배정합니다.</p>'}`);
  }
  function advancePanel(d){
    return `<form data-year-action="advance"><h3>${d.year+1}학년도 신입생과 교사 등록</h3>
      <p>진급생은 고정 아이디를 유지하고 신입생은 가나다순으로 발급합니다. 새 업무분장의 담임과 학년부장을 함께 확인합니다.</p>
      <div class="sch-line"><a class="btn btn-outline" href="api/admin/intake-template.xlsx" download>신입생 엑셀 양식</a></div>
      <div class="sch-pair"><label>신입생 명단 · XLSX 또는 CSV<input type="file" name="roster" accept=".xlsx,.csv" required></label>
      <label>새 학년도 업무분장 · HWP<input type="file" name="duty" accept=".hwp" required></label></div>
      <p>신입생은 이름, 반, 번호를 넣으세요. 연락처는 선택입니다. 업무분장 제목에 새 학년도와 전체 학급의 담임 배정이 필요합니다.</p>
      ${message}${submitButton('진급생 · 신입생 · 교사 함께 검토')}</form>`;
  }
  function importPanel(d){
    return section(`<form data-year-action="read"><div class="place-row"><h2>${d.year}학년도 ${d.canReconcile?'전체 명단 다시 대조':'명단 등록'}</h2><span class="year-step">1 / 3　파일 선택</span></div>
      <p>전체 학생 명단과 업무분장에서 반별 인원, 담임, 학년부장과 교과를 대조합니다. 먼저 미리보기에서 인원과 계정 연결을 확인하세요.</p>
      <p>학생을 먼저 등록했어도 전체 명단과 다시 대조할 수 있습니다. 일부 학생만 추가할 때는 학생 일괄 등록을 이용하세요. 누락된 계정은 검토 후 중지될 수 있습니다.</p>
      <div class="sch-pair"><label>학생 전체 명단 · HWP<input type="file" name="roster" accept=".hwp" required></label>
      <label>업무분장 · HWP 또는 PDF<input type="file" name="duty" accept=".hwp,.pdf" required></label></div>
      <details><summary>지원 양식과 자동 배정 범위</summary><p>학생 명단은 학년·반을 가로로, 번호를 세로로 기재한 한글 5 문서입니다. 취소선이 있는 이름은 제외하고, 반별 합계와 담임·부담임을 대조합니다. 업무분장은 학년별 팀장과 교과별 명단 표가 있는 원본을 권장합니다. 파일당 최대 8MB입니다.</p>
      <p>공동 담임은 두 문서의 같은 반 담임 칸에 성명을 쉼표나 /로 구분하세요. 교과 명단에 있는 교사에게만 계정을 발급합니다. 부담임은 담임 권한을 자동으로 받지 않습니다. 행정·지원 인력은 별도로 확인하세요. 기존 교사와 이름이 일치해도 동명이인 여부를 확인하세요.</p></details>
      ${message}${submitButton('파일 읽고 명단 확인')}</form>`);
  }
  function dutyChecks(d){
    if(!d.review?.length)return '';
    const desc=r=>r.kind==='home'?r.scope+' 담임':r.scope+'학년부장';
    return `<h3>파일에서 빠진 교사와 권한 · ${d.review.length}건</h3>
      <p>함께 맡는 반이면 기존 담임을 유지하세요. 담임을 해제해도 학생 기록은 남습니다. 새 학급에 배정된 권한은 별도로 적용됩니다.</p>
      <div class="year-matches">${d.review.map(r=>{
        const missing=r.kind==='account';
        const title=missing?'명단 누락 · '+(r.previous.map(desc).join(', ')||'활동교사'):desc(r);
        return `<label>${h(r.name+' ('+r.id+') · '+title)}
        <select required name="dutyDecision"><option value="">처리 방법 선택</option>
        <option value="keep">${missing?'계정과 기존 권한 유지':r.kind==='home'?'담임 유지 · 공동 담임 가능':'학년부장 유지'}</option>
        ${!missing||r.previous.length?`<option value="clear">${missing?'계정 유지 · 담임과 학년부장 모두 해제':'이 권한 해제'}</option>`:''}
        ${missing?'<option value="pause">계정 사용 중지 · 담임과 학년부장 해제</option>':''}</select></label>`;
      }).join('')}</div>`;
  }
  function previewPanel(d){
    const ts=d.rows.filter(r=>r.role==='teacher'),ss=d.rows.filter(r=>r.role==='student');
    const teacherState=r=>!r.id?'확인 필요':r.fresh?'신규':r.candidates.some(c=>c.id===r.id&&c.held)?'사용 재개':'유지';
    const groups=new Map();
    for(const t of ts)for(const [g,c] of t.home){
      const key=g+'-'+c;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(t.name+' ('+(t.id||'확인 필요')+')');
    }
    const shared=[...groups].filter(([,names])=>names.length>1);
    const departing=d.absent.filter(a=>a.role==='teacher');
    const candidates=d.rows.filter(r=>r.candidates.length).sort((a,b)=>Number(b.ambiguous)-Number(a.ambiguous));
    const missing=d.rows.filter(r=>!r.id).length;
    return section(`<div class="place-row"><h2>${d.year}학년도 명단 검토</h2><span class="year-step">2 / 3　인원과 권한 확인</span></div>
      ${d.advance?`<p class="ed-warning">진급 ${ss.filter(x=>!x.fresh).length}명 · 신입생 ${ss.filter(x=>x.fresh).length}명 · 졸업 예정 ${d.graduating}명입니다. 진급생의 계정은 이전 학급과 번호로 연결했습니다.</p>`:''}
      <p class="year-totals"><b>학생 ${ss.length}명</b><b>교사 ${ts.length}명</b><b>담임 ${ts.filter(t=>t.home.length).length}명</b><b>학년부장 ${ts.filter(t=>t.lead.length).length}명</b></p>
      <p>${d.counts.map((n,i)=>(i+1)+'학년 '+n+'개 반 '+ss.filter(s=>s.grade===i+1).length+'명').join('　·　')}　/　취소선 ${d.excluded}건 제외</p>
      ${d.missingYear?`<p class="ed-warning">${h(d.missingYear)}에서 학년도를 찾지 못했습니다. ${d.year}학년도 문서인지 확인하세요.</p>`:''}
      ${candidates.length?`<form data-year-action="link"><details ${missing?'open':''}><summary>기존 계정 연결 ${candidates.length}건 · 확인 필요 ${missing}건</summary>
      <p>이름이 같은 학생은 기존 학급과 번호를 확인하세요. 다른 사람에게 기존 계정을 연결하면 이전 비밀번호가 그대로 유지됩니다. 등록을 중지했던 계정은 연결하면 다시 활성화됩니다.</p>
      ${placementUI.searchable(`<div class="year-matches">${candidates.map(r=>`<label>${h(r.name)} · ${h(r.grade?seat(r):r.subject)}
      <select name="${r.key}" required><option value="">이전 계정 선택</option>${r.candidates.map(c=>`<option value="${h(c.id)}" ${c.id===r.id?'selected':''}>${h([c.id,c.room,c.number?c.number+'번':'',c.held?'중지됨':''].filter(Boolean).join(' · '))}</option>`).join('')}
      <option value="+" ${r.fresh?'selected':''}>새 아이디 발급</option></select></label>`).join('')}</div>`,'기존 계정 연결 검색',candidates.length)}
      ${message}${submitButton('연결 선택 반영하기')}</details></form>`:''}
      <h3>교사 명단 변경</h3>
      <p class="year-totals">${['유지','신규','사용 재개','확인 필요'].map(kind=>'<b>'+kind+' '+ts.filter(t=>teacherState(t)===kind).length+'명</b>').join('')}<b>사용 중지 예정 ${departing.length}명</b></p>
      <p>같은 이름의 전임자가 있으면 아이디를 확인하세요. 다른 사람이면 기존 계정 연결에서 새 아이디 발급을 선택하세요.</p>
      ${shared.length?`<h3>파일에 지정된 공동 담임 · ${shared.length}개 반</h3>${table(['학급','공동 담임'],shared.map(([key,names])=>[key,names.join(', ')]),'공동 담임 검색')}`:''}
      <details open><summary>교사별 과목과 권한</summary>${table(['이름','아이디','교과','배정','구분'],ts.map(s=>[s.name,s.id||'확인 필요',(s.subjects||[s.subject]).join(' · '),duties(s),teacherState(s)]),'교사 배정 검색')}</details>
      <details><summary>학급별 학생 명단과 아이디 · ${ss.length}명</summary>${table(['학급 · 번호','이름','로그인 아이디','구분'],ss.sort((a,b)=>a.grade-b.grade||a.room-b.room||a.number-b.number).map(s=>[seat(s),s.name,s.id||'확인 필요',s.fresh?'신규':s.id?'유지':'확인 필요']),'학생 명단 검색')}</details>
      ${d.review?.length?'<p class="ed-warning">파일과 다른 기존 권한이 있습니다. 최종 확인에서 유지 또는 해제를 선택하세요.</p>':''}
      ${d.reconcile&&d.absent.some(a=>a.role==='student')?'<p>명단에서 빠진 학생은 새 수합에서 제외됩니다. 이전 제출물과 교과세특은 담당 교사의 수업반에 보관됩니다.</p>':''}
      ${d.absent.length?`<details open><summary>명단에서 빠진 기존 계정 ${d.absent.length}명 · 사용 중지 예정</summary>${table(['구분','이름','아이디','이전 학급'],d.absent.map(s=>[s.role==='teacher'?'교사':'학생',s.name,s.id,s.room||'—']),'중지할 계정 검색')}</details>`:''}
      ${actionButton('cancel','파일 다시 선택')}`)+(!missing?section(`<form data-year-action="start"><div class="place-row"><h2>최종 확인</h2><span class="year-step">3 / 3　${d.reconcile?'명단 반영':'학년도 시작'}</span></div>
      ${dutyChecks(d)}
      <p>기존에 비밀번호를 변경한 계정은 비밀번호를 유지합니다. ${d.reconcile?'기존 계정은 첫 로그인 전이라도 비밀번호가 유지됩니다. 신규 계정만 발급합니다.':'신규·첫 로그인 전 계정은 개인별 임시 비밀번호를 발급합니다.'} 공통 비밀번호를 지정할 경우 개인별 인증코드도 필요합니다.</p>
      ${d.advance?`<p>확정하면 기존 기록은 3년 보관으로 전환되고 모든 계정이 로그아웃됩니다. 이전 개인 AI 키는 삭제됩니다. 전출·유급과 백업을 먼저 확인하세요.</p><label>확인 문구　${d.year-1}학년도 종료<input name="close" autocomplete="off" required></label>`:''}
      ${d.reconcile&&d.absent.length?`<label>명단 누락 계정 확인　중지 ${d.absent.length}명<input name="stop" autocomplete="off" required></label>`:''}
      <div class="sch-pair"><label>공통 임시 비밀번호 (선택)<input type="password" name="password" minlength="8" maxlength="256" autocomplete="new-password" placeholder="비워 두면 개인별로 발급"></label>
      <label>확인 문구　${d.year}학년도 ${d.reconcile?'명단 반영':'시작'}<input name="confirm" autocomplete="off" required></label></div>
      <label class="year-check"><input type="checkbox" required> 학생·교사 명단과 권한, 사용 중지 대상을 확인했습니다.</label>
      ${message}${submitButton(d.reconcile?'검토한 명단 반영':'명단 적용 및 학년도 시작')}</form>`):'');
  }
  function pilotControls(d){
    if(!workspace.trial||d.pending||!d.opened||!d.students)return '';
    const label=d.trialLocked?'시험 로그인 열기':'시험 로그인 중지';
    return section(`<div class="place-row"><h2>시험 공간 로그인</h2><b>${d.trialLocked?'관리자만 접속 가능':d.trialAI?'교사·학생 접속 가능 · 외부 AI 허용':'교사·학생 접속 가능 · 외부 AI 꺼짐'}</b></div>
      <p>공통 임시 비밀번호는 항상 개인별 최초 인증코드와 함께 사용합니다. 각자에게 본인 정보만 전달하세요. 중지하거나 서버를 재시작하면 시험 참여자는 로그아웃됩니다. 계정과 기록은 유지됩니다.</p>
      <details><summary>${label}</summary><form data-year-action="pilot-access">
      ${d.trialLocked?'<label class="year-check"><input type="checkbox" name="externalAI"> 이번 시험에서 외부 AI 사용 허용</label><p>시험용 API 키가 필요합니다. 교사가 확인한 글은 외부 제공사에 전송되며 비용이 발생할 수 있습니다. 가상 자료만 사용하세요.</p>':''}
      <label>확인 문구　${d.year} ${label}<input required autocomplete="off" name="confirm"></label>
      ${message}${submitButton(label)}</form></details>`);
  }
  function view(){
    const d=workspace.yearInfo;if(!d)return '';
    if(preview)return previewPanel(preview);
    return wizard(d)+section(`<div class="place-row"><h2>${d.year}학년도 · ${d.phase}</h2>
      ${d.tickets?actionButton('tickets','초기 발급표 다운로드 · '+d.tickets+'명'):''}</div>
      <p class="year-totals"><b>학생 ${d.students}명</b><b>교사 ${d.teachers}명</b><span>제출 기록 ${d.reports}건</span><span>학생부 ${d.sections}건</span></p>
      <p>진급 배정안을 사용할 때는 위 마법사에서 다음 학년도를 준비하세요. 전 학년 명단으로 다시 개설할 때만 아래 학년도 종료를 사용하세요.</p>
      ${d.tickets?'<p>첫 비밀번호 변경 전인 계정만 발급표에 포함됩니다. 관리자가 개별 전달한 뒤 내려받은 파일을 삭제하세요.</p>':''}
      ${d.pending?'<p>지난 학년도는 마감했습니다. 전체 명단을 확정하면 학생과 교사가 다시 로그인할 수 있습니다.</p>':''}
      ${d.trialAvailable?'<a class="btn btn-outline" href="trial/">분리된 시험 공간 열기</a>':''}`)+
      pilotControls(d)+(d.canStart?importPanel(d):d.canReconcile?`<details class="year-recheck" ${d.opened?'':'open'}><summary>${d.year}학년도 전체 명단 다시 대조</summary>${importPanel(d)}</details>`:'')+
      section(`<h2 tabindex="-1" data-year-archive>종료 학년도 보관함</h2><p>종료일로부터 3년간 보관합니다. 만료 후에는 내려받기가 차단됩니다. 학교의 보존 의무와 백업을 확인한 뒤 관리자가 파기합니다.</p>
        ${d.archives.map(a=>`<div class="place-row year-archive"><div><b>${a.year}학년도 · ${a.students}명</b>
        <p>제출 ${a.reports}건 · 학생부 ${a.sections}건 · ${new Date(a.until).toLocaleDateString('ko-KR')} ${a.expired?'만료':'까지 보관'}</p></div>
        ${a.expired?actionButton('erase','보유 기한 검토 및 파기',a.year):actionButton('archive','보관 기록 CSV',a.year)}</div>`).join('')||'<p>아직 종료한 학년도가 없습니다.</p>'}`)+
      (d.students&&!d.pending?section(`<details><summary>${d.year}학년도 종료</summary><p>학급·교사 배정과 활동 기록을 보관하고 현재 명단을 비웁니다. 모두 로그아웃되며 다음 학년도 시작 전에는 관리자만 들어올 수 있습니다. 최종 학년은 졸업 처리됩니다.</p>
      ${d.planned?'<p>저장한 반배정안이 있습니다. 배정 확인·확정 탭을 사용하세요.</p>':`<form data-year-action="end"><label>확인 문구　${d.year}학년도 종료<input required name="confirm" autocomplete="off"></label>
      <label class="year-check"><input type="checkbox" required> 졸업·유급·전출 대상과 백업을 확인했습니다.</label>${message}${submitButton('학년도 종료 및 보관')}</form>`}</details>`):'');
  }
  function csv(name,rows){
    const cell=v=>'"'+String(v??'').replace(/^([=+@\-\t\r])/,"'$1").replaceAll('"','""')+'"';
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
    a.download=name+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
  }
  async function action(button){
    const op=button.dataset.yearAction,year=Number(button.dataset.year),d=workspace.yearInfo;
    if(op==='reload'){
      await refresh();
      const summary=root.querySelector('form[data-year-action=end]')?.closest('details')?.querySelector('summary');
      summary?.focus();notify('최신 명단을 불러왔습니다. 인원과 배정을 다시 확인하세요.');return;
    }
    if(op==='cancel'){reset();render();return;}
    if(op==='erase'){
      const archive=d.archives.find(a=>a.year===year);
      const check=prompt('파기한 기록과 과제물은 복원할 수 없습니다. 보관 의무를 확인하고 “'+year+'학년도 영구 파기”를 입력하세요.');
      if(!check||!confirm('해당 학년도 기록을 영구 파기할까요?'))return;
      await send(op,{year,confirm:check,closed:archive.closed});await refresh();return;
    }
    if(!confirm('개인정보가 포함된 자료입니다. 안전한 개인 저장 위치에 내려받을까요?'))return;
    const {rows}=await send(op,{year});if(!button.isConnected)return;
    if(op==='tickets')csv(d.year+'-초기발급표',[['구분','학급','번호','이름','아이디','개인별 최초 인증코드','개인별 임시 비밀번호'],...rows.map(t=>[t.role==='student'?'학생':'교사',t.room,t.number,t.name,t.id,t.kind==='code'?t.secret:'',t.kind==='password'?t.secret:''])]);
    if(op==='archive')csv(year+'-보관기록',[['학급','번호','이름','아이디','구분','영역·활동','기록','기록일'],...rows.map(s=>[s.room,s.number,s.name,s.id,s.kind,s.area,s.body,s.updated])]);
  }
  async function submit(form){
    const op=form.dataset.yearAction,log=form.querySelector('.form-message'),data=new FormData(form);
    const d=workspace.yearInfo,e=epoch,session=sessionEpoch;
    const active=()=>e===epoch&&session===sessionEpoch&&form.isConnected;
    if(op==='end'&&!confirm('현재 명단을 마감하고 다음 학년도를 준비할까요? 화면에서 되돌릴 수 없습니다.'))return;
    if(op==='start'&&!confirm('검토한 계정과 교사 권한을 한 번에 반영할까요?'))return;
    issuing=true;form.dataset.submitting='true';
    const controls=[...form.querySelectorAll('input,button,select')];controls.forEach(c=>c.disabled=true);
    try{
      if(op==='pilot-access'){
        await send(op,{token:d.token,open:d.trialLocked,externalAI:d.trialLocked&&data.has('externalAI'),confirm:data.get('confirm')});
        if(active()){await refresh();notify(d.trialLocked?'교사와 학생이 시험 공간에 로그인할 수 있습니다.':'시험 로그인을 중지했습니다.');}
        return;
      }
      if(op==='read'||op==='advance'){
        const files=[data.get('roster'),data.get('duty')];
        if(op==='advance'){
          const file=files[0];
          files[0]=new Blob([/\.xlsx$/i.test(file.name)?await placementSheet(file):await readRosterFile(file)]);
          if(!active())return;
        }
        const start=await send('begin',{advance:op==='advance',reconcile:op==='read'&&d.canReconcile,sizes:files.map(f=>f.size)});if(!active())return;
        job=start.token;links={};
        for(const [index,f] of files.entries()){
          for(let offset=0;offset<f.size;){
            log.textContent=(index?'업무분장':'학생 명단')+' 읽는 중 · '+Math.floor(offset*100/f.size)+'%';
            const bytes=new Uint8Array(await f.slice(offset,offset+57344).arrayBuffer());
            if(!active())return;
            const result=await send('part',{job,index,offset,chunk:btoa(String.fromCharCode(...bytes))});
            if(!active())return;
            offset=result.offset;
          }
        }
        log.textContent='반별 인원과 교사 배정을 대조하고 있습니다.';
      }
      if(op==='read'||op==='advance'||op==='link'){
        data.delete('query');
        const choices=op==='link'?Object.fromEntries(data):{};
        const next=await send('preview',{job,links:choices});if(!active())return;
        links=choices;preview=next;render();window.scrollTo(0,0);return;
      }
      if(op==='end'){
        await send('end',{confirm:data.get('confirm'),token:d.token});if(!active())return;
        sessionChanges?.postMessage('logout');login();notify('마감했습니다. 관리자 계정으로 다시 로그인하세요.');return;
      }
      if(op==='start'){
        if(root.querySelector('[data-year-action=link]')?.dataset.homeEdit)throw Error('기존 계정 연결 선택을 먼저 반영하세요.');
        log.textContent='계정별 비밀번호를 설정하고 있습니다. 화면을 닫지 마세요.';
        await send('start',{job,links,token:preview.token,stop:data.get('stop'),dutyDecisions:data.getAll('dutyDecision'),confirm:data.get('confirm'),close:data.get('close'),password:data.get('password')});
        for(let step=0;step<240;step++){
          await new Promise(r=>setTimeout(r,1200));if(!active())return;
          const result=await send('progress',{job});if(!active())return;
          if(!result.done)continue;
          reset();await refresh();notify(result.created+'명 발급 · '+result.linked+'명 기존 계정 연결 · '+result.paused+'명 사용 중지');return;
        }
        throw Error('처리 상태를 확인하려면 새로고침하세요.');
      }
    }catch(err){
      if(op==='start'&&data.has('close')&&err.status===401){
        notify('다시 로그인한 뒤 학년도 관리에서 개설 결과와 초기 발급표를 확인하세요.');return;
      }
      if(!active())return;
      log.textContent=err.message;
      if(op==='end'&&err.status===409){
        form.reset();delete form.dataset.homeEdit;
        log.insertAdjacentHTML('beforeend',actionButton('reload','현재 명단 다시 확인'));
      }
    }
    finally{delete form.dataset.submitting;issuing=false;controls.forEach(c=>c.disabled=false);}
  }
  return {view,submit,action,reset,csv,hasPreview:()=>!!preview};
})();
