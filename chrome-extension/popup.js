'use strict';
const $=id=>document.getElementById(id);
async function call(type,data={}){const r=await chrome.runtime.sendMessage({type,...data});if(!r||r.error)throw new Error(r?.error||'확장 프로그램 응답 없음');return r;}
async function refresh(){const r=await call('status');$('status').textContent=r.active?`● 기록 중 · 탭 ${r.tabCount}개 · 완료 ${r.count}건 · 제한 초과 ${r.dropped}건 · 연결 실패 ${r.attachFailures}회`:(r.hasSaved?'■ 중지 · 최근 HAR 저장 가능':'○ 기록 대기');$('start').disabled=r.active||r.busy;$('follow').disabled=r.active||r.busy;if(r.storageError)$('message').textContent='중간 저장 오류: '+r.storageError;$('stop').disabled=!r.active||r.busy;$('save').disabled=!r.hasSaved||r.busy;$('clear').disabled=!r.hasSaved||r.active||r.busy;}
async function save(){const {har}=await call('export');if(!har)throw new Error('저장할 기록이 없습니다.');const url=URL.createObjectURL(new Blob([JSON.stringify(har,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='capture-'+new Date().toISOString().replace(/[:.]/g,'-')+'.har';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
function bind(id,fn){$(id).addEventListener('click',async()=>{for(const x of ['start','stop','save','clear'])$(x).disabled=true;$('message').textContent='';try{await fn();}catch(e){$('message').textContent=e.message;}finally{await refresh().catch(e=>$('message').textContent=e.message);}});}
bind('start',async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});if(!tab?.id)throw new Error('선택된 탭이 없습니다.');await call('start',{tabId:tab.id,followPopups:$('follow').checked});});
bind('stop',async()=>{await call('stop');await save();});bind('save',save);bind('clear',()=>call('clear'));
refresh().catch(e=>$('message').textContent=e.message);
setInterval(()=>refresh().catch(()=>{}),1000);
