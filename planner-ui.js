'use strict';

const plannerUI=(()=>{
  let month='',day='',onlyUnread=false,polling=false,lastChecked=0,timer,changes;
  function reset() { month=''; day=''; onlyUnread=false; lastChecked=0; }
  const teacher=()=>workspace.user.role==='teacher';
  const pad=n=>String(n).padStart(2,'0');
  const dateName=d=>Number(d.slice(5,7))+'월 '+Number(d.slice(8,10))+'일';
  const weekday=d=>'일월화수목금토'[new Date(d.slice(0,10)+'T00:00:00Z').getUTCDay()];
  const today=()=>workspace.planner.now.slice(0,10);
  const visible=r=>!workspace.planner.hideDone||!r.done;
  const complete=r=>['submitted','approved'].includes(r?.status);
  const allNotices=planner=>[...(planner.corrections||[]),...planner.rows];
  function bell() {
    const n=workspace.planner.unread;
    return `<button type="button" class="plan-bell" data-panel="notices" aria-label="알림, 읽지 않은 알림 ${n}개" title="알림">${icons.bell}<span>알림</span>${n?`<b>${n>99?'99+':n}</b>`:''}</button>`;
  }
  const undated=(plan=workspace.planner)=> (plan.classwork||[]).map(r=>({...r,done:complete(r),deadline:'',label:'학급 활동'}));
  function hideControl() {
    if (teacher()) return '';
    const n=panel==='calendar'?[...workspace.planner.rows,...undated()].filter(r=>r.done).length:workspace.records.filter(complete).length;
    const title=workspace.planner.hideDone?'제출 완료 다시 보기':'제출 완료 숨기기';
    return `<button type="button" class="plan-filter" data-plan="hide" aria-pressed="${workspace.planner.hideDone}"><span>${icons.check}</span>${title}${n?' ('+n+')':''}</button>`;
  }
  const writableAt=(r,now)=>!r.done&&(r.revise||!r.deadline||r.deadline>=now);
  const writable=r=>writableAt(r,workspace.planner.now);
  // Use the same personal, confirmed schedule as the calendar. An expired
  // intermediate round must not obscure an open final round or a return.
  const actionText=r=>r.done?'제출 내역 보기':r.revise?'보완하기':!writable(r)?'마감 내역 보기':r.status==='draft'?'이어서 작성':'작성하기';
  function roundAction(program) {
    const rows=workspace.planner.rows.filter(r=>r.program===program);
    const r=rows.find(writable)||rows.find(r=>r.done)||rows[0];
    return r&&{activity:r.activity,label:r.label,action:actionText(r)};
  }
  const nextRound=program=>roundAction(program)?.activity||'';
  function activityOrder() {
    const {rows,corrections=[]}=workspace.planner;
    const ranked=[...rows.filter(writable),...corrections,...undated().filter(writable),...rows.filter(r=>!writable(r))];
    const order=new Map(ranked.map((r,i)=>[r.activity,i]));
    const records=new Map(workspace.records.map(r=>[r.activity,r]));
    return workspace.activities.filter(a=>!workspace.planner.hideDone||!complete(records.get(a.id))||a.id===selected)
      .sort((a,b)=>Number(complete(records.get(a.id)))-Number(complete(records.get(b.id)))||
        (order.get(a.id)??Infinity)-(order.get(b.id)??Infinity));
  }
  function tone(r) {
    if (r.done) return 'done';
    if (r.revise || r.phase==='today'||r.phase==='tomorrow') return 'urgent';
    return r.phase==='past'?'past':'open';
  }
  function stamp(r) {
    if (r.done) return '제출 완료';
    if (r.revise) return '보완 요청';
    if (r.phase==='past') return '기한 경과';
    if (!r.deadline) return r.status==='draft'?'임시 저장':'작성 전';
    const days=(Date.parse(r.deadline.slice(0,10))-Date.parse(today()))/86400000;
    return days===0?'오늘 마감':days===1?'내일 마감':'D−'+days;
  }
  function row(r,notice=false) {
    const date=r.deadline.slice(0,10);
    const classTask=!r.deadline&&!r.revise;
    const detail=teacher()?r.recruiting?'시작 전 · 학생에게 비공개':'제출 '+r.received+'/'+r.total+'명'+(r.waiting?' · 검토 대기 '+r.waiting+'건':''):
      r.done?(r.status==='approved'?'교사 확정':'검토 대기'):r.status==='draft'&&!classTask?'임시 저장':r.revise?'다시 제출 가능':'';
    return `<button type="button" class="plan-row ${notice&&r.unread?'unread':''}" data-plan="${classTask?'classwork':'open'}" data-id="${h(r.activity)}">
      <span class="plan-info"><span class="plan-time"><strong class="plan-status ${tone(r)}">${h(notice?r.notice:stamp(r))}</strong>
      ${r.deadline?`<time datetime="${h(r.deadline)}">${dateName(date)} (${weekday(date)}) ${h(r.deadline.slice(11))}</time>`:'<span>기한 없음</span>'}${notice&&r.unread?'<span class="plan-new">안 읽음</span>':''}</span>
      <b>${h(r.title)}</b><small>${h(r.label)}${detail?' · '+h(detail):''}</small></span>
      <span class="plan-go">${teacher()?r.recruiting?'명단 조정':'제출 현황':actionText(r)} <i aria-hidden="true">›</i></span></button>`;
  }
  function list(rows,notice=false) {
    if (rows.length) return rows.map(r=>row(r,notice)).join('');
    let text=notice?(onlyUnread?'읽지 않은 알림이 없습니다.':'새 활동과 제출 기한을 여기에 알려 드립니다.'):
      day?'이 날짜에는 표시할 제출 일정이 없습니다.':
      workspace.planner.rows.length?'완료한 일정을 숨겼습니다. ‘제출 완료 다시 보기’를 눌러 확인하세요.':
      workspace.planner.corrections?.length?'기한이 정해진 보고서는 없습니다. 위의 보완 요청을 확인하세요.':
      teacher()?'활동을 개설하면 중간·최종 보고 기한이 표시됩니다.':'활동 참여가 확정되면 중간·최종 보고 기한이 표시됩니다.';
    return `<div class="plan-empty">${notice?icons.bell:icons.calendar}<p>${text}</p>${notice||day||!teacher()||workspace.planner.rows.length?'':`<button type="button" class="btn btn-outline" data-panel="create">일반 활동 개설</button>`}</div>`;
  }
  // Both entry points follow the server's personal calendar order. Date
  // filters apply to the calendar only, never to a just-submitted report.
  function nextWork(plan,date='',exclude='') {
    const ready=r=>r.activity!==exclude&&writableAt(r,plan.now);
    const first=plan.rows.find(r=>(!date||r.deadline.slice(0,10)===date)&&ready(r));
    const correction=!first&&!date&&plan.corrections?.find(ready);
    const classTask=!first&&!date&&!correction&&undated(plan).find(ready);
    return {first,correction,classTask,task:first||correction||classTask};
  }
  function afterSubmission(activity) {
    const {task,correction,classTask}=nextWork(workspace.planner,'',activity);
    if(!task)return '';
    const label=task.revise||correction?'다음 보고서 보완':task.status==='draft'?'다음 보고서 이어 쓰기':'다음 보고서 작성';
    const due=task.deadline&&!task.revise?' · '+dateName(task.deadline)+' '+task.deadline.slice(11)+'까지':'';
    return `<div class="report-next"><span>${h(task.title)} · ${h(task.label+due)}</span>
      <button type="button" class="btn btn-primary" data-plan="${classTask?'classwork':'open'}" data-id="${h(task.activity)}">${label}</button></div>`;
  }
  function calendar() {
    const rows=workspace.planner.rows.filter(visible);
    if (!month) month=(rows.find(r=>r.deadline>=workspace.planner.now&&!r.done)?.deadline||rows[0]?.deadline||today()).slice(0,7);
    const [y,m]=month.split('-').map(Number);
    const start=new Date(Date.UTC(y,m-1,1)).getUTCDay(), end=new Date(Date.UTC(y,m,0)).getUTCDate();
    const byDate=new Map();
    for (const r of rows) {
      const key=r.deadline.slice(0,10);
      if (!byDate.has(key)) byDate.set(key,[]);
      byDate.get(key).push(r);
    }
    const cells=Array.from({length:end},(_,i)=>{
      const d=month+'-'+pad(i+1),items=byDate.get(d)||[];
      const marks=[...new Set(items.map(tone))];
      return `<button type="button" data-plan="date" data-id="${d}" aria-pressed="${day===d}" ${d===today()?'aria-current="date"':''}
        aria-label="${dateName(d)} ${weekday(d)}요일, 제출 일정 ${items.length}건" title="${items.length?'제출 일정 '+items.length+'건':'일정 없음'}">
        ${i+1}<span>${marks.map(t=>`<i class="${t}"></i>`).join('')}</span></button>`;
    }).join('');
    const filtered=day?byDate.get(day)||[]:rows;
    const tasks=undated(),classwork=tasks.filter(visible);
    const onlyClass=!day&&!workspace.planner.rows.length&&tasks.length>0;
    const options=[['open','제출 기한'],['urgent','임박'+(teacher()?'':' · 보완')],['past','경과'],...teacher()?[]:[['done','완료']]];
    const {first,correction,classTask}=nextWork(workspace.planner,day);
    const corrections=workspace.planner.corrections||[];
    const pending=workspace.planner.pending||0;
    const empty=!day&&!first&&!classTask&&!correction&&!workspace.planner.rows.length&&!tasks.length;
    const classDraft=classTask?.status==='draft';
    const due=first&&(first.revise?'보완 요청 · 다시 제출 가능':
      stamp(first)+' · '+dateName(first.deadline)+' '+first.deadline.slice(11)+'까지');
    const summary=day?dateName(day)+' 작성할 보고서가 없습니다':empty?
      (pending?'선생님이 명단을 확정하면 여기에 제출 일정이 표시됩니다.':'지금 제출할 보고서가 없습니다'):
      workspace.planner.rows.some(r=>!r.done)?'남은 보고서의 기한이 지났습니다':onlyClass?'학급 활동을 모두 제출했습니다':'기한이 있는 보고서를 모두 제출했습니다';
    return `${teacher()?'':`<div class="next-work"><div><small>${first?h(due):correction?'학급 활동 · 보완 요청':classTask?'학급 활동 · 기한 없음':day?'선택한 날짜':empty&&pending?'신청 완료':'나의 제출 일정'}</small>
      <b>${first?h(first.title+' · '+first.label):correction?h(correction.title):classTask?h(classTask.title):h(summary)}</b></div>
      ${first?`<button class="btn btn-primary" data-plan="open" data-id="${h(first.activity)}">${first.revise?'보완하기':first.status==='draft'?'이어서 작성':'바로 작성'}</button>`:
        correction?`<button class="btn btn-primary" data-plan="open" data-id="${h(correction.activity)}">보완하기</button>`:
        classTask?`<button class="btn btn-primary" data-plan="classwork" data-id="${h(classTask.activity)}">${classDraft?'이어서 작성':'학급 활동 작성'}</button>`:''}
      <button class="btn ${empty?'btn-primary':'btn-outline'}" data-panel="discover">${pending?'신청 결과 · 확정 대기 '+pending+'건':empty?'신청할 활동 찾기':'활동 신청 · 결과'}</button></div>`}
      ${corrections.length?`<section class="panel plan-list"><h2>학급 활동 보완 요청 ${corrections.length}건</h2>${list(corrections,true)}</section>`:''}
      <div class="plan-layout"><section class="panel plan-month" aria-label="월별 제출 일정">
      <div class="plan-head"><h2>${y}년 ${m}월</h2><div class="plan-move">
        <button type="button" data-plan="prev" aria-label="이전 달">‹</button><button type="button" data-plan="today">오늘</button>
        <button type="button" data-plan="next" aria-label="다음 달">›</button></div></div>
      <div class="plan-grid">${[...'일월화수목금토'].map(s=>'<span>'+s+'</span>').join('')}${'<i></i>'.repeat(start)}${cells}</div>
      <div class="plan-key">${options.map(([c,t])=>`<span><i class="${c}"></i>${t}</span>`).join('')}</div>
      <p>날짜를 누르면 그날의 제출 일정을 볼 수 있습니다.</p>
      ${classwork.length?`<div class="plan-class"><button type="button" class="plan-link" data-plan="undated">기한 없는 학급 활동 ${classwork.length}개 보기 ›</button></div>`:''}</section>
      <div class="plan-results" data-schedule>
      ${onlyClass?'':`<section class="panel plan-list"><div class="plan-head"><h2 tabindex="-1">${day?dateName(day)+' ('+weekday(day)+')':'전체 제출 일정'} <em>${filtered.length}</em></h2>
      ${day?'<button type="button" class="plan-link" data-plan="all">전체 일정 보기</button>':hideControl()}</div>
      ${day&&!teacher()?'<div class="plan-extra">'+hideControl()+'</div>':''}
      ${list(filtered)}</section>`}
      ${!day&&(classwork.length||onlyClass)?`<section class="panel plan-list" data-undated><div class="plan-head"><h2 tabindex="-1">기한 없는 학급 활동 <em>${classwork.length}</em></h2>${onlyClass?hideControl():''}</div>
      ${classwork.length?list(classwork):'<p class="plan-empty">제출한 활동을 숨겼습니다. ‘제출 완료 다시 보기’를 눌러 확인하세요.</p>'}</section>`:''}
      </div></div>`;
  }
  function notices() {
    const {unread}=workspace.planner;
    const alerts=allNotices(workspace.planner).filter(r=>r.notice&&(!onlyUnread||r.unread)).sort((a,b)=>Number(b.unread)-Number(a.unread));
    return `<section class="panel plan-list"><div class="plan-head"><div class="plan-switch">
      <button type="button" data-plan="all-notices" aria-pressed="${!onlyUnread}">전체</button>
      <button type="button" data-plan="unread" aria-pressed="${onlyUnread}">안 읽음 ${unread}</button></div>
      <button type="button" class="plan-link" data-plan="read" ${unread?'':'disabled'}>모두 읽음</button></div>${list(alerts,true)}</section>`;
  }
  function subject(name) {
    return `<div class="plan-field"><input aria-label="담당 교과목 이름" name="subject" maxlength="80" required value="${h(name)}">
      <button type="button" class="btn btn-outline" data-plan="remove-subject">제거</button></div>`;
  }
  function profile() {
    const {user,profile,subjects,rooms}=workspace;
    const admin=user.role==='admin';
    const info=admin?['관리자']:teacher()?[schoolUI.roleName(),rooms.join(', ')]:[rooms[0],profile.number?profile.number+'번':''];
    return `<div class="plan-account"><div><section class="panel journal-panel"><h2>내 정보</h2>
      <dl>${[['로그인 아이디',user.id],['이름',user.name],[admin?'권한':teacher()?'역할 · 담당 반':'학급 · 번호',info.filter(Boolean).join(' · ')]].map(([k,v])=>`<div><dt>${k}</dt><dd>${h(v||'미배정')}</dd></div>`).join('')}</dl>
      ${admin?'':'<p>이름과 학급, 권한을 바꾸려면 관리자에게 문의하세요.</p>'}</section>
      <form class="panel journal-panel" data-plan-form="password"><h2>비밀번호 변경</h2>
        <p>변경하면 모든 기기에서 로그아웃됩니다.</p>
        ${[['current','현재 비밀번호'],['password','새 비밀번호 (8자 이상)'],['confirm','새 비밀번호 확인']].map(([name,label])=>`<label>${label}<input type="password" name="${name}" required minlength="8" maxlength="256" autocomplete="${name==='current'?'current-password':'new-password'}"></label>`).join('')}
        <button class="btn btn-primary">비밀번호 변경</button><p class="form-message" role="status"></p></form></div>
      ${admin?'':teacher()?`<div>${workspace.hasCourses||workspace.roles.home.length||workspace.ai.personal?'<section class="panel journal-panel"><h2>내 AI 설정</h2><p>학교 공용 키를 확인하거나 개인 키를 관리하세요.</p><button type="button" class="btn btn-outline" data-panel="ai">AI 연결 설정</button></section>':''}<form class="panel journal-panel" data-plan-form="subjects"><h2>담당 교과목</h2>
        <p>교과목을 선택하거나 직접 입력하세요. 기존 활동의 과목은 바뀌지 않습니다.</p>
        <div class="plan-field"><select aria-label="학교 교과목 선택" name="pick"><option value="">직접 입력</option>${profile.choices.map(name=>`<option>${h(name)}</option>`).join('')}</select>
        <button type="button" class="btn btn-outline" data-plan="add-subject">과목 추가</button></div>
        <div data-subjects>${subjects.map(subject).join('')}</div><button class="btn btn-primary">교과목 저장</button>
        <p class="form-message" role="status"></p></form>${trash()}</div>`:
        `<section class="panel journal-panel"><h2>제출 일정 표시</h2><p>완료한 보고서를 캘린더와 작성 목록에서만 숨깁니다. 보완 요청이 오면 다시 표시됩니다.</p>${hideControl()}</section>`}</div>`;
  }
  function trash() {
    const items=workspace.profile.trash;
    return `<section class="panel journal-panel" data-plan-trash><h2>활동 휴지통 · ${items.length}개</h2>
      <p>복원하면 명단과 제출 내용, 첨부파일이 원래 기한 그대로 돌아옵니다.</p>
      ${items.map((r,i)=>`<div class="plan-trash"><span><b>${h(r.title)}</b><small>${r.kind==='program'?'운영 활동':'학급 활동'} · ${h(r.day)}</small></span>
        <button type="button" class="btn btn-outline" data-plan="restore" data-id="${i}">복원</button></div>`).join('')||'<p>삭제한 활동이 없습니다.</p>'}</section>`;
  }
  function removeButton(a,kind) {
    if (a.inherited||a.owner!==workspace.user.id) return '';
    return `<button class="plan-delete" type="button" data-plan="trash" data-id="${h(a.id)}" data-kind="${kind}" data-title="${h(a.title)}">${icons.trash}활동 삭제</button>`;
  }
  const post=(name,data)=>api('school/'+name,data);
  async function read(rows) {
    const tokens=rows.filter(r=>r.unread).map(r=>r.token);
    for (let i=0;i<tokens.length;i+=1000) await post('read-notices',{tokens:tokens.slice(i,i+1000)});
  }
  async function action(b) {
    const {plan:op,id,kind}=b.dataset;
    const epoch=sessionEpoch;
    if (op==='add-subject'||op==='remove-subject') {
      const f=b.form;
      if (op==='remove-subject') b.closest('.plan-field').remove();
      else {
        const name=f.elements.pick.value;
        const existing=[...f.querySelectorAll('input[name=subject]')].find(el=>el.value.trim()===name);
        if (existing) {existing.focus();return notify(name?'이미 추가된 과목입니다.':'과목 이름을 입력해 주세요.');}
        const group=f.querySelector('[data-subjects]');
        group.insertAdjacentHTML('beforeend',subject(name)); group.lastElementChild.querySelector('input').focus();
        f.elements.pick.value='';
      }
      f.dataset.homeEdit='true';return;
    }
    if (['restore','trash','hide'].includes(op)&&!schoolUI.canLeave()) return;
    b.disabled=true;
    try {
      if (op==='trash') {
        if (!confirm('「'+b.dataset.title+'」 활동을 휴지통으로 옮길까요?\n학생 일정과 제출 화면, 연간 활동 및 통계에서 제외됩니다. 보고서와 첨부파일은 보관되며 내 계정에서 복원할 수 있습니다.')) return;
        await post('trash',{kind,id});
        if (epoch!==sessionEpoch) return;
        schoolUI.reset();selected='';await refresh();notify('내 계정의 활동 휴지통으로 옮겼습니다.');return;
      }
      if (op==='restore') {
        const item=workspace.profile.trash[+id];
        if (!confirm('「'+item.title+'」 활동을 원래 기한으로 복원할까요?')) return;
        await post('restore',{id:item.id,kind:item.kind,removed:item.removed});
        if (epoch===sessionEpoch) {await refresh();notify('활동을 복원했습니다.');}return;
      }
      if (op==='hide') {
        await post('hide-done',{hide:!workspace.planner.hideDone});
        if (epoch===sessionEpoch) {selected='';await refresh();}return;
      }
      if (op==='read') {await read(allNotices(workspace.planner));if(epoch===sessionEpoch) await refresh();return;}
      if (op==='open'||op==='classwork') {
        // A suggested task is a shortcut to the current queue. A row picked
        // explicitly by the student must always stay bound to that exact report.
        const suggested=!teacher()&&b.closest?.('.report-next,.next-work');
        const classwork=op==='classwork'&&!teacher();
        const item=allNotices(workspace.planner).find(r=>r.activity===id);
        if (!suggested&&!item&&!classwork) return notify('일정이 바뀌었습니다. 새로고침 후 다시 확인해 주세요.');
        await loadMenu(teacher()?'programs':'activities');
        if(epoch!==sessionEpoch||!b.isConnected)return;
        if(!suggested&&!classwork)await read([item]);
        if (epoch!==sessionEpoch||!b.isConnected) return;
        const latest=await api('workspace');
        if (epoch!==sessionEpoch||!b.isConnected) return;
        if(latest.accessStamp!==workspace.accessStamp)return login();
        if (latest.passwordChangeRequired) {workspace=latest;return render();}
        let target=id;
        if(suggested){
          const date=panel==='calendar'?day:'';
          const {task}=nextWork(latest.planner,date);
          if(!task||!latest.activities.some(a=>a.id===task.activity)){
            workspace=latest;selected='';panel='calendar';schoolUI.reset();
            if(!date)reset();
            render();window.scrollTo(0,0);
            return notify(task?'일정이 변경되어 캘린더를 다시 불러왔습니다.':
              date?'선택한 날짜에 작성할 보고서가 없습니다.':'지금 작성할 보고서가 없습니다.');
          }
          target=task.activity;
          if(task.unread){
            await read([task]);
            if(epoch!==sessionEpoch||!b.isConnected)return;
            task.unread=false;latest.planner.unread--;
          }
        }
        const exists=suggested|| (classwork?latest.activities.some(a=>a.id===id&&!a.program&&latest.rooms.includes(a.room)):allNotices(latest.planner).some(r=>r.activity===id));
        if (!exists&&panel==='discover') {
          latest.discovery=await api('school/discover');
          if(epoch!==sessionEpoch||!b.isConnected)return;
        }
        workspace=latest;
        if (!exists) {render();return notify('일정이 바뀌었습니다. 목록을 다시 확인해 주세요.');}
        schoolUI.reset();studentFilter='';window.scrollTo(0,0);
        if (teacher()) {panel='programs';render();await schoolUI.loadProgram(item.program,id);root.querySelector('.plan-focus')?.scrollIntoView({block:'nearest',inline:'center'});}
        else {
          panel='activities';selected=target;render();focusActivity();
          if(target!==id)notify('제출 현황이나 기한이 바뀌어 지금 작성할 다음 보고서를 열었습니다.');
        }
        return;
      }
      if (op==='unread'||op==='all-notices') onlyUnread=op==='unread';
      if (op==='date') day=day===id?'':id;
      if (op==='all'||op==='undated') day='';
      if (op==='today') {day=today();month=day.slice(0,7);}
      if (op==='next'||op==='prev') {
        const [y,m]=month.split('-').map(Number);
        const target=new Date(Date.UTC(y,m-1+(op==='next'?1:-1),1)).toISOString().slice(0,7);
        if (target<'2000-01'||target>'2199-12') return;
        month=target;day='';
      }
      render();
      if (op==='undated'||(['date','today','all'].includes(op)&&matchMedia('(max-width: 900px)').matches)) {
        const target=root.querySelector(op==='undated'?'[data-undated]':'[data-schedule]');
        target?.querySelector('h2')?.focus({preventScroll:true});
        target?.scrollIntoView({block:'start'});
      }
    } finally {b.disabled=false;}
  }
  async function submit(f) {
    if (f.dataset.busy) return;
    const data=new FormData(f),msg=f.querySelector('.form-message'),epoch=sessionEpoch;
    f.dataset.busy='1'; msg.textContent='';
    const buttons=f.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);
    try {
      if (f.dataset.planForm==='password') {
        if (data.get('password')!==data.get('confirm')) throw Error('새 비밀번호가 일치하지 않습니다.');
        await api('change-password',{current:data.get('current'),password:data.get('password')});
        if (epoch!==sessionEpoch) return;
        sessionChanges?.postMessage('logout');login();notify('비밀번호를 변경했습니다. 다시 로그인하세요.');
      } else {
        const subjects=data.getAll('subject').map(s=>s.trim());
        if (new Set(subjects).size!==subjects.length) throw Error('중복된 교과목을 확인하세요.');
        await post('my-subjects',{subjects,previous:workspace.subjects});
        if (epoch!==sessionEpoch) return;
        delete f.dataset.homeEdit;
        await refresh();notify('담당 교과목을 저장했습니다.');
      }
    } catch (e) {msg.textContent=e.message;failed(e);}
    finally {delete f.dataset.busy;buttons.forEach(b=>b.disabled=false);}
  }
  function syncSuggestion(){
    const note=root.querySelector('.report-followup[data-after]');
    if(!note)return;
    const before=note.querySelector('.report-next'),back=note.querySelector('[data-panel="calendar"]');
    if(before?.querySelector('button:disabled'))return;
    const updated=afterSubmission(note.dataset.after);
    if((before?.outerHTML||'')===updated)return;
    const focused=before?.contains(document.activeElement);
    before?.remove();
    if(updated)back.insertAdjacentHTML('beforebegin',updated);
    if(focused)(note.querySelector('.report-next button')||back).focus({preventScroll:true});
  }
  // Poll the compact schedule only. Never replace a form during editing.
  async function poll() {
    if (polling||document.hidden||!workspace?.planner||Date.now()-lastChecked<30000||issuing) return;
    const view=workspace,epoch=sessionEpoch;
    lastChecked=Date.now();polling=true;
    try {
      const data=await api('school/planner',null,15000);
      if (view!==workspace||epoch!==sessionEpoch) return;
      if (data.account!==workspace.user.id) return login();
      const changed=JSON.stringify(data.classwork)!==JSON.stringify(view.planner.classwork)||JSON.stringify(allNotices(data))!==JSON.stringify(allNotices(view.planner))||data.pending!==view.planner.pending||data.hideDone!==view.planner.hideDone||view.planner.now.slice(0,10)!==data.now.slice(0,10);
      if (changed) {
        // A selection becomes visible only after launch. Do not replace a
        // different screen or interrupt an application still being posted.
        const discover=panel==='discover';
        if(discover&&root.querySelector('[data-do="apply"]:disabled'))return;
        const programs=plan=>JSON.stringify([...new Set(plan.rows.map(r=>r.program))].sort());
        if (discover&&(data.pending!==view.planner.pending||programs(data)!==programs(view.planner))) {
          const results=await api('school/discover');
          if(view!==workspace||epoch!==sessionEpoch||panel!=='discover'||root.querySelector('[data-do="apply"]:disabled'))return;
          view.discovery=results;
        }
        view.planner=data;view.pending=data.pending;
        if (panel==='calendar'||panel==='notices'||discover) render();
        else {
          const btn=root.querySelector('.plan-bell');if (btn) btn.outerHTML=bell();
          if(panel==='activities'&&!teacher())syncSuggestion();
        }
      }
    } catch (e) {if (e.status===401&&epoch===sessionEpoch) login();}
    finally {polling=false;}
  }
  function start() {
    if(timer)return;
    timer=setInterval(poll,60000);
    document.addEventListener('visibilitychange',poll);
    // Only an invalidation signal crosses tabs. The authenticated planner
    // remains authoritative and a hidden tab checks on return.
    if(typeof BroadcastChannel==='function'&&typeof location!=='undefined'){
      changes=new BroadcastChannel('report-schedule:'+location.pathname);
      changes.onmessage=e=>{
        if(e.data!=='submitted'||workspace?.user.role!=='student')return;
        lastChecked=0;
        if(panel==='calendar'||panel==='notices'||root.querySelector('.report-followup[data-after]'))poll();
      };
    }
  }
  function view(id) {
    if (id==='calendar') return calendar();
    if (id==='notices') return notices();
    if (id==='profile') return profile();
    return '';
  }
  return {submitted:()=>changes?.postMessage('submitted'),view,bell,afterSubmission,activityOrder,nextRound,roundAction,hideControl,removeButton,submit,action,start,reset,complete};
})();
