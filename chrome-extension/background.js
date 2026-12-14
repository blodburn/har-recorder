'use strict';
const LIMIT = 1000;
let run = null;
let busy = false;
let checkpointTimer = null;
let writes = Promise.resolve();
const MAX_TABS = 12;
const MAX_BYTES = 6 * 1024 * 1024;
const VERSION = '0.2.0';
const allowed = new Set(['accept','content-type','content-length','content-encoding','cache-control','pragma','expires','date','last-modified','vary','age','transfer-encoding','connection']);
const headers = h => Object.entries(h || {}).filter(([k]) => allowed.has(k.toLowerCase())).map(([name,value])=>({name,value:String(value).slice(0,128)}));
function safeUrl(raw) {
  try {
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol)) return '';
    u.username='';u.password='';u.hash='';
    const q = new URLSearchParams();
    for (const [k] of u.searchParams) q.append(k,'[REDACTED]');
    u.search=q.toString();return u.href.length <= 1500 ? u.href : ''; 
  } catch {return '';}
}
const query = url => [...new URL(url).searchParams].map(([name,value])=>({name,value}));
const num = n => Number.isFinite(n) && n>=0 ? n : -1;
const proto = p => ({h2:'HTTP/2',h3:'HTTP/3','http/1.1':'HTTP/1.1','http/1.0':'HTTP/1.0'}[p] || p || '');
function buildEntry(p) {
  const q=p.request, url=safeUrl(q.url);if(!url)return null;
  return {startedDateTime:new Date((p.wallTime || Date.now()/1000)*1000).toISOString(),time:0,
    request:{method:q.method,url,httpVersion:'',headers:headers(q.headers),queryString:query(url),cookies:[],headersSize:-1,bodySize:-1},
    response:{status:0,statusText:'',httpVersion:'',headers:[],cookies:[],content:{size:0,mimeType:''},redirectURL:'',headersSize:-1,bodySize:-1},
    cache:{},timings:{blocked:-1,dns:-1,connect:-1,send:0,wait:0,receive:0,ssl:-1},_start:p.timestamp};
}
function response(entry,r) {
  const h=headers(r.headers), version=proto(r.protocol);
  entry.request.httpVersion=version;
  Object.assign(entry.response,{status:r.status,statusText:r.statusText||'',httpVersion:version,headers:h,content:{size:0,mimeType:r.mimeType||''}});
  const loc=Object.entries(r.headers||{}).find(([k])=>k.toLowerCase()==='location');
  if(loc){try{entry.response.redirectURL=safeUrl(new URL(String(loc[1]),entry.request.url).href);}catch{}}
  if(r.fromDiskCache || r.fromServiceWorker) entry._fromCache=true;
  if(r.timing) entry._responseTiming=r.timing;
}
function finish(entry,ts,encoded,error) {
  const elapsed=Math.max(0,(ts-entry._start)*1000)||0;
  let wait=elapsed,receive=0;
  const t=entry._responseTiming;
  if(t&&Number.isFinite(t.receiveHeadersEnd)&&t.receiveHeadersEnd>=0){wait=Math.min(elapsed,t.receiveHeadersEnd);receive=elapsed-wait;}
  entry.time=elapsed;entry.timings.wait=wait;entry.timings.receive=receive;
  if(Number.isFinite(encoded)&&encoded>=0) entry._encodedDataLength=encoded;
  if(error) entry._error=error;
  delete entry._start;delete entry._responseTiming;
  return entry;
}
function append(entry){const size=new TextEncoder().encode(JSON.stringify(entry)).length;if(run.entries.length>=LIMIT||run.bytes+size>MAX_BYTES){run.dropped++;return;}run.bytes+=size;run.entries.push(entry);scheduleCheckpoint();}
function pendingKey(source,id){return `${source.tabId}:${source.sessionId||'root'}:${id}`;}
chrome.debugger.onEvent.addListener((source,method,p)=>{
  if(!run||!run.targets.has(source.tabId)||!run.accepting)return;
  const key=pendingKey(source,p.requestId);
  if(method==='Network.requestWillBeSent'){
    const previous=run.pending.get(key);
    if(previous&&p.redirectResponse){response(previous,p.redirectResponse);append(finish(previous,p.timestamp));run.pending.delete(key);}
    const e=buildEntry(p);if(!e)return;e._tabId=source.tabId;
    if(run.entries.length+run.pending.size>=LIMIT){run.dropped++;return;}
    run.pending.set(key,e);scheduleCheckpoint();
  }else if(method==='Network.responseReceived'){
    const e=run.pending.get(key);if(e){response(e,p.response);scheduleCheckpoint();}
  }else if(method==='Network.loadingFinished'||method==='Network.loadingFailed'){
    const e=run.pending.get(key);if(!e)return;
    run.pending.delete(key);append(finish(e,p.timestamp,p.encodedDataLength,method==='Network.loadingFailed'?(p.errorText||'Failed'):null));
  }
});
function makeHar(r,reason){
  const entries=r.entries.slice();let bytes=r.bytes,dropped=r.dropped;
  for(const e of r.pending.values()){const item=finish(structuredClone(e),e._start,undefined,'Incomplete at snapshot');const size=new TextEncoder().encode(JSON.stringify(item)).length;if(bytes+size>MAX_BYTES){dropped++;continue;}bytes+=size;entries.push(item);}
  return {log:{version:'1.2',creator:{name:'HAR Recorder Chrome Extension',version:VERSION},entries,comment:'Sanitized metadata only; query values redacted, no cookies or bodies. Timing estimates may be incomplete.'},_recording:{dropped,reason,rootTab:r.tabId,observedTabs:[...r.seen],attachFailures:r.attachFailures}};
}
function persist(key,har){
  writes=writes.catch(()=>{}).then(()=>chrome.storage.session.set({[key]:har}));
  return writes;
}
function scheduleCheckpoint(){
  if(!run||!run.accepting||checkpointTimer!==null)return;
  checkpointTimer=setTimeout(()=>{checkpointTimer=null;const r=run;if(r?.accepting)persist('lastHar',makeHar(r,'Checkpoint; recording not finalized')).catch(e=>{if(run===r)r.storageError=e.message;});},1200);
}
async function badge(tabId,text){await chrome.action.setBadgeText({tabId,text}).catch(()=>{});}
async function attachChild(r,tabId){
  if(run!==r||!r.accepting||r.targets.has(tabId)||r.attaching.has(tabId)||r.seen.size+r.attaching.size>=MAX_TABS)return;
  r.attaching.add(tabId);let attached=false;
  try{
    await chrome.debugger.attach({tabId},'1.3');attached=true;
    if(run!==r||!r.accepting){await chrome.debugger.detach({tabId}).catch(()=>{});return;}
    r.targets.add(tabId);
    await chrome.debugger.sendCommand({tabId},'Network.enable');
    r.seen.add(tabId);
    if(run===r&&r.accepting){await badge(tabId,'REC');scheduleCheckpoint();}
  }catch(e){r.targets.delete(tabId);r.attachFailures++;if(attached)await chrome.debugger.detach({tabId}).catch(()=>{});scheduleCheckpoint();}
  finally{r.attaching.delete(tabId);}
}
chrome.tabs.onCreated.addListener(tab=>{
  const r=run;if(r?.accepting&&r.followPopups&&r.seen.has(tab.openerTabId)&&Number.isInteger(tab.id)){r.candidates.add(tab.id);void attachChild(r,tab.id);}
});
chrome.tabs.onUpdated.addListener((tabId,change)=>{
  const r=run;if(r?.accepting&&r.candidates.has(tabId)&&!r.targets.has(tabId)&&!r.attaching.has(tabId)&&(change.status==='loading'||change.status==='complete'))void attachChild(r,tabId);
});
async function stopRun(reason){
  const r=run;if(!r)return;busy=true;r.accepting=false;
  clearTimeout(checkpointTimer);checkpointTimer=null;
  try{await persist('lastHar',makeHar(r,reason));await chrome.storage.session.remove('checkpoint');}
  finally{run=null;await Promise.all([...r.targets].map(async tabId=>{await chrome.debugger.detach({tabId}).catch(()=>{});await badge(tabId,'');}));busy=false;}
}
chrome.debugger.onDetach.addListener((source,reason)=>{
  const r=run;if(!r||!r.targets.has(source.tabId)||!r.accepting)return;
  r.targets.delete(source.tabId);void badge(source.tabId,'');
  for(const [key,e] of r.pending){if(e._tabId===source.tabId){r.pending.delete(key);append(finish(e,e._start,undefined,'Debugger detached'));}}
  if(!r.targets.size&&!busy)void stopRun(reason).catch(console.error);else scheduleCheckpoint();
});
async function savedHar(){if(run)return null;const x=await chrome.storage.session.get(['lastHar','checkpoint']);return x.lastHar||x.checkpoint||null;}
async function handle(msg){
  if(msg.type==='status')return {active:!!run,busy,tabId:run?.tabId,count:run?.entries.length||0,dropped:run?.dropped||0,tabCount:run?.targets.size||0,attachFailures:run?.attachFailures||0,storageError:run?.storageError||'',hasSaved:!!(await savedHar())};
  if(msg.type==='export')return {har:await savedHar()};
  if(busy)throw new Error('An operation is in progress.');
  if(msg.type==='start'){
    if(run)throw new Error('Stop the current recording first.');
    busy=true;const target={tabId:msg.tabId};
    try{
      const tab=await chrome.tabs.get(msg.tabId);
      if(!/^https?:\/\//i.test(tab.url||''))throw new Error('Select an HTTP or HTTPS page first.');
      await chrome.debugger.attach(target,'1.3');
      run={tabId:tab.id,entries:[],pending:new Map(),dropped:0,bytes:0,accepting:true,followPopups:msg.followPopups!==false,targets:new Set([tab.id]),seen:new Set([tab.id]),attaching:new Set(),candidates:new Set(),attachFailures:0};
      await chrome.debugger.sendCommand(target,'Network.enable');
      await chrome.action.setBadgeBackgroundColor({color:'#b42318'});
      await chrome.action.setBadgeText({tabId:tab.id,text:'REC'});
      await chrome.storage.session.remove('checkpoint');
      await persist('lastHar',makeHar(run,'Checkpoint; recording not finalized'));
      return {ok:true};
    }catch(e){run=null;await chrome.debugger.detach(target).catch(()=>{});throw e;}finally{busy=false;}
  }
  if(msg.type==='stop'){
    if(!run)throw new Error('No active recording.');
    await stopRun('User stopped recording');return {ok:true};
  }
  if(msg.type==='clear'){if(run)throw new Error('Stop recording first.');await chrome.storage.session.remove(['lastHar','checkpoint']);return {ok:true};}
  throw new Error('Unknown command');
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(sender.id!==chrome.runtime.id)return false;
  handle(msg).then(reply,e=>reply({error:e.message||String(e)}));return true;
});
