// ============================================================
// Pictures on an HTML Doc's page that open full screen
// ============================================================
//
// A click on a picture opens it, as a Doc's images do, when the click has
// nothing else to do. Both runtimes use the same rules for which pictures
// open: a member's page sends them to the app's image viewer, and a shared
// page shows them in its own viewer, drawn over the page.
//
// A page shows images only as data URLs, so the pictures it sends name no
// address. The page's own uses keep their click: pictures in links, buttons
// and labels, pictures with their own pointer, clicks the page handled, and
// pictures shown smaller than 40px, such as badges.

/**
 * `watchImages(open)` calls `open(images, index)` when a picture is clicked,
 * with the page's pictures in order. Each is `{src, alt, width, height}`.
 */
export const HTML_IMAGE_PICKER = String.raw`
function watchImages(openImages){
  const ACTIVE='a,button,label,summary,select,input,textarea,[role="button"],[role="link"],[onclick],[contenteditable]';
  const CLICKABLE=/^(pointer|zoom-in)$/;
  let commenting=false,marked=null,markedCursor='';
  function unmark(){if(marked){marked.style.cursor=markedCursor;marked=null}}
  window.addEventListener('message',function(event){
    if(event.source!==window.parent)return;
    const d=event.data;
    if(d&&d.type==='worktable.comment.set'){commenting=d.mode===true;if(commenting)unmark()}
  });
  function opens(el){
    if(!(el instanceof HTMLImageElement)||el.closest(ACTIVE))return false;
    const src=el.currentSrc||el.src;
    if(src.slice(0,11).toLowerCase()!=='data:image/'||!el.complete||!el.naturalWidth)return false;
    const box=el.getBoundingClientRect();
    if(box.width<40||box.height<40)return false;
    return el===marked||!CLICKABLE.test(getComputedStyle(el).cursor);
  }
  window.addEventListener('pointerover',function(event){
    if(commenting||event.pointerType!=='mouse'||event.target===marked)return;
    unmark();
    if(!opens(event.target))return;
    marked=event.target;markedCursor=marked.style.cursor;marked.style.cursor='zoom-in';
  },true);
  window.addEventListener('pointerout',function(event){if(event.target===marked)unmark()},true);
  window.addEventListener('click',function(event){
    // isTrusted is the event's own, and page code can't change it.
    if(event.isTrusted!==true||commenting||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    const image=event.target;
    if(!opens(image))return;
    // Decided once the click is over, so a page listening after this one can
    // still keep the click by cancelling it.
    setTimeout(function(){
      if(event.defaultPrevented||!opens(image))return;
      let shown=Array.prototype.filter.call(document.images,opens).slice(0,200);
      if(shown.indexOf(image)<0)shown=[image];
      openImages(shown.map(function(each){
        const path=each.getAttribute('data-worktable-src')||'';
        return {src:each.currentSrc||each.src,alt:each.alt||path.slice(path.lastIndexOf('/')+1),width:each.naturalWidth,height:each.naturalHeight};
      }),shown.indexOf(image));
    },0);
  });
}
`

const VIEWER_CSS = [
  ".viewer{position:fixed;inset:0;display:flex;flex-direction:column;background:var(--background,#fff);color:var(--foreground,#111);font:400 14px/1.4 var(--font-sans,system-ui,sans-serif);outline:none}",
  "header{display:flex;flex:none;align-items:center;gap:8px;min-height:48px;padding:0 12px;border-bottom:1px solid var(--border,rgba(127,127,127,.25));box-sizing:border-box}",
  "h2{min-width:0;margin:0;overflow:hidden;font:inherit;font-weight:500;text-overflow:ellipsis;white-space:nowrap}",
  "h2.unnamed{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}",
  ".nav{display:flex;align-items:center;gap:2px}",
  "[hidden]{display:none!important}",
  ".count{margin-left:4px;color:var(--muted-foreground,#666);font:11px/1 var(--font-mono,ui-monospace,monospace);white-space:nowrap}",
  "button{display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;color:inherit;background:transparent;cursor:pointer}",
  "button:hover:not(:disabled){background:var(--muted,rgba(127,127,127,.15))}",
  "button:disabled{opacity:.4;cursor:default}",
  "button:focus-visible{outline:2px solid var(--ring,Highlight);outline-offset:1px}",
  ".tools{display:flex;align-items:center;gap:2px;margin-left:auto}",
  "svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}",
  ".stage{flex:1;min-height:0;display:grid;place-items:center;padding:16px;overflow:auto;overscroll-behavior:contain;box-sizing:border-box}",
  "img{display:block;max-width:100%;max-height:calc(100vh - 80px);object-fit:contain}",
  ".zoomable img{cursor:zoom-in}",
  ".stage.actual{display:block}",
  ".stage.actual img{max-width:none;max-height:none;margin:0 auto;cursor:zoom-out}",
].join("")

/**
 * `showImages(images, index)`: the shared page's viewer. It fills the page,
 * drawn in its own shadow root so the page's styles leave it be, in the
 * page's theme colors. It opens a picture whole and never larger than its
 * own pixels; Zoom In, or a click on the picture, shows a larger one at full
 * size, and Zoom Out or another click fits it again. Previous and Next or the
 * arrow keys move through the pictures, and Escape or Close returns to the
 * page. While it is open, the page underneath hears no keys and doesn't
 * scroll.
 */
export const HTML_IMAGE_VIEWER = String.raw`
let viewerKeys=null,closingKey=null;
// Registered before the page's own scripts, so the page's shortcuts, such
// as a deck's arrow keys, don't act behind the viewer. The release of the
// key that closed it stays with the viewer too.
for(const type of ['keydown','keypress','keyup'])window.addEventListener(type,function(event){
  if(viewerKeys)viewerKeys(event);
  else if(closingKey&&type==='keyup'&&event.code===closingKey){closingKey=null;event.stopImmediatePropagation()}
},true);
function showImages(images,index){
  if(viewerKeys||!images.length)return;
  closingKey=null;
  const opener=document.activeElement;
  const host=document.createElement('div');
  host.setAttribute('data-worktable-viewer','');
  host.style.cssText='all:initial;position:fixed;inset:0;z-index:2147483647';
  const root=host.attachShadow({mode:'open'});
  const icon=function(d){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+d+'"/></svg>'};
  root.innerHTML='<style>${VIEWER_CSS}</style><div class="viewer" role="dialog" aria-modal="true" tabindex="-1"><header><h2></h2><span class="nav"><button type="button" class="previous" aria-label="Previous image" title="Previous image">'+icon('m15 18-6-6 6-6')+'</button><button type="button" class="next" aria-label="Next image" title="Next image">'+icon('m9 18 6-6-6-6')+'</button><span class="count" aria-live="polite"></span></span><span class="tools"><button type="button" class="zoom" hidden></button><button type="button" class="close" aria-label="Close" title="Close">'+icon('M18 6 6 18M6 6l12 12')+'</button></span></header><div class="stage"><img></div></div>';
  const part=function(selector){return root.querySelector(selector)};
  const dialog=part('.viewer'),title=part('h2'),count=part('.count'),previous=part('.previous'),next=part('.next'),zoom=part('.zoom'),shut=part('.close'),stage=part('.stage'),picture=part('img');
  part('.nav').hidden=images.length<2;
  const page=document.documentElement,overflow=page.style.overflow;
  function larger(){return picture.naturalWidth>picture.clientWidth+1||picture.naturalHeight>picture.clientHeight+1}
  // Zoom shows only for a picture larger than the page shows it.
  function refresh(){
    const actual=stage.classList.contains('actual'),label=actual?'Zoom out':'Zoom in';
    const can=actual||larger();
    stage.classList.toggle('zoomable',can&&!actual);
    zoom.hidden=!can;
    zoom.setAttribute('aria-label',label);zoom.title=label;
    zoom.innerHTML=icon('M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0M21 21l-4.35-4.35M8 11h6'+(actual?'':'M11 8v6'));
  }
  // At full size, the point x, y (fractions of the picture) is centred.
  function toggleZoom(x,y){
    if(stage.classList.contains('actual')){stage.classList.remove('actual');refresh();return}
    if(!larger())return;
    stage.classList.add('actual');refresh();
    stage.scrollLeft=x*picture.naturalWidth-stage.clientWidth/2;
    stage.scrollTop=y*picture.naturalHeight-stage.clientHeight/2;
  }
  function show(at){
    index=at;
    const image=images[at],name=image.alt||'Image';
    stage.classList.remove('actual','zoomable');zoom.hidden=true;
    picture.alt=image.alt;picture.src=image.src;
    if(picture.complete&&picture.naturalWidth)refresh();
    title.textContent=name;title.classList.toggle('unnamed',!image.alt);
    dialog.setAttribute('aria-label',name);
    count.textContent=(at+1)+' of '+images.length;
    previous.disabled=at===0;next.disabled=at===images.length-1;
  }
  function close(){
    viewerKeys=null;
    document.removeEventListener('focusin',keepFocus,true);
    host.remove();
    page.style.overflow=overflow;
    if(opener&&opener!==document.body&&typeof opener.focus==='function')opener.focus();
  }
  // Focus stays in the viewer while it is open.
  function keepFocus(event){if(event.target!==host)dialog.focus()}
  picture.addEventListener('load',refresh);
  picture.addEventListener('click',function(event){
    const box=picture.getBoundingClientRect();
    toggleZoom((event.clientX-box.left)/box.width,(event.clientY-box.top)/box.height);
  });
  zoom.addEventListener('click',function(){toggleZoom(0.5,0.5)});
  previous.addEventListener('click',function(){if(index>0)show(index-1)});
  next.addEventListener('click',function(){if(index<images.length-1)show(index+1)});
  shut.addEventListener('click',close);
  viewerKeys=function(event){
    // The page underneath hears no key presses or releases.
    event.stopImmediatePropagation();
    if(event.type!=='keydown'||event.metaKey||event.ctrlKey||event.altKey)return;
    // Tab goes round the viewer's buttons: past the last one, focus would
    // leave the page's frame, out of the viewer's reach.
    if(event.key==='Tab'){
      const controls=(images.length>1?[previous,next,zoom,shut]:[zoom,shut]).filter(function(control){return !control.disabled&&!control.hidden});
      const at=controls.indexOf(root.activeElement);
      controls[event.shiftKey?(at<=0?controls.length-1:at-1):(at+1)%controls.length].focus();
    }
    else if(event.key==='Escape'){closingKey=event.code;close()}
    else if(event.key==='ArrowLeft'&&index>0)show(index-1);
    else if(event.key==='ArrowRight'&&index<images.length-1)show(index+1);
    else return;
    event.preventDefault();
  };
  document.addEventListener('focusin',keepFocus,true);
  page.style.overflow='hidden';
  document.documentElement.appendChild(host);
  show(index);
  dialog.focus();
}
`
