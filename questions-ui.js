'use strict';
const reportQuestions=(()=>{
  const types={short:'단답형',long:'장문형',single:'단일 선택',multi:'복수 선택',select:'드롭다운',date:'날짜'};
  const isChoice=t=>['single','multi','select'].includes(t);
  const options=(items,current)=>items.map(([v,label])=>`<option value="${h(v)}" ${v===current?'selected':''}>${h(label)}</option>`).join('');
  const scopes=n=>[['all','모든 회차'],...Array.from({length:n},(_,i)=>[String(i+1),'중간 보고 '+(i+1)+'차']),['final','최종 보고']];
  const tool=(act,label,text)=>`<button type="button" class="q-tool" aria-label="${label}" title="${label}" data-do="q-${act}">${text}</button>`;
  function editor(rounds,q={type:'short',scope:'all'}) {
    return `<section class="q-editor">
      <div class="q-header"><strong data-q-title>추가 질문</strong>
       <div class="q-tools">${tool('up','위로 이동','↑')}${tool('down','아래로 이동','↓')}${tool('copy','질문 복제','복제')}${tool('remove','질문 삭제','삭제')}</div></div>
      <div class="q-main">
        <label>질문 내용<input data-q-label maxlength="200" required value="${h(q.label||'')}" placeholder="예) 모둠에서 어떤 역할을 맡았나요?"></label>
        <label>응답 형식<select data-q-type>${options(Object.entries(types),q.type)}</select></label>
      </div>
      <label class="q-options" ${isChoice(q.type)?'':'hidden'}>선택지 <small>한 줄에 하나씩, 2~15개</small><textarea rows="3" placeholder="자료 조사&#10;설계 및 제작&#10;실험과 분석" maxlength="1515" ${isChoice(q.type)?'required':'disabled'}>${h((q.options||[]).join('\n'))}</textarea></label>
      <div class="q-settings"><label>표시할 회차<select data-q-scope>${options(scopes(rounds),q.scope)}</select></label>
        <label class="inline-check"><input type="checkbox" data-q-required ${q.required?'checked':''}>필수 응답</label></div>
    </section>`;
  }
  function builder() {
    return `<div class="q-heading"><h2>결과 보고서 구성</h2><button class="btn btn-outline" type="button" data-do="q-preview">학생 화면 미리보기</button></div>
      <div class="q-default"><strong>기본 보고 항목</strong><span>내가 한 일 · 배운 점 · 다음 계획(선택) · 최종 첨부 설정은 보고 일정에서 변경</span></div>
      <div data-editors></div>
      <button type="button" class="btn btn-outline q-add" data-do="q-add">＋ 질문 추가</button>
      <p class="q-hint">질문은 최대 12개까지 추가할 수 있습니다. 질문을 추가하지 않으면 기본 보고 항목만 사용합니다.</p>`;
  }
  const items=f=>[...f.querySelectorAll('.q-editor')];
  function value(el) {
    const type=el.querySelector('[data-q-type]').value;
    return {type,label:el.querySelector('[data-q-label]').value.trim(),scope:el.querySelector('[data-q-scope]').value,
      required:el.querySelector('[data-q-required]').checked,
      options:isChoice(type)?el.querySelector('textarea').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean):[]};
  }
  function read(f) {
    return items(f).map((el,i)=>{
      const q=value(el);
      const bad=(message,field)=>{field.focus();throw Error('질문 '+(i+1)+' · '+message);};
      if (!q.label) bad('질문 내용을 입력하세요.',el.querySelector('[data-q-label]'));
      if (!q.scope) bad('보고 일정에 맞게 회차를 다시 지정하세요.',el.querySelector('[data-q-scope]'));
      if (isChoice(q.type)&&(q.options.length<2||q.options.length>15||new Set(q.options).size!==q.options.length||q.options.some(s=>s.length>100)))
        bad('선택지는 중복 없이 2~15개, 각각 100자 이하로 입력하세요.',el.querySelector('textarea'));
      return q;
    });
  }
  function renumber(f) {
    const all=items(f);
    all.forEach((el,i)=>{
      el.querySelector('[data-q-title]').textContent='추가 질문 '+(i+1);
      el.querySelector('[data-do=q-up]').disabled=!i;
      el.querySelector('[data-do=q-down]').disabled=i===all.length-1;
      el.querySelector('[data-do=q-copy]').disabled=all.length>=12;
    });
    f.querySelector('[data-do=q-add]').disabled=all.length>=12;
  }
  function change(input) {
    if (input.hasAttribute('data-q-type')) {
      const label=input.closest('.q-editor').querySelector('.q-options');
      const show=isChoice(input.value);
      label.hidden=!show;label.querySelector('textarea').disabled=!show;label.querySelector('textarea').required=show;
    }
    if (input.name==='rounds') {
      const choices=scopes(+input.value);
      for (const el of input.form.querySelectorAll('[data-q-scope]')) {
        const current=el.value;
        el.innerHTML=(choices.some(([v])=>v===current)?'':'<option selected value="">회차 재선택</option>')+options(choices,current);
        el.required=true;
      }
    }
  }
  function act(b) {
    const f=b.form,el=b.closest('.q-editor'),op=b.dataset.do.slice(2);
    if (op==='preview') return preview(f);
    f.dataset.homeEdit='true';
    if (op==='add'||op==='copy') {
      if (items(f).length>=12) throw Error('추가 질문은 최대 12개입니다.');
      const target=f.querySelector('[data-editors]');
      if (el) el.insertAdjacentHTML('afterend',editor(+f.elements.rounds.value,value(el)));
      else target.insertAdjacentHTML('beforeend',editor(+f.elements.rounds.value));
      (el?el.nextElementSibling:target.lastElementChild).querySelector('[data-q-label]').focus();
    }
    if (op==='remove') {
      if (value(el).label&&!confirm('이 질문을 삭제할까요?')) return;
      el.remove();
    }
    if (op==='up'&&el.previousElementSibling) el.previousElementSibling.before(el);
    if (op==='down'&&el.nextElementSibling) el.nextElementSibling.after(el);
    renumber(f);
  }
  function fields(questions,answers={},locked=false) {
    if (!questions?.length) return '';
    return `<section class="q-fields"><h3>추가 질문</h3>${questions.map((q,i)=>{
      const val=answers[q.id]??(q.type==='multi'?[]:'');
      const name='answer-'+q.id,disabled=locked?'disabled':'';
      const title=`${i+1}. ${h(q.label)} <span class="q-flag ${q.required?'required':''}">${q.required?'필수':'선택'}</span>`;
      let control;
      if (q.type==='multi'||q.type==='single') {
        const multi=q.type==='multi';
        control=`<div class="q-choices">${q.options.map(o=>`<label class="inline-check"><input type="${multi?'checkbox':'radio'}" name="${name}" value="${h(o)}" ${(multi?val.includes(o):val===o)?'checked':''} ${disabled}>${h(o)}</label>`).join('')}
          ${!multi&&!q.required&&!locked?`<button type="button" class="q-tool" data-do="q-clear">선택 해제</button>`:''}</div>`;
      } else if (q.type==='select') control=`<select name="${name}" aria-label="${h(q.label)}" ${disabled}><option value="">선택하세요</option>${options(q.options.map(o=>[o,o]),val)}</select>`;
      else if (q.type==='long') control=`<textarea name="${name}" aria-label="${h(q.label)}" maxlength="1500" rows="4" ${disabled}>${h(val)}</textarea>`;
      else control=`<input name="${name}" aria-label="${h(q.label)}" type="${q.type==='date'?'date':'text'}" maxlength="200" value="${h(val)}" ${disabled}>`;
      return `<fieldset class="q-answer" data-answer="${q.id}"><legend>${title}</legend>${control}</fieldset>`;
    }).join('')}</section>`;
  }
  function preview(f) {
    const qs=read(f).map((q,i)=>({...q,id:'q'+(i+1)}));
    const el=document.createElement('dialog');
    el.className='q-modal journal-panel';
    el.innerHTML=`<div class="q-header"><h2>학생 화면 미리보기</h2><button class="btn btn-outline" type="button">닫기</button></div>
      <label>보고 회차<select>${options(scopes(+f.elements.rounds.value).slice(1),'final')}</select></label>
      <div class="q-sample"></div><p>미리보기에서 입력한 답변은 저장되지 않습니다.</p>`;
    const round=el.querySelector('select');
    const fileHelp={optional:'최종 보고서 파일 · 선택',none:'첨부파일 없이 글로만 제출',required:'최종 보고서 파일 · 1개 이상 필수'};
    const draw=()=>el.querySelector('.q-sample').innerHTML=textarea('doing','내가 한 일')+textarea('learning','배운 점과 새롭게 알게 된 점')+textarea('next','다음에 더 해보고 싶은 것 (선택)')+
      fields(qs.filter(q=>q.scope==='all'||q.scope===round.value))+`<p>${round.value==='final'?fileHelp[f.elements.fileMode.value]:'중간 보고에는 파일을 첨부하지 않습니다.'}</p>`;
    draw();round.onchange=draw;
    el.querySelector('button').onclick=()=>el.close();
    el.addEventListener('click',e=>{if(e.target.dataset.do==='q-clear')clear(e.target);});
    el.onclose=()=>el.remove();
    document.body.append(el);el.showModal();
  }
  function clear(button) {
    button.closest('fieldset').querySelectorAll('input').forEach(i=>i.checked=false);
  }
  function collect(f,values,questions,submitted) {
    const result={};
    for (const q of questions||[]) {
      const name='answer-'+q.id;
      const answer=q.type==='multi'?values.getAll(name):(values.get(name)||'').trim();
      if (submitted&&q.required&&!answer.length) {
        const field=f.querySelector('[data-answer="'+q.id+'"]');
        field.scrollIntoView({block:'center'});field.querySelector('select,textarea,input').focus();
        throw Error('필수 질문에 답해 주세요. '+q.label);
      }
      result[q.id]=answer;
    }
    return result;
  }
  function review(r) {
    if (!r.questions?.length) return '';
    return `<h3>학생의 추가 답변</h3><dl class="q-review">${r.questions.map(q=>{
      const v=r.answers[q.id];
      return `<dt>${h(q.label)}</dt><dd>${h((Array.isArray(v)?v.join(' · '):v)||'응답 없음')}</dd>`;
    }).join('')}</dl>`;
  }
  function editRound(rows) {
    return `<input type="hidden" name="rounds" value="0"><div data-editors>${rows.map(q=>editor(0,{...q,scope:'all'})).join('')}</div>
      <button type="button" class="btn btn-outline q-add" data-do="q-add">＋ 질문 추가</button>`;
  }
  return {builder,editRound,read,change,act,fields,collect,review,clear};
})();

