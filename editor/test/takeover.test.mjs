import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import * as Blockly from 'blockly';
import {installTakeover} from '../src/takeover.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const active=(epoch=1,extra={})=>({epoch,phase:'active',library:'student',robot:'robot',teacher:'Teacher',token:'token',mine:false,canTakeover:false,writeBlocked:true,controlBlocked:true,...extra});
const released=epoch=>active(epoch,{phase:'',writeBlocked:false,controlBlocked:false});
function fixture(options={}){
 const document=new JSDOM(readFileSync(new URL('../src/index.html',import.meta.url),'utf8')).window.document;
 const workspace=new Blockly.Workspace(),calls=[];workspace.getToolbox=()=>null;let busy=false;
 const takeover=installTakeover({document,workspace,tr:a=>a,busy:()=>busy,save:async()=>calls.push('save'),reload:async()=>calls.push('reload'),ack:async(token,saved)=>calls.push(['ack',token,saved]),status:()=>{},visual:()=>true,compact:()=>false,...options});
 takeover.setToggle(async enabled=>calls.push(['toggle',enabled]));
 return {document,workspace,takeover,calls,busy:value=>{busy=value;}};
}
test('only an eligible teacher gets a switch, created after server permission arrives',async()=>{
 const f=fixture();assert.equal(f.document.getElementById('takeover'),null);
 f.takeover.update(active());assert.equal(f.document.getElementById('takeover'),null);
 f.takeover.update(released(2));await tick();f.calls.length=0;f.takeover.update({...released(3),canTakeover:true});
 const button=f.document.getElementById('takeover');assert.equal(button.getAttribute('role'),'switch');
 await button.onclick();assert.deepEqual(f.calls,['save',['toggle',true]]);
 f.takeover.update(active(4,{mine:true,canTakeover:true,writeBlocked:false,controlBlocked:false}));await tick();
 assert.equal(button.getAttribute('aria-checked'),'true');await button.onclick();assert.deepEqual(f.calls.slice(-2),['save',['toggle',false]]);
 f.workspace.dispose();
});
test('read-only blocks keep viewing but cannot be moved, deleted or edited, including keyboard clipboard commands',()=>{
 const f=fixture();const block=f.workspace.newBlock('math_number');
 assert.equal(block.isEditable(),true);f.takeover.update(active());
 assert.equal(block.isEditable(),false);assert.equal(block.isMovable(),false);assert.equal(block.isDeletable(),false);
 assert.equal(Blockly.ShortcutRegistry.registry.getRegistry().paste.preconditionFn(f.workspace),false);
 assert.equal(f.document.getElementById('luaEditor').readOnly,true);assert.equal(f.document.getElementById('programName').readOnly,true);
 for(const id of ['new','delete','copy','recover','save','run','stop'])assert.equal(f.document.getElementById(id).disabled,true,id);
 assert.equal(f.document.getElementById('close').disabled,false);assert.equal(f.document.getElementById('takeoverStatus').hidden,false);
 f.workspace.dispose();
});
test('another robot shares the code lock while retaining its own controls',()=>{
 const f=fixture();f.takeover.update(active(1,{controlBlocked:false}));
 assert.equal(f.takeover.writeBlocked,true);assert.equal(f.takeover.controlBlocked,false);
 assert.equal(f.document.getElementById('run').disabled,false);assert.equal(f.document.getElementById('programs').disabled,false);
 assert.equal(f.document.getElementById('new').disabled,true);f.workspace.dispose();
});
test('preparation waits for a drag or composition and acknowledges only after the final save resolves',async()=>{
 let finishSave,started=0;const f=fixture({save:()=>{started++;return new Promise(resolve=>finishSave=resolve);}});
 f.busy(true);const pending=f.takeover.prepare(active(1,{phase:'preparing',drain:true}));
 await tick();assert.equal(started,0);assert.equal(f.workspace.options.readOnly,false);
 f.busy(false);await new Promise(resolve=>setTimeout(resolve,40));
 assert.equal(started,1);assert.equal(f.workspace.options.readOnly,true);assert.deepEqual(f.calls,[]);
 finishSave();await pending;assert.deepEqual(f.calls,[['ack','token',true]]);f.workspace.dispose();
});
test('a block dropped as the handoff starts is saved before the acknowledgement (specs/tla/takeover-drain counterexample C)',async()=>{
 let dirty=false,savedDirty=null;const f=fixture({save:async()=>{savedDirty=dirty;dirty=false;}});
 // editor.js changed(): an edit is ignored while writing is blocked, unless the handoff is draining.
 f.workspace.addChangeListener(e=>{if(!e.isUiEvent&&!(f.takeover.writeBlocked&&!f.takeover.draining))dirty=true;});
 const block=f.workspace.newBlock('math_number');await new Promise(resolve=>setTimeout(resolve,10));dirty=false;
 f.busy(true);const pending=f.takeover.prepare(active(1,{phase:'preparing',drain:true}));
 // The drop: the program changes and the drag ends now; Blockly sends the change event a moment later (a headless workspace queues a field change the same way as a move).
 block.setFieldValue(7,'NUM');f.busy(false);
 await pending;assert.equal(savedDirty,true,'the dropped block was not saved');assert.deepEqual(f.calls,[['ack','token',true]]);f.workspace.dispose();
});
test('an earlier handoff finishing late does not end the draining of a newer one',async()=>{
 let finishSave;const f=fixture({save:()=>new Promise(resolve=>finishSave=resolve)});
 const first=f.takeover.prepare(active(1,{phase:'preparing',drain:true,token:'first'}));await new Promise(resolve=>setTimeout(resolve,20));
 f.busy(true);const second=f.takeover.prepare(active(3,{phase:'preparing',drain:true,token:'second'}));
 finishSave();await first;const stillDraining=f.takeover.draining;
 f.busy(false);await new Promise(resolve=>setTimeout(resolve,60));finishSave();await second;f.workspace.dispose();
 assert.deepEqual(f.calls,[['ack','first',true],['ack','second',true]]);assert.equal(stillDraining,true,'the first handoff ended the second one\'s draining');assert.equal(f.takeover.draining,false);
});
test('failed saving cancels the handoff without reloading over the student draft',async()=>{
 const f=fixture({save:async()=>{throw new Error('Version conflict');}});
 await f.takeover.prepare(active(1,{phase:'preparing',drain:true}));assert.deepEqual(f.calls,[['ack','token',false]]);
 f.takeover.update(released(2));await tick();assert.equal(f.takeover.writeBlocked,false);assert.equal(f.document.getElementById('new').disabled,false);
 assert.ok(!f.calls.includes('reload'));f.workspace.dispose();
});
test('releasing reloads the latest program before re-enabling input and preserves originally disabled buttons',async()=>{
 let loaded,restored=false;const f=fixture({reload:()=>new Promise(resolve=>loaded=resolve),restore:()=>{restored=true;}});
 f.takeover.update(active());f.takeover.update(released(2));
 assert.equal(f.takeover.writeBlocked,true);assert.equal(f.document.getElementById('run').disabled,true);assert.equal(restored,false);
 loaded();await tick();assert.equal(restored,true);assert.equal(f.takeover.writeBlocked,false);assert.equal(f.document.getElementById('run').disabled,false);
 assert.equal(f.document.getElementById('pause').disabled,true);f.workspace.dispose();
});
test('a failed reload remains read-only until a later state update can reload successfully',async()=>{
 let fail=true;const f=fixture({reload:async()=>{if(fail)throw new Error('Connection lost');}});
 f.takeover.update(active());f.takeover.update(released(2));await tick();
 assert.equal(f.takeover.writeBlocked,true);fail=false;f.takeover.update(released(2));await tick();assert.equal(f.takeover.writeBlocked,false);f.workspace.dispose();
});
test('stale notices cannot re-enter an old handoff and a cancelled drag does not acknowledge it',async()=>{
 const f=fixture();f.busy(true);const pending=f.takeover.prepare(active(1,{phase:'preparing',drain:true}));
 f.takeover.update(released(2));await pending;f.takeover.update(active(1));
 assert.equal(f.takeover.writeBlocked,false);assert.deepEqual(f.calls,[]);f.workspace.dispose();
});
test('a running program opens for viewing only and unlocks after it stops, without a takeover reload',()=>{
 const initial={};let running=true,froze=0,restored=0;const f=fixture({running:()=>running,freeze:()=>froze++,restore:()=>restored++});const block=f.workspace.newBlock('math_number');
 for(const id of ['new','copy','programs','run','stop'])initial[id]=f.document.getElementById(id).disabled;f.takeover.refresh();
 assert.equal(f.workspace.options.readOnly,true);assert.equal(block.isEditable(),false);assert.equal(block.isMovable(),false);assert.equal(block.isDeletable(),false);
 assert.equal(Blockly.ShortcutRegistry.registry.getRegistry().paste.preconditionFn(f.workspace),false);
 assert.equal(f.document.getElementById('luaEditor').readOnly,true);assert.equal(f.document.getElementById('programName').readOnly,true);
 for(const id of ['delete','recover','save'])assert.equal(f.document.getElementById(id).disabled,true,id);
 for(const id of ['new','copy','programs','run','stop'])assert.equal(f.document.getElementById(id).disabled,initial[id],id);
 const banner=f.document.getElementById('takeoverStatus');assert.equal(banner.hidden,false);assert.match(banner.textContent,/停止/);
 assert.equal(f.takeover.writeBlocked,false);
 running=false;f.takeover.refresh();
 assert.equal(f.workspace.options.readOnly,false);assert.equal(block.isEditable(),true);assert.equal(block.isMovable(),true);
 assert.equal(f.document.getElementById('luaEditor').readOnly,false);assert.equal(f.document.getElementById('delete').disabled,false);assert.equal(banner.hidden,true);
 assert.deepEqual([froze,restored,f.calls.length],[0,0,0]);f.workspace.dispose();
});
