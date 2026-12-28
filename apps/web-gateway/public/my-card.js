export const designs = [
  ["Sắc vàng Tổ quốc","Ngôi sao vàng rực sáng trên nền đỏ, biểu tượng của niềm tự hào dân tộc."],
  ["Hồn thiêng đất Việt","Lăng Chủ tịch Hồ Chí Minh uy nghi dưới lá cờ Tổ quốc tung bay."],
  ["Trường Sa xanh","Hành trình ươm mầm xanh, lan tỏa sức sống nơi biển đảo quê hương."],
  ["Ngọn gió tương lai","Năng lượng sạch hòa cùng thiên nhiên, hướng đến tương lai bền vững."],
  ["80 năm hào hùng","Kỷ niệm 80 năm Quốc khánh, tôn vinh độc lập và khát vọng vươn lên của dân tộc."],
  ["Hương sắc Việt Nam","Tà áo dài trắng bên đóa sen hồng, tôn vinh vẻ đẹp thanh tao và bản sắc Việt."],
];
const image = id => "/assets/cards/"+id+".jpg";
export function cardFace(h,design=1,mask="",muted=false){
  const face=h("div",{class:"my-rfid-face"+(muted?" is-blurred":"")},
    h("img",{src:image(design),alt:designs[design-1][0]}),
    h("div",{},h("strong",{},"TrạmSạc"),h("small",{},"RFID")),
    h("b",{},mask || "••••  ••••"));
  const reset=()=>face.classList.remove("tracking");
  const tilt=e=>{
    if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
    const {left,top,width,height}=face.getBoundingClientRect();
    const unit=n=>Math.max(0,Math.min(1,n));
    const x=unit((e.clientX-left)/width), y=unit((e.clientY-top)/height);
    const strength=e.buttons?1.45:1;
    face.style.setProperty("--pointer-x",(2*x-1)*strength);
    face.style.setProperty("--pointer-y",(2*y-1)*strength);
    face.classList.add("tracking");
  };
  face.addEventListener("pointerenter",tilt);
  face.addEventListener("pointerdown",tilt);
  face.addEventListener("pointermove",tilt);
  for(const event of ["pointerleave","pointercancel"])face.addEventListener(event,reset);
  face.addEventListener("pointerup",e=>e.pointerType==="mouse"?tilt(e):reset());
  return face;
}

// Keep the current artwork visible until its successor is decoded and opaque.
let artworkRequest=0;
async function blendArtwork(design,visible){
  const request=++artworkRequest;
  const art=new Image();
  art.alt="";
  art.src=image(design);
  try {await art.decode()} catch {return}
  if(request!==artworkRequest || !visible())return;
  let scene=document.querySelector(".rfid-scenery");
  if(!scene){
    scene=document.createElement("div");
    scene.className="rfid-scenery";
    scene.setAttribute("aria-hidden","true");
    document.body.prepend(scene);
  }
  if(scene.lastElementChild?.src===art.src)return;
  if(!scene.firstElementChild || matchMedia("(prefers-reduced-motion: reduce)").matches){
    scene.replaceChildren(art);
    return;
  }
  scene.append(art);
  const transition=art.animate([
    {opacity:0,transform:"translate3d(-4%,3%,0) scale(1.32)"},
    {opacity:1,transform:"translate3d(0,0,0) scale(1)"}
  ],{duration:1250,easing:"cubic-bezier(.22,.65,.25,1)"});
  transition.onfinish=()=>{
    while(art.previousElementSibling)art.previousElementSibling.remove();
  };
}

const labels={NONE:"Chưa cấp thẻ",PENDING_ACTIVATION:"Chờ kích hoạt",ACTIVE:"Đang hoạt động",
  LOCKED:"Đã tạm khóa",DISABLED:"Quản trị viên đã khóa",LOST:"Đã báo mất"};
export async function myCard({target,h,api,button,getUser,showError,setTabBadge,icon,confirmAction,showSuccess}){
  const owner=getUser();
  const visible=()=>owner===getUser() && target.isConnected && !target.closest("[hidden]");
  let last="",busy=false;
  async function refresh(force=false){
    const data=await api("/my-card");
    if(!visible() || (!force && busy))return;
    const key=JSON.stringify(data);
    if(!force && key===last)return;
    const entering=!last;
    const changed=last && JSON.parse(last).design!==data.design;
    last=key;
    const {status,design,request,cardMask,updatedAt}=data;
    setTabBadge("mycard",status==="PENDING_ACTIVATION"?1:0);
    const errors=h("div",{role:"alert"});
    const controls=h("div",{class:"my-rfid-actions"});
    const note=text=>h("p",{class:"muted"},text);
    const act=async(action,extra={})=>{
      if(busy || !visible())return;
      busy=true;
      target.inert=true;
      errors.replaceChildren();
      try{
        await api("/my-card/"+action,{method:"POST",body:{cardMask,updatedAt,...extra}});
        if(action==="activate" && visible())
          showSuccess("Kích hoạt thẻ thành công", "Thẻ của bạn đã sẵn sàng. Hãy quét thẻ tại trụ để xác nhận phiên sạc.");
        await refresh(true);
      }catch(e){
        showError(e,errors);
        errors.scrollIntoView({block:"nearest"});
      }finally{busy=false;target.inert=false}
    };
    if(status==="NONE"){
      controls.append(note(request?"Yêu cầu đã gửi. Bạn sẽ nhận thông báo khi quản trị viên cấp thẻ.":"Gửi yêu cầu để quản trị viên ghép thẻ vật lý với tài khoản của bạn."));
      if(!request)controls.append(button("Yêu cầu mở thẻ",()=>act("request"),"primary"));
    }
    if(["PENDING_ACTIVATION","LOCKED"].includes(status)){
      const input=h("input",{type:"password",required:"",autocomplete:"current-password",maxlength:256,placeholder:"Mật khẩu tài khoản","aria-label":"Mật khẩu tài khoản"});
      const form=h("form",{onsubmit:async e=>{
        e.preventDefault();
        const password=input.value;
        input.value="";
        await act(status==="LOCKED"?"unlock":"activate",{password});
      }},input,h("button",{class:"button primary",type:"submit"},status==="LOCKED"?"Mở khóa thẻ":"Kích hoạt thẻ"));
      controls.append(note("Nhập mật khẩu đăng nhập để xác nhận chủ thẻ."),form);
    }
    if(status==="ACTIVE")controls.append(note("Đưa thẻ đến đầu đọc RFID khi trụ yêu cầu xác nhận phiên sạc."),
      button([icon("lock"),"Khóa thẻ"],async()=>{
        const ok=await confirmAction({
          title:"Tạm khóa thẻ?",
          message:"Thẻ sẽ tạm ngừng hoạt động. Bạn có thể mở lại bằng mật khẩu tài khoản.",
          confirmLabel:"Khóa thẻ",cancelLabel:"Hủy",
        });
        if(ok)return act("lock");
      }));
    if(status==="DISABLED")controls.append(note(data.disabledReason||"Liên hệ quản trị viên để kiểm tra thẻ."));
    if(status==="LOST"||request==="LOST")controls.append(note("Thẻ cũ đã bị chặn. Quản trị viên đã nhận yêu cầu cấp lại."));
    else if(status!=="NONE")controls.append(button([icon("warning"),"Báo mất thẻ"],async()=>{
      const ok=await confirmAction({
        title:"Báo mất thẻ?",
        message:"Thẻ sẽ bị chặn ngay. Nếu tìm lại được, hãy liên hệ quản trị viên để cấp lại. Quản trị viên sẽ nhận được yêu cầu cấp thẻ mới cho bạn.",
        confirmLabel:"Xác nhận báo mất",cancelLabel:"Hủy",tone:"danger",
      });
      if(ok)return act("lost");
    },"danger"));
    const gallery=designs.map(([name,desc],i)=>h("button",{type:"button",class:"my-rfid-choice",
      "aria-pressed":design===i+1,onclick:()=>design!==i+1 && act("design",{design:i+1})},
      h("img",{src:image(i+1),alt:""}),h("span",{},h("strong",{},name),h("small",{},desc),
        design===i+1 && h("b",{},"✓ Đang dùng"))));
    if(entering || changed) void blendArtwork(design,visible);
    const stage=h("div",{class:"my-rfid-stage"+(changed?" reveal":"")},
      h("div",{class:"card-motion"},cardFace(h,design,cardMask,status==="NONE")));
    target.replaceChildren(h("h1",{},"Thẻ của tôi"),h("div",{class:"my-rfid-layout"+(entering?" arriving":"")},
      h("section",{class:"my-rfid-box my-rfid-preview"},stage,
        h("h3",{},request==="ISSUE"?"Đã gửi yêu cầu":labels[status]),controls,errors),
      h("section",{class:"my-rfid-box"},h("h2",{},"Chọn mặt thẻ"),note("Cá nhân hóa thẻ của bạn bằng một thiết kế mang dấu ấn riêng."),
        h("div",{class:"my-rfid-gallery"},gallery))));
    if(changed)gallery[design-1].classList.add("picked");
  }
  async function poll(){
    if(!visible())return;
    try{if(!document.hidden && !busy)await refresh()}
    catch(e){if(!last && visible())showError(e,target)}
    if(visible())setTimeout(poll,5000);
  }
  await poll();
}

// Snapshot only the artwork so navigation never waits on an exit animation.
export function leaveCardPage(panel, tab) {
  const face=panel.querySelector(".my-rfid-face");
  if(!face || !tab || matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  const rect=face.getBoundingClientRect(), end=tab.getBoundingClientRect();
  if(!rect.width || rect.bottom<=0 || rect.top>=innerHeight)return;
  const dx=end.left+end.width/2-rect.left-rect.width/2;
  const dy=end.top+end.height/2-rect.top-rect.height/2;
  const copy=face.cloneNode(true);
  copy.setAttribute("aria-hidden","true");
  copy.classList.add("card-flight");
  Object.assign(copy.style,{left:rect.left+"px",top:rect.top+"px",width:rect.width+"px",height:rect.height+"px"});
  document.body.append(copy);
  const flight=copy.animate([
    {transform:getComputedStyle(face).transform,opacity:1},
    {transform:"perspective(900px) translateY(-20px) rotateZ(-7deg) scale(1.04)",offset:.23,opacity:1},
    {transform:"translate("+dx+"px,"+dy+"px) perspective(900px) rotateY(70deg) rotateZ(20deg) scale(.06)",opacity:0}
  ],{duration:680,easing:"cubic-bezier(.35,0,.25,1)",fill:"forwards"});
  flight.onfinish=flight.oncancel=()=>copy.remove();
}
