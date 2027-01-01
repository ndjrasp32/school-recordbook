'use strict';

let selected = '';
let studentFilter = '';
let editingAccount = '';
let panel = '';
const states = { missing: '미입력', draft: '작성 중', submitted: '검토 대기', returned: '보완 요청', revising: '보완 중', approved: '확정' };


window.addEventListener('beforeunload',event=>{
  if(workspace&&schoolUI.hasEdits()) {event.preventDefault();event.returnValue=true;}
});
let sessionTimer,sessionDeadline=0,sessionEpoch=0;
// Keep student data hidden immediately. Only the explanation is delayed.
const guard=document.createElement('dialog');
guard.id='rights-guard';
guard.setAttribute('aria-label','접근 권한 확인');
guard.innerHTML='<div class="rights-progress" aria-hidden="true"></div><p role="status"></p><button type="button" id="rights-retry" class="btn btn-primary" hidden>다시 확인</button>';
guard.addEventListener('cancel',event=>event.preventDefault());
document.body.append(guard);
const accessNote=guard.querySelector('p'), retryAccess=guard.querySelector('button');
let checking=null,noticeTimer;
function resetNotice() {
  clearTimeout(noticeTimer);
  accessNote.textContent='';
  retryAccess.hidden=true;
}
function conceal() {
  if(!workspace?.accessStamp||guard.open) return;
  guard.showModal();
  document.documentElement.classList.add('rights-check');
}
function reveal() {
  resetNotice();
  document.documentElement.classList.remove('rights-check');
  if(guard.open) guard.close();
}
function cancelCheck() {
  checking?.abort();
  checking=null;
  resetNotice();
}
async function checkAccess(mask=false) {
  if(!workspace?.accessStamp||document.hidden) return;
  // A poll started before returning to this tab cannot unlock it.
  if(mask&&!guard.open) {
    cancelCheck();
    conceal();
  }
  if(checking) return;
  // The next background check is due 30 seconds from this request, never
  // immediately after a fresh foreground check. A tab return always checks.
  if(mask) scheduleAccessPoll();
  const request=new AbortController();
  checking=request;
  const timeout=setTimeout(()=>request.abort(),7000);
  if(guard.open) {
    resetNotice();
    noticeTimer=setTimeout(()=>{accessNote.textContent='접근 권한을 확인하고 있습니다.';},2000);
  }
  try {
    const state=await requestApi('access-state',null,{cache:'no-store',signal:request.signal});
    if(checking!==request||document.hidden||!workspace) return;
    checkSessionTime();
    if(checking!==request) return;
    if(request.signal.aborted) throw new Error('권한 확인 시간 초과');
    if(state.stamp!==workspace.accessStamp||state.rosterStamp!==workspace.rosterStamp) {
      conceal();
      const prior=workspace;
      if(prior.user.role!=='teacher'){login();notify('계정 정보가 변경됐습니다. 다시 로그인하세요.');return;}
      const valid=()=>checking===request&&!document.hidden&&workspace===prior&&!request.signal.aborted;
      if(state.stamp===prior.accessStamp){
        const fresh=await requestApi('workspace',null,{cache:'no-store',signal:request.signal});
        if(checking!==request||document.hidden)return;
        if(valid()&&fresh.accessStamp===prior.accessStamp&&!fresh.passwordChangeRequired&&
            await schoolUI.syncRoster(fresh,valid)){
          if(checking===request&&!document.hidden){reveal();notify('변경된 학생 명단을 반영했습니다.');}
          return;
        }
      }
      if(checking!==request||document.hidden)return;
      if(request.signal.aborted)throw new Error('권한 확인 시간 초과');
      // Remove the former student's details before reloading a valid session.
      login(true);
      const epoch=sessionEpoch;
      try{
        await refresh(true);
        if(epoch===sessionEpoch&&workspace)notify('담당 범위나 학생 명단이 변경되어 시작 화면을 다시 열었습니다.');
      }catch{
        if(epoch===sessionEpoch){login();notify('담당 범위를 다시 확인하려면 로그인하세요.');}
      }
      return;
    }
    if(guard.open) reveal();
  } catch(error) {
    if(checking!==request||!workspace) return;
    if(error.status===401||error.status===403) {login();return;}
    if(guard.open) {
      clearTimeout(noticeTimer);
      accessNote.textContent='연결이 지연되고 있어요. 인터넷 연결을 확인해 주세요.';
      retryAccess.hidden=false;
    }
  } finally {
    clearTimeout(timeout);
    if(checking===request) checking=null;
  }
}
retryAccess.onclick=()=>checkAccess(true);
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) {
    cancelCheck();
    conceal();
  } else {
    checkSessionTime();
    checkAccess(true);
  }
});
window.addEventListener('focus',()=>{
  checkSessionTime();
  checkAccess(true);
});
let accessPoll;
function scheduleAccessPoll() {
  clearInterval(accessPoll);
  accessPoll=setInterval(()=>checkAccess(false),30000);
}
scheduleAccessPoll();
function checkSessionTime(){
  if (workspace&&sessionDeadline&&Date.now()>=sessionDeadline) {
    login();
    notify('로그인 시간이 만료되었습니다. 다시 로그인하세요.');
  }
}
function login(reloading=false) {
  sessionEpoch++;
  if(typeof plannerUI!=='undefined')plannerUI.reset();
  sessionDeadline=0;
  clearTimeout(sessionTimer);
  document.querySelector('#modal-root').replaceChildren();
  document.querySelector('#toast').classList.remove('show');
  document.querySelector('#toast').textContent='';
  workspace = null;accountSummary=null;
  cancelCheck();
  document.querySelectorAll('body > dialog.q-modal').forEach(dialog=>dialog.remove());
  reveal();
  issuedCredentials = []; resetTarget = ''; accountQuery = ''; accountOrder = 'class'; accountRole = ''; accountPage = 0;
  editingAccount = '';
  selected = '';
  studentFilter = '';reportFilter=null;
  panel = '';
  schoolUI.reset();
  if(reloading===true)root.replaceChildren();else showSignIn();
}

function tag(status = 'missing') {
  const color = { approved: 'tag-green', submitted: 'tag-blue', returned: 'tag-orange', revising: 'tag-orange', draft: 'tag-gray' }[status] || 'tag-gray';
  return `<span class="tag ${color}">${states[status]}</span>`;
}

function textarea(name, label, value = '', readonly = false) {
  return `<div class="field"><label>${label}<textarea name="${name}" maxlength="4000" ${readonly ? 'readonly' : ''}>${h(value)}</textarea></label></div>`;
}

function categoryFields(options) {
  return `<fieldset class="category-fields"><legend>학생부 기록 영역 <small>복수 선택 가능</small></legend>
    <div>${options.filter(c=>c!=='교과세특').map(c=>`<label class="sch-chip"><input name="categories" type="checkbox" value="${h(c)}" ${c==='자율활동'?'checked':''}><span>${h(c==='행동특성 및 종합의견'?'행발':c)}</span></label>`).join('')}</div>
    <small>자율·진로·행발은 함께 선택할 수 있습니다. 담임이 학생별로 기록할 영역 한 곳을 정합니다. 교과세특 자료는 ‘내 수업 · 교과세특’에서 수합하세요.</small></fieldset>`;
}
function activityArea(a) {
  return [a.category, a.subject].filter(Boolean).map(h).join(' · ');
}

function activityLabel(a) {
  return `<small>${h(a.room)} · ${activityArea(a)} · ${a.deadline ? '마감 '+h(a.deadline.replace('T',' ')) : h(a.day)}</small><strong>${h(a.title)}</strong>`;
}

const pendingFiles = new WeakMap();

function fileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KB';
  return (bytes / (1024 * 1024)).toLocaleString('ko-KR',{maximumFractionDigits:1}) + ' MB';
}

function attachmentList(files, editable = false) {
  if (!files.length) return '';
  return '<ul class="assignment-list">' + files.map(file => `<li><a href="api/files/${h(file.id)}" download>${h(file.name)}</a>
    <small>${fileSize(file.size)}</small>${editable ? `<label><input type="checkbox" data-drop-file="${h(file.id)}"> 제외</label>` : ''}</li>`).join('') + '</ul>';
}

function attachmentField(files, locked, mode) {
  if (mode==='progress'||mode==='none') {
    const note=mode==='progress'?'진행하면서 바꾼 점과 새로 배운 내용을 글로 남겨 주세요. 중간 보고에는 파일을 첨부하지 않습니다.':'이 활동은 첨부파일 없이 글로만 제출합니다.';
    return `${files.length?attachmentList(files,!locked):''}${locked?'':`<p class="prompt-note">${note}</p><p class="form-message" role="status"></p>`}`;
  }
  if (locked && !files.length) return '';
  return `<fieldset class="assignment-field"><legend>${mode?'최종 보고서 파일 · '+(mode==='required'?'필수':'선택'):'과제물'}</legend>${attachmentList(files,!locked)}
    ${locked ? '' : `<label class="file-open btn btn-outline">＋ 파일 추가<input type="file" multiple id="assignment-picker" aria-describedby="assignment-help"></label>
      <small id="assignment-help">사진, PDF, HWP, HWPX 등 · 실행 파일과 스크립트 제외 · 파일당 최대 25MB · 최대 5개. 학생부 AI 작성에 본문을 활용하려면 PDF, HWPX 또는 UTF-8 TXT를 제출하세요. 파일을 첨부해도 필수 질문에는 답해야 합니다.</small>
      <ul class="assignment-list" data-pending-list></ul><p class="form-message" role="status"></p>`}</fieldset>`;
}

function renderPending(form, files) {
  pendingFiles.set(form,files);
  form.querySelector('[data-pending-list]').innerHTML = files.map(({file},i) => `<li>
    <span>${h(file.name)}</span><small>${fileSize(file.size)}</small>
    <button type="button" class="btn btn-outline" data-drop-pending="${i}" aria-label="${h(file.name)} 선택 취소">선택 취소</button></li>`).join('');
}

function retainedIds(form) {
  return [...form.querySelectorAll('[data-drop-file]:not(:checked)')].map(input => input.dataset.dropFile);
}

function selectFiles(input) {
  const form = input.form;
  const pending = pendingFiles.get(form) || [];
  const chosen = [...input.files];
  input.value = '';
  const message = form.querySelector('.form-message');
  const invalid = chosen.find(f => !f.size || f.size > workspace.fileLimits.maxBytes);
  if (invalid) { message.textContent = invalid.name + ' 파일은 1바이트 이상 25MB 이하로 선택해 주세요.'; return; }
  if (pending.length + retainedIds(form).length + chosen.length > workspace.fileLimits.maxFiles) {
    message.textContent = '과제물은 최대 5개입니다. 기존 파일을 제외하거나 선택을 줄여 주세요.';
    return;
  }
  renderPending(form, pending.concat(chosen.map(file => ({file,id:crypto.randomUUID()}))));
  message.textContent = chosen.length ? '저장하거나 제출하면 선택한 파일이 올라갑니다.' : '';
}

const pauseTransfer = ms => new Promise(resolve => setTimeout(resolve,ms));
function temporaryFailure(error) {
  return error instanceof TypeError || error.name === 'AbortError' ||
    [408,425,428,429,500,502,503,504].includes(error.status);
}

async function retryTransfer(error, attempts, message) {
  if (!temporaryFailure(error)) throw error;
  if (attempts > 7) throw new Error('연결이 불안정합니다. 이 화면에서 저장 또는 제출을 다시 누르면 이어서 처리합니다.');
  message.textContent = '연결을 다시 확인하고 있습니다. 화면을 닫지 마세요. (' + attempts + '/7)';
  await pauseTransfer(Math.min(12000, 750 * 2 ** (attempts-1)) + Math.random()*750);
}

async function uploadFile(item, activity, message) {
  const {file,id} = item;
  const meta = {id, activity, name:file.name, size:file.size, binary:true};
  let size = workspace.fileLimits.partBytes;
  let failures = 0;
  let receipt;
  message.textContent = file.name + ' · 전송 순서를 기다리고 있습니다.';
  while (!receipt?.sha256) {
    try {
      if (!receipt) {
        const start = await api('files/start',meta,35000);
        if (start.retryAfterMs) {
          message.textContent = file.name + ' · 다른 과제물이 전송 중입니다. 차례가 되면 자동으로 시작합니다.';
          await pauseTransfer(start.retryAfterMs + Math.random()*500);
          continue;
        }
        receipt = start;
        if (receipt.sha256) break;
      }
      const offset = receipt.offset;
      const end = Math.min(offset+size, file.size);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= file.size) throw new Error('전송 위치를 확인할 수 없습니다.');
      message.textContent = file.name + ' · 전송 중 ' + Math.floor(offset/file.size*100) + '%';
      const route = 'files/part?id=' + id + '&offset=' + offset;
      const sent = await api(route, file.slice(offset,end), 125000);
      if (!Number.isSafeInteger(sent.offset) || sent.offset < end || sent.offset > file.size) throw new Error('파일 전송 위치를 확인할 수 없습니다.');
      receipt = sent;
      failures = 0;
    } catch (error) {
      // A proxy may lose the reply after the server has committed the part. Resume from the server's receipt.
      receipt = null;
      if (error.status === 413 && size > workspace.fileLimits.chunkBytes) {
        size = workspace.fileLimits.chunkBytes;
        continue;
      }
      await retryTransfer(error,++failures,message);
    }
  }
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const expected = Array.from(new Uint8Array(digest),byte => byte.toString(16).padStart(2,'0')).join('');
  if (receipt.offset !== file.size || receipt.sha256 !== expected) {
    item.id = crypto.randomUUID();
    throw new Error('원본과 전송한 파일이 다릅니다. 다시 제출해 주세요.');
  }
}

async function uploadAssignments(form) {
  const ids = retainedIds(form);
  const files = pendingFiles.get(form) || [];
  if (files.length + ids.length > workspace.fileLimits.maxFiles) throw new Error('과제물은 활동당 최대 5개입니다.');
  const message = form.querySelector('.form-message');
  for (const item of files) {
    await uploadFile(item, form.dataset.activity, message);
    ids.push(item.id);
  }
  return ids;
}

async function saveReport(payload, message) {
  let failures = 0;
  const submitted = payload.status === 'submitted';
  const savedMessage = submitted ? '선생님께 제출했습니다.' : '임시 저장했습니다.';
  while (true) {
    message.textContent = submitted ? '제출 결과를 확인하고 있습니다.' : '임시 저장 중입니다.';
    try {
      workspace = await api('record', {...payload, returnWorkspace:true}, 35000);
      break;
    } catch (error) {
      await retryTransfer(error,++failures,message);
    }
  }
  if (submitted)plannerUI.submitted();
  if (submitted&&workspace.planner.hideDone) {
    selected='';panel='calendar';plannerUI.reset();render();window.scrollTo(0,0);
    root.querySelector('h1')?.focus({preventScroll:true});
  } else {render();focusActivity();}
  notify(savedMessage);
}

function reportHint(mode) {
  if(mode==='required')return '최종 보고서 파일을 꼭 첨부하세요. 아래 두 칸은 선택 사항입니다.';
  if(mode==='none'||mode==='progress')return '‘내가 한 일’과 ‘배운 점’을 모두 적어 주세요.';
  return '파일을 첨부하거나 ‘내가 한 일’과 ‘배운 점’을 모두 적어 주세요.';
}

// Match the server's file-or-text rule. A draft may be incomplete.
function missingReportField(data,mode,hasFiles){
  if(hasFiles)return;
  if(mode==='required')return ['assignment-picker','최종 보고서 파일을 한 개 이상 첨부하세요.'];
  if(!data.doing?.trim())return ['doing','내가 한 일을 적어 주세요.'];
  if(!data.learning?.trim())return ['learning','배운 점과 새롭게 알게 된 점을 적어 주세요.'];
}

function clearReportError(form){
  const invalid=form.querySelector('[aria-errormessage="report-error"]');
  invalid?.removeAttribute('aria-invalid');
  invalid?.removeAttribute('aria-errormessage');
  form.querySelector('.report-error')?.remove();
}

function write(a) {
  const r = workspace.records.find(row => row.activity === a.id);
  const previousRoom = !a.program && !workspace.rooms.includes(a.room);
  const closed=a.deadline && a.deadline<workspace.serverNow && r?.status!=='returned' && !(r?.status==='draft'&&r.reviewer);
  const correcting=previousRoom&&a.category!=='교과세특'&&r?.reviewer&&['returned','draft'].includes(r.status);
  const locked = a.former || a.rejoining || (previousRoom&&!correcting) || closed || ['approved','submitted'].includes(r?.status);
  return `<section class="panel journal-panel">
    <div class="form-title-row"><div><small>${h(a.room)} · ${h(a.teacher)} 선생님 · ${activityArea(a)}</small><h2>${h(a.title)}</h2></div>${plannerUI.complete(r)?'<span class="tag tag-green">제출 완료 · '+(r.status==='approved'?'교사 확정':'검토 대기')+'</span>':tag(r?.status)}</div>
    ${a.deadline ? '<p class="notice">제출 기한 '+h(a.deadline.replace('T',' '))+' (한국 시간)'+(closed?' · 마감':'')+'</p>' : ''}
    ${a.rejoining?'<p class="notice">재참여 대기 중입니다. 이전에 제출한 보고서와 첨부파일을 읽을 수 있습니다.</p>':a.former?'<p class="notice">이전 수업반에서 제출한 보고서입니다. 읽기만 가능합니다.</p>':''}
    ${correcting?'<p class="notice">이전 반에서 제출한 기록입니다. 선생님이 요청한 내용을 보완해 다시 제출하세요.</p>':previousRoom ? '<p class="notice">이전 반에서 작성한 기록입니다. 열람만 할 수 있습니다.</p>' : ''}
    <div class="prompt-note"><b>활동 안내</b><div class="journal-text">${h(a.guide)}</div></div>
    ${r?.feedback&&r.status!=='submitted'?`<div class="notice journal-text"><b>${r.status==='approved'?'교사 피드백':'보완 요청'}</b> ${h(r.feedback)}</div>`:''}
    ${r&&['submitted','approved'].includes(r.status)?requestHistory(r):''}
    ${locked?`<div class="report-followup"${plannerUI.complete(r)?` data-after="${h(a.id)}"`:''}><span>${plannerUI.complete(r)?r.status==='approved'?'선생님이 기록을 확정했습니다.':'제출이 끝났습니다. 선생님이 보완을 요청하면 알림에서 다시 작성할 수 있습니다.':closed?'기한이 지나 제출할 수 없습니다. 제출이 필요하면 담당 선생님께 문의하세요.':'이 기록은 읽기만 가능합니다.'}</span>
      ${plannerUI.complete(r)?plannerUI.afterSubmission(a.id):''}
      <button type="button" class="btn btn-outline" data-panel="calendar">제출 캘린더 보기</button></div>`:''}
    <form id="record" ${locked?'':'data-copy="report"'} data-pupil="${h(workspace.user.id)}" data-questions="${a.questionVersion||0}" data-entry="${h(a.id)}" data-version="${r?.version || 0}" data-activity="${h(a.id)}">
    ${locked?'':`<p class="report-tip">${r?.status==='draft'?'임시 저장한 내용입니다. 작성 후 제출 버튼을 눌러 주세요. ':''}${reportHint(a.fileMode)}</p>`}
    ${textarea('doing','내가 한 일',r?.doing,locked)}${textarea('learning','배운 점과 새롭게 알게 된 점',r?.learning,locked)}
    ${textarea('next','다음에 더 해보고 싶은 것 (선택)',r?.next,locked)}
    ${reportQuestions.fields(a.questions,r?.answers,locked)}
    ${attachmentField(r?.attachments || [], locked, a.fileMode)}
    ${locked?'':`<div class="footer-actions"><button name="status" value="draft" class="btn btn-outline">임시 저장</button><button name="status" value="submitted" class="btn btn-primary">${r?.reviewer?'보완 후 다시 제출':'교사에게 제출'}</button></div>`}
    </form></section>`;
}

let reportFilter=null;
function filterBar(activity){
  if(reportFilter?.id!==activity)reportFilter={id:activity,query:'',status:'all'};
  const options={all:'전체',missing:'미제출',returned:'보완 요청·진행 중',submitted:'검토 대기',approved:'확정'};
  return `<div class="submit-filter"><div class="flow-choices" role="group" aria-label="제출 상태">
    ${Object.entries(options).map(([id,label])=>`<button type="button" data-state-filter="${id}" aria-pressed="${reportFilter.status===id}">${label} <span>0</span></button>`).join('')}</div>
    <input type="search" value="${h(reportFilter.query)}" aria-label="참여 학생 찾기" placeholder="이름·학번·아이디" maxlength="80">
    <div class="filter-feedback"><span role="status"></span> <button type="button" class="ed-link" data-reset-filter>조건 해제</button></div></div>`;
}
function filterReports(){
  const bar=root.querySelector('.submit-filter');
  if(!bar||!reportFilter)return;
  const counts={all:0,missing:0,returned:0,submitted:0,approved:0};
  const q=reportFilter.query.trim().toLowerCase(),status=reportFilter.status;
  const rounds=[...root.querySelectorAll('.round-matrix [data-round-label]')];
  const remaining=new Map();
  const follow=rounds.length>1&&(status==='all'||status==='submitted');
  const active=q||status!=='all';
  let matches=0,first,waiting=0;
  for(const row of root.querySelectorAll('[data-submit-person]')){
    const cell=row.querySelector('td.current-round')||row;
    const raw=cell.dataset.submission;
    const state=raw==='revising'?'returned':['submitted','returned','approved'].includes(raw)?raw:'missing';
    const match=row.dataset.submitPerson.toLowerCase().includes(q);
    if(match){
      counts.all++;counts[state]++;
      if(follow)for(const other of row.querySelectorAll('td[data-submission="submitted"]:not(.current-round)')){
        const id=other.dataset.roundCol;
        if(!remaining.has(id))remaining.set(id,{cell:other,count:0});
        remaining.get(id).count++;
      }
    }
    row.hidden=!match||(status!=='all'&&status!==state);
    if(row.hidden)continue;
    matches++;
    if(state==='submitted'){waiting++;first??=cell;}
  }
  for(const b of bar.querySelectorAll('[data-state-filter]')){
    b.setAttribute('aria-pressed',String(status===b.dataset.stateFilter));
    b.querySelector('span').textContent=counts[b.dataset.stateFilter];
  }
  bar.querySelector('[role=status]').textContent=matches?matches+'명 표시':'조건에 맞는 학생이 없습니다.';
  bar.querySelector('[data-reset-filter]').hidden=!active;
  const review=root.querySelector('.review-next');
  if(review){
    const b=review.querySelector('[data-do=report]');
    if(b){
      // A different round is offered explicitly, only within the current student search.
      const nextRound=!first&&rounds.find(el=>remaining.has(el.dataset.round));
      const other=nextRound&&remaining.get(nextRound.dataset.round);
      const target=(first||other?.cell)?.querySelector('button[data-who]');
      b.hidden=!target;
      if(target){
        b.dataset.id=target.dataset.id;b.dataset.who=target.dataset.who;
        b.textContent=other?nextRound.dataset.roundLabel+' · '+other.count+'건 검토하기':
          '다음 보고서 검토 · 이 회차 '+waiting+'건 남음';
      }
      if(!matches&&other)bar.querySelector('[role=status]').textContent='이 회차의 검토를 마쳤습니다. 다른 회차에 검토할 보고서가 있습니다.';
    }
  }
  const next=root.querySelector('[data-next-review]');
  if(next){
    next.hidden=!first||!next.dataset.ready;
    if(first)next.textContent='다음 검토 · '+first.querySelector('strong').textContent+' 보고서 보기';
  }
}
root.addEventListener('input',e=>{
  if(e.target.matches('.submit-filter input')&&reportFilter){reportFilter.query=e.target.value;filterReports();}
});
root.addEventListener('click',e=>{
  const b=e.target.closest('[data-state-filter],[data-reset-filter]');
  if(!b||!reportFilter)return;
  if(b.dataset.stateFilter)reportFilter.status=b.dataset.stateFilter;
  else{
    reportFilter.query='';reportFilter.status='all';
    const field=b.closest('.submit-filter').querySelector('input');field.value='';field.focus();
  }
  filterReports();
});
function requestHistory(r) {
  const rows=r?.requests||[];
  return rows.length?`<details class="past-requests" ${r.status==='submitted'?'open':''}><summary>이전 보완 요청 · ${rows.length}건</summary>
    ${rows.map(v=>`<p class="journal-text">${h(v)}</p>`).join('')}</details>`:'';
}
function teacherActivity(a) {
  const reports=new Map([...workspace.records,...(workspace.revisions||[])].filter(r=>r.activity===a.id).map(r=>[r.student,r]));
  const waiting=s=>reports.get(s.id)?.status==='submitted';
  // The roster already follows current seat numbers. Keep that order in both groups.
  const students=workspace.roster.filter(s=>s.room===a.room&&(!studentFilter||s.id===studentFilter))
    .sort((a,b)=>Number(waiting(b))-Number(waiting(a)));
  const count=students.filter(waiting).length;
  const more=workspace.records.filter(r=>r.status==='submitted').length-count;
  return `<section class="panel journal-panel"><h2>${h(a.title)}</h2><small>${activityArea(a)}</small><p class="journal-text">${h(a.guide)}</p>
    ${a.inherited?'<p class="notice">담임 학급 제출물입니다. 학생별로 확인하고 확정하거나 보완을 요청할 수 있습니다.</p>':''}
    ${a.peers?.length||a.reviewers?.length?`<details><summary>공동 검토자 · ${a.reviewers.length}명</summary>
      <form id="class-reviewers" data-activity="${h(a.id)}"><p>이 활동에서만 제출 원문 열람, 확정, 보완 요청, 다운로드를 허용합니다.</p>
      ${a.peers.map(t=>`<label class="sch-chip"><input type="checkbox" name="reviewer" value="${h(t.id)}" ${a.reviewers.includes(t.id)?'checked':''}><span>${h(t.name)} · ${h(t.id)}</span></label>`).join('')}
      <button class="btn btn-outline">공동 검토자 저장</button></form></details>`:''}
    ${plannerUI.removeButton(a,'classwork')}<div class="section-head"><h3>학생 기록</h3><span>${h(a.room)}</span></div>
    ${filterBar(a.id)}<div class="review-guide" tabindex="-1">
      <p class="report-tip">${!students.length?'이 학급에 학생이 보이지 않으면 관리자에게 학급 배정을 확인해 주세요.':count?'검토 대기 '+count+'건 · 학생 이름을 눌러 보고서를 확인하세요.':reports.size?'현재 목록에서 검토할 보고서를 모두 처리했습니다.':'학생이 제출하면 이곳에서 보고서를 검토할 수 있습니다.'}</p>
      ${count?`<button type="button" class="btn btn-outline" data-next-review hidden>다음 검토 · ${students[0].number?h(students[0].number)+'번 ':''}${h(students[0].name)} 보고서 보기</button>`:
        more?`<button type="button" class="btn btn-outline" data-panel="activities" data-jump="class-waiting">남은 학급 보고서 검토 · ${more}건</button>`:''}
    </div>${students.map(s => {
      const r=reports.get(s.id);
      return `<details class="journal-review" data-submit-person="${h(s.name+' '+s.id+' '+studentCode(s.room,s.number))}" data-submission="${h(r?.status||'missing')}"><summary><strong>${s.number?h(s.number)+'번 ':''}${h(s.name)}</strong> <small>${h(s.id)}</small> ${r ? tag(r.status) : '<span class="tag tag-gray">제출 전</span>'}</summary>
        ${r?.status==='revising'?'<p>학생이 보완 중입니다. 다시 제출하면 내용을 확인할 수 있습니다.</p>':r ? `<dl>${[['내가 한 일',r.doing],['배운 점',r.learning],['다음 계획',r.next],['교사 피드백',r.status==='approved'?r.feedback:'']].filter(([,v]) => v).map(([k,v]) => `<dt>${k}</dt><dd class="journal-text">${h(v)}</dd>`).join('')}</dl>
        ${r.attachments?.length ? '<h4>제출 과제물</h4>' + attachmentList(r.attachments) : ''}
        ${requestHistory(r)}
        ${r.status === 'submitted' ? `<form class="review" data-copy="review" data-pupil="${h(s.id)}" data-entry="${h(a.id)}" data-activity="${h(a.id)}" data-student="${h(s.id)}" data-version="${r.version}">
          ${textarea('feedback','새 검토 의견 (확정 시 선택 · 보완 요청 시 필수)','')}<div class="footer-actions">
          <button name="status" value="returned" class="btn btn-outline">보완 요청</button><button name="status" value="approved" class="btn btn-primary">기록 확정</button></div></form>` : ''}` : '<p>아직 제출된 기록이 없습니다.</p>'}
      </details>`;
    }).join('')}</section>`;
}

function refreshClassReviews(){
  const field=document.activeElement;
  const editing=field?.closest('form.review');
  // Keep only forms still present for the same student, task and submission version.
  const key=f=>JSON.stringify([f.dataset.activity,f.dataset.student,f.dataset.version]);
  const active=new Map([...root.querySelectorAll('form.review')].map(f=>[key(f),f]));
  render();
  for(const f of root.querySelectorAll('form.review')){
    const old=active.get(key(f));
    if(!old)continue;
    f.closest('details').open=old.closest('details').open;
    f.replaceWith(old);
  }
  if(editing&&field.isConnected)field.focus({preventScroll:true});
}

function focusActivity() {
  const section=root.querySelector('.write-layout>.journal-panel');
  if(!section)return;
  const title=section.querySelector('h2');
  if(title){title.tabIndex=-1;title.focus({preventScroll:true});}
  section.scrollIntoView({block:'start'});
}

function activityPage(teacher) {
  const statuses = new Map(), counts = new Map();
  for (const r of workspace.records) {
    if (teacher && r.status === 'submitted') counts.set(r.activity, (counts.get(r.activity) || 0) + 1);
    if (!teacher) statuses.set(r.activity, r.status);
  }
  const statusOf = id => statuses.get(id) || 'missing';
  const revisions=new Set(teacher?[]:[...workspace.planner.rows,...(workspace.planner.corrections||[])].filter(r=>r.revise).map(r=>r.activity));
  function studentTag(a){
    const status=statusOf(a.id);
    if(a.rejoining)return '<span class="tag tag-gray">재참여 대기 · 읽기 전용</span>';
    if(a.former)return '<span class="tag tag-gray">이전 수업 · 읽기 전용</span>';
    if(['submitted','approved'].includes(status))return '<span class="tag tag-green">제출 완료</span>';
    if(revisions.has(a.id))return tag('returned');
    if(!a.program&&!workspace.rooms.includes(a.room))return '<span class="tag tag-gray">이전 학급 · 읽기 전용</span>';
    if(a.deadline&&a.deadline<workspace.serverNow)return '<span class="tag tag-gray">기한 경과 · 읽기 전용</span>';
    return tag(status);
  }
  const waiting = id => counts.get(id) || 0;
  const activities = teacher ? [...workspace.activities].sort((a,b)=>waiting(b.id)-waiting(a.id)) : plannerUI.activityOrder();
  const current = activities.find(a => a.id === selected) || activities[0];
  selected = current?.id || '';
  if (!current && !teacher && workspace.activities.length) return `<section class="panel empty-state"><h2>남은 보고서가 없습니다</h2><p>숨긴 기록은 언제든 다시 볼 수 있습니다.</p>${plannerUI.hideControl()}</section>`;
  if (!current) return `<section class="panel empty-state"><h2>아직 등록된 활동이 없습니다</h2>${teacher ? (workspace.rooms.length?'<p>담당 반 학생 모두에게 기한 없이 한 번씩 보고서를 받습니다.</p><button class="btn btn-primary" data-panel="create" data-jump="homeroom">학급 활동 만들기</button>':'<p>담당 학급이 지정되면 이곳에서 학급 보고서를 검토할 수 있습니다.</p>') : '<button class="btn btn-outline" data-panel="discover">신청할 활동 찾기</button><p>활동에 참여하면 이곳에서 기록을 시작할 수 있어요.</p>'}</section>`;
  return `${teacher?'<div class="class-review-nav"><button class="btn btn-outline" data-panel="reviews">← 보고서 검토</button><button class="btn btn-outline" data-panel="records">학급 자료 내려받기</button></div>':''}<div class="write-layout"><section class="panel activity-list"><div class="activity-list-head"><strong>${teacher ? '담당 반 활동' : '참여 활동'}</strong><span>${activities.length}개</span></div>
     ${teacher?'':'<div class="plan-extra">'+plannerUI.hideControl()+'</div>'}<div class="activity-list-scroll">${activities.map(a => `<button data-activity="${h(a.id)}" class="activity-select-card journal-item ${a.id === selected ? 'selected' : ''}">${activityLabel(a)}${teacher ? `<small>검토 대기 ${waiting(a.id)}건</small>` : studentTag(a)}</button>`).join('')}</div></section>
    ${teacher ? teacherActivity(current) : write(current)}</div>`;
}

// Each new form is a new intent, even for classes using identical titles.
// Reuse the same ID if the teacher retries after an ambiguous response.
const creationIds=new WeakMap();
async function submitActivity(form,route,data) {
  if(!creationIds.has(form))creationIds.set(form,crypto.randomUUID());
  try {
    return await api(route,{...data,requestId:creationIds.get(form)},35000);
  }catch(error){
    if(temporaryFailure(error))
      throw new Error('개설 결과를 확인하지 못했습니다. 이 화면에서 다시 누르면 같은 활동은 한 번만 등록됩니다.');
    throw error;
  }
}

function newActivity() {
  const options = list => list.map(s => `<option>${h(s)}</option>`).join('');
  return `<form id="activity" class="panel journal-panel">
    <div class="field"><label>활동 이름<input name="title" required maxlength="160"></label></div>
    <div class="field"><label>참여 학급<select name="room">${options(workspace.rooms)}</select></label></div>
    <div class="field"><label>교과목 (선택)<select name="subject"><option value="">미지정</option>${options(workspace.subjects || [])}</select></label>
      ${workspace.subjects?.length ? '' : '<small>교과목은 ‘내 계정’에서 추가할 수 있습니다. 지금은 미지정으로 등록해도 됩니다.</small>'}</div>
    ${categoryFields(workspace.categories)}
    <div class="field"><label>활동일<input type="date" name="day" min="${workspace.school.from}" max="${schoolUI.lastDay()}" value="${defaultActivityDay()}" required></label></div>
    <div class="field"><label>활동 안내<textarea name="guide" maxlength="4000" required placeholder="학생에게 어떤 경험을 적어야 할지 안내해 주세요."></textarea></label></div>
    <button class="btn btn-primary">학급 활동 등록</button></form>`;
}

function handbookLabel(rules) {
  const source=rules.year+'학년도 고등학교 기재요령 '+rules.page+'쪽';
  return rules.provisional
    ? rules.schoolYear+'학년도 기준 확인 전 · '+source+' 임시 적용'
    : source+' 적용';
}

function rosterLabel(student) {
  const code=studentCode(student.room,student.number);
  const room=student.room.replace('학년 ','-').replace('반','');
  const prefix=code||room;
  return prefix+' · '+student.name+(student.id===code?'':' ('+student.id+')');
}

async function privateDownload(op,params,name,active) {
  const response=await fetch('api/school/'+op,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(params)});
  if (!response.ok) throw Object.assign(Error('다운로드 권한과 로그인을 확인하세요.'),{status:response.status});
  const blob=await response.blob();
  if (!active()) return;
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='school-'+(op==='prior-file'?params.year:workspace.school.year)+'-'+name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}

function recordsPage(teacher) {
  const students = workspace.roster;
  const rows = workspace.records.filter(r => !studentFilter || r.student === studentFilter);
  const chosen=teacher && students.find(s=>s.id===studentFilter);
  const code=chosen && studentCode(chosen.room,chosen.number);
  return `${teacher ? `<div class="journal-tools"><label class="record-picker">학생 <select id="filter" aria-describedby="record-selection"><option value="">담당 학생 전체</option>
    ${students.map(s => `<option value="${h(s.id)}" ${s.id === studentFilter ? 'selected' : ''}>${h(rosterLabel(s))}</option>`).join('')}</select></label>
    <button type="button" data-private="export" class="btn btn-outline">${icons.download} 확정 기록 CSV</button>
    ${studentFilter ? `<button type="button" data-private="evidence" class="btn btn-outline">${icons.download} 세특 AI 근거 자료 (JSON)</button>` : ''}
    <div class="record-selection" id="record-selection" role="status">${chosen
      ? `<strong>${h(chosen.name)}</strong><span>${h(chosen.room)} ${chosen.number?chosen.number+'번':'번호 미등록'}</span>${code?`<span>학번 <b>${h(code)}</b></span>`:''}<span>로그인 아이디 ${h(chosen.id)}</span>`
      : '학생을 선택하면 세특용 확정 자료를 받을 수 있습니다.'}</div></div>` : ''}
    <div class="record-grid">${rows.map(r => {
      const a = workspace.activities.find(a => a.id === r.activity);
      return `<article class="record-row"><div>${tag(r.status)}${a.rejoining?'<small> 재참여 대기 · 읽기 전용</small>':a.former?'<small> 이전 수업 · 읽기 전용</small>':''}<h3>${h(a.title)}</h3><p>${h(r.studentName)} · ${activityArea(a)} · ${h(a.day)}</p></div>
        <button data-open="${h(a.id)}" data-student="${h(r.student)}" class="btn btn-outline">기록 보기</button></article>`;
    }).join('') || '<div class="panel empty-state">저장된 기록이 없습니다.</div>'}</div>`;
}

function firstPasswordPage() {
  return `<main class="login-page journal-login"><section class="login-card">
    <div class="journal-cover" role="img" aria-label="활동 노트"></div><div class="journal-login-fields">${brand}
    <div class="login-intro"><h1>첫 로그인</h1><p>${h(workspace.user.id)} 계정에서 사용할 비밀번호를 설정한 뒤 다시 로그인하세요.</p></div>
    <form id="first-password">
      <div class="field"><label for="new-password">새 비밀번호 (8자 이상)</label><input id="new-password" name="password" type="password" minlength="8" maxlength="256" autocomplete="new-password" required></div>
      <div class="field"><label for="confirm-password">새 비밀번호 확인</label><input id="confirm-password" name="confirmation" type="password" minlength="8" maxlength="256" autocomplete="new-password" required></div>
      <button class="btn btn-primary">비밀번호 설정</button></form>
      <button class="btn btn-outline signout-button" id="logout">로그아웃</button>
    </div></section></main>`;
}

function roomInput(value = '', removable = false, teacher = true) {
  const items=workspace.school.rooms.map(r=>r.room);
  return `<div class="journal-room-input"><select name="room" aria-label="반 이름" ${teacher?'':'required'}>
    <option value="">${value&&!items.includes(value)?h(value)+' · 학급 재선택 필요':'학급 선택'}</option>
    ${items.map(room=>`<option ${room===value?'selected':''}>${h(room)}</option>`).join('')}</select>
    ${removable ? '<button class="btn btn-outline" type="button" data-remove-room>빼기</button>' : ''}</div>`;
}

function roomFields(rooms, teacher) {
  return `<fieldset class="journal-room-fields"><legend>소속 또는 담당 반</legend><small>교사에게는 학급 활동 개설 권한이 생깁니다. 다른 교사 활동은 공동 검토자로 지정돼야 검토할 수 있습니다. 담임은 ‘교사 권한’에서 지정하세요.</small>
    <div data-room-list>${(rooms.length ? rooms : ['']).map((room,i) => roomInput(room,i > 0,teacher)).join('')}</div>
    <button type="button" class="btn btn-outline" data-add-room ${teacher ? '' : 'hidden'}>반 추가</button></fieldset>`;
}

function subjectField(subjects = [], hidden = false) {
  return `<div data-subject-fields ${hidden ? 'hidden' : ''}><div class="field"><label>담당 교과목 (선택)
    <input name="subjects" value="${h(subjects.join(' | '))}" placeholder="예: 국어 | 독서" ${hidden ? 'disabled' : ''}></label>
    <small>여러 과목은 | 로 구분해 주세요.</small></div></div>`;
}

function issueAccountPage() {
  return `<form id="issue-account" class="panel journal-panel">
    <div class="field"><label>계정 유형<select name="accountRole"><option value="student">학생</option><option value="teacher">교사</option></select></label></div>
    <div class="field"><label>이름<input name="displayName" maxlength="80" autocomplete="off" required></label></div>
    <div class="field"><label>학생 또는 교사 아이디<input name="accountId" maxlength="64" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}" title="영문·숫자로 시작하고 점, 밑줄, 하이픈을 사용할 수 있습니다." autocomplete="off" required></label></div>
    <div class="field"><label>임시 비밀번호 (8자 이상)<input name="password" type="password" minlength="8" maxlength="256" autocomplete="new-password" required></label>
    <small>사용자가 처음 로그인할 때 자신의 비밀번호로 변경합니다.</small></div>
    ${roomFields([],false)}${profileFields()}${subjectField([],true)}
    <button class="btn btn-primary">계정 발급</button></form>`;
}

let accountQuery = '', accountOrder = 'class', accountRole = '', accountPage = 0;
let issuedCredentials = [], resetTarget = '', issuing = false;
const pageSize = 30;
const compareText = new Intl.Collator('ko', {numeric:true, sensitivity:'base'}).compare;

function classPosition(account) {
  const match = /^(\d+)\s*학년\s*(\d+)\s*반$/.exec(account.rooms[0] || '');
  const standard = /^(\d)(\d{2})(\d{2})$/.exec(account.id);
  const inferred = match && standard && +match[1] === +standard[1] && +match[2] === +standard[2] ? +standard[3] : null;
  return [match ? +match[1] : Infinity, match ? +match[2] : Infinity, account.number ?? inferred ?? Infinity];
}

function studentCode(room,number) {
  const parts=/^(\d+)학년 (\d+)반$/.exec(room||'');
  return parts&&number?parts[1]+parts[2].padStart(2,'0')+String(number).padStart(2,'0'):'';
}

function accountRows() {
  const q = accountQuery.trim().normalize().toLowerCase();
  const matchesRole=a=>accountRole==='teacher-active'?a.role==='teacher'&&!a.paused
    :accountRole==='teacher-held'?a.role==='teacher'&&a.paused
    :accountRole==='incomplete'
    ? a.role==='student'&&(!a.number||!workspace.school.rooms.some(r=>a.rooms.includes(r.room)))
    : !accountRole||a.role===accountRole;
  const all = workspace.accounts.filter(a => matchesRole(a) &&
    [a.name,a.id,studentCode(a.rooms[0],a.number)].some(text => text.normalize().toLowerCase().includes(q)));
  all.sort((a,b) => {
    if (accountOrder === 'class') {
      if (a.role !== b.role) return a.role === 'student' ? -1 : 1;
      const x = classPosition(a), y = classPosition(b);
      const byRoom = (x[0]-y[0]) || (x[1]-y[1]) || compareText(a.rooms[0] || '', b.rooms[0] || '');
      if (byRoom || x[2] !== y[2]) return byRoom || x[2]-y[2];
    }
    if (accountOrder === 'id') return compareText(a.id,b.id);
    return compareText(a.name,b.name) || compareText(a.id,b.id);
  });
  accountPage = Math.min(accountPage, Math.max(0,Math.ceil(all.length/pageSize)-1));
  const offset = accountPage * pageSize;
  if (!all.length) return '<div class="empty-state">조건에 맞는 계정이 없습니다.</div>';
  return `<div class="table-scroll"><table class="account-table"><caption class="sr-only">등록된 계정</caption><thead><tr><th>이름</th><th>로그인 아이디</th><th>학급 · 번호 / 담당 교과목</th><th>계정 관리</th></tr></thead><tbody>${all.slice(offset,offset+pageSize).map(a => {
    const n = classPosition(a)[2];
    return `<tr><th scope="row">${h(a.name)}<small>${a.role === 'teacher' ? '교사' : '학생'}${a.paused?' · 사용 중지':''}</small></th><td>${h(a.id)}</td><td>${a.rooms.map(h).join(' · ')}${a.role === 'student' && Number.isFinite(n) ? ' '+n+'번' : ''}${a.subjects?.length ? `<small class="roster-subjects">${a.subjects.map(h).join(' · ')}</small>` : ''}</td>
      <td><button class="btn btn-outline btn-small" data-edit-rooms="${h(a.id)}">정보 수정</button>
      ${!a.paused ? `<button class="btn btn-outline btn-small" data-reset="${h(a.id)}">비밀번호 초기화</button>` : ''}<button class="btn btn-outline btn-small" data-manage="${h(a.id)}">${a.paused?'중지됨 · 자료 정리':'중지·삭제 관리'}</button></td></tr>`;
  }).join('')}</tbody></table></div><div class="page-controls"><small>총 ${all.length}명 중 ${offset+1}–${Math.min(offset+pageSize,all.length)}명</small>
  ${all.length > pageSize ? `<button class="btn btn-outline btn-small" data-step="-1" ${accountPage ? '' : 'disabled'}>이전</button><button class="btn btn-outline btn-small" data-step="1" ${offset+pageSize >= all.length ? 'disabled' : ''}>다음</button>` : ''}</div>`;
}

function profileFields(account = {}) {
  return `<div class="student-profile"><div class="field"><label>반 번호 (선택)<input name="seat" type="number" min="1" max="999" value="${h(account.number ?? '')}"></label></div>
    <div class="field"><label>연락처 (선택)<input name="phone" type="tel" maxlength="30" value="${h(account.phone || '')}"></label></div></div>`;
}

function issuedPanel(teacher = false) {
  if (!issuedCredentials.length) return '';
  return `<section class="panel journal-panel issue-result" tabindex="-1"><h2>임시 비밀번호 발급 완료 · ${issuedCredentials.length}명</h2>
    <p>${teacher ? '선생님' : '학생'}에게 본인의 비밀번호를 개별로 전달하세요. 이 화면을 닫으면 다시 조회할 수 없습니다.</p>
    <div class="credential-list"><table class="account-table"><thead><tr><th>${teacher ? '교사 아이디' : '학생 아이디'}</th><th>이름</th><th>임시 비밀번호</th></tr></thead><tbody>
    ${issuedCredentials.map(s => `<tr><td>${h(s.id)}</td><td>${h(s.name)}</td><td><code>${h(s.password)}</code></td></tr>`).join('')}</tbody></table></div>
    <div class="roster-buttons">${issuedCredentials.length>1?'<button type="button" class="btn btn-outline" data-ticket-export>발급표 CSV 다운로드</button>':''}
    <button class="btn btn-primary" data-dismiss>전달 완료 · 닫기</button></div></section>`;
}

const rosterPreviews=new WeakMap();
function importPage(teacher) {
  if (issuedCredentials.length) return issuedPanel(teacher);
  if(workspace.yearPending)return '<section class="panel journal-panel"><h2>학년도 시작이 먼저 필요합니다</h2><p>새 학년도 명단 확정 후 추가 계정을 등록할 수 있습니다.</p><button data-panel="placement" class="btn btn-primary">학년도 시작·종료</button></section>';
  const subject = teacher ? '교사' : '학생';
  const columns = teacher ? ['교사아이디','이름','담당반','교과목'] : ['학번','이름','학년','반','번호','연락처'];
  const role = teacher ? 'teacher' : 'student';
  return `<div class="import-layout">
    <section class="panel journal-panel roster-template"><h2>1. ${subject} 명단 준비</h2>
    <p>첫 줄은 그대로 두고 둘째 줄부터 한 명씩 붙여 넣으세요. 수식은 값으로 붙여 넣으세요.</p>
    <div class="sample-sheet">${columns.map(c => `<span>${c}</span>`).join('')}</div>
    <div class="roster-buttons"><a href="api/admin/${role}-template.xlsx" download class="btn btn-outline">${icons.download} 엑셀 양식</a>
    <a href="api/${role}-template.csv" download class="btn btn-outline">CSV 양식</a></div>
    ${teacher ? '<p>담당반과 교과목은 선택입니다. 여러 개는 <b>1-1 | 1-2</b>, <b>국어 | 독서</b>처럼 구분하세요. 담당반은 학급 활동을 운영할 반입니다. 담임과 학년부장은 <button type="button" data-panel="roles" class="ed-link">교사 권한</button>에서 지정하세요.</p>'
      : '<p>학번은 졸업할 때까지 쓸 로그인 아이디입니다. 학번과 연락처 앞의 0이 사라지지 않도록 텍스트로 붙여 넣으세요. 연락처는 비워도 됩니다.</p>'}
    <aside class="roster-route">${teacher?'전체 학생 명단과 업무분장을 함께 적용하려면':'신입생 아이디를 가나다순으로 발급하거나 기존 학생을 진급시키려면'} <button type="button" data-panel="placement" class="ed-link">학년도 관리로 이동 →</button></aside></section>
    <form id="import-${role}s" class="panel journal-panel roster-upload"><h2>2. 명단 확인 후 등록</h2>
    <div class="field"><label>신규 ${subject} 명단 · XLSX 또는 CSV<input type="file" name="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required></label></div>
    <p>한 번에 최대 1,000명까지 확인합니다. 미리보기 단계에서는 계정을 만들지 않습니다.</p>
    <div data-roster-preview></div>
    <button type="submit" class="btn btn-primary">명단 미리보기</button><p class="form-message" role="status"></p></form></div>`;
}

function reviewRoster(form,csv,rows,teacher) {
  const rooms=new Set(rows.flatMap(row=>row.rooms));
  const without=rows.filter(row=>!row.rooms.length).length;
  const result=form.querySelector('[data-roster-preview]');
  result.innerHTML=`<div class="roster-tally" tabindex="-1"><strong>${teacher?'교사':'학생'} ${rows.length}명</strong> · ${teacher?'담당 ':''}${rooms.size}개 학급${without?' · 담당반 없음 '+without+'명':''}</div>
    <label class="roster-lookup">명단에서 찾기<input type="search" name="query" data-roster-query placeholder="이름, 아이디, 학급 검색" autocomplete="off"></label>
    <small role="status" data-roster-found>등록 대상은 전체 명단입니다.</small>
    <div class="sch-scroll roster-inspect" tabindex="0" aria-label="등록할 계정 미리보기"><table><thead><tr><th>이름 · 아이디</th><th>${teacher?'담당반':'학급 · 번호'}</th>${teacher?'<th>교과목</th>':''}</tr></thead>
    <tbody>${rows.map(a=>`<tr><td>${h(a.name)}<br><small>${h(a.id)}</small></td><td>${h(a.rooms.join(', ')||'—')}${teacher?'':' '+a.number+'번'}</td>${teacher?`<td>${h(a.subjects.join(', ')||'—')}</td>`:''}</tr>`).join('')}</tbody></table></div>
    <p>등록하면 개인별 8자리 임시 비밀번호를 한 번만 표시합니다. 첫 로그인 때 변경해야 합니다.</p>`;
  rosterPreviews.set(form,csv);
  form.querySelector('[type=submit]').textContent=rows.length+'명 계정 등록';
  result.firstElementChild.focus();
}

let accountSummary=null;
function focusAccount() {
  const form=root.querySelector('#account-state');
  form?.focus({preventScroll:true});
  form?.scrollIntoView({block:'start'});
}
function linkedWork(a) {
  const labels={records:'보고·검토 기록',assignment_files:'과제물',class_reviewers:'공동 검토',participants:'신청·참여',
    observations:'관찰 기록',student_sections:'학생부',section_history:'학생부 이력',report_edits:'수정 이력',
    student_area_choices:'영역 배정',courses:'교과 수업반',course_members:'수업반 등록',course_notes:'교과세특',course_drafts:'교과 초안',
    year_names:'학년도 보관 명단',archived_sections:'보관 학생부',duty_history:'이전 보직',class_history:'이전 학급',ai_keys:'AI 설정'};
  const previous=(a.counts.activities||0)+(a.counts.programs||0)-a.work.reduce((sum,w)=>sum+w.rounds+Number(w.kind==='program'),0);
  const other=Object.entries(a.counts).filter(([name])=>!['activities','programs'].includes(name))
    .map(([name,n])=>(labels[name]||'기타 연결 이력')+' '+n+'건');
  if(previous>0)other.push('이전 활동·회차 '+previous+'건');
  const eligible=a.work.filter(w=>!w.reasons.length).length;
  const rows=a.work.map(w=>{
    const canSelect=a.paused&&!w.reasons.length;
    return `<label class="work-line">
      ${canSelect?`<input type="checkbox" name="emptyWork" value="${h(w.key)}">`:'<span aria-hidden="true"></span>'}
      <span><strong>${h(w.title)}</strong><small>${h(w.day)} · ${w.kind==='class'?'학급 활동':'운영 활동 '+w.rounds+'회'} · ${h(w.scope)} · ${h(w.category)}${w.trashed?' · 휴지통':''}</small>
      <small>제출·검토 ${w.submitted}건　임시 저장 ${w.drafts}건　첨부 ${w.files}개</small></span>
      <span class="work-state ${w.reasons.length?'protected':''}">${w.reasons.length?'보존 · '+h(w.reasons.join(' · ')):a.paused?'정리 가능':'중지 후 정리 가능'}</span></label>`;
  }).join('');
  return `${rows?`<section class="work-list"><h3>이번 학년도 활동 ${a.work.length}개</h3>${rows}
    ${a.paused&&eligible?`<p>선택한 활동의 모든 회차와 질문이 영구 삭제됩니다. 계정은 그대로 남습니다.</p>
      <div class="work-confirm"><label>확인용 교사 아이디<input name="cleanupId" autocomplete="off" placeholder="${h(a.id)}"></label>
      <button type="submit" value="cleanup" class="btn btn-danger">선택한 빈 활동 영구 삭제</button></div>`:''}</section>`:''}
    ${other.length?`<p class="work-protected">보존 중인 연결 자료 · ${h(other.join(' · '))}</p>`:''}`;
}
function lifecyclePanel(a) {
  const duties=a.duties.map(d=>d.kind==='home'?d.scope+' 담임':d.scope+'학년 부장');
  const peers=workspace.accounts.filter(p=>p.role==='teacher'&&!p.paused&&p.id!==a.id);
  return `<form id="account-state" class="panel journal-panel" tabindex="-1">
    <button type="submit" hidden disabled></button>
    <div class="work-heading"><h2>${h(a.name)} · ${h(a.id)}</h2><button class="btn btn-outline" type="button" data-panel="accounts">목록으로</button></div>
    <p>${a.paused?'사용 중지됨':'사용 중'} · ${h([...a.rooms,...duties].join(' / ')||'배정 없음')}</p>
    ${!a.paused?`<p>사용을 중지하면 모든 기기에서 로그아웃하고 기록과 배정은 보존합니다.</p>
    <button class="btn btn-primary" value="pause">사용 중지</button>`:a.role==='student'&&!a.rooms.length?'<p class="notice">학급 미배정 상태입니다. 계정 관리에서 현재 학급과 번호를 먼저 지정하거나 학년도 관리에서 명단을 다시 대조하세요.</p>':'<button class="btn btn-outline" value="resume">사용 재개</button>'}
    ${linkedWork(a)}
    ${a.paused&&a.work.length?`<details class="work-transfer"><summary>다른 교사에게 활동 인계</summary>
    <p>이번 학년도 운영 활동 ${a.programs}개와 학급 활동 ${a.classes}개를 휴지통까지 포함해 인계합니다. 먼저 후임에게 같은 학급을 배정하고 교과 수업반 담당자를 변경하세요. 보직과 작성 이력은 유지됩니다.</p>
    ${peers.length?`<div class="work-confirm"><label>인계받을 교사<select name="to"><option value="">교사 선택</option>${peers.map(p=>`<option value="${h(p.id)}">${h(p.name)} · ${h(p.id)}</option>`).join('')}</select></label>
    <button class="btn btn-outline" value="handover">활동 인계</button></div>`:'<p>인계받을 수 있는 활성 교사 계정이 없습니다.</p>'}</details>`:''}
    ${a.paused?'<hr>'+(a.links?'<p>연결 자료가 남아 있어 계정을 삭제할 수 없습니다. 보존할 기록이 있으면 사용 중지 상태를 유지하세요.</p>':
    `<h3>계정 영구 삭제</h3><p>보존할 연결 자료가 없습니다. 이 계정과 배정 정보는 삭제 후 복구할 수 없습니다.</p>
    <div class="work-confirm"><label>확인용 아이디<input name="erase" autocomplete="off" placeholder="${h(a.id)}"></label>
    <button class="btn btn-danger" value="delete">계정 영구 삭제</button></div>`):''}
    <p class="form-message" role="status"></p></form>`;
}
function accountsPage() {
  if (issuedCredentials.length) return issuedPanel(workspace.accounts.some(a=>a.id===issuedCredentials[0].id&&a.role==='teacher'));
  if (accountSummary) return lifecyclePanel(accountSummary);
  const reset = workspace.accounts.find(a => a.id === resetTarget);
  if (reset) return `<form id="reset-student" class="panel journal-panel"><h2>비밀번호 초기화</h2>
    <p><strong>${h(reset.name)} · ${h(reset.id)}</strong> ${reset.rooms.map(h).join(' · ')} 계정에 임시 비밀번호를 발급합니다. 모든 기기에서 로그아웃되며 다음 로그인에서 새 비밀번호를 설정해야 합니다.</p>
    <div class="footer-actions"><button type="button" data-panel="accounts" class="btn btn-outline">취소</button><button class="btn btn-primary">이 계정만 초기화</button></div><p class="form-message" role="status"></p></form>`;
  const target = workspace.accounts.find(a => a.id === editingAccount);
  if (target) return `<form id="assign-rooms" class="panel journal-panel">
    <div class="section-head"><h2>${h(target.name)}</h2><span>${target.role === 'teacher' ? '교사' : '학생'} · ${h(target.id)}</span></div>
    <label>이름<input required name="personName" maxlength="80" value="${h(target.name)}"></label>
    ${roomFields(target.rooms,target.role === 'teacher')}${target.role === 'student' ? profileFields(target) : subjectField(target.subjects)}
    <div class="footer-actions"><button type="button" data-panel="accounts" class="btn btn-outline">취소</button><button class="btn btn-primary">저장</button></div></form>`;
  const start=!workspace.accounts.length?`<section class="next-work"><div><strong>새 학년도 준비</strong><small>학급 구성 → 교사 등록과 권한 지정 → 신입생 명단 등록</small></div>
    <button class="btn btn-outline" data-panel="structure">학년·학급 설정</button><button class="btn btn-outline" data-panel="placement">입학·진급</button></section>`:'';
  return start+`<section class="panel journal-panel roster-panel">
    <div class="work-heading roster-year"><div><b>${workspace.school.year}학년도 교사 명단</b><small>사용 중 ${workspace.accounts.filter(a=>a.role==='teacher'&&!a.paused).length}명 · 중지 ${workspace.accounts.filter(a=>a.role==='teacher'&&a.paused).length}명</small></div>
    <button type="button" class="btn btn-outline" data-panel="placement">새 학년도 명단 교체</button></div>
    <div class="directory-filters"><label>이름 · 학번 · 아이디 검색<input id="account-search" type="search" value="${h(accountQuery)}" placeholder="이름, 학번 또는 아이디"></label>
    <label>계정 유형<select id="role-filter">${[['','전체'],['student','학생'],['teacher','교사 전체'],['teacher-active','교사 · 사용 중'],['teacher-held','교사 · 사용 중지'],['incomplete','학급·번호 미배정']].map(([v,t])=>`<option value="${v}" ${v===accountRole?'selected':''}>${t}</option>`).join('')}</select></label>
    <label>정렬<select id="account-order">${[['class','학년 · 반 · 번호순'],['name','이름순'],['id','학번 · 아이디순']].map(([v,t])=>`<option value="${v}" ${v===accountOrder?'selected':''}>${t}</option>`).join('')}</select></label></div>
    <div id="account-results">${accountRows()}</div></section>`;
}

async function readRosterFile(file) {
  if(file?.name.toLowerCase().endsWith('.xlsx')){
    await loadAsset('placement-ui.js');
    const csv=await placementSheet(file);
    if(new Blob([JSON.stringify({csv})]).size>95*1024)throw Error('읽은 명단이 큽니다. 여러 파일로 나누어 올려 주세요.');
    return csv;
  }
  if (!file?.size || file.size > 96 * 1024) throw new Error('96KB 이내의 CSV를 선택하세요. 큰 명단은 여러 파일로 나누어 주세요.');
  const bytes = await file.arrayBuffer();
  let csv;
  try { csv = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch {
    try { csv = new TextDecoder('euc-kr',{fatal:true}).decode(bytes); }
    catch { throw new Error('CSV를 UTF-8 형식으로 저장한 뒤 다시 올려 주세요.'); }
  }
  if (new Blob([JSON.stringify({csv})]).size > 95 * 1024) throw new Error('명단이 큽니다. 여러 파일로 나누어 올려 주세요.');
  return csv;
}

function defaultActivityDay() {
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  const {from,until}=workspace.school;
  return today<from || today>=until ? from : today;
}

function usagePdfButton(primary=false) {
  return `<button type="button" class="btn ${primary?'btn-primary':'btn-outline'} usage-pdf" data-usage-pdf>${icons.download} 교육청 보고용 PDF</button>`;
}

async function downloadUsagePdf(button) {
  const epoch=sessionEpoch;
  const active=()=>button.isConnected&&epoch===sessionEpoch&&workspace?.user.role==='admin';
  if (!active()||button.disabled) return;
  const label=button.innerHTML;
  button.disabled=true;
  button.textContent='PDF 만드는 중…';
  try {
    const res=await fetch('api/school/usage.pdf',{cache:'no-store'});
    if (!res.ok) {
      const issue=await res.json().catch(()=>({}));
      throw Object.assign(Error(issue.error||'PDF를 받지 못했습니다. 잠시 후 다시 시도하세요.'),{status:res.status});
    }
    const file=await res.blob();
    if (!active()) return;
    if (file.type!=='application/pdf'||await file.slice(0,5).text()!=='%PDF-') throw Error('PDF 파일을 확인할 수 없습니다.');
    if (!active()) return;
    const info=(res.headers.get('content-disposition')||'').match(/usage-(\d{4})-(\d{8})(\d{4})\.pdf/);
    const link=document.createElement('a');
    link.download=info?`${info[1]}학년도_활동기록장_사용현황_${info[2]}_${info[3]}.pdf`:'활동기록장_사용현황.pdf';
    link.href=URL.createObjectURL(file);
    try { link.click(); } finally { setTimeout(()=>URL.revokeObjectURL(link.href),30000); }
  } catch (error) {
    if (active()) failed(error instanceof TypeError?Error('연결을 확인한 후 다시 시도하세요.'):error);
  } finally {
    if (active()) {button.disabled=false;button.innerHTML=label;}
  }
}

// Keep the task index local to the current role. Links use normal menu
// navigation so permissions and unsaved-work checks remain in force.
function taskIndex(){
  const role=workspace.user.role,teacher=role==='teacher',admin=role==='admin';
  const descriptions={
    dashboard:'학교 현황 · 학년도 준비 · 미배정 확인', accounts:'이름·학번 검색 · 비밀번호 초기화 · 계정 중지·삭제',
    structure:'학년도와 학급 수 변경',roles:'담임 및 학년부장 배정 · 겸임 교사 지정',
    placement:'전체 학생 명단 HWP · 교사 업무분장 HWP/PDF · 학년도 시작·종료 · 보관함',
    courses:admin?'시간표 엑셀 · 교과별 반편성 · 이동수업 ZIP · 원반 매칭':'수업반별 자료 수합 · 제출 검토 · 교과세특 AI 작성 · 저장본 CSV',
    usage:'교육청 보고용 PDF · 참여율 · 사용량 통계',audit:'계정 및 개인정보 접근 이력',
    import:'학생 명단 엑셀·CSV · 고정 아이디 발급', 'import-teachers':'교사 명단 엑셀·CSV · 담당반과 교과목 등록',
    issue:'학생 또는 교사 한 명 추가',ai:admin?'학교 공용 API 키와 모델 설정':'교사 개인 API 키와 모델 설정',
    annual:'학생별 연간 기록 · 관찰 기록 · 자율·진로·행발 AI 초안 · 저장 이력과 내려받기',
    grade:'학급별 참여율 · 학년 학생부 · 교과세특 읽기 전용',
    reviews:'일반·교과·학급 보고서 검토 · 활동을 열어 미제출자 확인',
    programs:'신청자 선발 · 명단 확정 · 중간·최종 보고서 검토와 보완 요청 · 활동 삭제',
    create:'학생 검색 · 선착순 모집 · 선발 · 마감일 · 추가 질문',
    activities:teacher?'학급 활동 피드백 · 공동 검토자 지정':'보고서 임시 저장 · 파일 첨부 · 제출과 재제출',
    records:teacher?'학급 기록 CSV · 학생별 근거 JSON':'내 제출 내역과 선생님 피드백',
    calendar:teacher?'진행 중인 활동 마감 일정':'참여가 확정된 활동 · 마감일 · 제출 완료 숨기기',
    discover:'모집 중인 활동 · 신청 결과와 확정 대기',notices:'읽지 않은 알림과 기한 확인',profile:'내 정보 · 비밀번호 변경'
  };
  const tabs=schoolUI.tabs();
  const tasks=tabs.map(([id,label,icon])=>({id,label,icon,note:descriptions[id]||''}));
  function add(id,label,note,jump){
    const tab=tabs.find(t=>t[0]===id);
    if(tab)tasks.push({id,label,note,jump,icon:tab[2]});
  }
  if(admin)add('placement','지난 학년도 보관함','종료 학년도 보관 기록 CSV 내려받기','archive');
  if(admin&&!workspace.yearPending){
    add('placement','신입생 등록','가나다순 아이디 자동 발급 · 입학 명단 엑셀 양식','intake');
    add('placement','진급 반배정표','기존 아이디 유지 · 학년·반·번호 일괄 변경','promote');
    add('placement','배정 확인·확정','진급 대상과 배정안 검토','review');
    add('usage','교사별 활동','선생님별 활동 개설과 제출 현황','usage-teachers');
    add('usage','AI 사용량·비용','교사별 토큰과 예상 비용 · 공용·개인 키 구분','usage-ai');
  }
  if(teacher){
    if(tabs.some(t=>t[0]==='annual'))add('annual','학생 검색','담임 학급에서 이름·학번·아이디로 찾기','pupil-search');
    else add('grade','학생 검색','담당 학년에서 이름·학번·아이디로 찾기','pupil-search');
    add('annual','이전 학년 기록','학생 이름 → 전체 학년 또는 보관된 학년 선택','past');
    add('annual','학생부 다운로드','학급 전체는 학생부 CSV · 개인은 학생 이름 → 자료 내려받기','download');
    add('programs','기한 변경','활동 열기 → 제출 기한과 질문 수정','deadline');
    if(workspace.hasCourses)add('courses','교과 활동 개설','수업반 목록에서 교과 활동 개설 선택','course-new');
    add('reviews','미제출 학생 확인','활동 열기 → 회차 선택 → 미제출','missing');
    add('grade','담임 활용 현황','학년별 담임 관찰 및 학생부 작성 현황','grade-work');
    add('grade','학년 활동 목록','담당 학년 교사별 활동 참여와 보고서','grade-activities');
    add('profile','활동 휴지통','삭제한 활동 복원','trash');
    add('profile','담당 교과목 관리','과목 선택·추가·제거','subjects');
    if(workspace.rooms?.length)add('create','담당 반 전체 활동','학급 학생이 한 번 작성하는 기한 없는 활동','homeroom');
  }
  const terms={
    'pupil-search':'학생 찾기 학생 명단 학급 명단 학반 검색 학생 조회',
    past:'지난 학년 이전 학년도 작년 기록 전년도 과거 활동 활동 이력 학년별 기록',
    download:'학생부 다운로드 생기부 다운 학생부 내려받기 CSV 저장 일괄 다운로드',
    deadline:'기한 변경 기한 연장 제출 기한 연장 마감 연장 마감 수정 마감일 수정 제출일 변경 질문 수정',
    'course-new':'교과 활동 만들기 수업 과제 내기 교과 수합',
    reviews:'과제 확인 제출 현황 교과 보고서 검토 제출물 확인 채점 피드백 쓰기 반려 승인 미확인 보완 요청 보고서 확인하기 기록 확정 첨부파일',
    missing:'미제출자 미제출 학생 확인',
    annual:'관찰 기록 추가 관찰 메모 추가 생기부 쓰기 생기부 작성 학생부 쓰기 행동특성 종합의견 관찰 메모 학생 찾기 기록 수정 생활기록부',
    grade:'학급 명단 학년 전체 참여 현황 담임 학생부 조회 학년별 통계',
    create:'활동 만들기 개설하기 새 활동 동아리 대회 특강 방과후수업 학생 모집 신청 받기 보고서 받기 설문지 만들기 과제 내기 보고서 양식 첨부파일 설정',
    programs:'내 활동 목록 참여 학생 추가 신청자 선정 활동 결과 보고서 수합 응답 내려받기',
    waiting:'과제 확인 채점 보고서 확인하기 검토하기 피드백 쓰기 반려 승인 제출물 확인 제출 검토 미확인',
    courses:teacher?'교과 세특 작성 교과활동 만들기 수행평가 교과별 자료 수합 수강생 수업 과제 받기':'교과별 학생 명단 교사 시간표 시간표 올리기 시간표 변경 시간표 수정 반편성 수정 수업반 배정 교과 배정',
    homeroom:'우리 반 전체 담임 반 학급 활동 만들기',
    activities:teacher?'우리 반 제출물 확인 학급 보고서 검토 학급 과제 확인':'첨부파일 파일 첨부 사진 올리기 과제물 올리기 보고서 쓰기 과제 제출 보완하기 수정하기 나의 활동',
    discover:'신청 현황 신청 내역 동아리 신청 신청 결과 확인 참여 신청 모집 중인 활동 찾기',
    notices:teacher?'알림 읽기':'보완 요청 보완 중 다시 제출 반려 알림 확인',
    profile:'비번 바꾸기 비밀번호 바꾸기 초기 비밀번호 암호 변경',subjects:'내 과목 바꾸기 담당과목 수정',
    trash:'삭제 활동 되살리기 복구',calendar:'마감 기한 제출 일정 달력',
    accounts:'비번 초기화 탈퇴 교사 찾기 학생 찾기 연락처 수정',roles:'담임 변경 담임 교체 담임 배정 담임 반 지정 학급 배정 학년 부장 권한 부여'
  };
  for(const item of tasks)item.terms=terms[item.jump||item.id]||'';
  return tasks;
}

function matchTasks(tasks,value){
  const normalize=v=>v.normalize('NFC').toLowerCase().replace(/[^a-z0-9가-힣]/g,'');
  const q=normalize(value);
  // Prioritize exact menu matches, then actions, then descriptions.
  const words=value.trim().split(/\s+/).map(normalize).filter(Boolean);
  const matches=tasks.filter(row=>{
    const text=normalize(row.label+' '+row.note+' '+row.terms);
    return text.includes(q)||words.every(word=>text.includes(word));
  });
  if(q){
    const score=row=>{
      const label=normalize(row.label);
      if(label===q)return 6;
      if(label.startsWith(q))return 5;
      if(label.includes(q))return 4;
      const alias=normalize(row.terms);
      if(alias.startsWith(q))return 3.5;
      if(alias.includes(q))return 3;
      return normalize(row.note).includes(q)?2:1;
    };
    matches.sort((a,b)=>score(b)-score(a));
  }
  return matches;
}

function findTasks(){
  const tasks=taskIndex(),dialog=document.createElement('dialog');
  dialog.className='task-finder';
  dialog.setAttribute('aria-labelledby','finder-title');
  dialog.innerHTML=`<div class="finder-heading"><h2 id="finder-title">업무 찾기</h2>
    <button type="button" class="ed-link" data-finder-close>닫기</button></div>
    <label class="finder-search">${icons.search}<input type="search" aria-label="업무나 메뉴 검색" placeholder="업무나 메뉴 이름을 입력하세요" maxlength="60" autocomplete="off" autofocus></label>
    <p role="status"></p><div class="finder-list"></div>`;
  const input=dialog.querySelector('input'),list=dialog.querySelector('.finder-list');
  function filter(){
    const matches=matchTasks(tasks,input.value);
    dialog.querySelector('p').textContent=matches.length?'내 권한으로 열 수 있는 업무 '+matches.length+'개':'일치하는 업무가 없습니다. 다른 단어로 검색해 보세요.';
    list.innerHTML=matches.map(row=>`<button type="button" data-panel="${row.id}" data-jump="${row.jump||''}">
      ${icons[row.icon]}<span><b>${h(row.label)}</b><small>${h(row.note)}</small></span>${icons.next}</button>`).join('');
    list.scrollTop=0;
  }
  input.addEventListener('input',filter);
  input.addEventListener('keydown',e=>{
    if(e.isComposing)return;
    if(e.key==='Escape'){
      e.preventDefault();dialog.close();dialog.remove();
      root.querySelector('.find-tasks')?.focus();return;
    }
    if(e.key==='Enter'){e.preventDefault();list.querySelector('button')?.click();}
    if(e.key==='ArrowDown'){e.preventDefault();list.querySelector('button')?.focus();}
  });
  dialog.addEventListener('click',e=>{
    if(e.target===dialog||e.target.closest('[data-finder-close]')){dialog.close();dialog.remove();}
    else if(e.target.closest('button[data-panel]'))dialog.close();
  });
  dialog.addEventListener('cancel',()=>dialog.remove());
  root.querySelectorAll('.task-finder').forEach(d=>d.remove());
  root.append(dialog);filter();dialog.showModal();
}

async function jumpToTask(target,jump){
  if(!jump||target!==panel||!workspace||workspace.passwordChangeRequired)return;
  if(target==='activities'&&jump.startsWith('class:')&&workspace.user.role==='teacher'){
    const activity=workspace.activities.find(a=>a.id===jump.slice(6)&&!a.program);
    if(!activity){notify('활동 또는 담당 반이 변경되었습니다. 다시 확인하세요.');return;}
    selected=activity.id;render();
    const review=root.querySelector('.journal-review:not([hidden]):has(form.review)');
    if(!review){focusActivity();return;}
    jump='class-waiting';
  }
  if(target==='activities'&&jump==='class-waiting'&&workspace.user.role==='teacher'){
    const review=root.querySelector('.journal-review:not([hidden]):has(form.review)');
    if(review){
      review.open=true;
      review.querySelector('summary').focus({preventScroll:true});
      review.scrollIntoView({block:'start'});
    }else notify('지금 검토를 기다리는 학급 보고서가 없습니다.');
    return;
  }
  if(['annual','grade'].includes(target)&&jump==='pupil-search'){
    const input=root.querySelector('[data-find-student]');
    if(input){input.focus({preventScroll:true});input.scrollIntoView({block:'center'});return;}
  }
  if(target==='programs'&&jump==='waiting'){
    schoolUI.showWaiting();
    root.querySelector('h1')?.focus({preventScroll:true});return;
  }
  if(target==='accounts'&&workspace.user.role==='admin'&&jump.startsWith('teacher-room:')){
    const id=jump.slice('teacher-room:'.length);
    if(!workspace.accounts.some(a=>a.id===id&&a.role==='teacher'&&!a.paused))return;
    editingAccount=id;render();root.querySelector('#assign-rooms select')?.focus();return;
  }
  if(target==='placement'&&jump==='archive'){
    await placementUI.action('year');
    const heading=root.querySelector('[data-year-archive]');
    heading?.focus({preventScroll:true});heading?.scrollIntoView({block:'center'});return;
  }
  if(target==='placement'&&!workspace.yearPending&&['intake','promote','review'].includes(jump)){
    await placementUI.action(jump);
  }else if((target==='grade'&&['grade-work','grade-activities'].includes(jump))||
           (target==='usage'&&['usage-teachers','usage-ai'].includes(jump))){
    const action=root.querySelector('[data-do="'+jump+'"]');
    if(action)await schoolUI.action(action);
  }else if(target==='create'&&jump==='homeroom'&&workspace.rooms.length){
    schoolUI.pickKind('class');render();
  }else if(target==='profile'){
    const section=root.querySelector(jump==='trash'?'[data-plan-trash]':'[data-plan-form="subjects"]');
    if(section){section.tabIndex=-1;section.focus({preventScroll:true});section.scrollIntoView({block:'center'});}
    return;
  }
  if(target===panel)root.querySelector('h1')?.focus({preventScroll:true});
}

function render() {
  if(document.hidden) conceal();
  if (workspace.passwordChangeRequired) {
    root.innerHTML = firstPasswordPage();
    return;
  }
  const admin = workspace.user.role === 'admin';
  const teacher = workspace.user.role === 'teacher';
  if (!admin) plannerUI.start();
  const tabs=schoolUI.tabs();
  if (!tabs.some(t => t[0] === panel)) panel = admin?'dashboard':tabs[0][0];
  const menuTabs=teacher?tabs.filter(([id])=>!['create','activities','records','ai'].includes(id)):tabs;
  const currentMenu=teacher?({create:'programs',activities:'reviews',records:'reviews',ai:'profile'}[panel]||panel):panel;
  const heading=schoolUI.heading();
  const refreshButton='<button id="refresh" class="btn btn-outline">새로고침</button>';
  const pageActions=panel==='dashboard'&&!workspace.yearPending
    ? `<div class="dash-actions">${refreshButton}${usagePdfButton()}<button type="button" data-panel="accounts" class="btn btn-primary">${icons.users} 계정 관리</button></div>`
    : refreshButton;
  const title = editingAccount && panel === 'accounts' ? '계정 정보 수정' : tabs.find(t => t[0] === panel)[1];
  root.innerHTML = `<div class="app-shell"><aside class="sidebar">${brand}
    <div class="signed-in-card"><div class="signed-in-person"><span class="avatar">${h(workspace.user.name[0])}</span>
    <span><b>${h(workspace.user.name)}</b><small>${admin ? '관리자 · v'+uiVersion : teacher ? schoolUI.roleName() : '학생'}</small></span></div>
    <button id="logout" class="btn btn-outline signout-button">로그아웃</button></div>
    <nav class="nav-list">${menuTabs.map(([id,label,icon]) => `<button data-panel="${id}" aria-current="${currentMenu===id?'page':'false'}" class="nav-link ${currentMenu===id ? 'active' : ''}"><span class="nav-icon">${icons[icon]}</span>${label}</button>`).join('')}</nav>
    </aside><button type="button" class="nav-dismiss" aria-label="메뉴 닫기"></button><main class="main-area"><header class="topbar"><div class="topbar-left"><button class="mobile-menu" id="menu" aria-label="메뉴 열기">${icons.menu}</button><span class="crumb">${h(document.title)} / ${title}</span></div>
    <button type="button" class="find-tasks" aria-label="업무 찾기" title="업무 찾기" aria-haspopup="dialog">${icons.search}<span>업무 찾기</span></button>
    ${admin?'':plannerUI.bell()}<span class="year-pill">${workspace.school.year}학년도</span><button type="button" id="return-home" class="return-home" aria-label="시작 화면으로 돌아가기" title="시작 화면으로 돌아가기">${icons.home}<span>시작 화면</span></button></header><div class="main-content">
    ${workspace.trial?'<div class="year-banner">시험 공간 · 운영 자료와 분리됨 '+(workspace.trialAI&&workspace.user.role!=='student'?'· 외부 AI 허용 · 가상 자료만 사용 ':'')+'<a href="../">운영 화면으로</a></div>':''}
    ${admin&&workspace.yearPending&&!['placement','dashboard'].includes(panel)?'<div class="year-banner">새 학년도 명단을 등록할 차례입니다. <button class="ed-link" data-panel="placement">학년도 시작</button></div>':''}
    <div class="page-heading"><div><h1 tabindex="-1">${heading.title||title}</h1><p>${heading.subtitle||schoolUI.description[panel] || ({accounts:'등록된 학생과 교사를 찾고, 반 배정과 계정 사용 여부와 비밀번호를 관리합니다.',import:'학생 명단으로 학급과 계정을 한 번에 등록합니다.','import-teachers':'교사 계정과 담당 반·교과목을 한 번에 등록합니다.',issue:'교사와 학생에게 학교 계정을 개별로 발급합니다.',activities:teacher?'담당 반의 제출 기록을 읽고 피드백을 남기세요.':'참여한 활동을 골라 내가 한 일과 배운 점을 적으세요.',records:teacher?'확정 기록을 CSV로 받거나 학생을 선택해 과제물이 연결된 세특 근거 자료를 받으세요.':'내가 작성한 기록과 선생님의 피드백을 확인하세요.',new:'학생들이 기록할 활동과 참여 학급을 지정하세요.'})[panel]}</p></div>${pageActions}</div>
    ${schoolUI.view(panel) || (panel === 'accounts' ? accountsPage() : ['import','import-teachers'].includes(panel) ? importPage(panel === 'import-teachers') : panel === 'issue' ? issueAccountPage() : panel === 'activities' ? activityPage(teacher) : panel === 'new' ? newActivity() : recordsPage(teacher))}
    </div></main></div>`;
  if(panel==='courses')courseUI.filterRows();
  if(panel==='activities'||panel==='reviews'||panel==='programs')filterReports();
}

let refreshVersion=0,menuVersion=0,editVersion=0;
for(const type of ['input','change','submit'])root.addEventListener(type,()=>editVersion++,true);

// Stage navigation without clearing the visible editor. A later click or edit
// invalidates this intent, including while lazy assets are downloading.
async function navigate(button,target,{home=false,reload=false,courseId,courseBack}={}) {
  const intent=++menuVersion,edits=editVersion;
  const move={target,reload,courseId,courseBack,filter:button.dataset.filter||'',
    valid:()=>intent===menuVersion&&button.isConnected&&edits===editVersion};
  button.setAttribute('aria-busy','true');
  try {return await refresh(home,move);}
  catch(error){
    if(!move.valid())return;
    if(error.status===401||error.status===403)throw error;
    if(error instanceof TypeError||error.name==='AbortError'){
      notify('화면을 불러오지 못했습니다. 연결을 확인한 뒤 다시 시도하세요.');
      return;
    }
    throw error;
  } finally {button.removeAttribute('aria-busy');}
}
async function refresh(goHome=false,move=null,reviewForm=null) {
  const epoch=sessionEpoch,version=++refreshVersion;
  const stale=()=>epoch!==sessionEpoch||version!==refreshVersion||(move&&!move.valid());
  const requested=move?.target??panel;
  const overview=goHome||!requested||requested==='dashboard';
  let courseView,initialPanel;
  const requestedAt=Date.now();
  const result=await api(overview?'workspace?view=dashboard':requested==='usage'?'workspace?view=usage':'workspace');
  if(stale())return;
  // A data refresh alone leaves a pre-deployment tab executing its old menu.
  // Only navigate on entry or explicit Home, after the normal unsaved-work checks.
  if ((!requested||goHome)&&result.uiVersion!==uiVersion&&/^\d+\.\d+\.\d+$/.test(result.uiVersion)) {
    const target=new URL('./',location.href);
    target.searchParams.set('v',result.uiVersion);
    if (target.href!==location.href) {
      location.replace(target.href);
      return;
    }
  }
  if(!result.passwordChangeRequired) {
    const tabs=schoolUI.tabs(result);
    const target=goHome||!tabs.some(([id])=>id===requested)?tabs[0][0]:requested;
    const prepare=move&&workspace?.accessStamp===result.accessStamp&&!result.yearPending;
    [initialPanel]=await Promise.all([
      prepare?schoolUI.preparePanel(result,target):null,loadMenu(target),
      result.user.role==='admin'?null:loadAsset('planner-ui.js')
    ]);
    if(stale())return;
  }
  if(!goHome&&requested==='courses'&&!result.passwordChangeRequired&&!result.yearPending){
    result.courseData=result.user.role==='admin'?await api('admin/courses',{op:'list'}):await api('school/courses');
    if(stale())return;
    if(move&&result.user.role==='teacher'&&workspace?.accessStamp===result.accessStamp){
      courseView=await courseUI.prepareView(result,move);
      if(stale())return;
    }
  }
  if (!goHome&&requested==='discover'&&result.user.role==='student'&&!result.passwordChangeRequired) {
    result.discovery=await api('school/discover');
    if(stale())return;
  }
  if(!goHome&&(!move||move.reload)&&requested==='accounts'&&editingAccount&&result.user.role==='admin'&&!result.passwordChangeRequired) {
    const target=result.accounts.find(a=>a.id===editingAccount);
    if(target?.role==='student') Object.assign(target,await api('admin/detail',{id:target.id}));
    if(stale())return;
  }
  if(!goHome&&requested==='audit'&&result.user.role==='admin'&&!result.passwordChangeRequired) {
    result.audit=(await api('admin/audit',{})).rows;
    if(stale())return;
  }
  if (!goHome && requested==='placement' && result.user.role==='admin' && !result.passwordChangeRequired) {
    const summary=await api('admin/placement',{op:'status'});
    if(stale())return;
    result.placement=summary;
    result.yearInfo=await api('admin/year',{op:'status'});
    if(stale())return;
  }
  if(stale())return;
  // Fetching a menu on a slow network must never extend the server's session.
  if(Number.isFinite(result.expiresInMs)) {
    result.expiresInMs-=Math.max(0,Date.now()-requestedAt);
    if(result.expiresInMs<=0) {login();return;}
  }
  if(workspace?.accessStamp&&workspace.accessStamp!==result.accessStamp) {
    if (!overview&&result.user.role==='admin') return refresh(true);
    reportFilter=null;schoolUI.reset();selected='';studentFilter='';panel='';editingAccount='';issuedCredentials=[];resetTarget='';
  } else if(move&&!goHome){
    schoolUI.reset();
    if(!move.reload){
      if(panel==='dashboard'&&requested==='accounts'){
        accountQuery='';accountRole=move.filter;accountPage=0;
      }
      reportFilter=null;selected='';studentFilter='';issuedCredentials=[];resetTarget='';editingAccount='';
    }
    panel=requested;
    if(courseView)courseUI.installView(courseView);
  }
  workspace=result;accountSummary=null;
  if (goHome) {
    schoolUI.reset();if(typeof plannerUI!=='undefined')plannerUI.reset();
    reportFilter=null;panel=''; selected=''; studentFilter=''; editingAccount=''; resetTarget=''; issuedCredentials=[];
    accountQuery=''; accountOrder='class'; accountRole=''; accountPage=0;
  }
  if(initialPanel)schoolUI.installPanel(initialPanel);
  if (overview && workspace.user.role==='admin' && !workspace.passwordChangeRequired) panel='dashboard';
  clearTimeout(sessionTimer);
  if(Number.isFinite(workspace.expiresInMs)){
    sessionDeadline=Date.now()+workspace.expiresInMs;
    sessionTimer=setTimeout(checkSessionTime,workspace.expiresInMs+50);
  }
  if(reviewForm?.isConnected&&panel==='activities'&&workspace.user.role==='teacher'&&
     !workspace.passwordChangeRequired&&selected===reviewForm.dataset.activity){
    refreshClassReviews();
    const guide=root.querySelector('.review-guide');
    if(guide&&!document.activeElement?.closest('form.review')){
      const next=guide.querySelector('button');
      if(next){next.dataset.ready='1';filterReports();}
      (next&&!next.hidden?next:guide).focus({preventScroll:true});
      guide.scrollIntoView({block:'start'});
    }
  }else render();
  if (goHome||(move&&!move.reload)) {
    window.scrollTo(0,0);
    root.querySelector('h1')?.focus({preventScroll:true});
  }
  if (!initialPanel&&!workspace.passwordChangeRequired&&panel==='usage') await schoolUI.loadUsage();
  if (!initialPanel&&!workspace.passwordChangeRequired&&['grade','annual'].includes(panel)) await schoolUI.firstRoster();
  return epoch===sessionEpoch&&version===refreshVersion;
}

function failed(error) {
  if (error.status === 401 && workspace) login();
  notify(error.message);
}

root.addEventListener('submit', async event => {
  event.preventDefault();
  if (issuing) return;
  const form = event.target;
  if(form.dataset.courseForm)return courseUI.submit(form);
  if (form.dataset.yearAction) return yearUI.submit(form);
  if (form.dataset.placement) return placementUI.submit(form);
  if (form.dataset.planForm) return plannerUI.submit(form);
  if (form.dataset.school) return schoolUI.submit(form,event.submitter);
  const values = new FormData(form);
  const data = Object.fromEntries(values);
  const status = event.submitter?.value;
  if (form.id==='record') {
    const task=workspace.activities.find(a=>a.id===form.dataset.activity);
    try {
      clearReportError(form);
      const missing=status==='submitted'&&missingReportField(data,task.fileMode,retainedIds(form).length||pendingFiles.get(form)?.length);
      if(missing){
        const [name,message]=missing;
        const input=form.elements.namedItem(name);
        const block=input.closest('.field,.assignment-field');
        const error=document.createElement('p');
        error.className='report-error';error.id='report-error';error.setAttribute('role','alert');error.textContent=message;
        block.append(error);
        input.setAttribute('aria-invalid','true');
        input.setAttribute('aria-errormessage',error.id);
        input.focus({preventScroll:true});block.scrollIntoView({block:'center'});
        return;
      }
      data.questionVersion=task.questionVersion||0;
      data.answers=reportQuestions.collect(form,values,task.questions,status==='submitted');
      if(status==='draft'&&!retainedIds(form).length&&!pendingFiles.get(form)?.length&&
         ![data.doing,data.learning,data.next,...Object.values(data.answers||{})].some(v=>Array.isArray(v)?v.length:String(v??'').trim()))
        throw Error('저장할 내용이 없습니다. 글이나 답변을 입력하거나 파일을 첨부하세요. 기존 저장본은 유지됩니다.');
      for (const k of Object.keys(data)) if (k.startsWith('answer-')) delete data[k];
    } catch(error) {failed(error);return;}
  }
  if(form.matches('form.review')&&status==='returned'&&!data.feedback?.trim()){
    form.elements.feedback.focus();notify('보완할 내용을 학생에게 알려 주세요.');return;
  }
  const subjects = data.subjects?.trim() ? data.subjects.split('|') : [];
  const bulkImport = form.id === 'import-students' || form.id === 'import-teachers';
  const controls = [...form.querySelectorAll(form.id === 'record'||form.matches('form.review')||bulkImport ? 'button:enabled, input:enabled, select:enabled, textarea:enabled' : 'button:enabled')];
  form.dataset.submitting="true";
  controls.forEach(el => el.disabled = true);
  try {
    if (form.id === 'first-password') {
      if (data.password !== data.confirmation) throw new Error('두 비밀번호가 일치하지 않습니다.');
      await api('first-password', { password: data.password });
      login();
      notify('비밀번호를 설정했습니다. 새 비밀번호로 로그인하세요.');
      return;
    } else if(form.id==='account-state') {
      const a=accountSummary;
      if(!['pause','resume','delete','handover','cleanup'].includes(status)) return;
      const keys=values.getAll('emptyWork');
      const confirmId=status==='cleanup'?data.cleanupId:status==='delete'?data.erase:a.id;
      if(status==='cleanup'&&!keys.length)throw Error('정리할 빈 활동을 먼저 선택하세요.');
      if(confirmId!==a.id) throw Error('대상 계정의 아이디를 정확히 입력하세요.');
      if(status==='handover'&&!data.to) throw Error('인계받을 교사를 선택하세요.');
      const detail=status==='cleanup'?'선택한 활동 '+keys.length+'개와 회차·질문을 영구 삭제할까요?\n'+
        a.work.filter(w=>keys.includes(w.key)).map(w=>'• '+w.title+' ('+w.day+')').join('\n')+'\n계정은 유지됩니다. 삭제한 활동은 복구할 수 없습니다.':
        status==='delete'?'계정을 영구 삭제할까요? 복구할 수 없습니다.':
        status==='handover'?data.to+' 교사에게 이번 학년도 활동 전체를 인계할까요?':(status==='pause'?'이 계정의 사용을 중지할까요?':'이 계정의 사용을 재개할까요?');
      if(!confirm(a.name+' ('+a.id+')\n'+detail)) return;
      const intent=menuVersion,epoch=sessionEpoch;
      const result=await api('admin/lifecycle',{action:status,id:a.id,revision:a.revision,confirm:confirmId,to:data.to,keys:status==='cleanup'?keys:undefined});
      if(!form.isConnected||accountSummary!==a)return;
      accountSummary=null;
      await refresh();
      if(epoch!==sessionEpoch||intent!==menuVersion||panel!=='accounts'||workspace?.user.role!=='admin')return;
      if(result.summary){
        accountSummary=result.summary;
        render();
        focusAccount();
      }
      notify({cleanup:'빈 활동 '+keys.length+'개를 삭제했습니다. 계정은 사용 중지 상태입니다.',delete:'계정을 삭제했습니다.',pause:'계정 사용을 중지했습니다.',resume:'계정 사용을 재개했습니다.',handover:'활동을 인계했습니다.'}[status]);
      return;
    } else if(form.id==='class-reviewers'){
      const a=workspace.activities.find(a=>a.id===form.dataset.activity);
      await api('school/reviewers',{activity:a.id,teachers:values.getAll('reviewer'),previous:a.reviewers});
    } else if (bulkImport || form.id === 'reset-student') {
      issuing = true;
      const message = form.querySelector('.form-message');
      const epoch=sessionEpoch;
      if(bulkImport&&!rosterPreviews.has(form)){
        message.textContent='아이디와 학급 배정을 확인하고 있습니다.';
        const csv=await readRosterFile(data.file);
        if(epoch!==sessionEpoch||!form.isConnected)return;
        const {rows}=await api('admin/'+form.id,{csv,preview:true,year:workspace.school.year});
        if(epoch!==sessionEpoch||!form.isConnected)return;
        reviewRoster(form,csv,rows,form.id==='import-teachers');
        message.textContent='';
        return;
      }
      message.textContent = '임시 비밀번호를 발급하고 있습니다. 이 화면에서 기다려 주세요.';
      const result = bulkImport ? await api('admin/' + form.id,{csv:rosterPreviews.get(form),year:workspace.school.year}) : await api('admin/reset-'+workspace.accounts.find(a=>a.id===resetTarget).role,{id:resetTarget});
      if(epoch!==sessionEpoch||!form.isConnected)return;
      issuedCredentials = result.issued;
      resetTarget = '';
      render();
      root.querySelector('.issue-result')?.focus();
      return;
    } else if (form.id === 'issue-account') {
      await api('admin/accounts', { id: data.accountId, name: data.displayName, role: data.accountRole, password: data.password, rooms: values.getAll('room').filter(s=>s.trim()), subjects, profile:{number:data.seat,phone:data.phone} });
      panel = 'accounts';
      form.reset();
    } else if (form.id === 'assign-rooms') {
      const target = workspace.accounts.find(a => a.id === editingAccount);
      await api('admin/rooms', { id: target.id, name:data.personName, previousName:target.name, previousRooms: target.rooms, previousSubjects: target.subjects, rooms: values.getAll('room').filter(s=>s.trim()), subjects, profile:{number:data.seat,phone:data.phone}, previousProfile:{number:target.number,phone:target.phone} });
      editingAccount = '';
    } else if (form.id === 'activity') {
      const created=await submitActivity(form,'activity',{...data,categories:values.getAll('categories')});
      if(!form.isConnected)return;
      selected=created.id;
      studentFilter='';
      panel='activities';
      await refresh();
      if(panel==='activities'&&selected===created.id){
        focusActivity();
        notify(data.room+'에 활동을 등록했습니다. 이 화면에서 제출물을 확인하세요.');
      }
      return;
    } else {
      const payload = { ...data, ...form.dataset, version: Number(form.dataset.version), status };
      if (form.id === 'record') {
        issuing = true;
        payload.attachments = await uploadAssignments(form);
        await saveReport(payload, form.querySelector('.form-message'));
        return;
      }
      await api('review',{...payload,finalReview:true});
      if(!form.isConnected)return;
      await refresh(false,null,form);
      notify(status==='returned'?'학생에게 보완을 요청했습니다.':'보고서를 확정했습니다.');
      return;
    }
    await refresh();
    notify('서버에 저장했습니다.');
  } catch (error) {
    const message = form.querySelector('.form-message');
    if (message) message.textContent = error.message;
    if(form.id==='account-state'&&error.status===409&&form.isConnected){
      const prior=accountSummary;
      try {
        const fresh=await api('admin/summary',{id:prior.id});
        if(form.isConnected&&accountSummary===prior){accountSummary=fresh;render();focusAccount();}
      } catch { if(form.isConnected) await refresh().catch(failed); }
    }
    failed(error);
  }
  finally { delete form.dataset.submitting; issuing = false; controls.forEach(el => el.disabled = false); }
});

root.addEventListener('keydown',event=>{
  if(event.key!=='Enter'||event.isComposing||event.keyCode===229)return;
  if(event.target.matches('[data-roster-query]'))event.preventDefault();
  if(event.target.matches('.sch-picker input[name=query]')){
    event.preventDefault();
    event.target.form.querySelector('[data-do=search]')?.click();
  }
});
root.addEventListener('input', event => {
  if(event.target.matches('[data-roster-query]')){
    const box=event.target.closest('[data-roster-preview]');
    const q=event.target.value.toLowerCase().replace(/\s/g,'');
    let n=0;
    for(const row of box.querySelectorAll('tbody tr')){
      row.hidden=!row.textContent.toLowerCase().replace(/\s/g,'').includes(q);
      if(!row.hidden)n++;
    }
    box.querySelector('.roster-inspect').scrollTop=0;
    box.querySelector('[data-roster-found]').textContent=(q?'검색 결과 '+n+'명 · ':'')+'등록 대상은 전체 명단입니다.';
    return;
  }
  if(event.target.form?.id==='account-state'){
    const message=event.target.form.querySelector('.form-message');
    if(message.textContent) {
      message.textContent='';
      document.querySelector('#toast')?.classList.remove('show');
    }
  }
  if (event.target.id==='teacher-search') return schoolUI.filterTeachers();
  if (event.target.matches('.sch-picker [name=query],.sch-picker [name=searchRoom]')||event.target.id==='ed-body'||event.target.hasAttribute('data-duty-query')||event.target.dataset.meter) return schoolUI.input(event.target);
  if (event.target.hasAttribute('data-find-student')) {
    schoolUI.rememberSearch(event.target.value);
    const term=event.target.value.trim().toLowerCase();
    const rows=[...root.querySelectorAll('[data-student-line]')];
    for (const row of rows) row.hidden=!row.dataset.studentLine.toLowerCase().includes(term);
    const area=root.querySelector('[data-grade-hits]');
    if(area) {
      area.hidden=!term;
      root.querySelector('[data-grade-classes]').hidden=!!term;
    }
    const message=root.querySelector('[data-no-results]');
    if (message) message.hidden=rows.some(row=>!row.hidden);
    return;
  }
  if (event.target.id === 'account-search') {
    accountQuery = event.target.value; accountPage = 0;
    document.querySelector('#account-results').innerHTML = accountRows();
  }
});
// Selecting the same path again can produce a cancel event after a local edit.
function invalidateRoster(event){
  if(event.target.matches('#import-students input[type=file],#import-teachers input[type=file]')){
    const form=event.target.form;
    rosterPreviews.delete(form);
    form.querySelector('[data-roster-preview]').replaceChildren();
    form.querySelector('.form-message').textContent='';
    form.querySelector('[type=submit]').textContent='명단 미리보기';
  }
}
root.addEventListener('cancel',invalidateRoster,true);
root.addEventListener('change',event => {
  invalidateRoster(event);
  if (event.target.name==='categories'&&event.target.checked) {
    const set=workspace.areas;
    for (const el of event.target.form.querySelectorAll('[name=categories]')) {
      if (el!==event.target && (!set.includes(event.target.value)||!set.includes(el.value))) el.checked=false;
    }
  }
  if (event.target.closest('.school-ui')) return schoolUI.change(event.target);
  if (event.target.id === 'assignment-picker') { selectFiles(event.target); return; }
  if (event.target.id === 'account-order' || event.target.id === 'role-filter') {
    if (event.target.id === 'account-order') accountOrder = event.target.value;
    else accountRole = event.target.value;
    accountPage = 0;
    document.querySelector('#account-results').innerHTML = accountRows();
  }
  if (event.target.name === 'accountRole') {
    const form = event.target.form;
    const teacher = event.target.value === 'teacher';
    form.querySelector('[data-subject-fields]').hidden = !teacher;
    form.elements.subjects.disabled = !teacher;
    form.querySelector('.student-profile').hidden = teacher;
    form.querySelector('.student-profile').querySelectorAll('input').forEach(i => i.disabled = teacher);
    form.querySelectorAll('[name=room]').forEach(i=>i.required=!teacher);
    form.querySelector('[data-add-room]').hidden = !teacher;
    if (!teacher) [...form.querySelectorAll('.journal-room-input')].slice(1).forEach(row => row.remove());
  }
  if (event.target.id === 'filter') {
    studentFilter = event.target.value;
    render();
    root.querySelector('#filter')?.focus({preventScroll:true});
  }
});
// Forms outside the editor and submission screen also hold unsaved work.
function markHomeEdit(event) {
  const f=event.target.form;
  if (f?.matches('[data-year-action],[data-placement],[data-plan-form],#activity,#class-reviewers,[data-course-form="request"],#issue-account,#assign-rooms,#import-students,#import-teachers,form.review,[data-school="schedule"],[data-school="change-questions"],[data-school="create"],[data-school="structure"],[data-school="roles"],[data-school="key"]') &&
      !['teacher','query','searchRoom'].includes(event.target.name)) f.dataset.homeEdit='true';
}
root.addEventListener('input',markHomeEdit);
root.addEventListener('change',markHomeEdit);

root.addEventListener('click',async event => {
  const bulk=event.target.closest('a[data-bulk]');
  if(bulk&&!confirm(bulk.dataset.bulk+' · '+bulk.textContent.trim()+' 파일을 내려받을까요? 개인정보가 포함될 수 있습니다.')) {event.preventDefault();return;}
  const button = event.target.closest('button');
  if (!button || issuing) return;
  try {
    if(button.hasAttribute('data-next-review'))return jumpToTask('activities','class-waiting');
    if(button.classList.contains('find-tasks'))return findTasks();
    if(button.hasAttribute('data-ticket-export')&&issuedCredentials.length){
      if(!confirm('아이디와 임시 비밀번호가 포함됩니다. 본인에게만 개별 전달하고 발급표를 삭제하세요. 내려받을까요?'))return;
      await loadAsset('year-ui.js');
      if(button.isConnected&&issuedCredentials.length)yearUI.csv('임시비밀번호-발급표',[['이름','로그인 아이디','임시 비밀번호'],...issuedCredentials.map(a=>[a.name,a.id,a.password])]);
      return;
    }
    if (button.hasAttribute('data-usage-pdf')) return await downloadUsagePdf(button);
    if(button.dataset.adjacent){
      if(schoolUI.canLeave()) await schoolUI.adjacent(button.dataset.adjacent);
      return;
    }
    if(button.dataset.course){
      await loadAsset('course-ui.js');
      if(button.isConnected)return await courseUI.action(button);
      return;
    }
    if (button.dataset.yearAction) return await yearUI.action(button);
    if (button.dataset.placement) return await placementUI.action(button.dataset.placement);
    if (button.dataset.plan) return await plannerUI.action(button);
    if (button.id==='return-home') {
      if (root.querySelector('form[data-submitting],form[data-busy]')) return notify('저장 중입니다. 잠시 후 다시 시도하세요.');
      if (issuedCredentials.length && !confirm('임시 비밀번호는 다시 볼 수 없습니다. 보관을 마치고 시작 화면으로 이동할까요?')) return;
      const edited=root.querySelector('form[data-home-edit],form[data-school="add"] [data-do="unpick"]');
      if (edited ? !confirm('저장하지 않은 변경 내용을 버리고 시작 화면으로 이동할까요?') : !schoolUI.canLeave()) return;
      button.disabled=true;
      try { await navigate(button,'',{home:true}); } finally {button.disabled=false;}
      return;
    }
    if (button.hasAttribute('data-remove-room')) button.form.dataset.homeEdit='true';
    if ((button.dataset.panel||button.dataset.activity||['refresh','logout'].includes(button.id)) && !schoolUI.canLeave()) return;
    if (button.dataset.kind) {
      if(!schoolUI.canLeave()) return;
      schoolUI.pickKind(button.dataset.kind);
      render(); return;
    }
    if (button.dataset.do) return await schoolUI.action(button);
    if (button.dataset.private) {
      const kind=button.dataset.private;
      if(kind==='export'&&!studentFilter&&!confirm('담당 학급 확정 자료 '+workspace.records.filter(r=>r.status==='approved').length+'건을 모두 내려받을까요?')) return;
      return await privateDownload(kind,{student:studentFilter},kind==='export'?'확정기록.csv':'확정근거.json',()=>button.isConnected);
    }
    if (button.hasAttribute('data-drop-pending')) {
      const form = button.form;
      renderPending(form, pendingFiles.get(form).filter((_,i) => i !== Number(button.dataset.dropPending)));
      form.querySelector('.form-message').textContent = '';
    }
    else if (button.id === 'logout') { await api('logout',{}); sessionChanges?.postMessage('logout'); login(); }
    else if (button.id === 'refresh') {
      if (!issuedCredentials.length) {
        const context=schoolUI.context();
        const y=window.scrollY;
        if(!await navigate(button,panel,{reload:true}))return;
        await schoolUI.restore(context);
        window.scrollTo(0,y);
      }
    }
    else if (button.hasAttribute('data-dismiss')) { issuedCredentials = []; panel = 'accounts'; await refresh(); }
    else if (button.dataset.reset) { resetTarget = button.dataset.reset; render(); }
    else if (button.dataset.step) { accountPage += Number(button.dataset.step); document.querySelector('#account-results').innerHTML = accountRows(); }
    else if (button.id === 'menu' || button.classList.contains('nav-dismiss')) document.querySelector('.sidebar').classList.toggle('open');
    else if (button.hasAttribute('data-add-room')) {
      const list = button.form.querySelector('[data-room-list]');
      list.insertAdjacentHTML('beforeend',roomInput('',true));
      list.lastElementChild.querySelector('select').focus();
    }
    else if (button.hasAttribute('data-remove-room')) button.closest('.journal-room-input').remove();
    else if (button.dataset.manage) {
      const a=await api('admin/summary',{id:button.dataset.manage});
      if(button.isConnected){accountSummary=a;render();focusAccount();}
    }
    else if (button.dataset.editRooms) {
      const a=workspace.accounts.find(a=>a.id===button.dataset.editRooms);
      const detail=a.role==='student'?await api('admin/detail',{id:a.id}):{};
      if(button.isConnected){Object.assign(a,detail);editingAccount=a.id;render();}
    }
    else if (button.dataset.panel) {
      if (issuedCredentials.length && !confirm('임시 비밀번호를 다시 볼 수 없습니다. 전달을 마치고 이동할까요?')) return;
      if(await navigate(button,button.dataset.panel))await jumpToTask(button.dataset.panel,button.dataset.jump);
    }
    else if (button.dataset.activity) { selected = button.dataset.activity; studentFilter = ''; render(); focusActivity(); }
    else if (button.dataset.open) {
      selected = button.dataset.open;
      studentFilter = button.dataset.student;
      panel = 'activities';
      render();
      document.querySelector('.journal-review')?.setAttribute('open','');
    }
  } catch (error) { failed(error); }
});

root.addEventListener('input',event=>{
  const field=event.target,form=field.form;
  if(form?.id==='record'&&(field.hasAttribute('aria-errormessage')||field.id==='assignment-picker'||field.hasAttribute('data-drop-file')))
    clearReportError(form);
});

// Recovery stays in the encrypted school database. Never cache a form in browser storage.
(()=>{
  if(typeof MutationObserver==='undefined')return;
  const watched=new WeakSet(), pending=new Set();
  const wanted={report:/^(doing|learning|next|answer-.+)$/,review:/^feedback$/,
    course:/^body$/,section:/^(body|basis)$/,note:/^(body|area|day)$/};
  function mount(f){
    if(watched.has(f)||!f.isConnected||!workspace?.accessStamp||f.closest('details:not([open])'))return;
    watched.add(f);
    const {copy:kind,pupil:student,entry='',version}=f.dataset,epoch=sessionEpoch;
    const context={kind,student,entry,questions:Number(f.dataset.questions||0),base:Number(version),year:workspace.school.year,stamp:workspace.accessStamp};
    const current=()=>epoch===sessionEpoch&&workspace?.accessStamp===context.stamp;
    const send=(op,extra={})=>api('work-copy',{...context,op,...extra,editToken:f.dataset.editToken},12000);
    const read=()=>[...new FormData(f)].filter(([k,v])=>wanted[kind].test(k)&&typeof v==='string');
    const bar=document.createElement('div'),label=document.createElement('span');
    bar.className='copy-status';label.setAttribute('role','status');bar.append(label);f.prepend(bar);
    function say(text,warn=false){
      label.textContent=text;
      bar.classList.toggle('copy-alert',warn);
    }
    function button(text,action){
      const b=document.createElement('button');b.type='button';b.className='btn btn-small btn-outline';
      b.textContent=text;b.addEventListener('click',action);bar.append(b);
    }
    const initial=JSON.stringify(read());
    const hint=kind==='report'?'입력한 글은 자동 보관됩니다.'+
      (f.querySelector('#assignment-picker')?' 파일은 임시 저장하거나 제출할 때 올라갑니다.':''):
      kind==='review'?'의견은 7일간 자동 보관됩니다. 학생에게 보내려면 보완 요청이나 기록 확정을 누르세요.':
      '작성 내용은 7일간 자동 보관됩니다. 완료하려면 저장하세요.';
    let token='',busy=false,ready=false,timer,snapshot,blocked=false,restoring=false;
    let retries=0,retryTimer,uncertain,compare=false;
    function retry(error,operation){
      if(error.status&&error.status<500&&![408,429].includes(error.status))return false;
      if(!current()||!f.isConnected)return false;
      clearTimeout(timer);
      const seconds=Math.min(30,2**Math.min(5,retries++));
      say('연결이 불안정해 아직 보관하지 못했습니다. '+seconds+'초 후 다시 시도합니다. 이 화면을 유지하세요.',true);
      retryTimer=setTimeout(()=>{
        retryTimer=null;
        if(current()&&f.isConnected)operation();
      },seconds*1000);
      return true;
    }
    f.addEventListener('submit',e=>{
      if(compare){e.preventDefault();e.stopImmediatePropagation();notify('현재 저장본과 내 보관본을 비교한 뒤 이어 쓸 내용을 선택하세요.');}
    },true);
    const clear=()=>{pending.delete(flush);clearTimeout(timer);};
    function fail(error){
      clear();
      blocked=true;
      say(error.status===409||error.status===403?error.message:'자동 보관이 중단됐습니다. 화면을 나가기 전에 직접 저장하세요.',true);
    }
    async function flush(){
      if(!current()||blocked){clear();return;}
      if(!ready||busy||retryTimer||(!snapshot&&!uncertain))return;
      busy=true;
      clear();
      const replay=!!uncertain,fields=uncertain||snapshot;
      if(!replay)snapshot=null;
      try{
        const result=await send('put',{token,fields,retry:replay});
        uncertain=null;retries=0;token=result.token;
        if(!snapshot)say(result.empty?'빈 보관본을 정리했습니다. 정식 저장본은 유지됩니다.':'자동 보관됨 · '+(kind==='report'?'제출 전입니다.':kind==='review'?'학생에게 보내기 전입니다.':'최종 저장 전입니다.'));
      }catch(error){
        if(retry(error,flush))uncertain=fields;
        else fail(error);
      }finally{busy=false;if(snapshot&&!blocked&&!retryTimer)flush();}
    }
    flush.detached=()=>!f.isConnected;
    function change(e){
      if(restoring||blocked||!wanted[kind].test(e.target.name))return;
      snapshot=read();clearTimeout(timer);
      if(!ready&&token){
        say('이전 보관본을 불러오거나 지운 뒤 자동 보관을 계속할 수 있습니다.',true);
        return;
      }
      pending.add(flush);
      if(ready&&!retryTimer)say('자동 보관 중…');
      timer=setTimeout(flush,1000);
    }
    f.addEventListener('input',change);f.addEventListener('change',change);
    f.addEventListener('focusout',()=>{if(snapshot)flush();});
    async function load(){
      try{
        const r=await send('get');
        if(!current()){clear();return;}
        token=r.token;retries=0;
        if(!token||JSON.stringify(r.fields)===initial||JSON.stringify(r.fields)===JSON.stringify(read())){
          ready=true;say(token?'자동 보관된 내용과 같습니다.':hint);
          if(snapshot)flush();
          return;
        }
        const resume=()=>{bar.replaceChildren(label);compare=false;ready=true;say(hint);if(snapshot)flush();};
        say('이전에 작성한 내용이 있습니다. '+new Date(r.updated).toLocaleString('ko-KR'));
        if(r.stale){
          compare=true;
          say('내가 작성한 뒤 저장본이 바뀌었습니다. 아래 문장과 내 보관본을 비교하세요.',true);
          const detail=document.createElement('details'),summary=document.createElement('summary'),text=document.createElement('p');
          summary.textContent='내 보관본 보기';
          text.className='journal-text';text.textContent=r.fields.filter(([k])=>k!=='basis').map(([,v])=>v).join('\n');
          detail.append(summary,text);bar.append(detail);
        }
        button(r.stale?'내 보관본 이어서 쓰기':'이어서 쓰기',()=>{
          if(f.classList.contains('edit-busy'))return notify('편집이 가능할 때 이전 내용을 불러오세요.');
          if(r.stale&&!confirm('최신 저장본은 유지하고 편집란에 내 보관본을 불러올까요?'))return;
          if(!current()||!f.isConnected||snapshot&&!confirm('지금 입력한 내용을 이전에 보관한 내용으로 바꿀까요?'))return;
          restoring=true;
          for(const el of f.elements){
            if(!wanted[kind].test(el.name)||el.disabled||el.readOnly)continue;
            const values=r.fields.filter(([k])=>k===el.name).map(x=>x[1]);
            if(el.type==='checkbox'||el.type==='radio')el.checked=values.includes(el.value);
            else if(values.length)el.value=values[0];
            el.dispatchEvent(new Event('input',{bubbles:true}));
          }
          restoring=false;clear();snapshot=null;resume();say('이전 내용을 불러왔습니다. 확인 후 저장하세요.');
          if(r.stale){snapshot=read();flush();}
        });
        button(r.stale?'내 보관본 지우고 현재 문장 유지':'보관본 지우기',async()=>{
          if(f.classList.contains('edit-busy'))return notify('편집이 가능할 때 보관본을 정리하세요.');
          if(!current()||!f.isConnected||!confirm('이전에 자동 보관한 내용만 지울까요? 정식 저장본은 유지됩니다.'))return;
          for(const b of bar.querySelectorAll('button'))b.disabled=true;
          try{await send('drop',{token});token='';resume();}catch(error){
            for(const b of bar.querySelectorAll('button'))b.disabled=false;
            say(error.message||'보관본을 정리하지 못했습니다. 다시 시도하세요.',true);
          }
        });
        clear();
      }catch(error){if(!retry(error,load))fail(error);}
    }
    load();
  }
  const scan=node=>{
    if(node.nodeType!==1)return;
    if(node.matches('form[data-copy]'))mount(node);
    node.querySelectorAll('form[data-copy]').forEach(mount);
  };
  new MutationObserver(changes=>{
    for(const c of changes)for(const node of c.addedNodes)scan(node);
    for(const run of pending)if(run.detached())run();
  }).observe(document.body,{childList:true,subtree:true});
  document.addEventListener('toggle',e=>{if(e.target.open)scan(e.target);},true);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)for(const run of pending)run();});
  scan(document.body);
})();

// Reading a student's file is never exclusive. Reserve only the record being
// edited. A missed release expires on the server and never replaces a version.
(()=>{
  if(typeof MutationObserver==='undefined')return;
  const live=new Map();
  function attach(f){
    const {copy,pupil:student,entry,version}=f.dataset;
    const kind=copy==='review'||f.dataset.school==='revise'?'revision':copy;
    if(!student||!entry||!['section','note','revision'].includes(kind)||!workspace?.accessStamp||
       live.has(f)||!f.isConnected||f.closest('details:not([open])'))return;
    const peer=f.dataset.school==='revise'?f.parentElement.querySelector('form[data-school=review]'):null;
    if(f.dataset.school==='review'&&f.parentElement.querySelector('form[data-school=revise][data-entry]'))return;
    const forms=peer?[f,peer]:[f],epoch=sessionEpoch;
    const token=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
    for(const el of forms)el.dataset.editToken=token;
    const context={student,entry,kind,token,base:Number(version),stamp:workspace.accessStamp,year:workspace.school.year};
    const send=op=>api('work-copy',{...context,op},10000);
    const current=()=>epoch===sessionEpoch&&workspace?.accessStamp===context.stamp;
    const bar=document.createElement('div'),label=document.createElement('span'),again=document.createElement('button');
    bar.hidden=true;bar.className='editing-notice';label.setAttribute('role','status');
    again.type='button';again.className='btn btn-small btn-outline';again.textContent='다시 확인';
    bar.append(label,again);f.prepend(bar);
    const banner=kind==='section'?root.querySelector('[data-editing-banner]'):null;
    const fields=forms.flatMap(el=>[...el.querySelectorAll('textarea:not([readonly]),select[name=area],input[name=day]')]);
    let held=false,ended=false,busy=false,blocked=false,stale=false,pending=false,last=0,updated=0;
    const watch=()=>f.isConnected&&!f.closest('details:not([open])')&&current();
    function status(message,stop){
      if(label.textContent!==message)label.textContent=message;
      bar.hidden=!message;
      if(blocked===stop)return;
      blocked=stop;
      for(const el of fields)if(el.tagName==='SELECT')el.disabled=stop;else el.readOnly=stop;
      for(const el of forms)el.classList.toggle('edit-busy',stop);
    }
    function release(){
      if(held&&current())send('release').catch(()=>{});
      held=false;
    }
    async function check(acquire=false){
      if(ended||!watch()||document.hidden||stale)return;
      if(busy){pending||=acquire;return;}
      busy=true;
      try{
        const state=await send(acquire?'lock':'peek');
        if(acquire)held=state.locked;
        if(ended||!watch()){release();return;}
        const same=state.others.find(r=>r.same);
        if(banner){
          const text=[...new Set(state.others.map(r=>r.ownTab?'내 다른 탭에서 '+r.label+' 수정 중':r.name+' 선생님이 '+r.label+' 수정 중'))].join(' · ');
          if(banner.textContent!==text)banner.textContent=text;
          banner.hidden=!text;
        }
        stale=state.stale;
        if(stale){
          held=false;
          status('다른 화면에서 저장했습니다. 입력한 내용은 아직 저장되지 않았습니다.',true);
          if(kind==='revision'){again.hidden=true;label.textContent+=' 보고서를 다시 열어 주세요.';}
          else{again.textContent='최신 저장본 확인';again.dataset.do='ed-latest';}
        }else if(same){
          held=false;last=0;
          const who=same.ownTab?'다른 탭이나 창에서 이 항목을':same.name+' 선생님이';
          status(who+' 수정 중입니다. 지금은 읽기만 가능하며, 편집이 끝나면 다시 열립니다.',true);
        }else{
          if(acquire)updated=Date.now();
          status('',false);
        }
      }catch(error){
        if(!ended&&watch())status(error.status===403||error.status===404?error.message:'편집 가능 여부를 확인하지 못했습니다. 입력 내용은 유지됩니다.',true);
      }finally{
        busy=false;
        if(pending){pending=false;check(true);}
      }
    }
    function start(){
      last=Date.now();
      if(!held||last-updated>30000)check(true);
    }
    function prevent(e){
      if(blocked){e.preventDefault();e.stopImmediatePropagation();notify(label.textContent);}
    }
    function end(){
      ended=true;clearInterval(timer);live.delete(f);release();
      for(const el of fields){el.removeEventListener('focus',start);el.removeEventListener('input',start);}
      for(const el of forms){
        el.removeEventListener('submit',prevent,true);
        if(el.dataset.editToken===token)delete el.dataset.editToken;
      }
      status('',false);bar.remove();
    }
    for(const el of fields){el.addEventListener('focus',start);el.addEventListener('input',start);}
    for(const el of forms)el.addEventListener('submit',prevent,true);
    const tick=()=>{
      if(!watch()){end();return;}
      if(document.hidden)return;
      if(held&&Date.now()-last>=60000)release();
      check(held&&Date.now()-updated>30000);
    };
    const timer=setInterval(tick,10000);
    live.set(f,{watch,end,tick,release});
    again.onclick=()=>{if(!stale)check();};
    if(kind==='note'||fields.includes(document.activeElement))start();else check();
  }
  const scan=node=>{
    if(node.nodeType!==1)return;
    const q='form[data-copy],form[data-school=revise]';
    if(node.matches(q))attach(node);
    node.querySelectorAll(q).forEach(attach);
  };
  new MutationObserver(changes=>{
    for(const work of live.values())if(!work.watch())work.end();
    for(const c of changes)for(const node of c.addedNodes)scan(node);
  }).observe(document.body,{childList:true,subtree:true});
  document.addEventListener('toggle',e=>{
    if(e.target.open)scan(e.target);
    else for(const work of live.values())if(!work.watch())work.end();
  },true);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)for(const work of live.values())work.tick();});
  window.addEventListener('pagehide',()=>{for(const work of live.values())work.release();});
  scan(document.body);
})();
