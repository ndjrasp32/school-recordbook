'use strict';

let selected = '';
let studentFilter = '';
let editingAccount = '';
let panel = '';
const states = { missing: '미입력', draft: '작성 중', submitted: '검토 대기', returned: '보완 요청', approved: '확정' };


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
    if(state.stamp!==workspace.accessStamp) {
      login();
      notify('계정이나 담당 범위가 변경됐습니다. 다시 로그인하세요.');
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
function login() {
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
  studentFilter = '';
  panel = '';
  schoolUI.reset();
  showSignIn();
}

function tag(status = 'missing') {
  const color = { approved: 'tag-green', submitted: 'tag-blue', returned: 'tag-orange', draft: 'tag-gray' }[status] || 'tag-gray';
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
  if (submitted&&workspace.planner.hideDone) selected='';
  render();
  notify(savedMessage);
}

function write(a) {
  const r = workspace.records.find(row => row.activity === a.id);
  const previousRoom = !a.program && !workspace.rooms.includes(a.room);
  const closed=a.deadline && a.deadline<workspace.serverNow && r?.status!=='returned' && !(r?.status==='draft'&&r.reviewer);
  const locked = previousRoom || closed || ['approved','submitted'].includes(r?.status);
  return `<section class="panel journal-panel">
    <div class="form-title-row"><div><small>${h(a.room)} · ${h(a.teacher)} 선생님 · ${activityArea(a)}</small><h2>${h(a.title)}</h2></div>${plannerUI.complete(r)?'<span class="tag tag-green">제출 완료 · '+(r.status==='approved'?'교사 확정':'검토 대기')+'</span>':tag(r?.status)}</div>
    ${a.deadline ? '<p class="notice">제출 기한 '+h(a.deadline.replace('T',' '))+' (한국 시간)'+(closed?' · 마감':'')+'</p>' : ''}
    ${previousRoom ? '<p class="notice">이전 반에서 작성한 기록입니다. 열람만 할 수 있습니다.</p>' : ''}
    <div class="prompt-note"><b>활동 안내</b><div class="journal-text">${h(a.guide)}</div></div>
    ${r?.feedback ? `<div class="notice journal-text"><b>교사 피드백</b> ${h(r.feedback)}</div>` : ''}
    <form id="record" data-version="${r?.version || 0}" data-activity="${h(a.id)}">
    ${textarea('doing','내가 한 일',r?.doing,locked)}${textarea('learning','배운 점과 새롭게 알게 된 점',r?.learning,locked)}
    ${textarea('next','다음에 더 해보고 싶은 것 (선택)',r?.next,locked)}
    ${reportQuestions.fields(a.questions,r?.answers,locked)}
    ${attachmentField(r?.attachments || [], locked, a.fileMode)}
    ${locked ? '' : '<div class="footer-actions"><button name="status" value="draft" class="btn btn-outline">임시 저장</button><button name="status" value="submitted" class="btn btn-primary">교사에게 제출</button></div>'}
    </form></section>`;
}

function teacherActivity(a) {
  const submitted = new Set(workspace.records.filter(r => r.activity === a.id && r.status === 'submitted').map(r => r.student));
  const students = workspace.roster.filter(s => s.room === a.room && (!studentFilter || s.id === studentFilter)).sort((a,b) => Number(submitted.has(b.id))-Number(submitted.has(a.id)) || compareText(a.id,b.id));
  return `<section class="panel journal-panel"><h2>${h(a.title)}</h2><small>${activityArea(a)}</small><p class="journal-text">${h(a.guide)}</p>
    ${a.peers?.length||a.reviewers?.length?`<details><summary>공동 검토자 · ${a.reviewers.length}명</summary>
      <form id="class-reviewers" data-activity="${h(a.id)}"><p>이 활동에서만 제출 원문 열람, 확정, 보완 요청, 다운로드를 허용합니다.</p>
      ${a.peers.map(t=>`<label class="sch-chip"><input type="checkbox" name="reviewer" value="${h(t.id)}" ${a.reviewers.includes(t.id)?'checked':''}><span>${h(t.name)} · ${h(t.id)}</span></label>`).join('')}
      <button class="btn btn-outline">공동 검토자 저장</button></form></details>`:''}
    ${plannerUI.removeButton(a,'classwork')}<div class="section-head"><h3>학생 기록</h3><span>${h(a.room)}</span></div>${students.map(s => {
      const r = workspace.records.find(row => row.activity === a.id && row.student === s.id);
      return `<details class="journal-review"><summary><strong>${h(s.name)}</strong> <small>${h(s.id)}</small> ${r ? tag(r.status) : '<span class="tag tag-gray">제출 전</span>'}</summary>
        ${r ? `<dl>${[['내가 한 일',r.doing],['배운 점',r.learning],['다음 계획',r.next],['교사 피드백',r.feedback]].filter(([,v]) => v).map(([k,v]) => `<dt>${k}</dt><dd class="journal-text">${h(v)}</dd>`).join('')}</dl>
        ${r.attachments?.length ? '<h4>제출 과제물</h4>' + attachmentList(r.attachments) : ''}
        ${r.status === 'submitted' ? `<form class="review" data-activity="${h(a.id)}" data-student="${h(s.id)}" data-version="${r.version}">
          ${textarea('feedback','교사 관찰·피드백',r.feedback)}<div class="footer-actions">
          <button name="status" value="returned" class="btn btn-outline">보완 요청</button><button name="status" value="approved" class="btn btn-primary">기록 확정</button></div></form>` : ''}` : '<p>아직 제출된 기록이 없습니다.</p>'}
      </details>`;
    }).join('')}</section>`;
}

function activityPage(teacher) {
  const statuses = new Map(), counts = new Map();
  for (const r of workspace.records) {
    if (teacher && r.status === 'submitted') counts.set(r.activity, (counts.get(r.activity) || 0) + 1);
    if (!teacher) statuses.set(r.activity, r.status);
  }
  const statusOf = id => statuses.get(id) || 'missing';
  const waiting = id => counts.get(id) || 0;
  const activities = teacher ? [...workspace.activities].sort((a,b)=>waiting(b.id)-waiting(a.id)) : plannerUI.activityOrder();
  const current = activities.find(a => a.id === selected) || activities[0];
  selected = current?.id || '';
  if (!current && !teacher && workspace.activities.length) return `<section class="panel empty-state"><h2>남은 보고서가 없습니다</h2><p>숨긴 기록은 언제든 다시 볼 수 있습니다.</p>${plannerUI.hideControl()}</section>`;
  if (!current) return `<section class="panel empty-state"><h2>아직 등록된 활동이 없습니다</h2>${teacher ? '<button class="btn btn-primary" data-panel="create">활동 개설</button>' : '<button class="btn btn-outline" data-panel="discover">신청할 활동 찾기</button><p>활동에 참여하면 이곳에서 기록을 시작할 수 있어요.</p>'}</section>`;
  return `<div class="write-layout"><section class="panel activity-list"><div class="activity-list-head"><strong>${teacher ? '담당 반 활동' : '참여 활동'}</strong><span>${activities.length}개</span></div>
     ${teacher?'':'<div class="plan-extra">'+plannerUI.hideControl()+'</div>'}<div class="activity-list-scroll">${activities.map(a => `<button data-activity="${h(a.id)}" class="activity-select-card journal-item ${a.id === selected ? 'selected' : ''}">${activityLabel(a)}${teacher ? `<small>검토 대기 ${waiting(a.id)}건</small>` : ['submitted','approved'].includes(statusOf(a.id))?'<span class="tag tag-green">제출 완료</span>':tag(statusOf(a.id))}</button>`).join('')}</div></section>
    ${teacher ? teacherActivity(current) : write(current)}</div>`;
}

function newActivity() {
  const options = list => list.map(s => `<option>${h(s)}</option>`).join('');
  return `<form id="activity" class="panel journal-panel">
    <div class="field"><label>활동 이름<input name="title" required maxlength="160"></label></div>
    <div class="field"><label>참여 학급<select name="room">${options(workspace.rooms)}</select></label></div>
    <div class="field"><label>교과목 (선택)<select name="subject"><option value="">미지정</option>${options(workspace.subjects || [])}</select></label>
      ${workspace.subjects?.length ? '' : '<small>담당 교과목은 관리자가 계정 정보에서 지정할 수 있습니다.</small>'}</div>
    ${categoryFields(workspace.categories)}
    <div class="field"><label>활동일<input type="date" name="day" min="${workspace.school.from}" max="${schoolUI.lastDay()}" value="${defaultActivityDay()}" required></label></div>
    ${textarea('guide','활동 안내')}<button class="btn btn-primary">활동 등록</button></form>`;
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
  a.download='school-'+workspace.school.year+'-'+name;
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
      return `<article class="record-row"><div>${tag(r.status)}<h3>${h(a.title)}</h3><p>${h(r.studentName)} · ${activityArea(a)} · ${h(a.day)}</p></div>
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
    <button class="btn btn-primary" data-dismiss>전달 완료 · 닫기</button></section>`;
}

function importPage(teacher) {
  if (issuedCredentials.length) return issuedPanel(teacher);
  const subject = teacher ? '교사' : '학생';
  const idLabel = teacher ? '교사 아이디' : '학번';
  const columns = teacher ? ['교사아이디','이름','담당반','교과목'] : ['학번','이름','학년','반','번호','연락처'];
  const role = teacher ? 'teacher' : 'student';
  return `<div class="import-layout"><section class="panel journal-panel"><h2>${subject} 명단 양식</h2>
    <p>첫 줄의 열 이름을 유지하고 둘째 줄부터 ${subject} 한 명씩 붙여 넣으세요. ${idLabel}로 로그인합니다.</p>
    <div class="sample-sheet">${columns.map(c => `<span>${c}</span>`).join('')}</div>
    ${teacher ? '<p class="field-help">교사아이디는 영문 또는 숫자로 시작하는 1~64자입니다. 담당반은 학생 명단과 같은 이름으로 입력하세요. 여러 반은 <strong>1학년 1반 | 1학년 2반</strong>, 여러 과목은 <strong>국어 | 독서</strong>처럼 같은 칸에서 | 로 구분하세요. 담당 반과 교과목은 비워도 됩니다. 담당 반에는 학급 활동 개설 권한이 생기며 다른 교사의 제출물 검토는 별도 지정이 필요합니다. 담임·학년부장 권한은 ‘교사 권한’에서 지정하세요.</p>'
      : '<p class="field-help">신입생 가나다순 아이디는 ‘입학·진급’에서 발급하세요. 이 양식은 학번 열의 값을 고정 아이디로 등록합니다. 학번과 연락처 열을 텍스트로 지정하면 앞자리 0이 유지됩니다. 연락처는 비워도 됩니다.</p>'}
    <a href="api/${role}-template.csv" download class="btn btn-outline">${icons.download} CSV 양식 다운로드</a></section>
    <form id="import-${role}s" class="panel journal-panel"><h2>명단 업로드</h2><div class="field"><label>작성한 CSV 파일<input type="file" name="file" accept=".csv,text/csv" required></label></div>
    <p>등록하면 한 사람마다 8자리 임시 비밀번호가 발급됩니다. 중복이나 오류가 있으면 표시된 행을 고쳐 다시 올리세요.</p>
    <button class="btn btn-primary">${subject} 일괄 등록</button><p class="form-message" role="status"></p></form></div>`;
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
    <button class="btn btn-primary" value="pause">사용 중지</button>`:'<button class="btn btn-outline" value="resume">사용 재개</button>'}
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
  if (!file?.size || file.size > 96 * 1024) throw new Error('96KB 이내의 CSV를 선택하세요. 큰 명단은 여러 파일로 나누어 주세요.');
  const bytes = await file.arrayBuffer();
  let csv;
  try { csv = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch {
    try { csv = new TextDecoder('euc-kr',{fatal:true}).decode(bytes); }
    catch { throw new Error('CSV를 UTF-8 형식으로 저장한 뒤 다시 올려 주세요.'); }
  }
  if (new Blob([JSON.stringify({csv})]).size > 96 * 1024) throw new Error('명단이 큽니다. 여러 파일로 나누어 올려 주세요.');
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
  const heading=schoolUI.heading();
  const refreshButton='<button id="refresh" class="btn btn-outline">새로고침</button>';
  const pageActions=panel==='dashboard'
    ? `<div class="dash-actions">${refreshButton}${usagePdfButton()}<button type="button" data-panel="accounts" class="btn btn-primary">${icons.users} 계정 관리</button></div>`
    : refreshButton;
  const title = editingAccount && panel === 'accounts' ? '계정 정보 수정' : tabs.find(t => t[0] === panel)[1];
  root.innerHTML = `<div class="app-shell"><aside class="sidebar">${brand}
    <div class="signed-in-card"><div class="signed-in-person"><span class="avatar">${h(workspace.user.name[0])}</span>
    <span><b>${h(workspace.user.name)}</b><small>${admin ? '관리자 · v'+uiVersion : teacher ? schoolUI.roleName() : '학생'}</small></span></div>
    <button id="logout" class="btn btn-outline signout-button">로그아웃</button></div>
    <nav class="nav-list">${tabs.map(([id,label,icon]) => `<button data-panel="${id}" class="nav-link ${panel === id ? 'active' : ''}"><span class="nav-icon">${icons[icon]}</span>${label}</button>`).join('')}</nav>
    </aside><button type="button" class="nav-dismiss" aria-label="메뉴 닫기"></button><main class="main-area"><header class="topbar"><div class="topbar-left"><button class="mobile-menu" id="menu" aria-label="메뉴 열기">${icons.menu}</button><span class="crumb">${h(document.title)} / ${title}</span></div>
    ${admin?'':plannerUI.bell()}<span class="year-pill">${workspace.school.year}학년도</span><button type="button" id="return-home" class="return-home" aria-label="시작 화면으로 돌아가기" title="시작 화면으로 돌아가기">${icons.home}<span>시작 화면</span></button></header><div class="main-content">
    ${workspace.trial?'<div class="year-banner">시험 공간 · 운영 자료와 분리됨 '+(workspace.trialAI&&workspace.user.role!=='student'?'· 외부 AI 허용 · 가상 자료만 사용 ':'')+'<a href="../">운영 화면으로</a></div>':''}
    ${admin&&workspace.yearPending&&panel!=='placement'?'<div class="year-banner">새 학년도 명단을 등록할 차례입니다. <button class="ed-link" data-panel="placement">학년도 시작</button></div>':''}
    <div class="page-heading"><div><h1 tabindex="-1">${heading.title||title}</h1><p>${heading.subtitle||schoolUI.description[panel] || ({accounts:'등록된 학생과 교사를 찾고, 반 배정과 계정 사용 여부와 비밀번호를 관리합니다.',import:'학생 명단으로 학급과 계정을 한 번에 등록합니다.','import-teachers':'교사 계정과 담당 반·교과목을 한 번에 등록합니다.',issue:'교사와 학생에게 학교 계정을 개별로 발급합니다.',activities:teacher?'담당 반의 제출 기록을 읽고 피드백을 남기세요.':'참여한 활동을 골라 내가 한 일과 배운 점을 적으세요.',records:teacher?'확정 기록을 CSV로 받거나 학생을 선택해 과제물이 연결된 세특 근거 자료를 받으세요.':'내가 작성한 기록과 선생님의 피드백을 확인하세요.',new:'학생들이 기록할 활동과 참여 학급을 지정하세요.'})[panel]}</p></div>${pageActions}</div>
    ${schoolUI.view(panel) || (panel === 'accounts' ? accountsPage() : ['import','import-teachers'].includes(panel) ? importPage(panel === 'import-teachers') : panel === 'issue' ? issueAccountPage() : panel === 'activities' ? activityPage(teacher) : panel === 'new' ? newActivity() : recordsPage(teacher))}
    </div></main></div>`;
}

let refreshVersion=0,menuVersion=0,editVersion=0;
for(const type of ['input','change','submit'])root.addEventListener(type,()=>editVersion++,true);

// Stage navigation without clearing the visible editor. A later click or edit
// invalidates this intent, including while lazy assets are downloading.
async function navigate(button,target,{home=false,reload=false,courseId}={}) {
  const intent=++menuVersion,edits=editVersion;
  const move={target,reload,courseId,filter:button.dataset.filter||'',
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
async function refresh(goHome=false,move=null) {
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
    schoolUI.reset();selected='';studentFilter='';panel='';editingAccount='';issuedCredentials=[];resetTarget='';
  } else if(move&&!goHome){
    schoolUI.reset();
    if(!move.reload){
      if(panel==='dashboard'&&requested==='accounts'){
        accountQuery='';accountRole=move.filter;accountPage=0;
      }
      selected='';studentFilter='';issuedCredentials=[];resetTarget='';editingAccount='';
    }
    panel=requested;
    if(courseView)courseUI.installView(courseView);
  }
  workspace=result;accountSummary=null;
  if (goHome) {
    schoolUI.reset();if(typeof plannerUI!=='undefined')plannerUI.reset();
    panel=''; selected=''; studentFilter=''; editingAccount=''; resetTarget=''; issuedCredentials=[];
    accountQuery=''; accountOrder='class'; accountRole=''; accountPage=0;
  }
  if(initialPanel)schoolUI.installPanel(initialPanel);
  if (overview && workspace.user.role==='admin' && !workspace.passwordChangeRequired) panel='dashboard';
  clearTimeout(sessionTimer);
  if(Number.isFinite(workspace.expiresInMs)){
    sessionDeadline=Date.now()+workspace.expiresInMs;
    sessionTimer=setTimeout(checkSessionTime,workspace.expiresInMs+50);
  }
  render();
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
      if (status==='submitted' && task.fileMode==='required' && !retainedIds(form).length && !pendingFiles.get(form)?.length)
        throw new Error('최종 보고서에 파일을 한 개 이상 첨부하세요.');
      data.questionVersion=task.questionVersion||0;
      data.answers=reportQuestions.collect(form,values,task.questions,status==='submitted');
      for (const k of Object.keys(data)) if (k.startsWith('answer-')) delete data[k];
    } catch(error) {failed(error);return;}
  }
  const subjects = data.subjects?.trim() ? data.subjects.split('|') : [];
  const bulkImport = form.id === 'import-students' || form.id === 'import-teachers';
  const controls = [...form.querySelectorAll(form.id === 'record' ? 'button:enabled, input:enabled, select:enabled, textarea:enabled' : 'button:enabled')];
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
      message.textContent = '임시 비밀번호를 발급하고 있습니다. 이 화면에서 기다려 주세요.';
      const result = bulkImport ? await api('admin/' + form.id,{csv:await readRosterFile(data.file)}) : await api('admin/reset-'+workspace.accounts.find(a=>a.id===resetTarget).role,{id:resetTarget});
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
      await api('activity',{...data,categories:values.getAll('categories')});
      selected = '';
      panel = 'activities';
    } else {
      const payload = { ...data, ...form.dataset, version: Number(form.dataset.version), status };
      if (form.id === 'record') {
        issuing = true;
        payload.attachments = await uploadAssignments(form);
        await saveReport(payload, form.querySelector('.form-message'));
        return;
      }
      await api('review',payload);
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

root.addEventListener('input', event => {
  if(event.target.form?.id==='account-state'){
    const message=event.target.form.querySelector('.form-message');
    if(message.textContent) {
      message.textContent='';
      document.querySelector('#toast')?.classList.remove('show');
    }
  }
  if (event.target.id==='teacher-search') return schoolUI.filterTeachers();
  if (event.target.id==='ed-body'||event.target.dataset.meter) return schoolUI.input(event.target);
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
root.addEventListener('change',event => {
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
  if (f?.matches('[data-year-action],[data-placement],[data-plan-form],#activity,#class-reviewers,#issue-account,#assign-rooms,#import-students,#import-teachers,form.review,[data-school="schedule"],[data-school="change-questions"],[data-school="create"],[data-school="structure"],[data-school="roles"],[data-school="key"]') &&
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
    if (button.hasAttribute('data-usage-pdf')) return await downloadUsagePdf(button);
    if(button.dataset.adjacent){
      if(schoolUI.canLeave()) await schoolUI.adjacent(button.dataset.adjacent);
      return;
    }
    if(button.dataset.course)return await courseUI.action(button);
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
      await navigate(button,button.dataset.panel);
    }
    else if (button.dataset.activity) { selected = button.dataset.activity; studentFilter = ''; render(); }
    else if (button.dataset.open) {
      selected = button.dataset.open;
      studentFilter = button.dataset.student;
      panel = 'activities';
      render();
      document.querySelector('.journal-review')?.setAttribute('open','');
    }
  } catch (error) { failed(error); }
});
