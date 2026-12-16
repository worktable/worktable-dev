// Static on both the share origin and authenticated self-hosted installations.
// Never interpolate values from a linked machine into HTML or executable code.
export function guestThreadPage() {
  return new Response(page, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    },
  })
}

const page = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Shared thread · Worktable</title>
<style>
:root{color-scheme:light dark;--paper:light-dark(#fff,#191919);--ink:light-dark(#20201f,#eee);--muted:light-dark(#676763,#b3b3af);--line:light-dark(#e3e3df,#40403f);--soft:light-dark(#f5f5f3,#292927)}
*{box-sizing:border-box}body{display:flex;flex-direction:column;min-height:100dvh;font:16px/1.55 system-ui;margin:auto;max-width:46rem;background:var(--paper);color:var(--ink);padding:0 18px;overflow-wrap:anywhere}
main{flex:1}header,footer{position:sticky;background:var(--paper);z-index:1;padding:14px 0}header{top:0;border-bottom:1px solid var(--line)}footer{bottom:0;padding-bottom:max(16px,env(safe-area-inset-bottom))}
small,label{color:var(--muted);font-size:13px;display:block}h1{font-size:20px;line-height:1.3;margin:4px 0;font-weight:600}
button,input,select,textarea{font:inherit;color:inherit;border:1px solid var(--line);background:var(--paper);border-radius:12px;padding:9px 13px;max-width:100%}
input,textarea{width:100%}select{padding:5px;max-width:52%;font-size:14px}
button{font-size:14px;font-weight:500;cursor:pointer}button[type=submit]{background:var(--ink);color:var(--paper);border-radius:24px;padding-inline:20px}button:disabled{opacity:.5}
article{margin:24px 0;scroll-margin-top:115px}article.guest{border-radius:20px;background:var(--soft);padding:12px 16px;margin-left:10%}
p,pre{white-space:pre-wrap;margin:6px 0}pre{background:var(--soft);padding:12px;border-radius:8px;overflow:auto}
img{display:block;max-width:100%;max-height:42vh;border-radius:12px;margin-block:10px}
#join{margin:12vh auto;max-width:24rem}#join label,#join p{margin:16px 0}#join input{margin-top:5px;font-size:16px}
#write{border:1px solid var(--line);border-radius:23px;padding:6px;background:var(--paper);box-shadow:0 3px 12px #00000008}textarea{border:0;resize:vertical;display:block;min-height:46px;max-height:25vh}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.row button:last-child{margin-left:auto}#hint{margin:6px 8px 0}
#notice{font-size:14px;color:light-dark(#a33122,#ffaf9d);background:var(--paper);position:sticky;top:90px;z-index:2}
table{border-collapse:collapse;display:block;overflow:auto}td,th{padding:6px;border:1px solid var(--line)}
[hidden]{display:none!important}
</style></head><body>
<header><small>Worktable &middot; Shared thread</small><h1 id="title">Opening invitation&hellip;</h1><small id="meta"></small></header>
<p id="notice" role="alert"></p>
<form id="join" hidden><h1>Join as a guest</h1><p id="access"></p>
<label>Your name<input id="name" maxlength="60" required autocomplete="name"></label>
<label id="locked">Password<input id="password" type="password" autocomplete="current-password"></label>
<small>Your name is visible to the inviter. Use this browser to return.</small><br>
<button type="submit">Join thread</button></form>
<main></main>
<footer hidden><form id="write"><textarea rows="1" aria-label="Message" placeholder="Write a message&hellip;" maxlength="12000"></textarea>
<small id="files"></small><div class="row"><input id="upload" type="file" multiple hidden><button type="button" id="attach">Attach</button>
<select aria-label="Reply from"></select><button type="submit">Send</button></div></form><small id="hint"></small></footer>
<script>
"use strict";
const $=selector=>document.querySelector(selector);
const token=location.hash.slice(1);let key;
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node};
const error=message=>$("#notice").textContent=message;
const main=$("main"),join=$("#join"),write=$("#write"),box=$("textarea"),target=$("select"),upload=$("#upload");
let device,cursor,controller,requestId,view,urls=[],refreshTimer,retry=2000;
function explain(data){
 if(data.access==="view")return "You can read this conversation and open shared files.";
 if(data.access==="participate")return "Your messages go to the inviter. Agents can’t read them.";
 return data.review==="both"?"The inviter reviews your questions and agent replies.":data.review==="questions"?"The inviter reviews your questions. Agent replies appear automatically.":"Questions go straight to the agent. Replies appear automatically."
}
function clear(){
 main.replaceChildren();for(const url of urls)URL.revokeObjectURL(url);urls=[];
}
function stop(){
 cursor=null;clear();$("footer").hidden=true;join.hidden=true;$("#meta").textContent="";$("#title").textContent="Shared thread";view=null;
}
async function call(op,fields={},signal){
 const res=await fetch(location.pathname,{method:"POST",credentials:"omit",redirect:"error",headers:{"Content-Type":"application/json","x-worktable-share-capability":token},body:JSON.stringify({device,op,...fields}),signal});
 if(res.status===413)throw Error("Attach up to 4 MB at a time.");
 if(res.status===429)throw Error("Too many attempts. Try again later.");
 if(res.status>=500)throw Error("Connection interrupted. Try again.");
 const result=await res.json();
 if(!res.ok){if(op==="wait"||op==="read")stop();throw Error(result.error||"This link is unavailable.")}
 return result;
}
function attachment(parent,file){
 const button=el("button",file.name+" · "+Math.ceil(file.size/1024)+" KB");
 button.type="button";parent.append(button);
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
function draw(data){
 if(data.unchanged)return;
 retry=2000;cursor=data.cursor;error("");join.hidden=!data.join;
 if(data.join){stop();join.hidden=false;
  $("#title").textContent="You’re invited";$("#access").textContent=explain(data)+(data.approval?" The inviter must approve your visit first.":"");
  $("#locked").hidden=!data.password;$("#password").required=data.password;
  $("#meta").textContent="Access ends "+new Date(data.expiresAt).toLocaleDateString();return;
 }
 if(data.waiting){stop();cursor=data.cursor;$("#title").textContent="Waiting for the inviter to let you in";return}
 const first=!view,near=innerHeight+scrollY>=document.body.scrollHeight-140;
 view=data.view;
 $("#title").textContent=view.title;$("#meta").textContent="With "+view.reviewer+" · Access ends "+new Date(view.expiresAt).toLocaleDateString();
 const last=localStorage.getItem(key+":seen");let unread;
 clear();
 if(!view.posts.length)main.append(el("p","Messages shared with you will appear here."));
 for(const post of view.posts){
  const article=el("article");article.className=post.kind==="guest"?"guest":"";
  article.append(el("b",post.name+(post.kind==="guest"?" · Guest":post.kind==="agent"?" · Agent":"")));
  if(post.content)for(const part of post.content)appendContent(article,part);
  else if(post.body)article.append(el("p",post.body));
  for(const file of post.files)attachment(article,file);
  article.append(el("small",[new Date(post.at).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"}),post.agent,post.status].filter(Boolean).join(" · ")));
  main.append(article);
  if(last&&post.at>Number(last)&&!unread)unread=article;
 }
 const agent=target.value;target.replaceChildren(new Option("Reply from: No one",""));
 for(const a of view.agents)target.add(new Option(a.name,a.id));
 target.hidden=view.access!=="ask"||!view.agents.length;target.value=view.agents.some(a=>a.id===agent)?agent:"";
 $("footer").hidden=view.access==="view";target.onchange();
 if(first&&unread)unread.scrollIntoView();else if(near||first)scrollTo(0,document.body.scrollHeight);
 seen();
}
function seen(){if(view&&view.posts.length&&!document.hidden&&innerHeight+scrollY>=document.body.scrollHeight-80)localStorage.setItem(key+":seen",String(view.posts.at(-1).at))}
addEventListener("scroll",seen,{passive:true});
target.onchange=()=>$("#hint").textContent=target.value?explain(view)+" Sent questions are visible to all thread members and agents.":"Only you and "+view.reviewer+" can see this message.";
function listen(){
 if(!cursor||document.hidden)return;
 controller=new AbortController();
 call("wait",{cursor},controller.signal).then(result=>{draw(result);listen()}).catch(e=>{
  if(e.name==="AbortError")return;error(e.message);
  if(cursor)refreshTimer=setTimeout(refresh,retry);
 });
}
async function refresh(){
 clearTimeout(refreshTimer);controller?.abort();
 controller=new AbortController();
 try{draw(await call("read",{},controller.signal));listen()}catch(e){if(e.name==="AbortError")return;error(e.message);if(cursor&&!document.hidden)refreshTimer=setTimeout(refresh,retry=Math.min(30000,retry*2))}
}
document.addEventListener("visibilitychange",()=>{if(document.hidden)controller?.abort();else refresh()});
$("#attach").onclick=()=>upload.click();
upload.onchange=()=>{$("#files").textContent=Array.from(upload.files,f=>f.name).join(", ");requestId=null};
box.oninput=()=>{requestId=null;box.style.height="auto";box.style.height=box.scrollHeight+"px"};
join.onsubmit=write.onsubmit=async event=>{
 event.preventDefault();const form=event.currentTarget,button=form.querySelector("[type=submit]");
 if(button.disabled)return;
 button.disabled=true;controller?.abort();clearTimeout(refreshTimer);
 try{
  if(form===join){
   draw(await call("join",{name:$("#name").value,password:$("#password").value||undefined}));$("#password").value="";
  }else{
   const files=Array.from(upload.files);
   if(files.length>5||files.reduce((total,f)=>total+f.size,0)>4194304)throw Error("Choose up to 5 files totalling 4 MB.");
   if(!box.value.trim()&&!files.length)return;
   requestId??=crypto.randomUUID();
   const body=box.value;box.disabled=true;upload.disabled=true;
   const payload=await Promise.all(files.map(async file=>({name:file.name,data:await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(",")[1]);reader.onerror=reject;reader.readAsDataURL(file)})})));
   draw(await call("post",{id:requestId,body,agent:target.value||undefined,files:payload}));
   box.value="";box.oninput();upload.value="";upload.onchange();target.value="";target.onchange();scrollTo(0,document.body.scrollHeight);
  }
 }catch(e){error(e.message)}
 finally{button.disabled=false;box.disabled=false;upload.disabled=false;listen()}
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
