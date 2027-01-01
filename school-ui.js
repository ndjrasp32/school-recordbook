'use strict';
const schoolUI=(()=>{
  let state={};
  const modes={direct:'교사 직접 등록',first:'선착순',select:'신청 후 선발'};
  const providers={solar:'업스테이지 Solar',gemini:'Google Gemini',openai:'OpenAI (ChatGPT API)'};
  const description={
    calendar:'중간·최종 보고 기한을 한국 시간 기준으로 표시합니다. 일정을 눌러 해당 회차를 확인하세요.',
    notices:'기한이 다가오거나 제출 상태가 바뀌면 여기에 표시됩니다.',
    profile:'내 계정 정보와 설정을 확인하고 변경하세요.',
    audit:'권한 변경 및 자료 다운로드를 최근 순으로 확인하세요. 원문, 연락처와 비밀번호는 기록하지 않습니다.',
    usage:'학생 참여와 교사 활용, 학생부 작성 현황을 학년도 단위로 확인합니다.',
    roles:'교사는 누구나 활동을 개설할 수 있습니다. 담당 학급과 학년을 추가로 지정하세요.',
    placement:'학년도 시작과 종료, 명단 확인, 입학과 진급 업무를 관리합니다.',
    structure:'학교의 학년도와 학년별 학급 수를 설정하세요.',
    ai:'학교 공용 키와 개인 키를 구분해 관리합니다. 초안을 만들기 전에 보낼 내용을 확인할 수 있습니다.',
    programs:'활동을 개설하거나 참여 명단, 제출 기한과 질문을 관리하세요.',
    reviews:'일반·교과·학급 보고서를 한곳에서 확인하세요. 활동을 열면 회차별로 미제출 학생도 찾을 수 있습니다.',
    create:'활동 안내부터 학생에게 받을 보고서 질문까지 순서대로 설정하세요.',
    annual:'학생 이름을 눌러 학년별 활동을 확인하고 올해 관찰 기록과 학생부를 작성하세요.',
    grade:'학급을 누르면 반별 참여 현황을, 학생을 검색하면 개인별 기록을 볼 수 있습니다.',
    discover:'모집 중인 활동을 신청하거나 참여가 확정된 활동의 보고서를 확인하세요.'
  };
  const qs=o=>new URLSearchParams(o).toString();
  const get=(op,p)=>['search','annual','report','history','job'].includes(op)?api('school/'+op,p):api('school/'+op+'?'+qs(p));
  const post=(op,p)=>api('school/'+op,p);
  const opt=(value,name,current)=>`<option value="${h(value)}" ${current===value?'selected':''}>${h(name)}</option>`;
  const opts=(items,current)=>items.map(i=>opt(i,i,current)).join('');
  const button=(action,text,id='',primary=false)=>`<button type="button" class="btn btn-${primary?'primary':'outline'}" data-do="${action}" data-id="${h(id)}">${h(text)}</button>`;
  const nav=(id,text)=>`<button type="button" class="btn btn-primary" data-panel="${id}">${text}</button>`;
  const save=text=>`<button class="btn btn-primary" type="submit">${text}</button><p class="form-message" role="status"></p>`;
  const when=value=>h(value.replace('T',' '));
  const lastDay=()=>new Date(Date.parse(workspace.school.until)-86400000).toISOString().slice(0,10);
  const box=(html,cls='')=>`<section class="panel journal-panel ${cls}">${html}</section>`;
  const shortRoom=r=>r.replace('학년 ','-').replace('반','');
  const empty=t=>`<p class="sch-empty">${h(t)}</p>`;
  const table=(head,body)=>`<div class="sch-scroll"><table><thead><tr>${head.map(t=>`<th>${t}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  const reset=()=>{state={};
    if(typeof placementUI!=='undefined')placementUI.reset();
    if(typeof courseUI!=='undefined')courseUI.reset();};
  function dirty(includeEditor=true) {
    if(panel==='placement'&&typeof placementUI!=='undefined'&&placementUI.hasPreview())return true;
    if(panel==='courses'&&courseUI.dirty())return true;
    if (root.querySelector('form[data-home-edit]:not([data-submitting]):not([data-busy])')) return true;
    if (includeEditor&&state.editor?.dirty()) return true;
    const f=root.querySelector('#record');
    if(f && (pendingFiles.get(f)?.length||[...f.querySelectorAll('input,textarea,select')].some(el=>{
      if(el.type==='file'||el.disabled) return false;
      if(['radio','checkbox'].includes(el.type)) return el.checked!==el.defaultChecked;
      if(el.tagName==='SELECT') return [...el.options].some((o,i)=>o.selected!==(o.defaultSelected||(!i&&![...el.options].some(x=>x.defaultSelected))));
      return el.value!==el.defaultValue;
    })))return true;
    return [...document.querySelectorAll('.school-ui textarea:not(#ed-body)')].some(t=>t.value!==t.defaultValue);
  }
  function canLeave(includeEditor=true) {
    return !dirty(includeEditor)||confirm('저장하지 않은 내용이 있습니다. 변경 내용을 버리고 이동할까요?');
  }
  function rosterChoices(result,gradeView) {
    const {home,lead}=result.roles;
    return gradeView?lead.flatMap(g=>[g+'학년 전체',...result.school.rooms.filter(r=>r.grade===g).map(r=>r.room)]):result.school.rooms.filter(r=>home.includes(r.room)).map(r=>r.room);
  }
  async function preparePanel(result,target) {
    if(target==='usage')return {stats:await get('usage',{})};
    if(target==='annual'||target==='grade'){
      const room=rosterChoices(result,target==='grade')[0];
      if(room)return {room,roster:await get('roster',{room})};
    }
  }
  function firstRoster() {
    const room=document.querySelector('form[data-school=roster] select')?.value;
    if (room) return loadRoster(room);
  }
  const roleName=()=>['활동교사',workspace.hasCourses?'교과교사':'',workspace.roles.home.length?'담임':'',workspace.roles.lead.length?'학년부장':''].filter(Boolean).join(' · ');
  function tabs(view=workspace) {
    if (view.user.role==='admin'&&view.yearPending) return [
      ['dashboard','대시보드','dashboard'],['placement','학년도 시작 · 보관함','book'],
      ['audit','감사 기록','shield'],['profile','내 계정','person']
    ];
    if (view.user.role==='admin') return [['dashboard','대시보드','dashboard'],['accounts','계정 관리','users'],['placement','학년도 관리 · 입학·진급','book'],['courses','교과 수업반','book'],['usage','사용 통계','chart'],['roles','교사 권한','shield'],['structure','학년·학급 설정','home'],
      ['import','학생 일괄 등록','note'],['import-teachers','교사 일괄 등록','users'],['issue','개별 계정 발급','plus'],['ai','학교 AI 설정','spark'],['audit','감사 기록','shield'],['profile','내 계정','person']];
    const calendar=['calendar','제출 캘린더','calendar'],notices=['notices','알림','bell'],profile=['profile','내 계정','person'];
    if (view.user.role==='student') return [calendar,['activities','활동 기록 쓰기','note'],['discover','활동 신청','plus'],['records','내 기록 모아보기','book'],notices,profile];
    const tabs=[['programs','활동 관리','note'],['reviews','보고서 검토','users'],['create','일반 활동 개설','plus'],['courses','내 수업 · 교과세특','book'],calendar,notices];
    const {home,lead}=view.roles;
    if (lead.length) tabs.unshift(['grade','학년 현황','users']);
    if (home.length) tabs.unshift(['annual','담임 학급','book']);
    if (home.length||view.hasCourses||view.ai.personal) tabs.push(['ai','내 AI 설정','spark']);
    if (view.rooms.length||view.activities?.some(a=>a.inherited)) tabs.push(['activities','학급 제출 검토','users'],['records','학급 확정 자료','download']);
    tabs.push(profile);
    return tabs;
  }
  function heading() {
    if(panel==='create'&&state.createKind==='class')return {title:'학급 활동 만들기',subtitle:'활동 이름과 안내를 입력하고 참여 학급을 확인한 뒤 등록하세요.'};
    if(panel==='courses')return {subtitle:workspace.user.role==='admin'?'교사와 수강생을 학기별로 연결합니다. 결보강이나 교시 변경은 입력하지 않아도 됩니다.':'담당 수업반에서 자료를 수합하고 학생별 교과세특을 작성합니다.'};
    if (panel==='dashboard'&&workspace.dashboard) return {subtitle:h(workspace.dashboard.asOf)+' 기준 · 학교 전체 현황'};
    if (state.report) return {title:'보고서 검토',subtitle:'학생이 제출한 기록과 추가 답변을 확인하세요.'};
    if (state.annual) {
      const {student:s,home}=state.annual;
      return {title:h(s.name)+' <span class="ed-name">학생 기록</span>',subtitle:h([s.room,s.number?s.number+'번':'','아이디 '+s.id,home?'담임교사':'학년부장'].filter(Boolean).join('　·　'))};
    }
    if (state.detail) {
      const p=state.detail.program;
      return {title:h(p.title),subtitle:[activityArea(p),p.grade?p.grade+'학년':'전교',modes[p.mode],h(p.day)].join('　·　')};
    }
    return {};
  }
  function view(id) {
    if(id==='courses')return courseUI.view();
    if(id==='create' && (workspace.rooms.length||workspace.hasCourses)) {
      const simple=state.createKind==='class';
      return `<div class="creation-path"><div class="sch-line"><button class="btn ${simple?'btn-outline':'btn-primary'}" data-kind="program" aria-pressed="${!simple}">대회·특강 등 일반 활동</button>
        ${workspace.rooms.length?`<button class="btn ${simple?'btn-primary':'btn-outline'}" data-kind="class" aria-pressed="${simple}">담당 반 전체 활동</button>`:''}
        ${workspace.hasCourses?'<button type="button" class="btn btn-outline" data-panel="courses">교과 활동 개설 →</button>':''}</div>
        <p>${simple?'담당 반 전체가 기한 없이 한 번 작성합니다. 제출물은 ‘학급 제출 검토’에서 확인하세요.':'학생을 지정하거나 신청을 받아 보고서를 수합합니다. 개설 후 ‘보고서 검토’에서 확인하세요.'}</p></div>`+
        (simple?newActivity():`<div class="school-ui">${create()}</div>`);
    }
    if (id==='dashboard' && workspace.user.role==='admin') return workspace.dashboard?dashboard():empty('학교 현황을 불러오지 못했습니다. 새로고침해 주세요.');
    if (id==='placement' && workspace.user.role==='admin') return placementUI.view();
    if(id==='audit'&&workspace.user.role==='admin') {
      const rows=workspace.audit;
      return `<div class="school-ui">${box(`<div class="sch-line"><h2>계정 및 자료 접근 이력</h2>${button('audit-new','최신 기록')}</div>`+
        (rows.length?table(['시각','작업자 ID','작업','대상 · 범위','수량','결과'],rows.slice(0,50).map(r=>`<tr><td>${h(localTime(r.at))}</td><td>${h(r.actor)}</td><td>${h(r.action)}</td><td>${h(r.target||'—')}</td><td>${r.amount}</td><td>${r.result<400?'완료':'거부·중단'}</td></tr>`).join('')):empty('아직 기록이 없습니다.'))+
        (rows.length>50?button('audit-older','이전 50건',rows[49].seq):''))}</div>`;
    }
    const plan=typeof plannerUI!=='undefined'&&plannerUI.view(id);
    if (plan) return plan;
    const screen={usage,structure,roles,ai,programs,reviews,discover,annual,grade:annual,create}[id];
    return screen?`<div class="school-ui">${state.report?review():screen()}</div>`:'';
  }

  const loadUsage=()=>load('usage',{},stats=>{state.stats=stats;});
  function teacherUsageRows(query='',order='name') {
    const lower=t=>t.trim().toLocaleLowerCase('ko-KR').replace(/\s+/g,'');
    const q=lower(query);
    const found=state.teacherUsage.teachers.filter(t=>lower(t.name+' '+t.id).includes(q)||t.activities.some(a=>lower(a.title).includes(q)));
    const byName=(a,b)=>a.name.localeCompare(b.name,'ko')||a.id.localeCompare(b.id);
    found.sort(order==='count'?(a,b)=>b.activities.length-a.activities.length||byName(a,b):byName);
    const total=found.reduce((n,t)=>n+t.activities.length,0);
    const fmt=n=>n.toLocaleString('ko-KR');
    return `<p role="status">검색된 교사 <b>${fmt(found.length)}명</b>　해당 교사의 ${state.teacherUsage.grade?'학년 관련 ':''}활동 <b>${fmt(total)}개</b></p>`+
      (found.map(t=>{
        const sum=k=>fmt(t.activities.reduce((n,a)=>n+a[k],0));
        const list=t.activities.map(a=>`<tr><td><strong>${h(a.title)}</strong><br><small>${h(a.day)} · ${h(a.scope)} · ${h(a.category)}${a.subject?' · '+h(a.subject):''}</small></td>
          <td>${a.rounds}회</td><td>${fmt(a.participants)}명</td><td>${fmt(a.reports)}건</td><td>${fmt(a.approved)}건</td></tr>`).join('');
        return `<details class="teacher-line" ${q&&found.length===1?'open':''}><summary>
          <span><strong>${h(t.name)}</strong> <small>${h(t.id)}</small></span><b>개설 ${fmt(t.activities.length)}개</b>
          <span>참여 연인원 ${sum('participants')}명</span><span>제출 ${sum('reports')}건</span><span>확정 ${sum('approved')}건</span></summary>
          ${list?table(['활동명 · 개설 정보','회차','참여','제출','확정'],list):empty('이 학년도에 개설한 활동이 없습니다.')}</details>`;
      }).join('')||empty('검색 조건에 맞는 교사가 없습니다.'));
  }
  function filterTeachers() {
    const list=root.querySelector('[data-teacher-list]');
    if(list&&state.teacherUsage) list.innerHTML=teacherUsageRows(root.querySelector('#teacher-search').value,root.querySelector('#teacher-sort').value);
  }
  function gradeWork() {
    const {grade,homerooms}=state.teacherUsage;
    const rows=homerooms.map(t=>`<tr><td><b>${shortRoom(t.room)}</b>　${h(t.name)} <small>${h(t.id)}</small></td>
      <td>${t.opened}개</td><td>${t.observations}건</td><td>${t.observed} / ${t.students}명</td>
      <td>${t.sections}영역</td><td>${t.lastWork?h(localTime(t.lastWork)):'—'}</td></tr>`).join('');
    return `<section class="usage-page grade-work">
      <div class="ed-row u-top"><h2>${grade}학년 담임 활용 현황</h2><div class="usage-actions">${button('grade-activities','교사별 활동')}${button('usage-overview','학년 현황으로')}</div></div>
      <p>현재 담임이 작성하거나 수정한 관찰 기록과 학생부 저장본입니다. 한 기록을 여러 번 수정해도 교사별로 1건씩 집계합니다.</p>
      ${rows?table(['학급 · 담임','학년 활동 개설','관찰 기록','관찰 학생','학생부 최종 저장','최근 관찰·저장'],rows):empty('이 학년에는 아직 배정된 담임이 없습니다.')}
      <p>활동 개설 수는 이 학년 대상 활동과 이 학년 학생이 참여한 전교 활동을 합산합니다. 겸임 담임의 개설 수는 반마다 같은 값입니다.<br>학생부는 현재 최종 저장자가 해당 담임인 영역만 셉니다. 최근 일시는 남아 있는 관찰·저장 기록 기준이며 로그인 시각이 아닙니다.</p>
    </section>`;
  }
  function teacherUsageView() {
    const {grade}=state.teacherUsage;
    if(grade && state.gradeWork) return gradeWork();
    return `<section class="usage-page teacher-usage">
      <div class="ed-row u-top"><h2>${state.teacherUsage.year}학년도 ${grade?grade+'학년 ':''}교사별 개설 활동</h2><div class="usage-actions">${grade?button('grade-work','담임 활용 현황'):''}${button('usage-overview',grade?'학년 현황으로':'전체 통계로 돌아가기')}</div></div>
      <p>${grade?'<strong>'+grade+'학년 대상 활동과 해당 학년 학생이 참여한 전교 활동입니다. 인원과 보고서는 이 학년만 집계합니다.</strong><br>':''}교사를 누르면 활동 목록이 열립니다. 중간·최종 보고는 한 활동으로 세고, 제출과 확정은 회차별로 합산합니다.<br>학급 활동의 참여 인원은 보고서를 제출한 학생 기준입니다. 이 명단은 전체 통계 PDF에서 제외됩니다.</p>
      <div class="teacher-tools"><label>교사 또는 활동 검색<input id="teacher-search" type="search" placeholder="교사명, 아이디 또는 활동명" maxlength="160"></label>
      <label>정렬<select id="teacher-sort"><option value="name">교사 이름순</option><option value="count">개설 활동 많은 순</option></select></label></div>
      <div data-teacher-list>${teacherUsageRows()}</div></section>`;
  }
  function dashboard() {
    const {totals:t,grades,missing,teaching}=workspace.dashboard;
    const {rooms,counts}=workspace.school;
    const fmt=n=>n.toLocaleString('ko-KR');
    const pct=(a,n)=>n?(100*a/n).toFixed(1).replace(/\.0$/,'')+'%':'—';
    const metric=(label,n,unit,note)=>`<div><dt>${label}</dt><dd>${fmt(n)}<span>${unit}</span></dd><dd>${note}</dd></div>`;
    const check=(title,n,unit,detail,target)=>`<button type="button" data-panel="${target}" ${target==='accounts'?(n?'data-filter="incomplete"':'data-filter="student"'):''} class="dash-check ${n?'needs-assignment':''}">
      <span><b>${title}</b>${detail?`<small>${h(detail)}</small>`:''}</span>
      <strong>${n?fmt(n)+unit:icons.check+' 완료'}</strong>${icons.next}</button>`;
    const list=(values,unit)=>values.slice(0,4).join(', ')+(values.length>4?` 외 ${values.length-4}${unit}`:'');
    if(workspace.yearPending)return box(`<h2>새 학년도를 시작하세요</h2>
      <p>지난 학년도를 마감했습니다. 전체 학생 명단과 업무분장표를 올린 뒤 인원과 계정 연결을 확인하세요.</p>
      <p>명단을 확정하면 교사와 학생이 다시 로그인할 수 있습니다. 계정 관리, 교사 권한, 교과 수업반과 사용 통계도 함께 열립니다.</p>
      <div class="sch-line"><button class="btn btn-primary" type="button" data-panel="placement">새 학년도 명단 확인</button>
      <button class="btn btn-outline" type="button" data-panel="placement" data-jump="archive">지난 학년도 보관함</button></div>`);
    const progress=workspace.dashboard.progress,setup=!progress.active;
    const stages=[
      ['structure','학년·학급 설정',counts.length+'개 학년 · '+rooms.length+'개 반'],
      ['placement','학년도 명단',`학생 ${t.students}명 · 교사 ${teaching.activeStaff}명`],
      ['roles','담임·학년부장',missing.home.length||missing.lead.length?`미배정 ${missing.home.length}반 · ${missing.lead.length}개 학년`:'배정 완료'],
      ['courses','교과 수업반',teaching.classes?`${teaching.classes}개 반 · 교사 ${teaching.teachers}명`:'학기 초 교사·수강생 연결']
    ];
    const next=setup?1:missing.home.length||missing.lead.length?2:!teaching.classes?3:-1;
    return `<div class="admin-dashboard">
      <section class="setup-path" aria-label="학년도 운영 순서">
        <div class="setup-heading"><h2>${workspace.school.year}학년도 ${progress.phase}</h2>
          <button type="button" class="ed-link" data-panel="accounts">계정 관리 ${icons.next}</button>
        </div>
        <div class="setup-stages">${stages.map(([id,label,summary],i)=>`<button type="button" data-panel="${id}" class="${next===i?'suggested':''}"><span>${i+1}</span><span><b>${label}</b><small>${summary}</small></span>${icons.next}</button>`).join('')}</div>
        ${setup?`<p>학교 전체 명단은 2단계에서 학생 명단과 업무분장을 함께 올리세요. 엑셀·CSV로 추가 등록할 때는 아래에서 명단을 고르세요.</p>`:''}
        <div class="setup-inline next-enrol"><span>다음 업무</span>
          ${next===1?nav('placement','전체 학생·교사 명단 대조'):next===2?nav('roles','미배정 담임·학년부장 확인'):next===3&&!progress.provisional.length?nav('courses','교과 수업반 연결'):''}
          ${progress.provisional.length?nav('courses',progress.provisional[0]+'학기 수업반 배정 이어하기'):next<0?nav('placement','학년도 관리 열기'):''}
        </div>
        <div class="setup-inline"><span>추가 등록</span>
          <button type="button" data-panel="import-teachers">교사 명단</button><button type="button" data-panel="import">학생 명단</button>
          <button type="button" data-panel="placement" data-jump="intake">신입생 등록</button><button type="button" data-panel="placement" data-jump="promote">진급 반배정표</button></div>
      </section>
      <dl class="dash-summary" aria-label="학교 전체 현황">
        ${metric('등록 학생',t.students,'명',counts.length+'개 학년 · '+rooms.length+'개 학급')}
        ${metric('등록 교사',t.teachers,'명','사용 가능 '+fmt(teaching.activeStaff)+'명')}
        ${metric('개설 활동',t.activities,'개','개설 교사 '+fmt(t.organizers)+'명')}
        ${metric('제출 보고서',t.reports,'건','검토 대기 '+fmt(t.submitted)+'건')}
      </dl>
      <div class="dash-columns">
        <section aria-labelledby="dash-grades">
          <div class="dash-title"><h2 id="dash-grades">학년별 제출 현황</h2>
            <button type="button" data-panel="usage">사용 통계 ${icons.next}</button></div>
          ${t.students?`<p>보고서를 한 번 이상 제출한 학생을 집계합니다.</p>
            <ul class="dash-grades">${grades.map(g=>{
              const label=g.grade?g.grade+'학년':'미배정';
              return `<li><b>${label}</b><span>${fmt(g.active)} / ${fmt(g.students)}명</span>
                <strong>${pct(g.active,g.students)}</strong>
                <progress aria-label="${label} 제출 학생 비율" value="${g.active}" max="${g.students||1}"></progress></li>`;
            }).join('')}</ul>`:`<div class="dash-empty">${icons.book}<b>아직 등록된 학생이 없습니다</b>
              <p>명단을 등록하면 학년별 제출률을 볼 수 있습니다.</p>
              <button type="button" data-panel="placement" class="btn btn-outline">학년도 명단 확인</button></div>`}
        </section>
        <section aria-labelledby="dash-checks">
          <div class="dash-title"><h2 id="dash-checks">배정 점검</h2></div>
          <p>${!t.teachers?'교사 명단을 등록한 뒤 담임과 학년부장을 지정하세요.':'항목을 선택해 교사 권한이나 학생 명단을 확인하세요.'}</p>
          <div class="dash-checks">
            ${check(missing.home.length?'담임 미배정':'담임 배정',missing.home.length,'학급',list(missing.home,'학급'),t.teachers?'roles':'import-teachers')}
            ${check(missing.lead.length?'학년부장 미배정':'학년부장 배정',missing.lead.length,'개 학년',list(missing.lead.map(n=>n+'학년'),'개 학년'),t.teachers?'roles':'import-teachers')}
            ${teaching.classes?`<button type="button" data-panel="courses" class="dash-check ${teaching.paused?'needs-assignment':''}"><span><b>교과 수업반</b><small>연간 수강생 ${fmt(teaching.students)}명 · 중복 제외</small></span><strong>${teaching.paused?'담당 교사 중지 '+teaching.paused+'개 반':fmt(teaching.classes)+'개 반'}</strong>${icons.next}</button>`:''}
            ${t.students?check(missing.students?'학생 학급·번호 누락':'학생 학급·번호 배정',missing.students,'명','','accounts')
              :`<button type="button" class="dash-check needs-assignment" data-panel="placement"><span><b>학생 명단</b></span><strong>등록 전</strong>${icons.next}</button>`}
          </div>
        </section>
      </div>
    </div>`;
  }
  function aiUsageView(){
    const {year,rows}=state.aiUsage;
    const months=[...new Set(rows.map(r=>r.month))];
    return `<section class="usage-page teacher-usage ai-meter">
      <div class="ed-row u-top"><h2>${year}학년도 · 교사별 AI 사용량</h2><div class="usage-actions">${button('usage-overview','전체 통계로 돌아가기')}</div></div>
      ${workspace.trial?'<p class="ed-warning">시험 공간 전용 집계입니다. 외부 AI 사용료는 실제로 발생할 수 있습니다.</p>':''}
      <div class="meter-tools">
        <label>사용 기간<select data-meter="month"><option value="">학년도 누적</option>${opts(months,'')}</select></label>
        <label>비용 구분<select data-meter="scope"><option value="">전체 키</option><option value="1">학교 공용 키</option><option value="0">교사 개인 키</option></select></label>
        <label>교사 찾기<input data-meter="name" type="search" placeholder="이름 또는 아이디"></label>
        <label>환산 기준 (원 / USD)<input data-meter="rate" type="number" min="1" max="100000" step="0.01" value="1400"></label>
      </div>
      <div data-meter-result>${meterRows(rows,1400)}</div>
      <details><summary>집계 기준과 요금 안내</summary>
      <p>이 기능 적용 후 실제로 요청한 호출만 셉니다. 영역별 요청과 다시 쓰기는 각각 한 건입니다. 외부 AI가 반환한 입력·출력 토큰에 표준 유료 단가를 적용했습니다. 입력에는 캐시가, 출력에는 제공사가 보고한 추론 토큰이 포함됩니다.</p>
      <p>100만 토큰당 입력 / 캐시 / 출력 순 USD 기준입니다. Solar Pro 4는 0.15 / 0.03 / 0.60, GPT-5 mini는 0.25 / 0.025 / 2입니다. Gemini 3.6 Flash는 2026년까지 0.75 / 0.075 / 3.75, 2027년부터 1.50 / 0.15 / 7.50입니다 (UTC 기준).</p>
      <p>단가가 없는 모델과 토큰 미확인 호출은 비용에서 제외합니다. 환산 기준은 화면에서만 변경됩니다. 무료 한도, 할인, 세금과 실제 환율에 따라 청구액이 달라질 수 있습니다. 정확한 금액은 제공사 청구서를 확인하세요.</p>
      <p>이 통계에는 학생 정보, 입력문, 응답 원문, 키 값을 저장하지 않습니다. 교사별 내역은 관리자만 확인하며 교육청 보고 PDF에 넣지 않습니다.</p></details>
    </section>`;
  }
  function meterRows(rows,rate){
    const fmt=n=>n.toLocaleString('ko-KR');
    const sum=(list,key)=>list.reduce((n,r)=>n+r[key],0);
    const cost=list=>{
      if(!list.length||sum(list,'calls')===sum(list,'unpriced'))return '—';
      const usd=sum(list,'nanos')/1e9;
      return (rate?(usd>0&&usd*rate<.01?'0.01원 미만':(usd*rate).toLocaleString('ko-KR',{maximumFractionDigits:2})+'원'):'')+
        '<small>'+(usd>0&&usd<.000001?'$0.000001 미만':'$'+usd.toFixed(6))+'</small>';
    };
    const teachers=new Map(),groups=new Map();
    for(const r of rows){
      if(!teachers.has(r.id))teachers.set(r.id,[]);
      teachers.get(r.id).push(r);
      const key=[r.provider,r.model,r.shared].join('/');
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(r);
    }
    const line=(name,list)=>{
      const unknown=sum(list,'unknown'),unpriced=sum(list,'unpriced');
      const quantity=n=>unknown===sum(list,'calls')?'—':fmt(n);
      return `<tr><td>${name}</td><td>${fmt(sum(list,'calls'))}<small>재작성 ${fmt(sum(list,'revisions'))}</small></td>
        <td>${quantity(sum(list,'input'))}<small>캐시 ${quantity(sum(list,'cached'))}</small></td><td>${quantity(sum(list,'output'))}</td>
        <td><b>${quantity(sum(list,'input')+sum(list,'output'))}</b></td><td>${cost(list)}</td><td>${unpriced?fmt(unpriced)+'건':'—'}</td></tr>`;
    };
    const grid=(label,content)=>table([label,'호출','입력','출력','합계 토큰','예상 비용','비용 미산정'],content);
    const scope=r=>r.shared?'학교 공용':'교사 개인';
    const title=r=>h(providers[r.provider])+' · '+scope(r)+'<small>'+h(r.model)+'</small>';
    const staff=[...teachers.values()].sort((a,b)=>sum(b,'nanos')-sum(a,'nanos')||sum(b,'calls')-sum(a,'calls'));
    return `<p role="status">선택 범위 합계 · 호출 ${fmt(sum(rows,'calls'))}건 (실패 ${fmt(sum(rows,'failed'))}건, 진행·결과 미확인 ${fmt(sum(rows,'pending'))}건) · 토큰 미확인 ${fmt(sum(rows,'unknown'))}건 · 비용 미산정 ${fmt(sum(rows,'unpriced'))}건</p>
      ${rows.length?grid('구분',line('전체',rows)+[1,0].map(v=>{const list=rows.filter(r=>r.shared===v);return list.length?line(scope(list[0]),list):'';}).join(''))+
      '<h2>교사별 누적</h2>'+grid('교사',staff.map(list=>{
        const r=list[0],keys=[...new Set(list.map(scope))].join(' · ');
        return line((r.id?h(r.name)+' · '+h(r.id):'삭제된 계정')+'<small>'+keys+'</small>',list);
      }).join(''))+'<h2>모델별 사용량</h2>'+grid('제공사 · 키',[...groups.values()].map(list=>line(title(list[0]),list)).join('')):
      empty('선택한 범위에 집계된 AI 호출이 없습니다. 적용 전 사용량은 포함되지 않습니다.')}`;
  }
  function filterMeter(){
    const get=k=>root.querySelector('[data-meter="'+k+'"]').value;
    const q=get('name').trim().toLowerCase(),m=get('month'),scope=get('scope'),rate=Number(get('rate'));
    const rows=state.aiUsage.rows.filter(r=>(!m||r.month===m)&&(!scope||String(r.shared)===scope)&&
      (!q||(r.id&&[r.name,r.id].join(' ').toLowerCase().includes(q))));
    root.querySelector('[data-meter-result]').innerHTML=meterRows(rows,rate>=1&&rate<=100000?rate:0);
  }
  function usage() {
    if(state.aiUsage)return aiUsageView();
    if(state.teacherUsage) return teacherUsageView();
    const stats=state.stats;
    if (!stats) return empty('사용 통계를 집계하고 있습니다.');
    const {year,totals:t,months,grades,areas,asOf,coverage,modes,rounds}=stats;
    const fmt=n=>n.toLocaleString('ko-KR');
    const pct=(v,total)=>total?(v*100/total).toFixed(1).replace(/\.0$/,'')+'%':'—';
    const metric=(name,n,unit,detail)=>`<div><span>${name}</span><strong>${fmt(n)}<small>${unit}</small></strong><span>${detail}</span></div>`;
    const max=Math.max(1,...months.map(m=>m.reports));
    const gradeRows=grades.map(g=>`<tr><td>${g.grade?g.grade+'학년':'미배정'}</td><td>${fmt(g.students)}</td><td>${fmt(g.active)}</td><td>${pct(g.active,g.students)}</td><td>${fmt(g.reports)}</td><td>${fmt(g.approved)}</td><td>${fmt(g.sections)}</td><td>${fmt(g.complete)}</td></tr>`).join('');
    return `<section class="usage-page">
      ${stats.trial?'<p class="ed-warning">시험 공간 집계입니다. 시연 자료가 포함될 수 있어 교육청 실적 보고에 사용할 수 없습니다.</p>':''}
      <div class="ed-row u-top"><div><strong>${year}학년도</strong><span>3월 ~ 다음 해 2월　·　${h(asOf)} 기준</span></div>
        <div class="usage-actions">${button('usage-ai','AI 사용량·비용')}${button('usage-teachers','교사별 활동')}${usagePdfButton(true)}</div></div>
      <div class="u-summary">
      ${metric('제출 학생',t.active,'명','등록 '+fmt(t.students)+'명 중 '+pct(t.active,t.students))}
      ${metric('활용 교사',t.staff,'명','등록 '+fmt(t.teachers)+'명 중 '+pct(t.staff,t.teachers))}
      ${metric('개설 활동',t.activities,'개','참여 연인원 '+fmt(t.participations)+'명')}
      ${metric('제출 보고서',t.reports,'건','확정 '+fmt(t.approved)+'건 · '+pct(t.approved,t.reports))}
      ${metric('학생부 저장',t.sections,'영역','세 영역 완료 '+fmt(t.complete)+'명')}</div>
      <div class="u-graphs">
      <div><div class="ed-row"><h2>월별 보고서</h2><div class="u-key"><span>제출 전체</span><span>확정</span></div></div>
      <p>활동일 기준 · 중간 보고와 최종 보고를 회차별로 집계</p>
      <div class="u-chart" role="list" aria-label="월별 제출 수와 확정 수">${months.map(m=>`<div role="listitem" aria-label="${m.month}월 제출 ${m.reports}건 중 확정 ${m.approved}건" title="${m.month}월 · 제출 ${m.reports}건 · 확정 ${m.approved}건"><div><b>${fmt(m.reports)}</b><span style="height:${116*m.reports/max}px"><i style="height:${116*m.approved/max}px"></i></span></div><small>${m.month}월</small></div>`).join('')}</div>
      </div>
      <div><h2>영역별 학생부 작성</h2><p>등록 학생 대비 저장한 학생 비율</p><div class="u-area">${areas.map((n,i)=>`<div><div class="ed-row"><b>${['자율활동','진로활동','행동특성 및 종합의견'][i]}</b><span>${fmt(n)}명　${pct(n,t.students)}</span></div><progress max="${t.students||1}" value="${n}" aria-label="${['자율','진로','행발'][i]} 작성 수"></progress></div>`).join('')}</div></div></div>
      <div class="u-details"><span>검토 대기 <b>${fmt(t.submitted)}건</b></span><span>보완 요청 <b>${fmt(t.returned)}건</b></span><span>담임 관찰 <b>${fmt(t.observations)}건</b></span><span>제출 첨부파일 <b>${fmt(t.files)}개</b></span></div>
      <div class="usage-scope">
        <h2>학교 활동 운영 현황</h2>
        <dl>
          <div><dt>참여 학생</dt><dd>실인원 <b>${fmt(t.participants)}명</b> · 연인원 <b>${fmt(t.participations)}명</b></dd></div>
          <div><dt>운영 교사</dt><dd>개설 교사 <b>${fmt(t.organizers)}명</b> · 담임 배정 ${coverage.withHome}/${coverage.rooms}학급 · 학년부장 배정 ${coverage.withLead}/${coverage.grades}개 학년</dd></div>
          <div><dt>개설 방식</dt><dd>직접 등록 ${fmt(modes.direct)}개 · 선착순 ${fmt(modes.first)}개 · 신청 후 선발 ${fmt(modes.select)}개 · 학급 활동 ${fmt(modes.class)}개</dd></div>
          <div><dt>보고서 제출</dt><dd>중간 보고 ${fmt(rounds.progress)}건 · 최종 보고 ${fmt(rounds.final)}건 · 학급 활동 ${fmt(rounds.class)}건</dd></div>
        </dl>
        <p>PDF는 내려받는 시점에 다시 집계합니다. 학생과 교사의 이름, 학번, 개별 활동 내용은 포함하지 않습니다.</p>
      </div>
      <h2>학년별 활용 현황</h2>
      ${table(['학년','등록 학생','제출 학생','제출 학생 비율','제출 보고서','확정 보고서','저장 영역','세 영역 완료'],gradeRows)}
      <details><summary>월별 수치와 집계 기준</summary>
      ${table(['활동 월','개설 활동','제출 보고서','그중 확정'],months.map(m=>`<tr><td>${m.month}월</td><td>${fmt(m.activities)}</td><td>${fmt(m.reports)}</td><td>${fmt(m.approved)}</td></tr>`).join(''))}
      <p>제출 학생은 작성 중을 제외한 보고서가 있는 학생입니다. 활용 교사는 활동 개설, 보고서 검토·수정, 관찰, 학생부 최종 저장에 이름이 남은 교사를 중복 없이 셉니다. 로그인 횟수는 포함하지 않습니다.</p>
      <p>회차가 여러 개인 활동도 개설 1개로 셉니다. 참여 실인원은 참여자 한 명을 한 번만 셉니다. 참여 연인원은 활동별 참여 확정 학생의 합이며, 별도의 참여 명단이 없는 학급 활동은 제출자를 셉니다. 같은 회차를 다시 제출한 경우 현재 상태로 1건입니다. 각 학년은 현재 소속 기준입니다. 분모가 없으면 ‘—’로 표시합니다.</p></details>
      </section>`;
  }

  function counts(values) {
    return values.map((n,i)=>`<label>${i+1}학년 학급 수<input name="count" type="number" required min="1" max="99" value="${n}"></label>`).join('');
  }
  function structure() {
    const {year,counts:values,rooms}=workspace.school;
    return box(`<form data-school="structure"><div class="sch-line"><h2>${year}학년도 학급 편성</h2><span class="tag tag-green">총 ${rooms.length}개 학급</span></div>
      <div class="sch-pair"><label>학년도<input type="number" name="year" value="${year}" required min="2000" max="2198"></label>
      <label>학년 수<select name="grades">${Array.from({length:12},(_,i)=>opt(i+1,(i+1)+'개 학년',values.length)).join('')}</select></label></div>
      <div class="sch-counts">${counts(values)}</div><p>3월부터 이듬해 2월까지 한 학년도를 운영합니다. 활동이나 학생부가 있으면 학년도를 변경할 수 없습니다. 사용 중인 반은 삭제되지 않습니다.</p>
      ${save('학급 구성 저장')}</form>`)+box(`<h2>학생부 입력 한도</h2>
      <p class="rule-source">${h(handbookLabel(workspace.recordRules))}</p>
      <dl class="rule-limits">${Object.entries(workspace.recordRules.limits).map(([a,n])=>
        `<div><dt>${h(a==='자율활동'?'자율·자치활동':a)}</dt><dd>${n.toLocaleString('ko-KR')}바이트</dd></div>`).join('')}</dl>
      <p>AI 초안과 담임·학년부장의 저장에 같은 한도를 적용합니다.${workspace.recordRules.provisional?' 나이스에 입력하기 전에 해당 학년도의 교육부 기재요령을 확인하세요.':''}</p>`);
  }
  const roomOwners=room=>workspace.accounts.filter(a=>a.role==='teacher'&&workspace.staff[a.id]?.home.includes(room));
  const staffLabel=a=>a.name+' ('+a.id+')'+(a.paused?' · 계정 중지':'');
  function roomAssignments(staff){
    const rooms=workspace.school.rooms;
    if(!rooms.length)return '';
    const room=state.dutyRoom=rooms.find(x=>x.room===state.dutyRoom)?.room||rooms[0].room;
    const owners=roomOwners(room),current=new Set(owners.map(a=>a.id));
    const ordered=[...staff,...owners.filter(a=>a.paused)].sort((a,b)=>Number(current.has(b.id))-Number(current.has(a.id))||a.name.localeCompare(b.name,'ko'));
    return box(`<h2>학급별 담임 관리</h2>
      <p>한 반에 여러 명을 지정할 수 있습니다. 현재 담임은 학생별 관찰 기록과 학생부를 이어서 작성하고 학급 제출물을 검토할 수 있습니다. 해제하면 담임 권한만 회수하며 기록과 다른 역할은 유지합니다.</p>
      <label>담임을 변경할 학급<select data-duty-room>${rooms.map(({room:r})=>{
        const people=roomOwners(r);
        return opt(r,shortRoom(r)+' · '+(people.length>1?'공동 담임 · ':'')+(people.map(a=>a.name+(a.paused?'(중지)':'')).join(', ')||'미지정'),room);
      }).join('')}</select></label>
      <form data-school="room-roles" data-duty="${h(room)}">
      <p class="duty-current"><b>${h(shortRoom(room))} 현재 담임</b>　${h(owners.map(staffLabel).join(', ')||'미지정')}</p>
      <label>교사 검색<input type="search" name="query" data-duty-query placeholder="이름 또는 아이디" autocomplete="off"></label>
      <p>담임으로 남길 교사를 모두 선택하세요. 계정이 중지된 교사는 권한이 남아 있어도 로그인할 수 없습니다.</p>
      <div class="duty-list" role="group" aria-label="담임 선택">${ordered.map(a=>`<label class="duty-item"><input type="checkbox" name="owners" value="${h(a.id)}" ${current.has(a.id)?'checked':''}><span>${h(staffLabel(a))}</span></label>`).join('')}</div>
      <p data-duty-empty hidden>검색한 교사가 없습니다.</p>
      <p data-duty-diff role="status"></p>${save('담임 변경 저장')}</form>`,'duty-panel');
  }
  function dutyDiff(f){
    const chosen=[...f.querySelectorAll('[name=owners]:checked')].map(el=>el.value);
    const old=roomOwners(f.dataset.duty),added=workspace.accounts.filter(a=>chosen.includes(a.id)&&!old.some(o=>o.id===a.id));
    const removed=old.filter(a=>!chosen.includes(a.id));
    const line=(label,list)=>list.length?label+' '+list.map(staffLabel).join(', '):'';
    const changes=[line('추가',added),line('해제',removed)].filter(Boolean).join('　/　');
    f.querySelector('[data-duty-diff]').textContent=changes||'변경 사항 없음';
    if(changes)f.dataset.homeEdit='true';else delete f.dataset.homeEdit;
    return changes;
  }
  function roles() {
    const staff=workspace.accounts.filter(a=>a.role==='teacher'&&!a.paused);
    const teacher=staff.find(a=>a.id===state.teacher)||staff[0];
    if (!teacher) return (workspace.accounts.some(a=>workspace.staff[a.id]?.home.length)?roomAssignments(staff):'')+box('<h2>먼저 교사를 등록하세요</h2>'+nav('import-teachers','교사 일괄 등록'));
    const {home,lead}=workspace.staff[teacher.id];
    const occupants=room=>{
      const names=workspace.accounts.filter(a=>a.id!==teacher.id&&workspace.staff[a.id]?.home?.includes(room)).map(a=>a.name+(a.paused?' · 중지':''));
      return names.length?' · '+names.join(', '):'';
    };
    const chip=(name,v,t,on)=>`<label class="sch-chip"><input type="checkbox" name="${name}" value="${h(v)}" ${on?'checked':''}><span>${h(t)}</span></label>`;
    const grades=workspace.school.counts.map((_,i)=>i+1);
    return roomAssignments(staff)+box(`<h2>교사별 권한 관리</h2><form data-school="roles"><label>권한을 지정할 교사<select name="teacher">${staff.map(a=>opt(a.id,a.name+' · '+a.id,teacher.id)).join('')}</select></label>
      <div class="sch-line"><h2>${h(teacher.name)} 선생님</h2><span class="tag tag-green">활동교사 · 기본 권한</span></div>
      <h3>담임 학급</h3><p>해당 반의 연간 활동 조회, 개인 관찰 기록, 학생부 작성 및 AI 초안 생성</p>
      ${grades.map(g=>`<div class="sch-chips">${workspace.school.rooms.filter(r=>r.grade===g).map(r=>chip('home',r.room,g+'-'+r.num+occupants(r.room),home.includes(r.room))).join('')}</div>`).join('')}
      <div data-overlap></div>
      <aside class="role-room-note"><strong>학급 전체 활동을 운영한다면</strong>
      <p>현재 담임은 학급 제출물을 바로 검토할 수 있습니다. 직접 학급 전체 활동을 개설하려면 계정 관리에서 ‘담당 반’을 지정하세요.</p>
      <p>현재 담당 반　${teacher.rooms.length?teacher.rooms.map(h).join(', '):'없음'}</p>
      <button type="button" class="btn btn-outline" data-panel="accounts" data-jump="teacher-room:${h(teacher.id)}">이 교사의 담당 반 수정</button></aside>
      <h3>학년부장</h3><p>해당 학년의 활동 참여와 제출 보고서를 조회하고 자율·진로·행발을 수정·저장·다운로드합니다. 교과세특은 조회만 가능합니다.</p>
      <div class="sch-chips">${grades.map(g=>chip('lead',g,g+'학년',lead.includes(g))).join('')}</div>
      <p>여러 역할을 겸할 수 있습니다. 선택을 해제하고 저장하면 해당 권한이 회수됩니다.</p>${save('교사 권한 저장')}</form>`)+
      box('<h2>교사별 배정 현황</h2>'+table(['교사','담임','학년부장',''],staff.map(a=>{
        const r=workspace.staff[a.id];
        return `<tr><td>${h(a.name)} · ${h(a.id)}</td><td>${r.home.map(shortRoom).map(h).join(', ')||'—'}</td><td>${r.lead.map(n=>n+'학년').join(', ')||'—'}</td><td>${button('teacher','지정',a.id)}</td></tr>`;
      }).join('')));
  }
  const connection=key=>key?h(providers[key.provider])+' · '+h(key.model):'등록된 키 없음';
  function ai() {
    const shared=workspace.user.role==='admin';
    const {shared:common,personal,models}=workspace.ai;
    const key=shared?common:personal;
    if(workspace.trial&&!workspace.trialAI)return box(`<h2>시험 공간 AI 설정</h2>
      <p>외부 AI 사용이 꺼져 있습니다. 관리자가 학년도 관리에서 시험 로그인을 열 때 외부 AI 사용을 허용할 수 있습니다.</p>
      ${key?button('delete-key',shared?'학교 공용 키 삭제':'내 개인 키 삭제'):''}`);
    const provider=key?.provider||'solar';
    return box(`<h2>${shared?'학교 공용':'내 개인'} API 키</h2>
      ${workspace.trial?'<p class="ed-warning">이 키는 시험 공간에서만 사용합니다. 외부 AI에 보낼 때는 가상 자료만 선택하세요. 시험이 끝나면 등록한 키를 삭제해 주세요.</p>':''}
      <div class="prompt-note">학교 공용 · ${connection(common)}${shared?'':'<br>내 개인 · '+connection(personal)}</div>
      <p>${shared?'담임은 담당 학급에서, 교과교사는 배정된 수업반에서 초안을 만들 때 사용할 수 있습니다.':'초안마다 사용할 키를 선택합니다. 개인 키는 본인만 사용할 수 있습니다. 관리자는 키 종류별 호출 수, 토큰과 예상 비용을 확인할 수 있습니다.'} API 사용료는 선택한 키의 소유자에게 청구될 수 있습니다.</p>
      ${shared||workspace.hasCourses||workspace.roles.home.length?`<form data-school="key" autocomplete="off"><div class="sch-pair"><label>제공사<select name="provider">${Object.keys(providers).map(k=>opt(k,providers[k],provider)).join('')}</select></label>
      <label>모델 ID<input name="model" value="${h(key?.model||models[provider])}" maxlength="100" required></label></div>
      <label>새 API 키<input type="password" autocomplete="new-password" placeholder="제공사에서 발급한 API 키" name="key" minlength="8" maxlength="512" required></label>
      <p>키는 학교 서버에서 암호화해 보관하며 저장한 값을 다시 표시하지 않습니다. 키를 등록해도 학생 기록은 전송되지 않습니다.</p>
      ${save(key?'키 교체':'키 등록')}</form>`:''}${key?button('delete-key',shared?'학교 공용 키 삭제':'내 개인 키 삭제'):''}`);
  }


  function programHeader(p) {
    return `<div class="sch-line"><span class="tag tag-green">${activityArea(p)}</span><small>${p.grade?p.grade+'학년':'전교'} · ${modes[p.mode]}</small></div>
      <h2>${h(p.title)}</h2><p class="journal-text">${h(p.guide)}</p>`;
  }
  function classReviewLink(){
    if(!workspace.rooms.length&&!workspace.activities.some(a=>a.inherited))return '';
    // Only reports already visible in this teacher's class review scope.
    const n=workspace.records.filter(r=>r.status==='submitted').length;
    return n?`<button type="button" class="btn btn-outline" data-panel="activities" data-jump="class-waiting">학급 제출 검토 · ${n}건</button>`:'';
  }
  function reviews(){
    if(state.detail)return detail();
    const classes=workspace.rooms.length||workspace.activities.some(a=>a.inherited);
    const classCounts=new Map();
    for(const r of workspace.records)if(r.status==='submitted')classCounts.set(r.activity,(classCounts.get(r.activity)||0)+1);
    const entries=workspace.programs.filter(a=>!a.recruiting).map(a=>({...a,type:a.category==='교과세특'?'교과':'일반'}));
    if(classes)for(const a of workspace.activities)if(!a.program)entries.push({...a,type:'학급',waiting:classCounts.get(a.id)||0});
    const total=entries.reduce((n,a)=>n+a.waiting,0);
    const types=['전체','일반',...(workspace.hasCourses||entries.some(a=>a.type==='교과')?['교과']:[]),...(classes?['학급']:[])];
    const type=types.includes(state.reviewType)?state.reviewType:'전체';
    const list=entries.filter(a=>type==='전체'||a.type===type).sort((a,b)=>b.waiting-a.waiting);
    const count=list.reduce((n,a)=>n+a.waiting,0);
    return `<section class="review-hub">
      <div class="sch-line"><h2>검토 대기 ${total}건</h2>
      ${classes?'<div class="sch-line"><button class="btn btn-outline" data-panel="activities">학급 제출 검토</button><button class="btn btn-outline" data-panel="records">학급 자료 내려받기</button></div>':''}</div>
      <div class="flow-choices" role="group" aria-label="활동 유형">${types.map(t=>`<button type="button" data-do="review-type" data-id="${t}" aria-pressed="${t===type}">${t} ${entries.filter(a=>t==='전체'||a.type===t).reduce((n,a)=>n+a.waiting,0)}건</button>`).join('')}</div>
      <p>${count?'검토할 보고서가 많은 순으로 표시합니다.':'검토 대기가 없습니다. 참여 명단과 제출 현황은 아래에서 확인할 수 있습니다.'}</p>
      ${list.length?list.map(a=>`<div class="review-item"><span class="flow-kind">${a.type}</span><div><strong>${h(a.title)}</strong><small>${h(a.room||((a.grade?a.grade+'학년':'전교')+' · '+a.category))} · ${a.type==='학급'?'기한 없음':when(a.finalDue)+' 마감'}</small></div>
      <button type="button" class="btn btn-${a.waiting?'primary':'outline'}" ${a.type==='학급'?`data-panel="activities" data-jump="class:${h(a.id)}"`:`data-do="program" data-id="${h(a.id)}"`}>${a.waiting?'검토하기 · '+a.waiting+'건':'제출 현황'}</button></div>`).join(''):
      empty('표시할 활동이 없습니다. 모집 중인 활동은 활동 관리에서 명단을 확정해 주세요.')}</section>`;
  }
  function programs() {
    if (state.detail) return detail();
    const all=workspace.programs;
    const list=state.waiting?all.filter(p=>p.waiting):all;
    const waiting=all.reduce((n,p)=>n+p.waiting,0);
    const classroom=classReviewLink();
    const classroomInfo=workspace.hasCourses?`<div class="course-entry"><div><strong>내 수업 ${workspace.courseCount||''}개</strong><p>수업반을 선택해 보고서를 받거나 교과세특을 작성하세요.</p></div>${nav('courses','교과 활동 개설 · 교과세특')}</div>`:'';
    const classTools=workspace.rooms.length||workspace.activities.some(a=>a.inherited)?'<button class="btn btn-outline" data-panel="activities">학급 활동 관리</button>':'';
    return classroomInfo+`<div class="sch-line"><div class="activity-counts"><strong>운영 활동 ${all.length}개</strong>
      ${waiting||state.waiting?`<button type="button" class="btn btn-outline" aria-pressed="${!!state.waiting}" data-do="waiting">${state.waiting?'전체 활동 보기':'검토 대기 '+waiting+'건만 보기'}</button>`:'<span>일반·교과 검토 대기 없음</span>'}${classroom}</div><div class="sch-line">${classTools}${nav('create','＋ 일반 활동 개설')}</div></div>`+
      (list.length?table(['활동명 · 기록 영역','참여','선발 대기','검토 대기','최종 마감',''],list.map(p=>`<tr class="task-row program-list">
      <td><b>${h(p.title)}</b><br><small>${activityArea(p)} · ${p.grade?p.grade+'학년':'전교'} · ${modes[p.mode]}</small></td>
      <td data-label="참여">${p.recruiting?'후보 '+p.shortlisted:p.enrolled} / ${p.capacity}</td><td data-label="선발 대기">${p.recruiting?'명단 조정 중 · '+p.pending+'명':'—'}</td><td data-label="검토 대기"><span class="tag ${p.waiting?'tag-blue':'tag-gray'}">${p.waiting}건</span></td>
      <td data-label="마감">${when(p.finalDue)}</td><td>${button('program',p.recruiting?'참여 명단 확정':p.waiting?'보고서 검토 · '+p.waiting+'건':'명단과 제출 현황',p.id)} ${plannerUI.removeButton(p,'program')}</td></tr>`).join('')):
      state.waiting?box('<h2>일반·교과 활동에 검토할 보고서가 없습니다</h2><p>학생이 새로 제출한 보고서가 여기에 표시됩니다.</p>'+(!classroom&&(workspace.rooms.length||workspace.activities.some(a=>a.inherited))?nav('activities','학급 제출 검토'):'')):
      box('<h2>개설한 일반 활동이 없습니다</h2><p>대회, 특강, 방과후수업처럼 여러 학급이 함께하는 활동을 운영할 수 있습니다. 직접 학생을 등록하거나 신청을 받아 보세요.</p>'));
  }
  function discover() {
    return (workspace.discovery||[]).map(p=>{
      const full=p.mode==='first'&&p.reserved>=p.capacity;
      const status={pending:'신청 접수 · 명단 확정 대기',accepted:'참여 확정',rejected:'미선발'}[p.state];
      const next=p.state==='accepted'&&plannerUI.roundAction(p.id);
      return box(programHeader(p)+`<p>${h(p.teacher)} 선생님 · 활동일 ${h(p.day)} · 정원 ${p.capacity}명${p.mode==='first'&&p.reserved!==null&&!p.state?' (남은 자리 '+(p.capacity-p.reserved)+'명)':''}</p>
        <p>신청 마감 ${when(p.closes)} (한국 시간)${!p.state||p.state==='pending'?' · 담당 교사가 명단을 확정하고 활동을 시작하면 참여 학생에게 제출 일정이 열립니다.':''}</p>
        <div class="sch-line">${status?`<strong>${status}</strong>`:full?'정원 마감':button('apply','참여 신청',p.id,true)}
        ${next?`<button type="button" class="btn btn-primary" data-plan="open" data-id="${h(next.activity)}">${h(next.label)} · ${next.action}</button>`:
          p.state==='accepted'?nav('calendar','제출 일정 확인'):''}</div>`);
    }).join('')||box('<h2>현재 모집 중인 활동이 없습니다</h2><p>선생님이 직접 배정한 활동과 교과 보고서는 제출 캘린더에서 확인하세요.</p>'+nav('calendar','제출 캘린더 보기'));
  }
  function picker(grade=0,creating=false) {
    return `<div class="sch-picker">${creating&&grade?`<div class="grade-pick">${button('pick-grade',grade+'학년 전체 선택')}<span>현재 재학생을 반별로 확인한 뒤 선택합니다.</span></div>`:''}<div class="sch-search"><label>학급<select name="searchRoom">${opt('','전체 학급')}${opts(workspace.school.rooms.filter(r=>!grade||r.grade===grade).map(r=>r.room))}</select></label>
      <label>이름·학번·아이디<input type="search" name="query" placeholder="이름·학번·아이디" maxlength="80"></label>${button('search','학생 검색')}</div>
      <div data-results aria-live="polite"></div><div data-chosen></div></div>`;
  }
  const studentLabel=s=>studentCode(s.room,s.number)||shortRoom(s.room);
  function roomTotals(list){
    const totals=new Map();
    for(const s of list)totals.set(s.room,1+(totals.get(s.room)||0));
    return Array.from(totals,([k,n])=>shortRoom(k)+' '+n+'명').join(' · ');
  }
  function chosen() {
    return `<div class="sch-line"><strong>선택 ${state.picked.size}명</strong>${state.picked.size?button('clear','선택 비우기'):''}</div>
      <small>${h(roomTotals(state.picked.values()))}</small>
      <div class="sch-chips picked-students">${Array.from(state.picked,([id,s])=>button('unpick',studentLabel(s)+' '+s.name+' ('+id+') ×',id)).join('')}</div>`;
  }
  function roundPicker() {
    return `<label>중간 보고 횟수<select name="rounds">${Array.from({length:21},(_,i)=>opt(i,i?i+'회':'중간 보고 없음')).join('')}</select></label>
      <div data-rounds class="sch-pair"></div>`;
  }
  function rounds(n,values=[]) {
    return Array.from({length:n},(_,i)=>`<label>중간 보고 ${i+1}차 마감<input type="datetime-local" name="middle" value="${h(values[i]||'')}" required></label>`).join('');
  }
  function create() {
    state.picked=new Map();state.wholeGrade=false;
    return box(`<form data-school="create" novalidate><ol class="sch-steps"><li class="here">1. 활동 안내</li><li>2. 참여자 모집</li><li>3. 보고 일정</li><li>4. 보고서 질문</li></ol>
      <div data-page="1"><label>활동 이름<input name="title" maxlength="160" required placeholder="예) 도서관 소설 쓰기 대회"></label>
      <label>활동 소개 및 공지<textarea name="guide" maxlength="4000" required placeholder="참여 방법, 준비물, 중간·최종 과제를 안내하세요."></textarea></label>
      ${categoryFields(workspace.programCategories)}<div class="sch-pair">
      <label>관련 교과목 (선택 · 교과세특과 별개)<select name="subject">${opt('','미지정')}${opts(workspace.subjects)}</select></label>
      <label>활동 시작일<input name="day" type="date" min="${workspace.school.from}" max="${lastDay()}" required value="${defaultActivityDay()}"></label>
      <label>참여 대상<select name="grade">${opt(0,'전교 · 학년 무관')}${workspace.school.counts.map((_,i)=>opt(i+1,(i+1)+'학년')).join('')}</select></label></div>

      ${button('step','다음 · 참여자 모집',2,true)}</div>
      <div data-page="2" hidden><div class="sch-pair"><label>모집 방식<select name="mode">${Object.keys(modes).map(m=>opt(m,modes[m])).join('')}</select></label>
      <label>참여 정원 (명)<input type="number" name="capacity" min="1" max="10000" required value="30"></label></div>
      <div data-direct><p>개설과 동시에 선택한 학생에게 제출 일정이 열립니다. 명단 없이 개설하고 나중에 추가해도 됩니다.</p>${picker()}</div>
      <div data-open hidden><label>신청 마감 (한국 시간)<input type="datetime-local" name="closes" required disabled></label><p data-rule></p></div>
      <div class="sch-line">${button('step','이전',1)}${button('step','다음 · 보고 일정',3,true)}</div></div>
      <div data-page="3" hidden><div data-summary class="prompt-note"></div>${roundPicker()}<div class="sch-pair"><label>최종 보고 마감<input name="finalDue" type="datetime-local" required></label>
      <label>최종 보고서 파일<select name="fileMode"><option value="optional">선택 첨부</option><option value="none">받지 않음 · 글로만 제출</option><option value="required">필수 첨부 · 1개 이상</option></select></label></div>
      <p>중간 보고는 글로만 받습니다. 최종 보고에서 PDF, HWPX 또는 UTF-8 TXT를 받으면 담임이 확정된 파일의 본문을 확인하고 학생부 AI 초안에 활용할 수 있습니다.</p>
      <p>한국 시간 기준으로 앞 회차보다 늦게 지정하세요. 신청을 받는 활동은 명단을 확정하고 시작해야 참여 학생에게 제출 기한이 공개됩니다.</p>
      <div class="sch-line">${button('step','이전',2)}${button('step','다음 · 보고서 질문',4,true)}</div></div>
      <div data-page="4" hidden><div data-final-summary class="prompt-note"></div>${reportQuestions.builder()}
      <div class="sch-line">${button('step','이전',3)}<button class="btn btn-primary" type="submit">활동 개설하기</button></div></div>
      <p class="form-message" role="status"></p></form>`);
  }
  function selection(p,students,steps,person) {
    const n=students.filter(s=>s.chosen).length;
    const blocked=students.some(s=>s.chosen&&s.paused);
    const excluded=students.filter(s=>s.state==='rejected').length;
    const waiting=students.length-n-excluded;
    const rows=students.map((s,i)=>`<tr><td>${i+1}</td><td>${person(s)}</td><td>${h(localTime(s.applied))}</td>
      <td><span class="tag ${s.chosen?'tag-green':s.state==='rejected'?'tag-gray':'tag-blue'}">${s.chosen?'참여 후보':s.state==='rejected'?'제외':'심사 대기'}</span></td>
      <td>${s.chosen?button('reject','후보 제외',s.id):s.paused?'추가 불가':button('accept','후보 추가',s.id,true)}</td></tr>`).join('');
    return `<div class="sch-line program-summary">${button('list','← 활동 관리')}${plannerUI.removeButton(p,'program')}</div>`+
      box(`<div class="sch-line"><h2>참여 명단 조정</h2><span class="tag tag-blue">시작 전 · 학생에게 일정 비공개</span></div>
        <p>신청 마감 ${when(p.closes)} · 한국 시간</p>
        <p>${p.mode==='first'?'선착순으로 접수한 학생이 자동으로 후보에 오릅니다.':'신청 명단에서 참여할 학생을 후보에 추가하세요.'}
        후보를 조정한 뒤 활동을 시작하면 후보에게만 보고서와 제출 기한이 공개됩니다.</p>
        <details class="program-guide"><summary>활동 안내와 보고 일정</summary><p class="journal-text">${h(p.guide)}</p>
        ${steps.map(s=>`<p>${h(s.label)} · ${when(s.deadline)}</p>`).join('')}</details>
        <details class="program-guide"><summary>학생 검색으로 후보 추가</summary>
          <form data-school="add">${picker(p.grade)}${save('선택 학생을 후보에 추가')}</form></details>`)+
      box(`<div class="sch-line"><h2>신청·추가 명단 ${students.length}명</h2>${button('roster-refresh','명단 새로고침',p.id)}</div>
        ${rows?table(['순서','학생','접수 시각','상태','명단 조정'],rows):empty('아직 신청한 학생이 없습니다.')}
        <div class="sch-line launch-row"><div><b>참여 후보 ${n} / ${p.capacity}명</b> · 심사 대기 ${waiting}명 · 제외 ${excluded}명</div>
        <button type="button" class="btn btn-primary" data-do="launch" data-id="${h(p.id)}" ${n&&!blocked?'':'disabled'}>명단 확정 및 활동 시작</button></div>
        ${blocked?'<p role="alert" class="sch-late">계정이 중지된 학생을 후보에서 제외한 후 시작하세요.</p>':''}
        <p>시작하면 모집이 종료되고 후보 외의 학생은 미선발 처리됩니다. 시작 후 명단은 고정됩니다.</p>`);
  }
  function settingsFor(p,steps) {
    return box(`<details class="program-guide"><summary>제출 기한과 질문 수정</summary>
       <form data-school="schedule"><p>한국 시간 기준입니다. 변경한 기한은 참여 학생의 일정과 알림에 반영됩니다.</p>
       <div class="sch-pair">${steps.map(s=>`<label>${h(s.label)}<input type="datetime-local" required name="due" value="${h(s.deadline)}"></label>`).join('')}</div>
       ${save('기한 변경 저장')}</form>
       <p>임시 저장 또는 제출된 답변이 있는 회차는 기존 질문을 유지합니다.</p>
       ${steps.map(s=>s.locked?`<p>${h(s.label)} · 질문 변경 잠김</p>`:
         `<details><summary>${h(s.label)} · 질문 ${s.questions.length}개 수정</summary><form data-school="change-questions" data-id="${h(s.activity)}">
          ${reportQuestions.editRound(s.questions)}${save('이 회차 질문 저장')}</form></details>`).join('')}</details>`);
  }
  function detail() {
    const {program:p,steps,students,reports}=state.detail;
    const accepted=students.filter(s=>s.state==='accepted');
    const candidates=students.filter(s=>s.state!=='accepted');
    const lookup=new Map(reports.map(r=>[r.student+':'+r.activity,r]));
    const person=s=>`<b>${h(s.name)}</b>${s.paused?' <span class="tag sch-late">계정 중지</span>':''}<br><small>${h(studentLabel(s))} · ${h(s.id)}</small>`;
    if (state.detail.recruitment?.started==='') return selection(p,students,steps,person)+settingsFor(p,steps);
    const waiting=reports.filter(r=>r.status==='submitted');
    const pending=new Map();
    for(const r of waiting)pending.set(r.activity,(pending.get(r.activity)||0)+1);
    const picked=steps.find(s=>s.activity===state.focusRound)?.activity||
      steps.find(step=>pending.has(step.activity))?.activity||steps.at(-1).activity;
    const first=waiting.find(r=>r.activity===picked)||waiting[0];
    const column=s=>`data-round-col="${h(s.activity)}" class="${s.activity===picked?'current-round':''}"`;
    const head=steps.map(s=>`<span data-round="${h(s.activity)}" data-round-label="${h(s.label)}" class="${s.activity===state.focusRound?'plan-focus':''}">${h(s.label)}${s.fileMode==='progress'?'':' · '+({none:'글만',optional:'첨부 선택',required:'첨부 필수'}[s.fileMode])}<br><small>${when(s.deadline)}</small></span>`);
    const rows=accepted.map(s=>`<tr data-submit-person="${h(s.name+' '+s.id+' '+studentLabel(s))}"><td>${person(s)}</td>${steps.map(step=>{
      const r=lookup.get(s.id+':'+step.activity);
      return `<td ${column(step)} data-submission="${h(r?.status||'missing')}">${r?reportButton(r):`<span class="tag ${step.deadline<workspace.serverNow?'sch-late':'tag-gray'}">${step.deadline<workspace.serverNow?'기한 경과':'미제출'}</span>`}</td>`;
    }).join('')}<td>${p.course?'수강생':p.mode==='direct'?button('remove','제외',s.id):'확정'}</td></tr>`).join('');
    return `<div class="sch-line program-summary">${panel==='reviews'?button('list','← 보고서 검토'):''}${p.course?`<button type="button" class="btn btn-outline" data-course="return-class" data-id="${h(p.course)}">← 수업반으로</button>`:panel==='reviews'?'':button('list','← 활동 관리')}${plannerUI.removeButton(p,'program')}<div>참여 <b>${accepted.length} / ${p.capacity}명</b>　·　전체 회차 검토 대기 <b>${waiting.length}건</b>${p.closes?'　·　신청 마감 '+when(p.closes):''}</div></div>`+
      (p.mode==='direct'&&!p.course&&candidates.length?box(`<p>재참여 대기 · ${candidates.map(s=>h(studentLabel(s)+' '+s.name)).join(', ')}<br>복귀 시 정원이 차서 자동 배정되지 않았습니다. 자리가 나면 학생을 검색해 다시 추가하세요.</p>`):'')+
      box(`<details class="program-guide" ${!accepted.length&&p.mode==='direct'&&!p.course?'open':''}><summary>활동 안내${p.course?' · 관리자가 수강생 배정':p.mode==='direct'?' · 참여 학생 추가':''}</summary><p class="journal-text">${h(p.guide)}</p>
        ${p.mode==='direct'&&!p.course?`<form data-school="add"><p>학생을 검색해 선택한 뒤 ‘선택 학생 추가’를 누르면 제출 일정이 바로 열립니다.</p>${picker(p.grade)}${save('선택 학생 추가')}</form>`:''}</details>`)+
      settingsFor(p,steps)+(candidates.length?box('<details><summary>미선발 명단 · '+candidates.length+'명</summary>'+table(['학생','신청 시각','결과'],candidates.map(s=>`<tr><td>${person(s)}</td><td>${h(localTime(s.applied))}</td><td>미선발</td></tr>`).join(''))+'</details>'):'')+
      box(`<div class="round-toolbar"><h2>회차별 제출 현황</h2><form data-school="responses" class="response-export">
        <label><span class="sr-only">조회 및 CSV 회차</span><select name="responseRound" aria-label="조회 및 CSV 회차">${steps.map(s=>opt(s.activity,s.label+' · 대기 '+(pending.get(s.activity)||0)+'건',picked)).join('')}</select></label>
        <a class="btn btn-outline" title="화면 검색 조건에 관계없이 선택 회차 전체를 내려받습니다." download data-bulk="선택한 회차 전체 응답 · 참여 ${accepted.length}명" href="api/school/responses.csv?${qs({activity:picked})}">${icons.download} 회차 전체 CSV</a></form></div>
        ${rows?filterBar(p.id):''}<div class="review-next"><p>${p.course?'확정 후 ‘수업반으로’ 돌아가 학생별 교과세특에서 근거를 선택하세요.':'학생의 제출 상태를 누르면 본문과 과제물을 검토하고 보완 요청이나 확정을 할 수 있습니다.'}</p>
        ${first?`<button type="button" class="btn btn-primary" data-do="report" data-id="${h(first.activity)}" data-who="${h(first.student)}">다음 보고서 검토 · ${waiting.length}건 남음</button>`:''}</div>`+
      (rows?`<div class="round-matrix sch-scroll"><table><thead><tr><th>참여 학생</th>${head.map((label,i)=>`<th ${column(steps[i])}>${label}</th>`).join('')}<th>명단</th></tr></thead><tbody>${rows}</tbody></table></div>`:empty('확정된 참여 학생이 없습니다.')));
  }
  const localTime=t=>new Date(t).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'});
  const reportButton=r=>r.status==='revising'?tag('revising'):`<button class="sch-report" data-do="report" data-id="${h(r.activity)}" data-who="${h(r.student)}" type="button">${r.amended?'<span class="tag sch-late">확정 후 수정</span>':tag(r.status)}</button>`;
  function review() {
    const {task,student,current:r,manage,canEdit,edits}=state.report;
    return button('back','← 이전 화면')+box(`<div class="sch-line"><h2>${h(student.name)} · ${h(task.title)}</h2>${tag(r.status)}</div>
      <small>${h(student.room)} · ${h(student.id)} · ${activityArea(task)}</small>
      <form data-school="revise" ${canEdit?`data-pupil="${h(student.id)}" data-entry="${h(task.id)}" data-version="${r.version}"`:''}>${textarea('doing','내가 한 일',r.doing,!canEdit)}${textarea('learning','배운 점',r.learning,!canEdit)}${textarea('next','다음 계획',r.next,!canEdit)}
      ${reportQuestions.review(r)}${r.attachments.length?attachmentList(r.attachments):''}
      ${canEdit?save('본문 수정 저장'):''}</form>
      ${edits.length?`<details><summary>교사 수정 전 기록 ${edits.length}건</summary>${edits.map(e=>`<p>${h(e.name)} · ${h(localTime(e.edited))}</p><div class="journal-text">${h(Object.values(JSON.parse(e.original)).join('\n'))}</div>`).join('')}</details>`:''}
      ${requestHistory(r)}
      ${manage&&r.status==='submitted'?`<form data-school="review" data-copy="review" data-pupil="${h(student.id)}" data-entry="${h(task.id)}" data-version="${r.version}"><p>보완을 요청하려면 의견을 적어 주세요. 확정할 때는 의견을 비워도 됩니다.</p>${textarea('feedback','새 검토 의견 (보완 요청 시 필수)','')}<div class="sch-line"><button class="btn btn-outline" value="returned">보완 요청</button><button class="btn btn-primary" value="approved">기록 확정</button></div><p class="form-message"></p></form>`:`<p class="journal-text">${r.status==='approved'?h(r.feedback):''}</p>`}`);
  }

  function meter(value,total) {
    const fraction=total?Math.round(value/total*100):0;
    return `<span class="record-progress"><progress value="${fraction}" max="100" aria-label="작성 비율"></progress><b>${value} / ${total}</b></span>`;
  }
  function studentPager() {
    const rows=matched(), i=rows.findIndex(r=>r.id===state.annual.student.id);
    const link=(s,t)=>s?`<button class="btn btn-outline btn-small" data-adjacent="${h(s.id)}">${t} · ${h(s.name)} (${h(studentLabel(s))})</button>`:'';
    return `<div class="sch-line student-pager">${link(rows[i-1],'← 이전 학생')}<span>${i>=0?(i+1)+' / '+rows.length:''}</span>${i>=0?link(rows[i+1],'다음 학생 →'):''}</div>`;
  }
  // A class change need not erase another student's work or a new activity.
  // The caller has already checked the teacher's authorization stamp.
  async function syncRoster(result,valid) {
    const current=state,{seq,room,annual,report,detail}=current,screen=panel;
    const unchanged=()=>valid()&&current===state&&seq===state.seq&&screen===panel&&
      room===state.room&&annual===state.annual&&report===state.report&&detail===state.detail;
    if(!unchanged()||result.school.year!==workspace.school.year||!tabs(result).some(([id])=>id===panel))return false;

    if(['annual','grade'].includes(panel)){
      if(!room||state.teacherUsage)return false;
      const roster=await get('roster',{room});
      if(!unchanged())return false;
      const person=annual?.student;
      if(person&&!roster.some(r=>r.id===person.id&&r.room===person.room&&r.name===person.name&&r.number===person.number))return false;
      state.roster=roster;
    }
    if(report){
      // Check the actual report as well. A class list alone cannot grant review rights.
      const {activity,student}=report.current;
      let fresh;
      try{fresh=await get('report',{activity,student});}
      catch(error){if([403,404].includes(error.status))return false;throw error;}
      if(!unchanged()||fresh.current.student!==student||fresh.current.activity!==activity||
         fresh.manage!==report.manage||fresh.canEdit!==report.canEdit||
         fresh.student.room!==report.student.room||fresh.student.name!==report.student.name)return false;
      // Keep the version the form was opened with. A later save must still detect conflicts.
      workspace=result;
      return true;
    }
    if(panel==='create'){
      const f=root.querySelector('form[data-school="create"]');
      if(f&&await refreshPicks(f,unchanged)===null)return false;
      workspace=result;
      return true;
    }
    if(panel==='courses'){
      result.courseData=await get('courses');
      if(!unchanged()||!courseUI.sameAssignment(result.courseData))return false;
      workspace=result;
      return true;
    }
    if((panel==='programs'||panel==='reviews')&&detail){
      let fresh;
      try{fresh=await get('program',{id:detail.program.id});}
      catch(error){if([403,404].includes(error.status))return false;throw error;}
      if(!unchanged()||JSON.stringify(fresh.students)!==JSON.stringify(detail.students))return false;
      workspace=result;
      return true;
    }
    workspace=result;
    if(annual){
      const pager=root.querySelector('.student-pager');
      if(pager)pager.outerHTML=studentPager();
      const next=root.querySelector('.ed-editor .batch-help');
      if(next)next.outerHTML=state.editor.nextLink();
    }else if(panel==='activities'){
      refreshClassReviews();
    }else if(!['profile','ai'].includes(panel)){
      render();
      root.querySelector('[data-find-student]')?.dispatchEvent(new Event('input',{bubbles:true}));
    }
    return true;
  }
  function annual() {
    if (state.annual) {
      const grade=panel==='grade'&&state.annual.lead;
      const bar=grade?courseUI.gradeBar(state.gradeCourses?'교과세특':state.editor.section()):'';
      const content=grade&&state.gradeCourses?courseUI.gradeView(state.gradeCourses):state.editor.view();
      return studentPager()+bar+content;
    }
    const gradeView=panel==='grade';
    if (gradeView&&state.teacherUsage?.grade) return teacherUsageView();
    const choices=rosterChoices(workspace,gradeView);
    const room=state.room||choices[0];
    const all=room.endsWith(' 전체');
    const url='api/school/download?'+qs({room});
    const roster=state.roster||[];
    const sum=(rows,k)=>rows.reduce((n,s)=>n+s[k],0);
    const waiting=workspace.programs.reduce((n,p)=>n+p.waiting,0);
    const links=`<div class="teacher-actions" aria-label="자주 하는 업무">
      <span>내 활동 바로가기</span>
      <div><button type="button" class="ed-link" data-panel="create">일반 활동 개설</button>
      <button type="button" class="ed-link" data-panel="reviews">보고서 검토 ${waiting+workspace.records.filter(r=>r.status==='submitted').length}건</button>
      ${workspace.rooms.length||workspace.activities.some(a=>a.inherited)?'<button type="button" class="ed-link" data-panel="records">학급 확정 자료</button>':''}
      ${workspace.hasCourses?'<button type="button" class="ed-link" data-panel="courses">교과 활동 개설 · 교과세특</button>':''}</div></div>`;
    const toolbar=`<div class="annual-tools">
      <form data-school="roster" class="roster-filters">
        <label>${gradeView?'담당 학년 및 학급':'담임 학급'}<select name="room">${opts(choices,room)}</select></label>
        <label>${all?'학년 전체 검색':'학생 검색'}<input type="search" data-find-student ${state.roster?"":"disabled"} maxlength="80" value="${h(state.search||'')}" placeholder="이름·학번·아이디"></label>
      </form>
      <div class="annual-downloads">${gradeView?button('grade-activities','교사별 활동',parseInt(room,10))+button('grade-work','담임 활용 현황',parseInt(room,10)):''}<a class="btn btn-outline" data-bulk="${h(room)} · ${roster.length}명" href="${h(url)}" download>${icons.download} 학생부 CSV</a>
      <a class="btn btn-outline" data-bulk="${h(room)} · ${roster.length}명" href="${h(url)}&amp;kind=reports" download>${icons.download} 보고서 CSV</a></div></div>`;
    if (!state.roster) return box(toolbar+empty('명단을 불러오는 중입니다.'));
    const summary=`<div class="annual-counts"><strong>${h(room)}</strong><span>학생 <b>${roster.length}명</b></span><span>일반 활동 참여 <b>${sum(roster,'programs')}건</b></span><span>제출 보고서 <b>${sum(roster,'reports')}건</b></span><span>학생부 작성 <b>${sum(roster,'sections')} / ${roster.length*3}영역</b></span></div>`;
    let body;
    if (all) {
      const g=parseInt(room,10);
      const grouped=workspace.school.rooms.filter(r=>r.grade===g).map(r=>{
        const group=roster.filter(s=>s.room===r.room);
        return `<tr><td><button class="entry-link" type="button" data-do="room" data-id="${h(r.room)}">${r.grade}학년 ${r.num}반</button></td><td>${group.length}명</td><td>${sum(group,'programs')}건</td><td>${sum(group,'reports')}건</td>
          <td>${group.length?meter(sum(group,'sections'),group.length*3):'—'}</td><td>${button('room','학급 보기',r.room)}</td></tr>`;
      }).join('');
      body=`<div data-grade-classes>${table(['학급','학생 수','일반 활동 참여','제출 보고서','학생부 작성 영역',''],grouped)}</div>
        <div data-grade-hits hidden>${table(['학급 · 번호','이름','아이디','기록'],roster.map(s=>`<tr data-student-line="${h(searchText(s))}">
          <td>${h(shortRoom(s.room))} · ${s.number||'—'}</td><td>${h(s.name)}</td><td>${h(s.id)}</td><td>${button('student','기록 열기',s.id)}</td></tr>`).join(''))}
        <p data-no-results hidden>일치하는 학생이 없습니다.</p></div>`;
    } else {
      body=roster.length?table(['번호','이름','아이디','일반 활동 참여','제출 보고서','학생부 작성 영역',''],roster.map(s=>
        `<tr data-student-line="${h(s.id+' '+s.name+' '+studentCode(s.room,s.number))}"><td>${s.number||'—'}</td><td><button class="entry-link" type="button" data-do="student" data-id="${h(s.id)}">${h(s.name)}</button><small class="seat-compact">${h(studentCode(s.room,s.number)||s.id)}</small></td><td>${h(s.id)}</td><td>${s.programs}개</td><td>${s.reports}건</td><td>${meter(s.sections,3)}</td><td>${button('student','기록 열기',s.id)}</td></tr>`).join(''))+
        '<p data-no-results hidden>일치하는 학생이 없습니다.</p>':empty('이 반에 등록된 학생이 없습니다.');
    }
    return box(links+toolbar+summary+'<p class="roster-scope">보고서는 일반 활동과 학급 활동을 합산합니다. 교과세특은 제외합니다.</p>'+body,'annual-sheet '+(all?'grade-table':'class-table'));
  }
  function input(el) {
    if(el.hasAttribute('data-duty-query')){
      const q=el.value.trim().toLowerCase(),items=[...el.form.querySelectorAll('.duty-item')];
      for(const item of items)item.hidden=!item.textContent.toLowerCase().includes(q);
      el.form.querySelector('[data-duty-empty]').hidden=items.some(i=>!i.hidden);
      return;
    }
    if(el.matches('.sch-picker [name=query],.sch-picker [name=searchRoom]')){
      state.searchSeq=(state.searchSeq||0)+1;
      el.form.querySelector('[data-results]').replaceChildren();
    }
    if(el.dataset.meter)return filterMeter();
    state.editor?.input(el);
  }
  function change(input) {
    if (input.name==='rounds'&&input.form?.querySelector('[data-rounds]')) {
      const group=input.form.querySelector('[data-rounds]');
      group.innerHTML=rounds(+input.value,new FormData(input.form).getAll('middle'));
      input.form.querySelector('.form-message').textContent='';
      return;
    }
    if(input.closest('.cr'))return;
    if(input.hasAttribute('data-duty-room')){
      if(!canLeave()){input.value=state.dutyRoom;return;}
      state.dutyRoom=input.value;render();return;
    }
    if(input.name==='owners')return dutyDiff(input.form);
    if(input.dataset.meter)return filterMeter();
    if(input.id==='teacher-sort') return filterTeachers();
    if (state.editor&&!state.report) return state.editor.change(input);
    const f=input.form;
    if (!f) return;
    if(typeof reportQuestions!=='undefined')reportQuestions.change(input);
    if (input.name==='responseRound') {
      state.focusRound=input.value;
      f.querySelector('a').href='api/school/responses.csv?'+qs({activity:input.value});
      for(const el of root.querySelectorAll('.round-matrix [data-round-col]')) el.classList.toggle('current-round',el.dataset.roundCol===input.value);
      filterReports();
    }
    if(input.name==='home') {
      const current=f.elements.teacher.value;
      const selected=new Map([...f.querySelectorAll('[data-conflict]')].map(el=>[el.dataset.conflict,el.value]));
      const conflicts=[...f.querySelectorAll('[name=home]:checked')].filter(i=>!workspace.staff[current].home.includes(i.value));
      f.querySelector('[data-overlap]').innerHTML=conflicts.map(({value:room})=>{
        const other=workspace.accounts.filter(a=>a.id!==current&&workspace.staff[a.id]?.home?.includes(room));
        return !other.length?'':`<label class="notice">${h(room)} · 기존 담임 ${other.map(a=>h(a.name)+' ('+h(a.id)+')').join(', ')}<br>
          새 담임은 기존 관찰 기록을 확인하고 수정할 수 있습니다.
          <select required data-conflict="${h(room)}"><option value="">배정 방식 선택</option><option value="replace">기존 담임을 교체</option><option value="share">공동 담임으로 추가</option></select></label>`;
      }).join('');
      for(const el of f.querySelectorAll('[data-conflict]')) el.value=selected.get(el.dataset.conflict)||'';
    }
    if (input.name==='teacher') {
      if (!canLeave()) { input.value=state.teacher||[...input.options].find(o=>o.defaultSelected)?.value; return; }
      state.teacher=input.value;render();
    }
    if (input.name==='grades') {
      const old=new FormData(f).getAll('count').map(Number);
      f.querySelector('.sch-counts').innerHTML=counts(Array.from({length:+input.value},(_,i)=>old[i]||10));
    }
    if (input.name==='provider') f.elements.model.value=workspace.ai.models[input.value];
    if (input.name==='room') {
      const chosen=input.value;
      input.value=state.room||input.options[0].value;
      loadRoster(chosen).catch(failed);
    }
    if (input.name==='grade') {
      const old=f.dataset.pickedGrade||'0';
      if(state.picked.size&&!confirm('참여 대상을 바꾸면 선택한 학생 명단이 비워집니다. 변경할까요?')){
        input.value=old;return;
      }
      f.dataset.pickedGrade=input.value;
      state.picked.clear();
      state.wholeGrade=false;
      f.querySelector('.sch-picker').outerHTML=picker(+input.value,true);
    }
    if (input.name==='mode') {
      const direct=input.value==='direct';
      if(!direct&&state.picked.size&&!confirm('모집 방식으로 전환하면 직접 선택한 학생 명단이 비워집니다. 변경할까요?')){
        input.value='direct';return;
      }
      if(!direct){
        state.wholeGrade=false;
        state.picked.clear();
        f.querySelector('[data-chosen]').replaceChildren();
        f.querySelector('[data-results]').replaceChildren();
      }
      f.querySelector('[data-direct]').hidden=!direct;
      f.querySelector('[data-open]').hidden=direct;
      f.elements.closes.disabled=direct;
      f.querySelector('[data-rule]').textContent=input.value==='select'?'신청자를 심사하고 후보를 정한 뒤 명단을 확정하고 활동을 시작하세요.':'정원까지 신청 순서대로 후보에 올립니다. 명단을 조정한 뒤 활동을 시작하세요.';
    }
  }
  function checkSchedule(f,stage='reports') {
    const e=f.elements, open=!!e.mode&&e.mode.value!=='direct';
    const reject=(field,message)=>{
      f.querySelector('.form-message').textContent=message;
      field.setAttribute('aria-invalid','true');
      field.addEventListener('input',()=>{field.removeAttribute('aria-invalid');f.querySelector('.form-message').textContent='';},{once:true});
      field.focus();
      field.scrollIntoView({block:'center'});
      notify(message);
      return false;
    };
    if(stage==='signup'&&open&&(e.closes.value<workspace.serverNow||e.closes.value.slice(0,10)>=workspace.school.until))
      return reject(e.closes,'신청 마감은 현재부터 '+lastDay()+'까지 지정하세요.');
    if(stage==='signup')return true;
    const middle=[...f.querySelectorAll('[name=middle]')];
    let prior=open?e.closes.value:'';
    for(const [index,field] of [...middle,e.finalDue].entries()){
      const label=field===e.finalDue?'최종 보고':'중간 보고 '+(index+1)+'차';
      const due=field.value;
      if(due.slice(0,10)<e.day.value||due.slice(0,10)>=workspace.school.until)
        return reject(field,label+' 마감은 활동 시작일('+e.day.value+')부터 '+lastDay()+'까지 지정하세요.');
      if(due<workspace.serverNow)return reject(field,label+' 마감이 지났습니다. 현재 이후의 시각을 지정하세요.');
      if(due<=prior)return reject(field,label+' 마감은 '+(index?'중간 보고 '+index+'차':'신청')+' 마감('+prior.replace('T',' ')+')보다 늦어야 합니다.');
      prior=due;
    }
    return true;
  }
  function showPage(f,to) {
    const current=f.querySelector('[data-page]:not([hidden])');
    if (to>Number(current.dataset.page)) {
      if (!f.querySelector('[name=categories]:checked')) throw Error('학생부 기록 영역을 한 곳 이상 선택하세요.');
      for (const field of current.querySelectorAll('input,select,textarea')) if (!field.reportValidity()) return;
      if(to===3&&!checkSchedule(f,'signup'))return;
      if(to===4&&!checkSchedule(f))return;
      if (to===3 && f.elements.mode.value==='direct' && state.picked.size>+f.elements.capacity.value) throw Error('선택 인원이 정원을 넘습니다.');
    }
    f.querySelectorAll('[data-page]').forEach(el=>el.hidden=Number(el.dataset.page)!==to);
    f.querySelectorAll('.sch-steps li').forEach((el,i)=>el.classList.toggle('here',i+1===to));
    const e=f.elements;
    const direct=e.mode.value==='direct',total=state.picked.size;
    const summary=[e.title.value,new FormData(f).getAll('categories').join(' · '),e.grade.selectedOptions[0].textContent,
      modes[e.mode.value],direct?'선택 '+total+'명 / 정원 '+e.capacity.value+'명':'정원 '+e.capacity.value+'명'].join(' · ');
    f.querySelector('[data-summary]').textContent=summary+(direct&&total?'\n'+roomTotals(state.picked.values()):'');
    if(to===4){
      const effect=direct?(total?'개설하면 선택한 '+total+'명에게 일정이 열립니다.':'아직 참여 학생이 없습니다. 개설 후 학생을 추가하세요.'):
        '신청 마감 '+e.closes.value.replace('T',' ')+' · 참여 명단을 확정한 뒤 학생에게 일정이 열립니다.';
      f.querySelector('[data-final-summary]').textContent=summary+' · 중간 보고 '+e.rounds.value+'회 · 최종 마감 '+e.finalDue.value.replace('T',' ')+' · '+e.fileMode.selectedOptions[0].textContent+'\n'+effect+(direct&&total?'\n'+roomTotals(state.picked.values()):'');
    }
    f.querySelector('.form-message').textContent='';
    const step=f.querySelector('.sch-steps .here');
    step.tabIndex=-1;step.focus({preventScroll:true});f.scrollIntoView({block:'start'});
  }
  // Revalidate by account ID. A class/number can be reassigned while the wizard is open.
  async function refreshPicks(f,valid) {
    const selection=state.picked,ids=[...selection.keys()];
    const grade=()=>state.detail?.program.grade||Number(f.elements.grade?.value||0);
    const target=grade(),requests=[],whole=!!state.wholeGrade;
    if(whole)requests.push(get('search',{grade:target,scope:'grade'}));
    else for(let i=0;i<ids.length;i+=40)requests.push(get('search',{grade:target,ids:JSON.stringify(ids.slice(i,i+40))}));
    const students=new Map((await Promise.all(requests)).flat().map(s=>[s.id,s]));
    if(!valid()||!f.isConnected||grade()!==target||state.picked!==selection||whole!==!!state.wholeGrade||
       ids.length!==selection.size||ids.some(id=>!selection.has(id)))return null;
    state.searchSeq=(state.searchSeq||0)+1;
    state.results=[];
    f.querySelector('[data-results]').replaceChildren();
    state.picked=new Map(ids.filter(id=>students.has(id)).map(id=>[id,students.get(id)]));
    f.querySelector('[data-chosen]').innerHTML=chosen();
    const removed=ids.length-state.picked.size;
    const added=whole?students.size-state.picked.size:0;
    if(removed||added){
      if(f.dataset.school==='create'&&f.querySelector('[data-page="1"]').hidden)showPage(f,2);
      f.querySelector('.form-message').textContent=whole?
        '학년 명단이 바뀌었습니다. 추가 '+added+'명 · 제외 '+removed+'명입니다. 학년 전체를 다시 선택하거나 참여할 학생을 직접 지정하세요.':
        '현재 참여 대상에서 빠진 학생 '+removed+'명을 제외했습니다. 참여 명단을 다시 확인하세요.';
      if(whole&&state.picked.size===0)state.wholeGrade=false;
    }
    return removed+added;
  }
  async function pickGrade(f){
    const grade=Number(f.elements.grade.value),current=state;
    const seq=state.searchSeq=(state.searchSeq||0)+1;
    const roster=await get('search',{grade,scope:'grade'});
    if(current!==state||seq!==state.searchSeq||!f.isConnected||f.elements.mode.value!=='direct'||
       grade!==Number(f.elements.grade.value)||f.querySelector('[data-page="2"]').hidden)return;
    if(!roster.length)throw Error('이 학년에 배정된 재학생이 없습니다.');
    const capacity=f.elements.capacity,increase=roster.length>Number(capacity.value);
    if(!confirm(grade+'학년 전체 '+roster.length+'명을 선택할까요?\n'+roomTotals(roster)+
      (increase?'\n정원을 '+roster.length+'명으로 늘립니다.':'')+'\n기존 선택을 이 명단으로 바꿉니다. 개설 전까지 학생에게 공개되지 않습니다.'))return;
    if(increase)capacity.value=roster.length;
    state.picked=new Map(roster.map(s=>[s.id,s]));state.wholeGrade=true;
    f.elements.searchRoom.value='';f.elements.query.value='';
    f.dataset.homeEdit='true';f.querySelector('[data-results]').replaceChildren();
    f.querySelector('[data-chosen]').innerHTML=chosen();
    f.querySelector('.form-message').textContent='';
  }
  async function search(f,page=0) {
    const q=f.elements.query.value.trim(), room=f.elements.searchRoom.value;
    if (!room&&!q) {f.elements.query.focus();throw Error('학급을 선택하거나 이름·학번을 입력하세요.');}
    const grade=state.detail?.program.grade||Number(f.elements.grade?.value||0);
    const seq=state.searchSeq=(state.searchSeq||0)+1;
    const {rows,total}=await get('search',{q,room,grade,page});
    if (!f.isConnected||state.searchSeq!==seq||q!==f.elements.query.value.trim()||room!==f.elements.searchRoom.value||
        grade!==(state.detail?.program.grade||Number(f.elements.grade?.value||0))) return;
    state.results=rows.filter(r=>!state.detail?.students.some(s=>s.id===r.id&&!(state.detail.program.mode==='direct'&&s.state==='pending')));
    const pages=Math.ceil(total/150);
    f.querySelector('[data-results]').innerHTML=`<div class="sch-line"><small>검색 ${total}명${pages>1?' · '+(page+1)+' / '+pages+'쪽':''}</small>
      ${page?button('search-page','이전 쪽',page-1):''}${page+1<pages?button('search-page','다음 쪽',page+1):''}
      ${state.results.length?button('pick-all',(pages>1?'이 쪽 ':'검색 결과 ')+state.results.length+'명 선택'):''}</div>
      ${state.results.length?`<div class="sch-hits">${state.results.map(s=>`<button type="button" class="btn btn-outline" data-do="pick" data-id="${h(s.id)}" aria-pressed="${state.picked.has(s.id)}">${h(studentLabel(s)+' · '+s.name+' ('+s.id+')')}</button>`).join('')}</div>`:empty('이 쪽에 추가할 학생이 없습니다.')}`;
  }
  // Discard a response if the teacher navigates away while the request is in flight.
  async function load(op,params,update,restoreSubjects=false) {
    const current=state, seq=state.seq=(state.seq||0)+1;
    const keepSubjects=op==='annual'&&panel==='grade'&&(state.gradeCourses||restoreSubjects);
    const result=await get(op,params);
    if (current!==state||seq!==state.seq) return;
    const subjects=keepSubjects&&result.lead?await post('course-grade',{student:params.student}):null;
    if (current!==state||seq!==state.seq) return;
    // Home can focus the title before the asynchronous roster arrives.
    // Restore only that focus, never pull it back from another control.
    const keepTitle=document.activeElement===root.querySelector('.page-heading h1');
    update(result);
    if(subjects)state.gradeCourses=subjects.classes;
    render();
    if (keepTitle) root.querySelector('.page-heading h1')?.focus({preventScroll:true});
    root.querySelector('[data-find-student]')?.dispatchEvent(new Event('input',{bubbles:true}));
  }
  const searchText=s=>s.id+' '+s.name+' '+studentCode(s.room,s.number);
  const matched=()=> (state.roster||[]).filter(s=>searchText(s).toLowerCase().includes((state.search||'').trim().toLowerCase()));
  const loadRoster=room=>load('roster',{room},roster=>Object.assign(state,{search:!state.room||room===state.room?state.search:'',room,roster,annual:null,report:null,editor:null}));
  function context() {
    if(panel==='usage'&&state.aiUsage)return {panel,meter:[...root.querySelectorAll('[data-meter]')].map(el=>[el.dataset.meter,el.value])};
    const section=root.querySelector('[data-cr-class]')?.value;
    return {account:workspace.user.id,year:workspace.school.year,access:workspace.accessStamp,
      area:state.editor?.writingArea(),filter:state.editor?.section(),subjects:!!state.gradeCourses,
      subject:root.querySelector('[data-cr-subject]')?.value,course:state.gradeCourses?.[section]?.id,
      courseBack:state.courseBack,reviewType:state.reviewType,
      room:state.room,search:state.search,scroll:state.listTop,student:state.annual?.student.id,program:state.detail?.program.id,
      round:state.focusRound,report:state.report?.current,panel,kind:state.createKind};
  }
  async function restore(c) {
    if(c.panel!==panel) return;
    if(c.meter&&workspace.user.role==='admin'){
      await load('ai-usage',{},report=>{state.aiUsage=report;});
      if(!state.aiUsage||c.panel!==panel)return;
      for(const [k,v] of c.meter)root.querySelector('[data-meter="'+k+'"]').value=v;
      filterMeter();return;
    }
    if(c.account!==workspace.user.id||c.year!==workspace.school.year||c.access!==workspace.accessStamp)return;
    const current=state;
    if(c.kind) {state.createKind=c.kind;render();}
    if(c.reviewType){state.reviewType=c.reviewType;if(!c.program)render();}
    if(c.room) {state.room=c.room;state.search=c.search;state.listTop=c.scroll;await loadRoster(c.room);}
    if(current!==state)return;
    if(c.student){
      if(!state.roster?.some(s=>s.id===c.student))return;
      await loadStudent(c.student,c);
      if(current!==state||state.annual?.student.id!==c.student)return;
      if(c.subjects&&state.gradeCourses){
        const subject=root.querySelector('[data-cr-subject]'),section=root.querySelector('[data-cr-class]');
        if(subject&&section){
          if(c.subject&&[...subject.options].some(o=>o.value===c.subject))subject.value=c.subject;
          const i=state.gradeCourses.findIndex(t=>c.course&&t.id===c.course&&(!subject.value||t.subject===subject.value));
          section.value=i<0?'':String(i);
          section.dispatchEvent(new Event('change',{bubbles:true}));
        }
      }
    }
    if(c.program)await loadProgram(c.program,c.round,c.courseBack);
    if(current===state&&c.report) await loadReport(c.report.activity,c.report.student);
  }
  async function adjacent(id) {if(matched().some(s=>s.id===id)){await loadStudent(id);window.scrollTo(0,0);}}
  const loadStudent=(student,resume)=>load('annual',{student},annual=>{
    const selectedArea=resume?.area??state.editor?.writingArea?.(),selectedFilter=resume?.filter??state.editor?.section?.();
    if (state.annual?.student.id===student&&state.annual.home===annual.home) state.editor.update(annual);
    else {
      const editor=studentEditor(annual,{get,post,providers,localTime,lastDay,active:()=>state.editor===editor,
        nextStudent:()=>{
          const rows=matched(),i=rows.findIndex(s=>s.id===annual.student.id);
          return i<0?null:rows[i+1];
        }});
      if(workspace.areas.includes(selectedArea))editor.selectSection(selectedArea,selectedFilter);
      state.editor=editor;
    }
    Object.assign(state,{annual,report:null,gradeCourses:null});
  },resume?.subjects);
  const loadProgram=(id,focusRound=state.detail?.program.id===id?state.focusRound:'',back=state.courseBack)=>
    load('program',{id},detail=>{
      const courseBack=back&&detail.program.course===back.id?back:null;
      Object.assign(state,{detail,focusRound,report:null,picked:new Map(),courseBack});
    });
  const loadReport=(activity,student)=>load('report',{activity,student},report=>{state.report=report;});
  async function action(b) {
    const {do:op,id,who}=b.dataset;
    if (op==='q-clear') return reportQuestions.clear(b);
    if (op.startsWith('q-')) return reportQuestions.act(b);
    const f=b.form;
    const current=state;
    if (['back','report'].includes(op) && !canLeave(false)) return;
    if (['ed-back','list','roster-refresh'].includes(op)&&!canLeave()) return;
    b.disabled=true;
    try {
      if(op==='grade-section'&&panel==='grade'&&state.annual?.lead){
        const annual=state.annual,seq=state.seq=(state.seq||0)+1;
        if(id==='교과세특'){
          const response=await post('course-grade',{student:annual.student.id});
          if(current!==state||annual!==state.annual||seq!==state.seq)return;
          state.gradeCourses=response.classes;
        }else if(workspace.areas.includes(id)){
          state.gradeCourses=null;
          state.editor.selectSection(id);
        }
        return render();
      }
      if (op==='audit-older'||op==='audit-new') {
        const result=await api('admin/audit',{before:Number(id)});
        if(current===state&&panel==='audit'){workspace.audit=result.rows;render();window.scrollTo(0,0);}
        return;
      }
      if (op==='grade-activities'||op==='grade-work') {
        const grade=state.teacherUsage?.grade||Number(id);
        await load('grade-usage',{grade},rows=>{state.teacherUsage=rows;state.gradeWork=op==='grade-work';});
        if (current===state) window.scrollTo(0,0);
        return;
      }
      if (op==='usage-ai') {await load('ai-usage',{},report=>{state.aiUsage=report;});return;}
      if (op==='usage-teachers') {await load('teacher-usage',{},rows=>{state.teacherUsage=rows;});return;}
      if (op==='usage-overview') {state.aiUsage=null;state.teacherUsage=null;state.gradeWork=false;render();window.scrollTo(0,0);return;}
      if (op==='teacher') {
        if(!canLeave())return;
        state.teacher=id;render();
        const picker=root.querySelector('[data-school="roles"] [name=teacher]');
        picker?.scrollIntoView({block:'center'});picker?.focus({preventScroll:true});
      }
      if (op==='delete-key'&&confirm('저장한 API 키를 삭제할까요?')) {await post('key',{remove:true});await refresh();}
      if (op==='step') {
        if(+id===3&&state.picked.size&&await refreshPicks(f,()=>state===current)!==0)return;
        showPage(f,+id);
      }
      if(op==='pick-grade')return await pickGrade(f);
      if(op==='search-page')return await search(f,Number(id));
      if (op==='search') await search(f);
      if (['pick','pick-all','unpick','clear'].includes(op)) {
        state.wholeGrade=false;state.searchSeq=(state.searchSeq||0)+1;
        if (op==='unpick'||(op==='pick'&&state.picked.has(id))) state.picked.delete(id);
        else if (op==='clear') state.picked.clear();
        else for (const s of state.results) if (op==='pick-all'||s.id===id) state.picked.set(s.id,s);
        for(const hit of f.querySelectorAll('[data-do=pick]')){
          const picked=state.picked.has(hit.dataset.id);
          hit.setAttribute('aria-pressed',String(picked));
        }
        if(state.picked.size) f.dataset.homeEdit='true';
        else if(f.dataset.school==='add')delete f.dataset.homeEdit;
        f.querySelector('[data-chosen]').innerHTML=chosen();
      }
      if(op==='review-type'){state.reviewType=id;render();root.querySelector('[data-do=review-type][aria-pressed=true]')?.focus({preventScroll:true});return;}
      if (op==='waiting') {state.waiting=!state.waiting;render();root.querySelector('[data-do=waiting]')?.focus();return;}
      if (op==='list') {
        reportFilter=null;
        const {waiting,reviewType}=state;
        reset();Object.assign(state,{waiting,reviewType});await refresh();window.scrollTo(0,0);
      }
      if (op==='program') {reportFilter=null;await loadProgram(id);if(state===current)window.scrollTo(0,0);}
      if (op==='apply'&&confirm('참여를 신청할까요? 담당 교사의 최종 확정 후에 활동을 시작할 수 있습니다.')) {
        await post('apply',{program:id});if (state===current) {await refresh();notify('신청이 접수되었습니다. 명단 확정을 기다려 주세요.');}
      }
      if (op==='roster-refresh') await loadProgram(id);
      if (op==='launch') {
        if (state.picked.size) throw Error('검색으로 선택한 학생을 먼저 후보에 추가하거나 선택을 비워 주세요.');
        const {recruitment,students}=state.detail;
        const n=students.filter(s=>s.chosen).length;
        if (!n||!confirm('후보 '+n+'명으로 명단을 확정하고 활동을 시작할까요?\n모집이 종료되고 나머지 '+(students.length-n)+'명은 미선발 처리됩니다. 시작 후에는 명단을 변경할 수 없습니다.')) return;
        try {await post('launch',{program:id,revision:recruitment.revision});}
        catch(e) {if (e.status===409&&state===current) await loadProgram(id);throw e;}
        if (state===current) {await loadProgram(id);notify('명단이 확정되어 참여 학생에게 제출 일정을 공개했습니다.');}
      }
      if (['accept','reject','remove'].includes(op)) {
        const program=state.detail.program.id;
        if (op==='remove'&&!confirm('참여 명단에서 제외할까요?')) return;
        if (state.picked.size) throw Error('검색으로 선택한 학생을 먼저 후보에 추가하거나 선택을 비워 주세요.');
        await post('participants',{program,action:op,students:[id]});
        if (state===current) await loadProgram(program);
      }
      if (op==='report') {state.reportTop=window.scrollY;state.focusRound=id;await loadReport(id,who);window.scrollTo(0,0);}
      if (op==='back') {
        if (state.detail) await loadProgram(state.detail.program.id,state.focusRound);
        else await loadStudent(state.annual.student.id);
        window.scrollTo(0,state.reportTop||0);
      }
      if (op==='ed-back') {await loadRoster(state.room);window.scrollTo(0,state.listTop||0);}
      else if (op.startsWith('ed-')) await state.editor.action(b);
      if (op==='room') await loadRoster(id);
      if (op==='student') {state.listTop=window.scrollY;await loadStudent(id);window.scrollTo(0,0);}
    } catch(error) {
      failed(error);
    } finally {b.disabled=false;}
  }
  async function submit(f,trigger) {
    if (f.dataset.busy) return;
    const op=f.dataset.school;
    if (op==='roster') {
      const rows=matched();
      if(rows.length===1&&f.querySelector('[data-find-student]')?.value.trim()){
        state.listTop=window.scrollY;
        try{await loadStudent(rows[0].id);window.scrollTo(0,0);}catch(error){failed(error);}
      }
      return;
    }
    if (op==='responses') return;
    if(['roles','room-roles'].includes(op)&&[...root.querySelectorAll('form[data-home-edit]')].some(el=>el!==f)
      &&!confirm('다른 권한 양식에도 변경 사항이 있습니다. 현재 양식만 저장하고 다른 변경은 버릴까요?'))return;
    if(['schedule','change-questions','add'].includes(op)&&
      [...root.querySelectorAll('form[data-home-edit]')].some(el=>el!==f)&&
      !confirm('다른 회차나 일정에도 저장하지 않은 내용이 있습니다. 현재 항목만 저장하고 나머지 변경은 버릴까요?')) return;
    if (op==='create'&&!f.querySelector('[data-page="4"]:not([hidden])')) {
      const page=Number(f.querySelector('[data-page]:not([hidden])').dataset.page);
      try {if (page===2 && f.elements.mode.value==='direct') await search(f);else showPage(f,page+1);}
      catch(error){failed(error);}
      return;
    }
    if (op==='add' && !trigger) {try {await search(f);}catch(e){failed(e);}return;}
    const values=new FormData(f), data=Object.fromEntries(values);
    const current=state;
    const refreshIfHere=async()=>{if (current===state) await refresh();};
    const msg=f.querySelector('.form-message');
    if (msg) msg.textContent='';
    f.dataset.busy='1';
    if (trigger) trigger.disabled=true;
    try {
      if((op==='create'||op==='add')&&state.picked.size&&await refreshPicks(f,()=>state===current)!==0)return;
      if(op==='schedule'||op==='change-questions') {
        const {program,steps}=state.detail;
        const step=steps.find(s=>s.activity===f.dataset.id);
        const change=op==='schedule'?{dates:values.getAll('due'),previous:steps.map(s=>s.deadline)}
          :{activity:step.activity,questions:reportQuestions.read(f),version:step.questionVersion};
        if(!confirm(op==='schedule'?'참여 학생에게 변경된 기한을 안내할까요?':'이 회차의 질문을 변경할까요?')) return;
        await post(op,{program:program.id,...change});
        if(current===state) {await loadProgram(program.id,step?.activity||state.focusRound); notify('변경을 저장했습니다.');}
      } else if (op==='structure') {
        await post(op,{year:+data.year,counts:values.getAll('count').map(Number),revision:workspace.school.revision});
        await refreshIfHere();
      } else if(op==='room-roles'){
        const room=f.dataset.duty,teachers=values.getAll('owners'),changes=dutyDiff(f);
        if(!changes){msg.textContent='담임을 추가하거나 해제한 후 저장하세요.';return;}
        if(!confirm(room+' · '+changes+'\n'+(teachers.length?'기존 기록은 유지됩니다. 변경할까요?':'이 학급의 담임을 모두 해제할까요?')))return;
        await post(op,{room,teachers,previous:roomOwners(room).map(a=>a.id),year:workspace.school.year,confirm:true,clear:!teachers.length});
        await refreshIfHere();if(current===state)notify(room+' 담임을 변경했습니다.');return;
      } else if (op==='roles') {
        const overlap={};
        for(const el of f.querySelectorAll('[data-conflict]')) {
          const room=el.dataset.conflict;
          overlap[room]={mode:el.value,previous:workspace.accounts.filter(a=>a.id!==data.teacher&&workspace.staff[a.id]?.home?.includes(room)).map(a=>a.id).sort()};
        }
        await post(op,{overlap,teacher:data.teacher,home:values.getAll('home'),lead:values.getAll('lead').map(Number),previous:workspace.staff[data.teacher]});
        await refreshIfHere();
      } else if (op==='key') {
        await post(op,data);f.elements.key.value='';await refreshIfHere();
      } else if (op==='create') {
        const questions=reportQuestions.read(f);
        if (!f.reportValidity()) return;
        const steps=[...values.getAll('middle'),data.finalDue].map(deadline=>({deadline}));
        const {id}=await submitActivity(f,'school/create',{title:data.title,categories:values.getAll('categories'),day:data.day,subject:data.subject,guide:data.guide,
          grade:+data.grade,capacity:+data.capacity,mode:data.mode,closes:data.closes,steps,questions,fileMode:data.fileMode,wholeGrade:data.mode==='direct'&&!!state.wholeGrade,students:data.mode==='direct'?[...state.picked.keys()]:[]});
        if (state===current) {
          panel='programs';await refresh();
          if (state===current) {
            await loadProgram(id);
            if(state===current&&state.detail?.program.id===id){
              window.scrollTo(0,0);
              root.querySelector('h1')?.focus({preventScroll:true});
              notify(data.mode==='direct'?(state.detail.students.length?'활동을 개설하고 참여 학생에게 일정을 공개했습니다.':'활동을 개설했습니다. 참여 학생을 검색해 추가하세요.'):'신청을 받기 시작했습니다. 참여 명단을 확정하면 제출 일정이 공개됩니다.');
            }
          }
        }
      } else if (op==='add') {
        const program=state.detail.program.id;
        await post('participants',{program,action:'add',students:[...state.picked.keys()]});
        if (state===current) await loadProgram(program);
      } else if (op==='revise'||op==='review') {
        const {student,activity,version}=state.report.current;
        const payload={...data,activity,student,version,editToken:f.dataset.editToken};
        if (op==='revise') {
          const feedback=root.querySelector('[data-school=review] textarea')?.value;
          await post(op,payload);
          if (state===current) {
            await loadReport(activity,student);
            const target=root.querySelector('[data-school=review] textarea');
            if (feedback && target && state.report?.current.activity===activity && state.report?.current.student===student) target.value=feedback;
          }
        } else {
          const text=f.parentElement.querySelector('[data-school=revise]');
          if ([...text.querySelectorAll('textarea')].some(t=>t.value!==t.defaultValue)) throw Error('수정한 본문을 먼저 저장해 주세요.');
          if(trigger.value==='returned'&&!payload.feedback?.trim()){
            f.elements.feedback.focus();throw Error('보완할 내용을 학생에게 알려 주세요.');
          }
          await api('review',{...payload,status:trigger.value,finalReview:true});
          if (state===current) {
            if (state.detail) {
              await loadProgram(state.detail.program.id);
              if(state===current)root.querySelector('.review-next')?.scrollIntoView({block:'center'});
            } else await loadStudent(student);
            if(state===current)notify(trigger.value==='returned'?'학생에게 보완을 요청했습니다.':'보고서를 확정했습니다.');
            return;
          }
        }
      } else if (op==='section'||op==='observation') {
        return await state.editor.save(f);
      }
      if (current===state) notify('저장했습니다.');
    } catch(error) {if (msg) msg.textContent=error.message;failed(error);}
    finally {delete f.dataset.busy;if (trigger) trigger.disabled=false;}
  }
  return {roundPicker,checkSchedule,tabs,context,restore,courseReturn:()=>state.courseBack,syncRoster,preparePanel,installPanel:next=>{state=next;},adjacent,rememberSearch:v=>{state.search=v;},pickKind:kind=>{state.createKind=kind;},showWaiting:()=>{state.waiting=true;render();},reset,loadProgram,roleName,filterTeachers,description,heading,view,submit,change,action,lastDay,canLeave,firstRoster,input,loadUsage,hasEdits:()=>dirty()||!!root.querySelector('.annual-modal[open] textarea')?.value};
})();
