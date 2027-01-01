'use strict';

const uiVersion='1.19.2';
let workspace;
const root = document.querySelector('#app');
const h = escapeHtml;
const hasSession=document.body.hasAttribute('data-session');
const loginTemplate=document.querySelector('#entry-template');
const brand=(loginTemplate?.content||root).querySelector('.login-brand').outerHTML;
// Keep only a clean, empty sign-in template. Autofill may have run before defer.
const signInTemplate=(loginTemplate?.content||root).querySelector('.journal-login').cloneNode(true);
for(const input of signInTemplate.querySelectorAll('input')) {
  input.removeAttribute('value');
  input.value='';
}
loginTemplate?.remove();

async function api(route, data, timeoutMs) {
  const options = { cache:'no-store' };
  if (timeoutMs) {
    const controller = new AbortController();
    options.signal = controller.signal;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { return await requestApi(route, data, options); }
    finally { clearTimeout(timer); }
  }
  return requestApi(route, data, options);
}

async function requestApi(route, data, options) {
  if (data) {
    const binary = data instanceof Blob;
    options.method = 'POST';
    options.headers = {'Content-Type':binary ? 'application/octet-stream' : 'application/json'};
    options.body = binary ? data : JSON.stringify(data);
  }
  const response = await fetch('api/' + route, options);
  const result = await response.json().catch(() => {
    if (response.ok) throw new TypeError('응답을 확인할 수 없습니다.');
    return {error:response.status === 413 ? '요청 용량이 큽니다. 파일 크기를 확인해 주세요.' : '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'};
  });
  if(response.status===401 && workspace && route!=='login' && route!=='access-state') login();
  if (!response.ok) throw Object.assign(new Error(result.error || '요청을 처리하지 못했습니다.'), { status: response.status });
  return result;
}

function notify(message) {
  const el = document.querySelector('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => el.classList.remove('show'), 2500);
}

const sessionChanges=typeof BroadcastChannel==='function'?new BroadcastChannel('recordbook-session'+(location.pathname.endsWith('/trial/')?'-trial':'')):null;

if(sessionChanges)sessionChanges.onmessage=()=>{
  if(opening) location.reload();
  else if(workspace) login();
};
window.addEventListener('pagehide',event=>{
  if(event.persisted) document.documentElement.hidden=true;
});
window.addEventListener('pageshow',event=>{if(event.persisted) location.reload();});

// Static assets only. A failed request can be tried again without replaying a login.
const assetPromises=new Map();
function loadAsset(file) {
  if(assetPromises.has(file))return assetPromises.get(file);
  const url=file+'?v='+uiVersion;
  const css=file.endsWith('.css');
  const element=document.createElement(css?'link':'script');
  if(css){element.rel='stylesheet';element.href=url;}
  else {element.async=false;element.src=url;}
  const ready=new Promise((resolve,reject)=>{
    element.onload=()=>resolve();
    element.onerror=()=>{
      assetPromises.delete(file);
      element.remove();
      reject(Error('화면 파일을 불러오지 못했습니다. 다시 시도하거나 새로고침해 주세요.'));
    };
  });
  assetPromises.set(file,ready);
  document.head.append(element);
  return ready;
}

function loadCore() {
  return Promise.all(['styles.css','school-ui.js','entry.js'].map(loadAsset));
}
function loadMenu(id) {
  const files={
    profile:['planner-ui.js'],placement:['year-ui.js','placement-ui.js'],
    courses:['questions-ui.js','course-ui.js'],
    grade:['questions-ui.js','annual-ui.js','course-ui.js'],
    annual:['questions-ui.js','annual-ui.js'],
    reviews:['questions-ui.js'],programs:['questions-ui.js'],create:['questions-ui.js'],activities:['questions-ui.js'],records:['questions-ui.js']
  };
  return Promise.all((files[id]||[]).map(loadAsset));
}

let opening=false;
async function openWorkspace() {
  opening=true;
  root.innerHTML='<main class="entry-wait"><p role="status">내 화면을 불러오고 있습니다.</p></main>';
  try {
    await loadCore();
    await refresh();
  } catch(error) {
    if(workspace) {failed(error);return;}
    if(error.status===401) {showSignIn();return;}
    root.innerHTML='<main class="entry-wait"><p role="alert"></p><button type="button" class="btn btn-primary">다시 시도</button><a href="./">최신 화면 다시 열기</a></main>';
    root.querySelector('p').textContent=error.message;
    root.querySelector('button').onclick=openWorkspace;
  } finally {opening=false;}
}

async function submitLogin(event) {
  event.preventDefault();
  event.stopPropagation();
  const form=event.currentTarget;
  if(form.dataset.submitting)return;
  const {username,password,code}=form.elements;
  const message=form.querySelector('.entry-error'),button=form.querySelector('button');
  form.dataset.submitting='true';
  button.disabled=true;
  message.textContent='';
  try {
    await api('login',{id:username.value,password:password.value,code:code.value});
    password.value=code.value='';
    sessionChanges?.postMessage('login');
    await openWorkspace();
  } catch(error) {
    message.textContent=error.message;
  } finally {
    delete form.dataset.submitting;
    button.disabled=false;
  }
}

function showSignIn() {
  root.replaceChildren(signInTemplate.cloneNode(true));
  bindLogin();
}
function bindLogin() {
  const form=root.querySelector('#login');
  if(!form)return;
  form.addEventListener('submit',submitLogin);
  form.querySelector('button').disabled=false;
  form.querySelector('.entry-loading').remove();
  // Warm up only shared program files when the user begins typing.
  form.addEventListener('input',()=>{loadCore().catch(()=>{});},{once:true});
}

if(hasSession)openWorkspace();
else bindLogin();
