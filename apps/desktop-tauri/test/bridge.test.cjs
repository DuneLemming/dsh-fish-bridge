const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'bridge.js'), 'utf8');

function fixture(invoke) {
  const calls = [], events = new Map(), dom = new Map();
  const pet = { captured: 9, hasPointerCapture(id) { return this.captured === id; }, releasePointerCapture() { this.captured = null; } };
  const nodes = new Map([['pet', pet]]);
  const document = {
    addEventListener(name, handler) { const list = dom.get(name) || []; list.push(handler); dom.set(name, list); },
    getElementById: id => nodes.get(id),
    createElement: () => ({})
  };
  const window = {
    __TAURI_INTERNALS__: { invoke(command, args) { calls.push({ command, ...args }); return invoke ? invoke(command, args) : Promise.resolve({ ok: true, data: {} }); } },
    __TAURI__: { event: { async listen(name, handler) { events.set(name, handler); return () => events.delete(name); } } }
  };
  vm.runInNewContext(source, { window, document, location: { pathname: '/ui/pet.html' }, Uint8Array, setTimeout: callback => { queueMicrotask(callback); return 0; }, btoa: text => Buffer.from(text, 'binary').toString('base64') });
  return { window, fish: window.fish, calls, events, dom, nodes, pet, async flush() { for (let i=0;i<8;i++) await Promise.resolve(); } };
}

test('adapter retains every established fish method without generic OS access', () => {
  const f=fixture();
  const desktop=fs.readFileSync(path.join(root,'../desktop/preload.cjs'),'utf8');
  const methods=[...desktop.matchAll(/^  (\w+):/gm)].map(m=>m[1]);
  assert.deepEqual(Object.keys(f.fish).sort(),[...methods,'setDesktopObservation'].sort());
  assert.ok(Object.isFrozen(f.fish));
  assert.equal(Object.getOwnPropertyDescriptor(f.window,'fish').writable,false);
  assert.doesNotMatch(source,/invoke\(['"](?:plugin:(?:fs|shell|http)|read_file|execute)/);
});

test('attachment adapter transports exact bytes with no renderer paths',async()=>{
 const f=fixture();await f.fish.addAttachments([{name:'a.txt',data:new Uint8Array([0,128,255]).buffer}]);
 const c=f.calls[0];assert.equal(c.operation,'add-attachments');assert.equal(c.payload[0].dataBase64,'AID/');assert.equal(c.payload[0].mediaType,'');
 assert.deepEqual(Object.keys(c.payload[0]).sort(),['dataBase64','mediaType','name']);
 assert.equal((await f.fish.addAttachments([])).ok,false);
 assert.equal((await f.fish.addAttachments(Array.from({length:6},()=>({data:new ArrayBuffer(0)})))).ok,false);
});

test('native drag sends one start request per gesture and preserves begin/move/end order',async()=>{
 const f=fixture();f.dom.get('DOMContentLoaded')[0]();
 for(const fn of f.dom.get('pointerdown'))fn({button:0,pointerId:9,target:{closest(selector){return selector==='#pet'?f.pet:null;}},preventDefault(){}});
 f.fish.movePet('begin');f.fish.movePet('move');f.fish.movePet('move');f.fish.movePet('end');await f.flush();
 assert.deepEqual(f.calls.map(c=>c.payload),['begin','move','end']);assert.equal(f.pet.captured,null);
 f.fish.movePet('begin');f.fish.movePet('move');await f.flush();assert.equal(f.calls.at(-1).payload,'move');
});

test('new authoritative event wins over slow window snapshot',async()=>{
 let complete;const f=fixture((_,args)=>args.operation==='snapshot'?new Promise(resolve=>{complete=resolve;}):Promise.resolve({ok:true}));
 const received=[];f.fish.onState(state=>received.push(state));await f.flush();
 f.window.__fishReceiveState({version:2});complete({ok:true,data:{version:1}});await f.flush();assert.equal(received.length,1);assert.equal(received[0].version,2);
 const pending=f.events.get('fish:window-state')();await f.flush();f.window.__fishReceiveState({version:4});complete({ok:true,data:{version:3}});await pending;
 assert.equal(received.at(-1).version,4);
});

test('private state uses per-webview receiver, never the Tauri Any event bus',async()=>{
 const views=[fixture(),fixture(),fixture()];const got=[[],[],[]];
 for(let i=0;i<3;i++){views[i].fish.onState(v=>got[i].push(v));await views[i].flush();assert.equal(views[i].events.has('fish:state'),false);}
 const text='quote" slash\\\\ newline\\n unicode\u2028\u2029 </script> window.bad=1;';
 const full={messages:[{text}],draftAttachments:[{name:'private.txt'}]};const summary={messages:[],draftAttachments:[]};
 for(let i=0;i<3;i++){
  const encoded=JSON.stringify(i===0?full:summary).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  vm.runInNewContext(`window.__fishReceiveState(${encoded});`,{window:views[i].window});
 }
 assert.equal(got[0].at(-1).messages[0].text,text);assert.equal(got[1].at(-1).messages.length,0);assert.equal(got[2].at(-1).messages.length,0);
 assert.equal(views[0].window.bad,undefined);
 const host=fs.readFileSync(path.join(root,'src-tauri/src/lib.rs'),'utf8');
 assert.doesNotMatch(host,/emit(?:_to)?\([^;]*"fish:state"/);
});

test('invoke failures do not expose native error text',async()=>{
 const f=fixture(()=>Promise.reject(new Error('private credential material')));
 assert.equal((await f.fish.getSnapshot()).code,'IPC_TRANSPORT_ERROR');
});

test('startup snapshots retry only HOST_STARTING and deduplicate concurrent readers',async()=>{
 let attempt=0;
 const f=fixture((_,args)=>Promise.resolve(args.operation==='snapshot' && ++attempt<3 ? {ok:false,code:'HOST_STARTING'} : {ok:true,data:{ready:true}}));
 const [a,b]=await Promise.all([f.fish.getSnapshot(),f.fish.getSnapshot()]);
 assert.equal(a.ok,true);assert.equal(b.ok,true);assert.equal(a.data.ready,true);assert.equal(attempt,3);
});

test('startup retry is bounded and side effects are never replayed',async()=>{
 const f=fixture(()=>Promise.resolve({ok:false,code:'HOST_STARTING'}));
 assert.equal((await f.fish.getSnapshot()).code,'HOST_START_TIMEOUT');
 assert.equal(f.calls.length,40);
 await f.fish.submitMessage('once');
 assert.equal(f.calls.filter(c=>c.operation==='submit').length,1);
});

test('failed snapshot does not retry authorization or IPC errors',async()=>{
 const f=fixture(()=>Promise.resolve({ok:false,code:'IPC_DENIED'}));
 assert.equal((await f.fish.getSnapshot()).code,'IPC_DENIED');assert.equal(f.calls.length,1);
});

test('migration notice keeps endpoint fixed while requiring a new key',async()=>{
 const f=fixture();const endpoint={value:'',readOnly:false}, notice={};f.nodes.set('base-url',endpoint);f.nodes.set('tauri-migration-notice',notice);
 f.fish.onState(()=>{});await f.flush();f.window.__fishReceiveState({migration:{needsKey:true,baseUrl:'https://example.test/fish/v1/'}});
 assert.equal(endpoint.readOnly,true);assert.equal(endpoint.value,'https://example.test/fish/v1/');assert.equal(notice.hidden,false);
 f.window.__fishReceiveState({migration:{needsKey:false}});assert.equal(endpoint.readOnly,false);assert.equal(notice.hidden,true);
});

test('Tauri capability and generated asset policies remain local and narrow',()=>{
 const conf=JSON.parse(fs.readFileSync(path.join(root,'src-tauri/tauri.conf.json')));
 const cap=JSON.parse(fs.readFileSync(path.join(root,'src-tauri/capabilities/local-windows.json')));
 assert.deepEqual(cap.permissions,['core:event:allow-listen','core:event:allow-unlisten']);assert.equal(cap.remote,undefined);
 assert.match(conf.app.security.csp,/connect-src ipc: http:\/\/ipc.localhost;/);assert.doesNotMatch(conf.app.security.csp,/unsafe-eval|https:\/\/\*|connect-src \*/);
 const index=JSON.parse(fs.readFileSync(path.join(root,'web-assets.json')));
 const {createHash}=require('node:crypto');for(const file of index.files)assert.equal(createHash('sha256').update(fs.readFileSync(path.join(root,'web',file.path))).digest('hex'),file.sha256);
 for(const page of ['pet','chat','settings']) { const html=fs.readFileSync(path.join(root,'web/ui',page+'.html'),'utf8');assert.doesNotMatch(html,/https?:\/\/[^<\s]+\.(?:js|css)/); }
});
