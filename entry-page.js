'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {escapeHtml:h,icons}=require('./ui-common');
const {version:uiVersion}=require('./package.json');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8').replace(/\r\n?/g,'\n');

// The browser may reuse this bundle. Never include a user, session or school setting in it.
const code=[read('ui-common.js'),read('start.js')].join('\n');
const versionImages=text=>text.replace(/url\('([\w/-]+\.(?:webp|svg))'\)/g,"url('$1?v="+uiVersion+"')");
const css=versionImages(read('styles.css'));
const critical=[...css.matchAll(/\/\* entry \*\/([\s\S]*?)\/\* end entry \*\//g)].map(m=>m[1]).join('\n');
if(!critical.includes('.journal-entry')||/<\/style/i.test(critical)) throw Error('시작 화면 구성을 확인하세요.');
const template=read('index.html').replace('<!-- entry-style -->',()=>'<style>'+critical+'</style>')
  .replace('<!-- entry-script -->','<script src="start.js?v='+uiVersion+'" fetchpriority="high" defer></script>');

function signIn(data,site) {
  const brand = '<div class="login-brand"><span class="brand-mark">' + (site.logo?'<img class="school-logo" alt="" src="data:image/png;base64,'+site.logo+'">':icons.bookOpen) + '</span><span><b>'+h(site.title)+'</b><small>STUDENT JOURNAL</small></span></div>';
  return `<main class="login-page journal-login"><div class="journal-entry"><header>${brand}</header><section class="login-card">
    <div class="journal-cover"><div class="cover-caption"><strong>나의 활동 기록</strong><small>한 해의 경험을 기록하고 돌아봅니다.</small></div></div>
    <div class="journal-login-fields">
      <div class="login-intro"><h1>${data.trial?h(data.year)+'학년도 시험 공간':'로그인'}</h1><p>${data.restricted?'운영 화면에서 관리자로 로그인한 다음 시험 공간을 열어 주세요.':data.trial?'처음에는 아이디, 임시 비밀번호, 개인별 최초 인증코드를 입력하세요. 비밀번호를 바꾼 뒤 다시 로그인해 주세요.':'학교에서 발급받은 계정으로 로그인하세요.'}</p></div>
      ${data.restricted?'<a class="btn btn-primary" href="../">운영 화면으로</a>':`<form id="login" method="post"><div class="field"><label for="account">로그인 아이디</label><input id="account" name="username" autocomplete="username" maxlength="64" required></div>
      <div class="field"><label for="password">비밀번호</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required></div>
      <details class="login-code"${data.trial?" open":""}><summary>개인별 최초 인증코드를 받은 경우</summary>
      <div class="field"><label for="login-code">최초 인증코드</label><input id="login-code" name="code" type="password" maxlength="12" autocomplete="one-time-code" placeholder="12자리 · 첫 로그인에만 사용"></div></details>
      <button class="btn btn-primary" disabled>로그인</button><small class="entry-loading">로그인 연결이 늦어지면 <a href="./">다시 열기</a></small><p class="entry-error" role="alert"></p></form>
      <details class="login-help"><summary>비밀번호를 잊으셨나요?</summary><p>학생과 교사는 학교 관리자에게 이름과 아이디를 알려 주세요. 본인 확인 후 해당 계정의 임시 비밀번호를 받을 수 있습니다.</p></details>`}
    </div></section><footer><span>${h(site.school)}</span><span><span data-school-year>${h(data.year)}학년도${data.trial?" 시험":""}</span> · v${uiVersion}</span></footer></div></main>`;
}

function render(info,hasCookie,site) {
  // Never include a token or any authenticated data in HTML, even on resume.
  const login=signIn(info,site);
  const content=hasCookie?'<template id="entry-template">'+login+'</template><div id="app"><main class="entry-wait">내 화면을 불러오고 있습니다.<a href="./" class="entry-loading">다시 열기</a></main></div>':'<div id="app">'+login+'</div>';
  return template.replace('<title>학교 활동기록장</title>',()=>'<title>'+h(site.title)+'</title>').replace('<body>',hasCookie?'<body data-session>':'<body>')
    .replace('<div id="app"></div>',()=>content);
}
module.exports={render,css,code};
