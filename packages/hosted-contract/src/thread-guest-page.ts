import { GUEST_ICON } from "./thread-guest-icon.generated.ts"
import {
  GUEST_THEME,
  GUEST_ROWS,
  GUEST_COMPOSER,
} from "./thread-guest-theme.generated.ts"

// Static on both the share origin and authenticated self-hosted installations.
// Never interpolate values from a linked machine into HTML or executable code.
export function guestThreadPage(origin: "gateway" | "local" = "gateway") {
  return new Response(origin === "local" ? localPage : page, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    },
  })
}

const icon = (path: string, size = 16) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`
const lock = icon(
  "M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2 M8 10V7a4 4 0 0 1 8 0v3",
  14
)

const page = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Shared thread · Worktable</title>
<style>
${GUEST_THEME}
@font-face{font-family:"General Sans";src:url("/gateway/assets/general-sans-variable.woff2") format("woff2");font-weight:200 700;font-display:swap}
p,span,li,td,th,label,a{letter-spacing:.02em}
:root{--font-sans:"General Sans",system-ui,sans-serif;--font-mono:ui-monospace,monospace;--doc-quote-rule:color-mix(in oklch,var(--primary),transparent 60%);color-scheme:light dark;--radius:.75rem;--muted:var(--muted-foreground);--line:var(--border)}
*{box-sizing:border-box;border:0 solid transparent}
body{font:480 16px/1.6 var(--font-sans);letter-spacing:.015em;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;margin:0;background:var(--background);color:var(--foreground);overflow-wrap:anywhere}
#page{display:flex;flex-direction:column;min-height:100dvh;margin:auto;max-width:50rem;padding:0 16px}
header,footer{position:sticky;background:var(--background);z-index:1}
header{top:0;display:flex;align-items:center;gap:12px;padding:10px 12px;margin-inline:-16px;border-bottom:1px solid var(--line)}
header>svg{width:28px;height:28px;flex:none}
header div{min-width:0}header>div{overflow:hidden}
h1{font-size:15px;font-weight:500;line-height:1.3;margin:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
small,label,time{color:var(--muted);font-size:13px;display:block}
#meta{margin-top:3px}
.joined #meta{display:none}
#details{display:none;position:relative;margin-left:auto}
.joined #details{display:block}
summary{list-style:none;cursor:pointer;padding:6px;border-radius:50%;display:flex;align-items:center;justify-content:center}
summary:hover{background:var(--surface-hover)}
summary::-webkit-details-marker{display:none}
#details div{position:absolute;top:calc(100% + 6px);right:0;width:min(18rem,85vw);box-shadow:var(--shadow);background:var(--card);border-radius:14px;padding:14px;border:1px solid var(--line);font-size:14px}
#details small{margin-top:5px}
main{padding-inline:0;flex:1;display:flex;flex-direction:column;justify-content:flex-end;gap:18px;padding-block:24px}
button,input,textarea{font-family:inherit;letter-spacing:inherit;background:none;border:none;max-width:100%}
button:not([data-quote]),input,textarea{font:inherit;color:inherit}
input,textarea{width:100%;font-size:16px}
button{cursor:pointer}
button{touch-action:manipulation;-webkit-tap-highlight-color:transparent;font-size:14px;font-weight:500;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:0 10px;border-radius:10px}
button:hover{background:var(--surface-hover)}
:focus-visible{outline:2px solid var(--primary-text);outline-offset:2px}
button[type=submit]{background:var(--primary);color:var(--primary-foreground);box-shadow:var(--shadow)}
button:disabled{opacity:.45;cursor:default}
article{scroll-margin-top:96px;min-width:0}
time{font-size:12px;white-space:nowrap}
.day{display:flex;align-items:center;gap:12px;text-align:center;color:var(--muted);font-size:12px;font-weight:500}
.day::before,.day::after{content:"";flex:1;height:1px;background:var(--line)}
[data-status]:empty,.agent .lucide-user-round,article:not(.agent) .lucide-bot{display:none}
.agent [data-slot=message-avatar]>span{background:var(--secondary);color:var(--primary-text)}
[data-align=end] [data-status]{align-self:end;text-align:right;max-width:100%}
[data-body]>*+*{margin-block:10px 0}
[data-body] code{font-size:.875em;background:var(--secondary);border-radius:4px;padding:2px 4px}
[data-body] blockquote{margin-inline:0;padding-left:12px;border-left:3px solid var(--line);color:var(--muted)}
[data-body] h2{font-size:1.1em}
article [data-file],.chip{background:var(--card);border:1px solid var(--line);font-size:13px}
article [data-file]{margin-top:6px}
article [data-file]:before{content:"";border:1.5px solid currentColor;border-radius:2px;width:9px;height:12px;flex:none}
a{color:var(--primary-text);font-size:14px}
p,pre{white-space:pre-wrap;margin:0}p+p{margin-top:8px}
pre{background:var(--card);padding:12px;border-radius:8px;overflow:auto}
img{display:block;max-width:100%;max-height:42vh;border-radius:12px;margin-block:10px}
table{border-collapse:collapse;display:block;overflow:auto}td,th{padding:6px;border:1px solid var(--line)}
body:not(.joined) #page{max-width:26rem;justify-content:center;padding-block:36px}
body:not(.joined) header{flex-direction:column;text-align:center;position:static;border:0;padding:0 0 18px}
body:not(.joined) header>svg{width:48px;height:48px}
body:not(.joined) h1{font-size:23px;font-weight:600;white-space:normal;letter-spacing:-.5px}
body:not(.joined) main{display:none}
#join{background:var(--card);border:1px solid var(--card-border);border-radius:20px;padding:22px;display:grid;gap:16px}
#join label{font-weight:500;color:inherit;font-size:14px}
#join p{color:var(--muted);font-size:14px}
#join input{display:block;margin-top:6px;border-radius:10px;border:1px solid var(--input);padding:10px 12px;background:var(--well-bg)}
#join button{height:44px;font-size:15px}
#join small{text-align:center}
#notice{font-size:14px;color:var(--destructive);background:var(--background);text-align:center;margin-bottom:12px}
#notice:empty{display:none}
.joined #notice{position:sticky;top:80px;z-index:2;padding:8px}
footer{bottom:0;padding:8px 0 max(16px,env(safe-area-inset-bottom))}
#field{border:1px solid var(--input);background:var(--well-bg)}
#field:focus-within{border-color:var(--primary-text)}
textarea{resize:none;display:block;min-width:0;height:44px;max-height:25dvh;outline:none!important;grid-area:2/2;overflow-wrap:break-word}
#measure{overflow-wrap:break-word}
#field.expanded textarea{grid-area:1/1/2/-1;padding-inline:10px;padding-bottom:4px}
#field button:not(.chip button){width:44px;height:44px;border-radius:50%;padding:0}
@media(min-width:640px){#field button:not(.chip button){width:36px;height:36px}}
#write{position:relative}
#actions,#mentions{position:absolute;bottom:100%;width:min(20rem,100%);background:var(--card);padding:5px;box-shadow:var(--shadow);border:1px solid var(--line);border-radius:14px;max-height:35dvh;overflow:auto;z-index:1}
#actions button,#mentions button{width:100%;min-height:44px;justify-content:start;text-align:left;overflow-wrap:anywhere}
#mentions [aria-selected=true]{background:var(--surface-hover)}
#preview{background:var(--card);color:inherit;width:min(90vw,40rem);border-radius:18px;box-shadow:var(--shadow)}
#preview::backdrop{background:rgb(0 0 0/.35)}
#preview div{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
#preview img{margin:auto;max-height:70dvh}
svg{flex:none}
[data-reply],#field #context button{min-height:24px;width:24px;height:24px;border-radius:50%;padding:0}
#field #context button{margin-block:-4px}
[data-quote]{padding:0 0 0 12px;border-left:3px solid var(--doc-quote-rule);border-radius:0;min-height:0;display:block;font-weight:inherit}
[data-progress]{padding:0;gap:10px;align-self:flex-start;border-radius:999px}
[data-body] strong{font-weight:600}
[data-body] ul,[data-body] ol{padding-inline-start:1.5em}
#details [data-activity]:empty{display:none}
#files:empty{display:none}
#files{display:flex;gap:4px;flex-wrap:wrap;padding:6px 6px 4px}
.chip{display:flex;max-width:100%;padding-left:9px;align-items:center;border-radius:12px}
.chip button:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block;min-width:0}
.chip button{min-height:32px;padding-inline:9px}
#readonly{display:flex;gap:6px;align-items:center;justify-content:center;font-size:13px;color:var(--muted)}
[hidden]{display:none!important}
</style></head><body>
${GUEST_ROWS}
<dialog id="preview" aria-labelledby="filename"><div><b id="filename"></b><button type="button" aria-label="Close preview">${icon("M6 6l12 12M18 6 6 18")}</button></div><section></section></dialog>
<div id="page">
<header><span hidden>Worktable</span>${GUEST_ICON}<div><h1 id="title">Opening invitation&hellip;</h1><small id="meta"></small></div>
<details id="details"><summary aria-label="Thread info">${icon("M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M12 11v5 M12 8h.01", 19)}</summary><div><strong></strong><small></small><small data-activity></small></div></details></header>
<p id="notice" role="alert"></p>
<form id="join" hidden>
<p id="access"></p>
<label>Your name<input id="name" maxlength="60" required autocomplete="name"></label>
<label id="locked">Password<input id="password" type="password" autocomplete="current-password"></label>
<button type="submit">Join thread</button>
<small>Use this browser to return.</small></form>
<main></main>
<footer hidden>
<div id="readonly" hidden>${lock} View only</div>
<form id="write">
<div id="actions" hidden>
<button type="button" id="pick">${icon("M12 5v14M5 12h14")}Attach files</button>
<button type="button" id="personal">${lock}<span></span></button>
</div>
<div id="mentions" role="listbox" aria-label="Ask an agent" hidden></div>
<input id="upload" type="file" multiple hidden>
${GUEST_COMPOSER}</form></footer>
</div>
<script>
"use strict";
const $=selector=>document.querySelector(selector);
addEventListener("hashchange",()=>location.reload());
const token=location.hash.slice(1);let key;
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node};
const error=message=>$("#notice").textContent=message;
const main=$("main"),join=$("#join"),write=$("#write"),box=$("textarea"),upload=$("#upload");
let device,cursor,controller,requestId,view,recipient,replyId,privateMode,urls=[],refreshTimer,retry=2000;
function explain(data){
 if(data.access==="view")return "View only";
 if(data.access==="participate")return "You can message the person who invited you.";
 if(data.review==="off")return "Messages to agents go straight to the thread.";
 return data.review==="both"?"The owner approves questions and chooses which replies to share.":"The owner reviews questions before they reach the thread."
}
function clear(){
 main.replaceChildren();for(const url of urls)URL.revokeObjectURL(url);urls=[];
}
function stop(paused=false){
 document.body.classList.remove("joined");cursor=null;view=null;clear();
 $("footer").hidden=true;join.hidden=true;$("#details").open=false;$("#context").hidden=true;
 closeActions();$("#preview").close();hidePicker();
 for(const node of document.querySelectorAll("#details strong,#details small,#meta,#excerpt,#reply-name,#personal span,#filename"))node.textContent="";
 $("#title").textContent="Shared thread";box.placeholder="";box.removeAttribute("aria-description");
 // Keep only the guest's unsent draft and its intended recipient during a pause.
 if(paused)return;
 recipient=replyId=undefined;privateMode=false;box.value="";upload.value="";$("#files").replaceChildren();requestId=null;
}
class ConnectionError extends Error {}
async function call(op,fields={},signal){
 function interrupted(e){
  signal?.throwIfAborted();
  if(e.name==="AbortError")throw e;
  throw new ConnectionError("Connection interrupted. Try again.");
 }
 const res=await fetch(location.pathname,{method:"POST",credentials:"omit",redirect:"error",headers:{"Content-Type":"application/json","x-worktable-share-capability":token},body:JSON.stringify({device,op,...fields}),signal}).catch(interrupted);
 if(res.status===413)throw Error("Attach up to 4 MB at a time.");
 if(res.status===429)throw new ConnectionError("Too many attempts. Try again later.");
 if(res.status>=500)throw new ConnectionError("Connection interrupted. Try again.");
 if(!res.ok){
  const result=await res.json().catch(()=>null);
  signal?.throwIfAborted();
  if(op==="wait"||op==="read")stop();
  throw Error(result?.error||"This link is unavailable.");
 }
 // fetch resolves on headers. The connection can also drop while reading.
 return res.json().catch(interrupted);
}
function attachment(parent,file){
 const button=el("button",file.name+" · "+Math.ceil(file.size/1024)+" KB");
 button.type="button";button.dataset.file="";parent.append(button);
 button.onclick=async()=>{
  button.disabled=true;
  try{
   const {data}=await call("file",{id:file.id});
   const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
   const type=/\.(png|jpe?g|gif|webp)$/i.exec(file.name)?.[1].toLowerCase();
   const blob=new Blob([bytes],{type:type?"image/"+(type==="jpg"?"jpeg":type):"application/octet-stream"});
   const url=URL.createObjectURL(blob);urls.push(url);
   if(type){const img=el("img");img.alt=file.name;img.src=url;button.after(img)}
   else if(/\.(txt|csv|md)$/i.test(file.name))button.after(el("pre",new TextDecoder().decode(bytes.slice(0,65536))));
   const download=el("a","Download "+file.name);download.download=file.name;download.href=url;button.replaceWith(download);
  }catch(e){button.disabled=false;error(e.message)}
 }
}
function appendContent(parent,part){
 if(typeof part==="string"){parent.append(document.createTextNode(part));return}
 if(!part||!["p","table","tr","td","th","strong","em","del","ul","ol","li","blockquote","code","pre","br","h2"].includes(part.tag))return;
 if(part.tag==="pre"&&typeof part.diagram==="string"){
   const image=el("img");image.alt="Diagram";image.src=URL.createObjectURL(new Blob([part.diagram],{type:"image/svg+xml"}));urls.push(image.src);
   image.onerror=()=>image.replaceWith(el("pre",part.children.join("")));
   parent.append(image);return;
 }
 const node=el(part.tag);
 for(const child of part.children)appendContent(node,child);
 parent.append(node);
}
const expiry=time=>new Date(time).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});
function draw(data){
 if(data.unchanged)return;
 retry=2000;cursor=data.cursor;error("");join.hidden=!data.join;
 if(data.join){stop();join.hidden=false;
  $("#title").textContent="Join a shared thread";$("#access").textContent=explain(data);join.querySelector("button").textContent=data.approval?"Request to join":"Join thread";
  $("#locked").hidden=!data.password;$("#password").required=data.password;
  $("#meta").textContent="Worktable · Until "+expiry(data.expiresAt);return;
 }
 if(data.waiting){
  stop(data.paused);cursor=data.cursor;
  $("#title").textContent=data.paused?"Sharing paused":"Waiting for the inviter";
  $("#meta").textContent=data.paused?"This thread will reopen automatically.":"This page will open when you’re approved.";
  return;
 }
 const first=!view,near=innerHeight+scrollY>=document.body.scrollHeight-140;
 document.body.classList.add("joined");view=data.view;
 $("#title").textContent=view.title;
 $("#details strong").textContent="With "+view.reviewer+" · Until "+expiry(view.expiresAt);
 $("#details small").textContent=explain(view);
 const last=localStorage.getItem(key+":seen");let unread;
 clear();
 if(!view.posts.length&&view.access==="view")main.append(el("p","No messages shared yet."));
 const posts=new Map(view.posts.map(post=>[post.id,post])),rows=new Map(),activity=new Map();
 let day="";
 for(const post of view.posts){
  const date=new Date(post.at),stamp=date.toDateString();
  if(day!==stamp){
   day=stamp;const separator=el("div",day===new Date().toDateString()?"Today":expiry(post.at));
   separator.className="day";main.append(separator);
  }
  const article=el("article");article.className=post.kind;
  article.append($(post.kind==="guest"?"#sent":"#received").content.cloneNode(true));
  const row=article.querySelector("[data-slot=message]");
  rows.set(post.id,article);
  const actions=article.querySelector(".message-floating");
  if(view.access==="view")actions.remove();
  else {
   row.onclick=event=>{
    if(matchMedia("(hover:none)").matches&&!event.target.closest("a,button"))row.toggleAttribute("data-active");
   };
   actions.querySelector("[data-reply]").onclick=()=>{
    if(box.disabled)return;
    row.removeAttribute("data-active");setRecipient(post.agentId,post.id);box.focus();
   };
  }
  const time=article.querySelector("time");
  if(time){time.dateTime=date.toISOString();time.textContent=date.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})}
  const author=article.querySelector("[data-author]");
  if(author){
   author.textContent=post.name;if(post.kind==="agent")author.setAttribute("aria-label",post.name+" · Agent");
  }
  const quoted=posts.get(post.inReplyTo);
  if(quoted){
   const quote=article.querySelector("[data-quote]");
   quote.hidden=false;quote.firstElementChild.textContent=quoted.name;quote.lastElementChild.textContent=excerpt(quoted);
   quote.onclick=()=>rows.get(quoted.id)?.scrollIntoView({block:"center",behavior:"smooth"});
  }
  const body=article.querySelector("[data-body]");
  if(post.content)for(const part of post.content)appendContent(body,part);
  else if(post.body)body.append(el("p",post.body));
  for(const file of post.files)attachment(body,file);
  const status=article.querySelector("[data-status]");
  if(post.activity&&post.agent&&activity.get(post.agent)!=="working")activity.set(post.agent,post.activity);
  if(post.status){
   status.textContent=post.status;
  }else if(post.kind==="guest"&&!post.agent&&view.access==="ask"){
   const mark=$("#personal svg").cloneNode(true);
   status.setAttribute("aria-label","Private message");status.append(mark);
  }
  main.append(article);
  if(last&&post.at>Number(last)&&!unread)unread=article;
 }
 for(const [name,state] of activity){
  const progress=$("#typing").content.firstElementChild.cloneNode(true);
  progress.setAttribute("aria-label","Show "+name+"’s progress");
  progress.querySelector("[role=status]").setAttribute("aria-label",name+(state==="working"?" is working":" is queued"));
  progress.onclick=()=>{$("#details").open=true;$("#details summary").focus()};
  main.append(progress);
 }
 $("#details [data-activity]").textContent=Array.from(activity,([name,state])=>name+(state==="working"?" is working":" is queued")).join(" · ");
 // Only choose a default for a fresh composer. An update must never
 // redirect an in-progress draft to another person or agent.
 if(first&&!box.value&&!upload.files.length&&!replyId){
  privateMode=localStorage.getItem(key+":private")==="yes" ||
   (view.review==="off" && localStorage.getItem(key+":recipient")==="private");
  recipient=privateMode?undefined:directAgent()?.id;
 }else if(!box.value&&!upload.files.length&&!replyId&&!privateMode&&!recipient){
  recipient=directAgent()?.id;
 }
 $("footer").hidden=false;write.hidden=view.access==="view";$("#readonly").hidden=!write.hidden;
 showContext();hidePicker();closeActions();resize();ready();
 if(first&&unread)unread.scrollIntoView();else if(near||first)scrollTo(0,document.body.scrollHeight);
 seen();
}
function seen(){if(view&&view.posts.length&&!document.hidden&&innerHeight+scrollY>=document.body.scrollHeight-80)localStorage.setItem(key+":seen",String(view.posts.at(-1).at))}
addEventListener("scroll",seen,{passive:true});
function directAgent(){
 return view?.agents.find(agent=>agent.id===view.directAgentId);
}
function excerpt(post){
 const text=part=>typeof part==="string"?part:part.children.map(text).join("");
 return (post.content?.map(text).join(" ")||post.body||post.files[0]?.name||"").replace(/\s+/g," ").trim().slice(0,120);
}
function setRecipient(id,reply){
 recipient=id;replyId=reply;requestId=null;hidePicker();closeActions();showContext();ready();
}
function preferPrivate(yes){
 privateMode=yes;
 localStorage.setItem(key+":private",yes?"yes":"no");
 localStorage.removeItem(key+":recipient");
}
function showContext(){
 const agent=view.agents.find(a=>a.id===recipient),post=view.posts.find(p=>p.id===replyId),direct=directAgent();
 const name=agent?.name||view.reviewer;
 box.placeholder=!recipient&&!replyId&&!privateMode&&view.agents.length&&!direct?"Message "+name+" or @ an agent…":"Message "+name+"…";
 box.setAttribute("aria-description",agent?"Message "+name+" in the thread":"Private message to "+name);
 $("#personal span").textContent="Message "+view.reviewer+" privately";
 const context=$("#context");
 context.hidden=!replyId&&recipient===direct?.id;
 context.querySelector(".lucide-lock-keyhole").style.display=agent?"none":"";
 context.querySelector(".lucide-corner-up-left").style.display=agent?"":"none";
 $("#reply-name").textContent=post?(agent?"Replying to ":"Private reply to ")+name:agent?"Ask "+name:"Private message to "+name;
 $("#excerpt").textContent=post?excerpt(post):"";
 if((recipient&&!agent)||(replyId&&!post)){
  context.hidden=false;$("#reply-name").textContent="No longer available. Remove this reply to continue.";
 }
}
$("#context button").onclick=()=>{
 if(box.disabled)return;
 if(!replyId)preferPrivate(false);
 setRecipient(privateMode?undefined:directAgent()?.id);box.focus();
};
function readFailed(e){
 if(e.name==="AbortError")return;
 error(e.message);
 // A sleeping workspace may need to wake before we get the first cursor.
 if(!(e instanceof ConnectionError)||document.hidden)return;
 clearTimeout(refreshTimer);
 refreshTimer=setTimeout(refresh,retry);
 retry=Math.min(30000,retry*2);
}
function listen(){
 if(!cursor||document.hidden)return;
 controller=new AbortController();
 call("wait",{cursor},controller.signal).then(result=>{draw(result);listen()}).catch(readFailed);
}
async function refresh(){
 clearTimeout(refreshTimer);controller?.abort();
 controller=new AbortController();
 try{draw(await call("read",{},controller.signal));listen()}catch(e){readFailed(e)}
}
document.addEventListener("visibilitychange",()=>{
 if(document.hidden){clearTimeout(refreshTimer);controller?.abort()}
 else if(device)refresh();
});
const picker=$("#mentions");
let active=0;
function hidePicker(){
 picker.hidden=true;picker.replaceChildren();box.removeAttribute("aria-activedescendant");box.setAttribute("aria-expanded","false");
}
function highlight(){
 Array.from(picker.children).forEach((item,i)=>item.setAttribute("aria-selected",String(i===active)));
 const item=picker.children[active];box.setAttribute("aria-activedescendant",item.id);item.scrollIntoView({block:"nearest"});
}
function suggestions(){
 hidePicker();
 if(!view?.agents.length||box.disabled||box.selectionStart!==box.selectionEnd)return;
 const cursor=box.selectionStart,match=/(?:^|\s)@([^\s@]*)$/.exec(box.value.slice(0,cursor));
 if(!match)return;
 for(const agent of view.agents){
  if(!agent.name.toLowerCase().startsWith(match[1].toLowerCase()))continue;
  const option=el("button","Ask "+agent.name);option.type="button";option.setAttribute("role","option");option.id="option-"+picker.childElementCount;
  option.onmousedown=e=>e.preventDefault();
  option.onclick=()=>{
   if(box.disabled)return;
   preferPrivate(false);setRecipient(agent.id);
   box.setRangeText("",cursor-match[1].length-1,cursor,"end");hidePicker();resize();ready();box.focus();
  };
  picker.append(option);
 }
 if(!picker.childElementCount)return;
 active=0;picker.hidden=false;box.setAttribute("aria-expanded","true");highlight();
}
box.setAttribute("aria-controls","mentions");box.setAttribute("aria-autocomplete","list");
box.onkeydown=e=>{
 if(e.isComposing)return;
 if(!picker.hidden){
  if(e.key==="Escape"){e.preventDefault();hidePicker();return}
  if(e.key==="ArrowDown"||e.key==="ArrowUp"){
   e.preventDefault();active=(active+(e.key==="ArrowUp"?-1:1)+picker.children.length)%picker.children.length;highlight();return;
  }
  if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();picker.children[active].click();return}
  if(["ArrowLeft","ArrowRight","Home","End","Tab"].includes(e.key))hidePicker();
 }
 if(e.key==="Enter"&&!e.shiftKey&&!matchMedia("(pointer: coarse)").matches){e.preventDefault();write.requestSubmit()}
};
box.addEventListener("click",suggestions);
document.addEventListener("pointerdown",event=>{
 const active=main.querySelector("[data-active]");
 if(active&&!active.contains(event.target))active.removeAttribute("data-active");
 if(!picker.contains(event.target)&&event.target!==box)hidePicker();
 if(!$("#actions").contains(event.target)&&!$("#attach").contains(event.target))closeActions();
 if(!$("#details").contains(event.target))$("#details").open=false;
});
document.addEventListener("keydown",event=>{
 if(event.key!=="Escape")return;
 $("#details").open=false;
 if(!$("#actions").hidden){closeActions();$("#attach").focus()}
});
const preview=$("#preview");
let previewUrl;
preview.querySelector("button").onclick=()=>preview.close();
preview.onclose=()=>{if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;preview.querySelector("section").replaceChildren()};
async function showFile(file){
 const content=preview.querySelector("section");
 $("#filename").textContent=file.name;
 preview.showModal();
 if(/\.(png|jpe?g|gif|webp)$/i.test(file.name)){
  const image=el("img");image.alt=file.name;previewUrl=URL.createObjectURL(file);image.src=previewUrl;content.append(image);
 }else if(/\.(txt|md|csv)$/i.test(file.name)){
  const text=el("pre");content.append(text);text.textContent=await file.slice(0,65536).text();
 }else content.append(el("p","Preview unavailable · "+Math.ceil(file.size/1024)+" KB"));
}
function closeActions(){
 $("#actions").hidden=true;$("#attach").setAttribute("aria-expanded","false");
}
$("#attach").onclick=()=>{
 if(upload.disabled)return;
 if(!recipient){upload.click();return}
 if(!$("#actions").hidden){closeActions();return}
 hidePicker();$("#actions").hidden=false;$("#attach").setAttribute("aria-expanded","true");$("#pick").focus();
};
$("#pick").onclick=()=>{closeActions();upload.click()};
$("#personal").onclick=()=>{
 if(box.disabled)return;
 preferPrivate(true);setRecipient(undefined);box.focus();
};
const ready=()=>{write.querySelector("[type=submit]").disabled=upload.disabled||!!(recipient&&!view?.agents.some(a=>a.id===recipient))||!!(replyId&&!view?.posts.some(p=>p.id===replyId))||(!box.value.trim()&&!upload.files.length)};
upload.onchange=()=>{
 const list=$("#files");list.replaceChildren();requestId=null;
 for(const file of upload.files){
  const chip=el("div");chip.className="chip";
  const remove=el("button","×");remove.type="button";remove.setAttribute("aria-label","Remove "+file.name);
  remove.onclick=()=>{
   if(upload.disabled)return;
   const next=new DataTransfer();
   for(const item of upload.files)if(item!==file)next.items.add(item);
   upload.files=next.files;upload.onchange();
  };
  const open=el("button",file.name);open.type="button";open.onclick=()=>showFile(file);
  chip.append(open,remove);list.append(chip);
 }
 ready();
};
function resize(){
 const measure=$("#measure");
 measure.textContent=box.value+"\u200b";
 $("#field").classList.toggle("expanded",measure.offsetHeight>44);
 box.style.height="0px";box.style.height=box.scrollHeight+"px";
}
new ResizeObserver(resize).observe($("#measure"));
box.oninput=()=>{ready();requestId=null;resize();suggestions()};
join.onsubmit=write.onsubmit=async event=>{
 event.preventDefault();const form=event.currentTarget,button=form.querySelector("[type=submit]");
 if(button.disabled)return;
 button.disabled=true;controller?.abort();clearTimeout(refreshTimer);
 try{
  if(form===join){
   const joined=await call("join",{name:$("#name").value,password:$("#password").value||undefined});
   draw(joined);$("#password").value="";
  }else{
   const files=Array.from(upload.files);
   if(files.length>5||files.reduce((total,f)=>total+f.size,0)>4194304)throw Error("Choose up to 5 files totalling 4 MB.");
   if(!box.value.trim()&&!files.length)return;
   requestId??=crypto.randomUUID();
   const body=box.value,agent=recipient;hidePicker();closeActions();box.disabled=true;upload.disabled=true;
   const payload=await Promise.all(files.map(async file=>({name:file.name,data:await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(",")[1]);reader.onerror=reject;reader.readAsDataURL(file)})})));
   draw(await call("post",{id:requestId,body,agent,inReplyTo:replyId,files:payload}));
   if(!view)return;
   box.value="";box.oninput();upload.value="";upload.onchange();setRecipient(privateMode?undefined:directAgent()?.id);scrollTo(0,document.body.scrollHeight);
  }
 }catch(e){error(e.message)}
 finally{button.disabled=false;box.disabled=false;upload.disabled=false;ready();listen()}
};
(async()=>{try{
 if(!/^[a-zA-Z0-9_-]{43}$/.test(token))throw Error("Ask the inviter for the complete link.");
 key="worktable-guest:"+Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token)))).join(".");
 device=localStorage.getItem(key);
 if(!device){
  device=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll("+","-").replaceAll("/","_").slice(0,43);
  localStorage.setItem(key,device);
 }
 refresh();
}catch(e){stop();error(e.message)}})();
</script></body></html>`

const localPage = page.replace(
  "/gateway/assets/general-sans-variable.woff2",
  "/worktable-preview/fonts/general-sans-variable.woff2"
)
