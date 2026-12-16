#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chatPage = path.join(root, "app/manage-ui/src/pages/ChatPage.tsx");
const chatText = fs.readFileSync(chatPage, "utf8");
for (const name of ["createChatHistoryController", "createChatPageTestFixture"])
  if (!new RegExp(`export\\s+(?:const|function)\\s+${name}\\b`).test(chatText)) {
    console.error(`FAIL missing ChatPage ${name} integration seam`);
    process.exit(1);
  }
if (!/chatHistoryController\.bootstrap\s*\(/.test(chatText)) {
  console.error("FAIL ChatPage does not call chatHistoryController.bootstrap(...)");
  process.exit(1);
}
if (!/chatHistoryController\.revalidateConnected\s*\(\s*connectedBackends\s*\)/.test(chatText)) {
  console.error("FAIL ChatPage does not retry failed Shoggoth history when its backend reconnects");
  process.exit(1);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "chat-page-history-"));
try {
  const harness = path.join(temp, "harness.tsx");
  fs.writeFileSync(
    harness,
    `import React from "react";
import { createRoot } from "react-dom/client";
import ChatPage, { createChatHistoryController, createChatPageTestFixture } from ${JSON.stringify(chatPage)};
const fail=(m:string)=>{throw Error(m)}, equal=(a:any,b:any,m:string)=>a===b||fail(m), deep=(a:any,b:any,m:string)=>JSON.stringify(a)===JSON.stringify(b)||fail(m);
window.addEventListener("error",event=>{window.__fixtureError=event.error?.stack||event.message});window.addEventListener("unhandledrejection",event=>{window.__fixtureError=event.reason?.stack||String(event.reason)});
const nextFrame=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
const frames:any[]=[]; const root=document.getElementById("root")!;
new MutationObserver(()=>{const active=root.querySelector("[data-active-session]");if(active)frames.push({key:active.getAttribute("data-active-session"),text:active.textContent??""});}).observe(root,{subtree:true,childList:true,characterData:true,attributes:true});
const fixture=createChatPageTestFixture({lastActive:"agent:hermes-owl:main",sessions:[{key:"agent:hermes-owl:main",title:"Owl"}],cache:{"agent:hermes-owl:main":[{id:"cached",text:"cached-first"}]},historyRpc:{"agent:hermes-owl:main":"deferred"}});
createRoot(root).render(<ChatPage testDeps={fixture.deps}/>); await fixture.committedActive; await nextFrame();
const activeFrames=frames.filter(f=>f.key==="agent:hermes-owl:main"); equal(activeFrames.length>0,true,"ChatPage commits active session"); equal(activeFrames[0].text.includes("cached-first"),true,"first active ChatPage frame contains cache"); equal(activeFrames.some(f=>f.text.trim()===""),false,"ChatPage never commits active plus empty history");
fixture.resolveHistory("agent:hermes-owl:main",[{id:"canonical",text:"canonical"}]); await fixture.historyCommitted; await nextFrame(); equal(root.textContent?.includes("canonical"),true,"canonical history renders");
fixture.requestHistory("agent:hermes-owl:main");fixture.resolveHistory("agent:hermes-owl:main",[]);await fixture.historyCommitted;await nextFrame();equal(root.textContent?.includes("canonical"),false,"canonical empty clears mounted ChatPage history");equal(await fixture.readCache("agent:hermes-owl:main").then((v:any[])=>v.length),0,"canonical empty clears cached history");
fixture.seedCache("agent:hermes-owl:main",[{id:"retained",text:"retained-cache"}]);fixture.requestHistory("agent:hermes-owl:main");fixture.rejectHistory("agent:hermes-owl:main",new Error("offline"));await fixture.historySettled;await nextFrame();equal(root.textContent?.includes("retained-cache"),true,"canonical failure retains mounted cache");
fixture.addSession({key:"agent:hermes-other:main",title:"Other"});fixture.requestHistory("agent:hermes-owl:main");fixture.selectSession("agent:hermes-other:main");fixture.resolveCachedSelection("agent:hermes-other:main",[{id:"other",text:"other-visible"}]);await fixture.committedActive;fixture.resolveHistory("agent:hermes-owl:main",[{id:"late",text:"late-owl"}]);await nextFrame();equal(root.textContent?.includes("other-visible"),true,"cross-key late response keeps active history");equal(root.textContent?.includes("late-owl"),false,"cross-key late response cannot overwrite active DOM");
fixture.selectSession("agent:hermes-owl:main");await fixture.committedActive;
await fixture.resolveCanonicalOutOfOrder("agent:hermes-owl:main",[{id:"new",text:"new"}],[{id:"old",text:"old"}]); await nextFrame(); equal(root.textContent?.includes("new"),true,"latest same-key sequence wins"); equal(root.textContent?.includes("old"),false,"stale sequence is ignored");
fixture.beginOptimisticSend("agent:hermes-owl:main",{id:"optimistic",text:"optimistic"}); fixture.resolvePreSendHistory([]); await nextFrame(); equal(root.textContent?.includes("optimistic"),true,"pre-send history cannot erase optimistic message");
fixture.selectSession("agent:hermes-other:main");await fixture.committedActive;fixture.selectSession("agent:hermes-owl:main");await fixture.committedActive;await nextFrame();equal(root.textContent?.includes("optimistic"),true,"mounted ChatPage restores optimistic user message when switching back during generation");
fixture.markNeedsRevalidate("agent:hermes-owl:main");fixture.setReadyAgentIds([]);await nextFrame();equal(fixture.historyRequestsFor("agent:hermes-owl:main"),0,"not-ready does not revalidate");fixture.setReadyAgentIds(["hermes-owl"]);await fixture.historyRequested;equal(fixture.historyRequestsFor("agent:hermes-owl:main"),1,"ready transition retries marked history");
fixture.addSession({key:"agent:main:main",title:"OpenClaw"});fixture.selectSession("agent:main:main");fixture.seedArchive([{id:"archive",text:"archive-only"}]);await nextFrame();equal(root.textContent?.includes("archive-only"),false,"OpenClaw archive does not render before canonical gate");fixture.resolveHistory("agent:main:main",[{id:"canonical-main",text:"canonical-main"}]);await fixture.historyCommitted;fixture.releaseArchive();await nextFrame();equal(root.textContent?.includes("archive-only"),true,"OpenClaw archive renders only after canonical history");

const gate=<T,>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return{promise,resolve}};
const makeController=(overrides:any={})=>{const opens:any[]=[];const canonicals:any[]=[];const writes:any[]=[];const deletes:any[]=[];const requests:any[]=[];const store=new Map<string,any>();let scope="scope-a";let historyGate=gate<any>();let writeGate:any=null;let writeStarted=gate<void>();let activeInflight=false;const controller=createChatHistoryController({backendOfSession:()=>"hermes",agentOfSession:(key:string)=>key.split(":")[1],getHermesScope:async()=>scope,getCached:async(s:string,k:string)=>store.get(s+"::"+k),putCached:async(s:string,k:string,m:any[])=>{writes.push({scope:s,key:k,m});writeStarted.resolve();if(writeGate)await writeGate.promise;store.set(s+"::"+k,structuredClone(m))},deleteCached:async(s:string,k:string)=>{deletes.push({scope:s,key:k});store.delete(s+"::"+k)},clearCachedExcept:async(s:string)=>{for(const key of [...store.keys()])if(!key.startsWith(s+"::"))store.delete(key)},prepare:async(_k:string,m:any[])=>structuredClone(m),requestCanonical:async(key:string)=>{requests.push(key);return historyGate.promise},isInFlight:()=>activeInflight,commitOpen:(key:string,m:any[])=>opens.push({key,m}),commitCanonical:(key:string,m:any[])=>canonicals.push({key,m}),commitFailure:()=>{},...overrides});return{controller,opens,canonicals,writes,deletes,requests,store,setScope:(s:string)=>scope=s,setHistoryGate:(g:any)=>historyGate=g,deferWrite:()=>{writeGate=gate<void>();writeStarted=gate<void>();return{started:writeStarted.promise,finish:()=>writeGate.resolve()}},setInflight:(v:boolean)=>activeInflight=v}};

// A deep link can precede the first roster bootstrap while cache-scope I/O is pending.
const emptyFailures:any[]=[];
const emptyCached=makeController({commitFailure:(_key:string,_error:any,visible:boolean)=>emptyFailures.push(visible),
  requestCanonical:async()=>{throw Error("Codex Desktop unavailable")}});
emptyCached.store.set("scope-a::agent:codex-empty:main",[]);
await emptyCached.controller.open("agent:codex-empty:main");await nextFrame();
deep(emptyFailures,[false],"empty cache must not hide canonical history failure");
const visibleFailures:any[]=[];
const visibleCached=makeController({commitFailure:(_key:string,_error:any,visible:boolean)=>visibleFailures.push(visible),
  requestCanonical:async()=>{throw Error("Codex Desktop unavailable")}});
visibleCached.store.set("scope-a::agent:codex-visible:main",[{id:"cached",text:"preserve"}]);
await visibleCached.controller.open("agent:codex-visible:main");await nextFrame();
deep(visibleFailures,[true],"nonempty cached messages remain visible when canonical history fails");
const selectedScope=gate<string>();
const selected=makeController({getCacheScope:()=>selectedScope.promise});
const selecting=selected.controller.open("agent:shoggoth-pi:inspiration");
await selected.controller.bootstrap("agent:main:previous");
selectedScope.resolve("scope-selected");await selecting;await nextFrame();
deep(selected.opens.map((entry:any)=>entry.key),["agent:shoggoth-pi:inspiration"],"cold bootstrap cannot replace an explicit pending session selection");
deep(selected.requests,["agent:shoggoth-pi:inspiration"],"only the deep-linked session requests canonical history");
await selected.controller.delete("agent:shoggoth-pi:inspiration");
await selected.controller.bootstrap("agent:main:after-delete");
equal(selected.opens.at(-1)?.key,"agent:main:after-delete","deleting the selected session permits fallback selection again");

const firstScope=gate<string>();const first=makeController({getCacheScope:()=>firstScope.promise});
const firstBootstrap=first.controller.bootstrap("agent:main:initial");
await first.controller.bootstrap("agent:main:late-roster");
const userSelection=first.controller.open("agent:shoggoth-pi:explicit");
firstScope.resolve("scope-first");await Promise.all([firstBootstrap,userSelection]);
deep(first.opens.map((entry:any)=>entry.key),["agent:shoggoth-pi:explicit"],"explicit navigation supersedes a pending initial bootstrap");

const undefinedScope=makeController({getHermesScope:async()=>undefined});const undefinedHistory=gate<any>();undefinedScope.setHistoryGate(undefinedHistory);await undefinedScope.controller.open("agent:hermes-no-scope:main");undefinedHistory.resolve([{id:"realtime-undefined",text:"realtime"}]);await nextFrame();equal(undefinedScope.requests.length,1,"undefined cache scope still requests realtime history");equal(undefinedScope.canonicals.at(-1)?.m[0]?.id,"realtime-undefined","undefined cache scope still commits realtime history");equal(undefinedScope.writes.length,0,"undefined cache scope skips cache writes");

const rejectedScope=makeController({getHermesScope:async()=>{throw Error("scope unavailable")}});const rejectedHistory=gate<any>();rejectedScope.setHistoryGate(rejectedHistory);await rejectedScope.controller.open("agent:hermes-reject-scope:main");rejectedHistory.resolve([{id:"realtime-reject",text:"realtime"}]);await nextFrame();equal(rejectedScope.requests.length,1,"rejected cache scope still requests realtime history");equal(rejectedScope.canonicals.at(-1)?.m[0]?.id,"realtime-reject","rejected cache scope still commits realtime history");equal(rejectedScope.writes.length,0,"rejected cache scope skips cache writes");

let beforeUnavailable=false;const beforeReject=makeController({getHermesScope:async()=>{if(beforeUnavailable)throw Error("temporary");return "scope-a"}});const beforeHistory=gate<any>();beforeReject.setHistoryGate(beforeHistory);await beforeReject.controller.open("agent:hermes-before-reject:main");for(let i=0;i<20&&!beforeReject.requests.length;i+=1)await new Promise(r=>setTimeout(r,0));beforeUnavailable=true;beforeHistory.resolve([{id:"before-reject",text:"realtime"}]);await nextFrame();equal(beforeReject.requests.length,1,"beforeWrite scope reject keeps one realtime request");equal(beforeReject.canonicals.at(-1)?.m[0]?.id,"before-reject","beforeWrite scope reject still commits realtime history");equal(beforeReject.writes.length,0,"beforeWrite scope reject skips unsafe cache write");

let afterRejectUnavailable=false;const afterReject=makeController({getHermesScope:async()=>{if(afterRejectUnavailable)throw Error("temporary");return "scope-a"}});const afterRejectHistory=gate<any>();afterReject.setHistoryGate(afterRejectHistory);await afterReject.controller.open("agent:hermes-after-reject:main");const afterRejectWrite=afterReject.deferWrite();afterRejectHistory.resolve([{id:"after-reject",text:"realtime"}]);await afterRejectWrite.started;afterRejectUnavailable=true;afterRejectWrite.finish();await nextFrame();equal(afterReject.requests.length,1,"afterWrite scope reject keeps one realtime request");equal(afterReject.canonicals.at(-1)?.m[0]?.id,"after-reject","afterWrite scope reject still commits realtime history");equal(afterReject.store.has("scope-a::agent:hermes-after-reject:main"),false,"afterWrite scope reject removes the unverified cache entry");

let afterUndefinedUnavailable=false;const afterUndefined=makeController({getHermesScope:async()=>afterUndefinedUnavailable?undefined:"scope-a"});const afterUndefinedHistory=gate<any>();afterUndefined.setHistoryGate(afterUndefinedHistory);await afterUndefined.controller.open("agent:hermes-after-undefined:main");const afterUndefinedWrite=afterUndefined.deferWrite();afterUndefinedHistory.resolve([{id:"after-undefined",text:"realtime"}]);await afterUndefinedWrite.started;afterUndefinedUnavailable=true;afterUndefinedWrite.finish();await nextFrame();equal(afterUndefined.requests.length,1,"afterWrite undefined scope keeps one realtime request");equal(afterUndefined.canonicals.at(-1)?.m[0]?.id,"after-undefined","afterWrite undefined scope still commits realtime history");equal(afterUndefined.store.has("scope-a::agent:hermes-after-undefined:main"),false,"afterWrite undefined scope removes the unverified cache entry");

const scoped=makeController();const scopedHistory=gate<any>();scoped.setHistoryGate(scopedHistory);await scoped.controller.open("agent:hermes-a:main");scoped.setScope("scope-b");scopedHistory.resolve([{id:"old-scope",text:"old"}]);await nextFrame();equal(scoped.writes.length,0,"scope A canonical cannot write after source changes to B");equal(scoped.canonicals.length,0,"scope A canonical cannot commit after source changes to B");

const deleted=makeController();const deletedHistory=gate<any>();deleted.setHistoryGate(deletedHistory);await deleted.controller.open("agent:hermes-delete:main");await deleted.controller.delete("agent:hermes-delete:main");deletedHistory.resolve([{id:"late-delete",text:"late"}]);await nextFrame();equal(deleted.writes.length,0,"deleted in-flight history cannot repopulate cache");equal(deleted.canonicals.length,0,"deleted in-flight history cannot repopulate UI");equal(deleted.deletes.length,1,"delete clears the current scoped cache entry");

const deleteDuringWrite=makeController();const deleteWriteHistory=gate<any>();deleteDuringWrite.setHistoryGate(deleteWriteHistory);await deleteDuringWrite.controller.open("agent:hermes-delete-write:main");const deleteWrite=deleteDuringWrite.deferWrite();deleteWriteHistory.resolve([{id:"write-before-delete",text:"late"}]);await deleteWrite.started;const deleting=deleteDuringWrite.controller.delete("agent:hermes-delete-write:main");deleteWrite.finish();await deleting;await nextFrame();equal(deleteDuringWrite.store.has("scope-a::agent:hermes-delete-write:main"),false,"delete waits for a started put then removes its result");equal(deleteDuringWrite.canonicals.length,0,"delete during put prevents late canonical commit");

const slow=makeController();const slowHistory=gate<any>();slow.setHistoryGate(slowHistory);await slow.controller.open("agent:hermes-a:main");const slowWrite=slow.deferWrite();slowHistory.resolve([{id:"slow-a",text:"slow-a"}]);await slowWrite.started;const bHistory=gate<any>();slow.setHistoryGate(bHistory);await slow.controller.open("agent:hermes-b:main");slowWrite.finish();await nextFrame();equal(slow.canonicals.some((entry:any)=>entry.key==="agent:hermes-a:main"),false,"slow A cache write cannot overwrite active B UI");

const live=makeController();const liveA=gate<any>();live.setHistoryGate(liveA);await live.controller.open("agent:hermes-live:main");live.setInflight(true);live.controller.markSend("agent:hermes-live:main",[{id:"optimistic",text:"optimistic-live"}]);const liveB=gate<any>();live.setHistoryGate(liveB);await live.controller.open("agent:hermes-other:main");await live.controller.open("agent:hermes-live:main");deep(live.opens.at(-1)?.m,[{id:"optimistic",text:"optimistic-live"}],"switching back during generation restores the live optimistic snapshot");
const recovered=makeController();const recoveredHistory=gate<any>();recovered.setHistoryGate(recoveredHistory);recovered.setInflight(true);await recovered.controller.open("agent:grok-recovered:main");recoveredHistory.resolve([{id:"persisted-user",text:"persisted-user"}]);await nextFrame();equal(recovered.canonicals.at(-1)?.m[0]?.id,"persisted-user","reopened running session commits persisted user history without a local optimistic snapshot");
const localLive=makeController();const localLiveHistory=gate<any>();localLive.setHistoryGate(localLiveHistory);localLive.setInflight(true);localLive.controller.markSend("agent:grok-local:main",[{id:"local-optimistic",text:"local-optimistic"}]);await localLive.controller.open("agent:grok-local:main");localLiveHistory.resolve([{id:"stale-canonical",text:"stale-canonical"}]);await nextFrame();deep(localLive.opens.at(-1)?.m,[{id:"local-optimistic",text:"local-optimistic"}],"local optimistic snapshot renders during generation");equal(localLive.canonicals.length,0,"canonical history cannot replace a local optimistic snapshot during generation");
const shoggothReconnect=makeController({backendOfSession:()=>"shoggoth",agentOfSession:()=>"shoggoth-default"});const shoggothFirst=gate<any>();shoggothReconnect.setHistoryGate(shoggothFirst);await shoggothReconnect.controller.open("agent:shoggoth-default:main");shoggothFirst.resolve(Promise.reject(Error("service starting")));await nextFrame();equal(shoggothReconnect.requests.length,1,"Shoggoth initial history failed once");await shoggothReconnect.controller.revalidateReady([]);equal(shoggothReconnect.requests.length,1,"not-ready Shoggoth does not spin history retries");const shoggothRetry=gate<any>();shoggothReconnect.setHistoryGate(shoggothRetry);const retryingShoggoth=shoggothReconnect.controller.revalidateReady(["shoggoth-default"]);for(let i=0;i<20&&shoggothReconnect.requests.length<2;i+=1)await new Promise(r=>setTimeout(r,0));equal(shoggothReconnect.requests.length,2,"ready Shoggoth retries marked history exactly once");shoggothRetry.resolve([{id:"shoggoth-recovered",text:"history-recovered"}]);await retryingShoggoth;equal(shoggothReconnect.canonicals.at(-1)?.m[0]?.id,"shoggoth-recovered","Shoggoth readiness recovery commits recovered history");
window.__fixtureDone=true;`,
  );
  const bundle = path.join(temp, "harness.mjs");
  execFileSync(
    path.join(root, "app/manage-ui/node_modules/.bin/esbuild"),
    [
      harness,
      "--bundle",
      "--platform=browser",
      "--format=esm",
      "--loader:.css=text",
      "--loader:.svg=dataurl",
      "--loader:.png=dataurl",
      `--outfile=${bundle}`,
    ],
    {
      stdio: "pipe",
      env: { ...process.env, NODE_PATH: path.join(root, "app/manage-ui/node_modules") },
    },
  );
  const page = path.join(temp, "index.html");
  fs.writeFileSync(
    page,
    `<div id="root"></div><script type="module" src="${pathToFileURL(bundle).href}"></script>`,
  );
  const fixture = path.join(temp, "fixture.mjs");
  fs.writeFileSync(
    fixture,
    `import{app,BrowserWindow}from"electron";app.setPath("userData",${JSON.stringify(path.join(temp, "profile"))});app.whenReady().then(async()=>{const w=new BrowserWindow({show:false});try{await w.loadFile(${JSON.stringify(page)});await w.webContents.executeJavaScript("new Promise((resolve,reject)=>{const deadline=Date.now()+5000;const poll=()=>{if(window.__fixtureError)return reject(Error(window.__fixtureError));if(window.__fixtureDone)return resolve();if(Date.now()>deadline)return reject(Error('ChatPage fixture timeout'));setTimeout(poll,10)};poll()})");console.log("chat instant history ChatPage regression: PASS");}finally{w.destroy();app.quit();}}).catch(error=>{console.error(error);app.exit(1);});`,
  );
  const result = spawnSync(path.join(root, "node_modules/.bin/electron"), [fixture], {
    encoding: "utf8",
  });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  assert.equal(result.status, 0, "ChatPage Electron fixture failed");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
