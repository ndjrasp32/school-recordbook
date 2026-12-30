'use strict';
const placementUI=(()=>{
  let mode='year',preview=null;
  const reset=()=>{mode='year';preview=null;if(typeof yearUI!=='undefined')yearUI.reset();};
  const hasPreview=()=>!!preview||yearUI.hasPreview();
  const intake=['이름','반','번호','연락처'];
  const promote=['이전학년','이전반','이전번호','이름','새학년','새반','새번호'];
  const request=data=>api('admin/placement',data);
  const button=(action,label)=>`<button type="button" class="btn btn-outline" data-placement="${action}">${label}</button>`;
  const primary=label=>`<button class="btn btn-primary" type="submit">${label}</button>`;
  const msg='<p class="form-message" role="status"></p>';
  const seat=(room,number)=>room?h(room)+(number?' '+number+'번':' · 번호 없음'):'학급 없음';
  function searchable(content,label,count){
    if(!count)return content;
    return `<div data-roster-list><div class="place-row"><label>${h(label)}<input type="search" name="query" data-roster-search placeholder="이름 · 아이디 · 학급 검색" autocomplete="off"></label>
      <span aria-live="polite" data-roster-count>${count}명</span></div>${content}</div>`;
  }
  root.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&event.target.matches('[data-roster-search]'))event.preventDefault();
  });
  root.addEventListener('input',event=>{
    if(!event.target.matches('[data-roster-search]'))return;
    const list=event.target.closest('[data-roster-list]'),rows=list.querySelectorAll('tbody tr,.year-matches>label');
    const clean=s=>s.normalize().toLowerCase().replace(/\s/g,'').replace(/(\d+)학년(\d+)반/g,'$1-$2');
    const q=clean(event.target.value);
    let n=0;
    for(const row of rows){
      const match=!q||[...(row.cells||[row])].some(cell=>clean(cell.textContent).includes(q));
      row.hidden=!match;
      if(match)n++;
    }
    list.querySelector('[data-roster-count]').textContent=n+' / '+rows.length+'명';
    list.querySelector('.placement-table,.year-matches').scrollTop=0;
  });
  // A hidden unmatched account must still be reviewed before applying links.
  root.addEventListener('invalid',event=>{
    if(!event.target.matches('.year-matches select'))return;
    const input=event.target.closest('[data-roster-list]')?.querySelector('[data-roster-search]');
    if(input?.value){input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));}
  },true);

  function table(rows,isNew=false) {
    if (!rows.length) return '<p class="sch-empty">현재 등록된 학생이 없습니다.</p>';
    const cols=isNew?['이름','발급할 아이디','학급 · 번호']:['이름','고정 아이디','현재 학급 · 번호','다음 학년도'];
    return `<div class="sch-scroll placement-table" tabindex="0"><table><thead><tr>${cols.map(v=>'<th scope="col">'+v+'</th>').join('')}</tr></thead><tbody>${rows.map(s=>
      `<tr><td><b>${h(s.name)}</b></td><td>${h(s.id)}</td><td>${isNew?seat('1학년 '+s.room+'반',s.number):seat(s.room,s.number)}</td>
      ${isNew?'':`<td>${s.graduating?'졸업 예정':s.issue?'<strong class="placement-warn">'+h(s.issue)+'</strong>':seat(s.newRoom,s.newNumber)}</td>`}</tr>`).join('')}</tbody></table></div>`;
  }

  function upload(isNew,year) {
    return `<form data-placement="${isNew?'preview-admit':'preview'}">
      <div class="place-row"><h2>${isNew?year+'학년도 신입생 아이디 발급':(year+1)+'학년도 반배정표 등록'}</h2>
      <div class="place-templates">
        <a class="btn btn-outline" href="api/admin/${isNew?'intake':'promotion'}-template.xlsx" download>${icons.download} 엑셀 양식</a>
        ${button('template',icons.download+' CSV 양식')}
      </div></div>
      <p>${isNew?'1학년 전체 명단을 한 번에 올리세요. 가나다순으로 '+year+'001부터 부여하고, 동명이인은 반·번호순으로 정렬합니다. 추가 등록 시 기존 아이디는 유지됩니다.':
      '이전 학년·반·번호와 이름이 모두 일치해야 합니다. 학년별로 나누어 올릴 수 있고, 다시 올린 학생의 배정안만 바뀝니다.'}</p>
      <div class="place-columns">${(isNew?intake:promote).map(c=>'<span>'+c+(c==='연락처'?' (선택)':'')+'</span>').join('')}</div>
      <div class="place-file"><label>명단 파일<input type="file" name="file" accept=".xlsx,.csv" required></label>${primary('미리보기')}</div>
      <p class="place-help">첫 줄은 열 제목입니다. 엑셀(.xlsx) 한 시트 또는 CSV를 사용하세요.${isNew?' 연락처는 텍스트 형식으로 입력하세요.':' 미리보기와 배정안 저장 단계에서는 현재 반이 바뀌지 않습니다.'}</p>${msg}</form>`;
  }

  function review(s) {
    const sorted=[...s.rows].sort((a,b)=>Number(!!b.issue)-Number(!!a.issue));
    return `<div class="place-row"><h2>${s.year+1}학년도 배정 현황</h2>${s.saved?button('clear','배정안 비우기'):''}</div>
      <p class="place-summary">배정 완료 <b>${s.ready}명</b>　확인 필요 <b class="placement-warn">${s.missing}명</b>　졸업 예정 <b>${s.graduating}명</b></p>
      ${s.missing?'<p>확인할 학생을 위에 모았습니다. 현재 반과 번호는 계정 관리에서 수정할 수 있습니다.</p>':''}
      ${searchable(table(sorted),'배정 명단 검색',sorted.length)}
      ${s.canClose?`${s.ready?'<p>신입생과 교사 배정까지 함께 하려면 개설 마법사로 돌아가세요.</p>'+button('year','개설 마법사에서 계속'):''}
      <details><summary>진급만 처리하고 교사 권한은 직접 지정</summary><form class="place-close" data-placement="close"><h3>${s.year}학년도 마감 및 진급 확정</h3>
      <p>학년 말 업무와 백업을 마친 뒤에만 진행하세요. 기존 기록은 학년도 보관함에서 3년간 관리됩니다. 전출·유급 등 예외가 있으면 확정하지 마세요. 졸업생 로그인이 종료되고 교사의 담당 반·담임·학년부장 권한은 다시 지정해야 합니다. 모든 사용자가 로그아웃됩니다.</p>
      <div class="place-file"><label>확정할 학년도 ${s.year+1} 입력<input name="year" inputmode="numeric" autocomplete="off" pattern="${s.year+1}" required maxlength="4"></label>${primary('학년도 전환 및 진급 확정')}</div>${msg}</form></details>`:
      '<p>졸업 예정자를 제외한 학생의 반배정을 모두 마치면 전환할 수 있습니다.</p>'}`;
  }

  function view() {
    if (issuedCredentials.length) return issuedPanel();
    const s=workspace.placement;
    if (!s) return '';
    const isNew=mode==='intake';
    const nav=[['year','학년도 시작·종료'],['intake','신입생 등록'],['promote','반배정표 올리기'],['review','배정 확인·확정']];
    return `<div class="school-ui placement-ui"><nav aria-label="입학 및 진급 업무" class="place-tabs">
      ${nav.filter(([id])=>id==='year'||!workspace.yearPending).map(([id,label])=>`<button type="button" data-placement="${id}" aria-pressed="${mode===id}">${label}</button>`).join('')}</nav>
      ${mode==='year'?yearUI.view():`<section class="panel journal-panel">${preview?`<form data-placement="${isNew?'admit':'save'}">
        <h2>${isNew?'발급할 아이디':'변경할 반배정'} 확인 · ${preview.rows.length}명</h2>
        <p>${isNew?'등록하면 각 학생의 임시 비밀번호가 한 번만 표시됩니다. 첫 로그인 때 비밀번호를 변경해야 합니다.':'현재 반과 비밀번호는 유지됩니다. 배정 확인·확정에서 전체 명단을 검토하세요.'}</p>
        ${searchable(table(preview.rows,isNew),'미리보기 검색',preview.rows.length)}<div class="place-row">${button('cancel','다시 선택')}${primary(isNew?'학생 계정 발급':'배정안 저장')}</div>${msg}</form>`:
        mode==='review'?review(s):upload(isNew,s.year)}</section>`}</div>`;
  }

  function download() {
    const a=document.createElement('a'),isNew=mode==='intake';
    const contents='\uFEFF'+(isNew?intake:promote).join(',')+'\r\n';
    a.download=(workspace.placement.year+Number(!isNew))+(isNew?'-신입생.csv':'-반배정표.csv');
    a.href=URL.createObjectURL(new Blob([contents],{type:'text/csv;charset=utf-8'}));
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),5000);
  }

  async function action(op) {
    if (op==='template') return download();
    if (op===mode)return;
    if (op!=='cancel'&&!schoolUI.canLeave())return;
    yearUI.reset();
    if (op==='clear') {
      if (!confirm('저장한 배정안을 전부 비울까요? 현재 학급과 활동 기록은 유지됩니다.')) return;
      const epoch=sessionEpoch;
      issuing=true;
      try {
        const s=await request({op,token:workspace.placement.token});
        if (epoch!==sessionEpoch) return;
        workspace.placement=s;
        Object.assign(workspace.yearInfo,s.yearInfo);
      } finally { issuing=false; }
    } else if (op!=='cancel') mode=op;
    preview=null;
    render();
  }

  async function submit(form) {
    const op=form.dataset.placement,epoch=sessionEpoch;
    const message=form.querySelector('.form-message'),s=workspace.placement;
    const fields=new FormData(form);
    if (op==='close'&&!confirm((s.year+1)+'학년도로 전환할까요? 화면에서 되돌릴 수 없습니다.')) return;
    issuing=true;
    form.dataset.submitting='true';
    const controls=[...root.querySelectorAll('.placement-ui button,.placement-ui input')];
    controls.forEach(el=>el.disabled=true);
    try {
      if (op.startsWith('preview')) {
        const file=fields.get('file');
        const csv=/\.xlsx$/i.test(file.name)?await placementSheet(file):await readRosterFile(file);
        if (new Blob([JSON.stringify({op,csv})]).size>95*1024) throw Error('명단이 큽니다. 96KB 이내의 파일로 나누어 주세요.');
        if (epoch!==sessionEpoch) return;
        const result=await request({op,csv});
        if (epoch!==sessionEpoch) return;
        preview={...result,csv};
      } else if (op==='close') {
        await request({op,token:s.token,confirm:fields.get('year')});
        if (epoch!==sessionEpoch) return;
        sessionChanges?.postMessage('logout');
        login();
        notify((s.year+1)+'학년도로 전환했습니다. 다시 로그인해 교사 권한을 지정하세요.');
        return;
      } else {
        if (op==='admit') message.textContent='계정과 임시 비밀번호를 발급하고 있습니다. 잠시 기다려 주세요.';
        const result=await request({op,token:preview.token,csv:preview.csv});
        if (epoch!==sessionEpoch) return;
        preview=null;
        if (op==='admit') issuedCredentials=result.issued;
        else { workspace.placement=result; Object.assign(workspace.yearInfo,result.yearInfo); mode='review'; notify('배정안을 저장했습니다. 현재 학급은 그대로입니다.'); }
      }
      render();
      root.querySelector('.issue-result')?.focus();
    } catch (e) {
      if (epoch===sessionEpoch) {message.textContent=e.message;failed(e);}
    } finally {
      issuing=false;
      delete form.dataset.submitting;
      controls.forEach(el=>el.disabled=false);
    }
  }
  return {view,action,submit,reset,hasPreview,searchable};
})();
// Read only the required parts of a single-sheet workbook in the browser.
// Never evaluate formulas, follow relationships, or upload the entire workbook.
async function placementSheet(file) {
  const invalid=()=>{throw Error('한 시트의 일반 엑셀 파일을 사용하거나 CSV로 저장해 주세요.');};
  if (!file.size || file.size>4*1024*1024 || typeof DecompressionStream==='undefined') invalid();
  const data=await file.arrayBuffer(), bytes=new Uint8Array(data), view=new DataView(data);
  const u16=i=>view.getUint16(i,true), u32=i=>view.getUint32(i,true);
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const files=new Map();
  let end=data.byteLength-22;
  while (end>=0 && u32(end)!==0x06054b50) end--;
  if (end<0 || u16(end+10)>256) invalid();
  let pos=u32(end+16);
  for (let n=0;n<u16(end+10);n++) {
    if (pos+46>end || u32(pos)!==0x02014b50) invalid();
    const fileName=decoder.decode(bytes.subarray(pos+46,pos+46+u16(pos+28)));
    if (files.has(fileName)) invalid();
    files.set(fileName,pos);
    pos+=46+u16(pos+28)+u16(pos+30)+u16(pos+32);
  }
  async function xml(name) {
    const p=files.get(name),limit=3*1024*1024;
    if (p===undefined || u32(p+24)>limit || (u16(p+8)&1)) invalid();
    const start=u32(p+42);
    if (start+30>end || u32(start)!==0x04034b50) invalid();
    const offset=start+30+u16(start+26)+u16(start+28);
    if (offset+u32(p+20)>end) invalid();
    let stream=new Blob([bytes.subarray(offset,offset+u32(p+20))]).stream();
    if (u16(p+10)===8) stream=stream.pipeThrough(new DecompressionStream('deflate-raw'));
    else if (u16(p+10)!==0) invalid();
    const reader=stream.getReader(),parts=[];
    let length=0;
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      if ((length+=value.length)>limit) {await reader.cancel();invalid();}
      parts.push(value);
    }
    if (length!==u32(p+24)) invalid();
    const text=decoder.decode(await new Blob(parts).arrayBuffer());
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) invalid();
    const doc=new DOMParser().parseFromString(text,'application/xml');
    if (doc.querySelector('parsererror')) invalid();
    return doc;
  }
  const book=await xml('xl/workbook.xml');
  const sheets=[...files.keys()].filter(k=>/^xl\/worksheets\/[^/]+\.xml$/i.test(k));
  if (book.querySelectorAll('sheet').length!==1 || sheets.length!==1) invalid();
  const sheet=await xml(sheets[0]);
  if (sheet.querySelector('f')) throw Error('수식이 있습니다. 값을 붙여넣은 뒤 다시 올려 주세요.');
  const textOf=node=>[...node.querySelectorAll('t')].map(t=>t.textContent).join('');
  const strings=files.has('xl/sharedStrings.xml')?
    [...(await xml('xl/sharedStrings.xml')).querySelectorAll('si')].map(textOf):[];
  const rows=[],quote=v=>/["\r\n,]/.test(v)?'"'+v.replaceAll('"','""')+'"':v;
  let width=0,total=0,used=0;
  for (const row of sheet.querySelectorAll('sheetData > row')) {
    const cells=[];
    for (const c of row.querySelectorAll('c')) {
      const type=c.getAttribute('t'),v=c.querySelector('v')?.textContent||'';
      const value=type==='s'?strings[Number(v)]:type==='inlineStr'?textOf(c):v;
      if (value===undefined || type==='e' || value.length>256 || (total+=value.length)>98000) invalid();
      if (!value.trim()) continue;
      const ref=/^([A-G])(\d+)$/.exec(c.getAttribute('r'));
      if (!ref) invalid();
      const col=ref[1].charCodeAt(0)-65;
      if (cells[col]!==undefined || row.hasAttribute('r')&&Number(ref[2])!==Number(row.getAttribute('r'))) invalid();
      cells[col]=value;
    }
    if (!cells.length) continue;
    if (!width) width=cells.length;
    // Keep gaps so errors refer to the actual Excel row even after blank lines.
    const line=row.hasAttribute('r')?Number(row.getAttribute('r')):rows.length+1;
    if (cells.length>width || ++used>1001 || !Number.isInteger(line) || line<=rows.length || line>10000) invalid();
    rows[line-1]=Array.from({length:width},(_,i)=>quote(cells[i]||'')).join(',');
  }
  return rows.join('\n');
}
