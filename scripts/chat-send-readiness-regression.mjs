#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chatPage = path.join(root, "app/manage-ui/src/pages/ChatPage.tsx"),
  chatText = fs.readFileSync(chatPage, "utf8");
for (const name of ["createChatSendController", "createChatPageTestFixture"])
  if (!new RegExp(`export\\s+(?:const|function)\\s+${name}\\b`).test(chatText)) {
    console.error(`FAIL missing ChatPage ${name} integration seam`);
    process.exit(1);
  }
if (!/export\s+function\s+chatAgentDisplayName\b/.test(chatText)) {
  console.error("FAIL missing Hermes display-name helper");
  process.exit(1);
}
if (!/export\s+function\s+shouldRefreshChatAvatars\b/.test(chatText)) {
  console.error("FAIL missing chat avatar refresh policy");
  process.exit(1);
}
if (!/return\s+s\.agentName\s*\|\|\s*chatAgentDisplayName\(agentOf\(s\.key\)\)/.test(chatText)) {
  console.error("FAIL chat header does not prefer the Service profile name");
  process.exit(1);
}
if (
  !/const\s+name\s*=\s*rep\.agentName\s*\|\|\s*chatAgentDisplayName\(g\.agentId\)/.test(chatText)
) {
  console.error("FAIL agent row does not prefer the Service profile name");
  process.exit(1);
}
if (
  !/shouldRefreshChatAvatars\(routerLocation\.pathname\)[\s\S]{0,120}setAvatarVersion\(Date\.now\(\)\)/.test(
    chatText,
  )
) {
  console.error("FAIL chat route re-entry does not refresh avatars");
  process.exit(1);
}
for (const method of [
  "composerButton",
  "composerEnter",
  "immersiveButton",
  "immersiveEnter",
  "widget",
  "slash",
  "retry",
  "flushQueue",
])
  if (!new RegExp(`sendController\\.${method}\\s*\\(`).test(chatText)) {
    console.error(`FAIL ChatPage handler is not wired to sendController.${method}`);
    process.exit(1);
  }

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "chat-page-send-"));
try {
  const harness = path.join(temp, "harness.tsx");
  fs.writeFileSync(
    harness,
    `import React from "react";import{createRoot}from"react-dom/client";import ChatPage,{chatAgentDisplayName,createChatPageTestFixture,shouldRefreshChatAvatars}from ${JSON.stringify(chatPage)};
window.addEventListener("error",event=>{window.__fixtureError=event.error?.stack||event.message||"unknown fixture error"});
window.addEventListener("unhandledrejection",event=>{window.__fixtureError=event.reason?.stack||String(event.reason)});
const fail=(m:string)=>{throw Error(m)},equal=(a:any,b:any,m:string)=>a===b||fail(m+": expected "+JSON.stringify(b)+", got "+JSON.stringify(a)),deep=(a:any,b:any,m:string)=>JSON.stringify(a)===JSON.stringify(b)||fail(m);const frame=()=>new Promise<void>(r=>requestAnimationFrame(()=>r()));
equal(chatAgentDisplayName("hermes-default"),"default","Missing roster names fall back to the Hermes profile name");equal(chatAgentDisplayName("hermes-owl"),"owl","Missing profile names keep the Hermes profile identity without a backend suffix");equal(chatAgentDisplayName("main"),"Main","OpenClaw display names stay unchanged");
equal(shouldRefreshChatAvatars("/chat"),true,"chat route refreshes kept-alive avatars");equal(shouldRefreshChatAvatars("/agents"),false,"agent route does not refresh hidden chat avatars");
const shoggothKey="agent:shoggoth-default:45ea0bb3-02cc-42df-a844-4632722a0635";const shoggothInitial={draft:"keep shoggoth draft",attachments:[{id:"shoggoth-a"}],quote:{id:"shoggoth-q"}};const shoggothFixture=createChatPageTestFixture({lastActive:shoggothKey,sessions:[{key:shoggothKey,backendId:"shoggoth"}],sendState:shoggothInitial,connected:true,readyAgentIds:[]});const shoggothHost=document.getElementById("root")!;const shoggothRoot=createRoot(shoggothHost);shoggothRoot.render(<ChatPage testDeps={shoggothFixture.deps}/>);await shoggothFixture.committedActive;await frame();
const shoggothTextarea=shoggothHost.querySelector("textarea") as HTMLTextAreaElement,shoggothSend=shoggothHost.querySelector('[data-send-entry="composerButton"]') as HTMLButtonElement;equal(shoggothSend.disabled,true,"blocked Shoggoth send button is disabled");equal(shoggothTextarea.disabled,false,"blocked Shoggoth textarea remains editable");equal(!!shoggothHost.querySelector('[data-testid="chat-connecting-hint"]'),false,"blocked Shoggoth keeps connection status out of the composer");
const shoggothBefore=structuredClone(shoggothInitial);shoggothSend.click();shoggothTextarea.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
shoggothFixture.openImmersive();await frame();const shoggothImmersive=shoggothHost.querySelector('[data-testid="immersive-chat"]')!;equal(!!shoggothImmersive,true,"real Shoggoth ImmersiveChat is mounted");(shoggothImmersive.querySelector('[data-send-entry="immersiveButton"]') as HTMLElement).click();(shoggothImmersive.querySelector("textarea") as HTMLElement).dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
shoggothFixture.triggerWidget();shoggothFixture.triggerSlash();shoggothFixture.triggerRetry();shoggothFixture.triggerFlushQueue();await frame();equal(shoggothFixture.rpcCalls.length,0,"all blocked Shoggoth entries issue zero RPC");equal(shoggothFixture.enqueued.length,0,"all blocked Shoggoth entries enqueue nothing");deep(shoggothFixture.readSendState(),shoggothBefore,"all blocked Shoggoth entries preserve draft attachments and quote");
shoggothFixture.setReadyAgentIds(["shoggoth-other"]);await frame();equal(shoggothSend.disabled,true,"other Shoggoth agent readiness stays blocked");equal(shoggothFixture.rpcCalls.length,0,"other Shoggoth agent readiness does not auto-send");shoggothFixture.setReadyAgentIds(["shoggoth-default"]);await frame();equal(shoggothFixture.rpcCalls.length,0,"exact Shoggoth ready transition does not auto-send");equal(shoggothFixture.enqueued.length,0,"exact Shoggoth ready transition does not auto-enqueue");equal(!!shoggothHost.querySelector('[data-testid="chat-connecting-hint"]'),false,"ready Shoggoth composer stays free of connection status");shoggothSend.click();await frame();equal(shoggothFixture.rpcCalls.length,1,"exact Shoggoth agent readiness restores one real send");equal(shoggothFixture.enqueued.length,1,"exact Shoggoth agent readiness enqueues only the new click");
shoggothRoot.unmount();shoggothHost.remove();const host=document.createElement("div");host.id="root-hermes";document.body.append(host);
const initial={draft:"keep",attachments:[{id:"a"}],quote:{id:"q"}};const fixture=createChatPageTestFixture({lastActive:"agent:hermes-owl:main",sessions:[{key:"agent:hermes-owl:main",backendId:"hermes"}],sendState:initial,connected:true,readyAgentIds:[]});createRoot(host).render(<ChatPage testDeps={fixture.deps}/>);await fixture.committedActive;await frame();
const textarea=host.querySelector("textarea") as HTMLTextAreaElement,send=host.querySelector('[data-send-entry="composerButton"]') as HTMLButtonElement;equal(send.disabled,true,"blocked Hermes send button is disabled");equal(textarea.disabled,false,"blocked Hermes textarea remains editable");equal(!!host.querySelector('[data-testid="chat-connecting-hint"]'),false,"blocked Hermes keeps connection status out of the composer");
const before=structuredClone(initial);send.click();textarea.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
fixture.openImmersive();await frame();const immersive=host.querySelector('[data-testid="immersive-chat"]')!;equal(!!immersive,true,"real ImmersiveChat is mounted");(immersive.querySelector('[data-send-entry="immersiveButton"]') as HTMLElement).click();(immersive.querySelector("textarea") as HTMLElement).dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
fixture.triggerWidget();fixture.triggerSlash();fixture.triggerRetry();fixture.triggerFlushQueue();await frame();equal(fixture.rpcCalls.length,0,"all blocked DOM entries issue zero RPC");equal(fixture.enqueued.length,0,"all blocked DOM entries enqueue nothing");deep(fixture.readSendState(),before,"all blocked DOM entries preserve draft attachments and quote");
fixture.setReadyAgentIds(["hermes-owl"]);await frame();equal(fixture.rpcCalls.length,0,"ready transition does not auto-send");equal(fixture.enqueued.length,0,"ready transition does not auto-enqueue");equal(!!host.querySelector('[data-testid="chat-connecting-hint"]'),false,"ready Hermes composer stays free of connection status");send.click();await frame();equal(fixture.rpcCalls.length,1,"exact Hermes agent readiness restores real send");
fixture.queueMessage({id:"hermes-queued",text:"existing queue"});const queueBefore=structuredClone(fixture.queue);fixture.setReadyAgentIds(["hermes-other"]);fixture.triggerFlushQueue();deep(fixture.queue,queueBefore,"other-profile readiness does not shift queue");fixture.addSession({key:"agent:main:main",backendId:"openclaw"});fixture.selectSession("agent:main:main");await fixture.committedActive;fixture.setConnected(false);fixture.queueMessage({id:"oc-queued",text:"queued"});fixture.setConnected(true);await fixture.queueFlushed;equal(fixture.sentIds.includes("oc-queued"),true,"OpenClaw reconnect positively flushes queued message");window.__fixtureDone=true;`,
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
      "--loader:.webp=dataurl",
      "--loader:.svg=dataurl",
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
    `import{app,BrowserWindow}from"electron";app.whenReady().then(async()=>{const w=new BrowserWindow({show:false});try{await w.loadFile(${JSON.stringify(page)});await w.webContents.executeJavaScript("new Promise((resolve,reject)=>{const deadline=Date.now()+3000;const poll=()=>{if(window.__fixtureError)return reject(Error(window.__fixtureError));if(window.__fixtureDone)return resolve();if(Date.now()>deadline)return reject(Error('send fixture timeout'));setTimeout(poll,10)};poll()})");console.log("chat send ChatPage regression: PASS");}finally{w.destroy();app.quit();}}).catch(error=>{console.error(error);app.exit(1);});`,
  );
  const result = spawnSync(path.join(root, "node_modules/.bin/electron"), [fixture], {
    encoding: "utf8",
  });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  assert.equal(result.status, 0, "ChatPage send fixture failed");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
