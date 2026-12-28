const colors=["#009b83","#5275d6","#e49c31","#a363c3","#e36e60","#48869a"];
const fmt=n=>n.toLocaleString("vi-VN",{maximumFractionDigits:3});
const kw=n=>fmt(n/1000)+" kW";
const sum=values=>Object.values(values||{}).reduce((n,x)=>n+x,0);
const stamp=ms=>new Date(ms).toLocaleTimeString("vi-VN",{timeZone:"Asia/Ho_Chi_Minh",hour12:false});
const color=i=>colors[i%colors.length];

export function liveBalance(u) {
  const {h,api}=u;
  const box=(cls,...children)=>h("div",{class:"lb-"+cls},...children);
  const select=h("select",{"aria-label":"Chọn trạm theo dõi công suất"});
  const rr=box("body"), power=box("body"), status=box("status");
  const note=(text)=>h("p",{class:"lb-note"},text);
  const heading=(title,subtitle)=>box("heading",h("h3",{},title),note(subtitle));
  let latest=null, stopped=false, timer, stationVersion=0;
  let trafficSeq=0;
  const switches=box("switches"), message=note("");
  message.setAttribute("role","status");
  let instanceIds=[], changing=false, signature="";
  function renderSwitches({instances,active,canManage,busy,unavailable}){
    const key=JSON.stringify([instances,active,canManage,busy,unavailable]);
    if(key===signature)return;
    signature=key;
    message.textContent=unavailable?"Không kết nối được dịch vụ điều khiển Docker.":
      !canManage?"Chỉ quản trị viên và tài khoản demo được phép điều khiển Docker.":
      busy?"Đang cập nhật Docker…":
      active.length===1?"Yêu cầu mới được chuyển tới "+active[0]+".":active.length>1?"Đang phân phối luân phiên.":"Đang kiểm tra kết nối…";
    instanceIds=instances.map(i=>i.id).sort();
    const focus=document.activeElement?.dataset.instance;
    switches.replaceChildren(...instances.map(({id,enabled,available})=>{
      const locked=enabled && !active.some(other=>other!==id);
      const pending=enabled && (!available || !active.includes(id));
      const toggle=h("button",{type:"button",class:"lb-switch",role:"switch",
        "data-instance":id,"aria-label":"Container Docker "+id,"aria-checked":enabled,
        disabled:locked||busy||!canManage||unavailable,title:locked?"Cần giữ một Identity hoạt động":(enabled?"Dừng ":"Khởi động ")+id,
        onclick:async()=>{
          if(changing)return;
          if(enabled && !window.confirm("Dừng container Docker "+id+" thật? Các yêu cầu mới sẽ chuyển sang Identity còn lại cho toàn hệ thống."))return;
          changing=true;
          switches.inert=true;
          message.textContent=(enabled?"Đang dừng ":"Đang khởi động ")+id+"…";
          try {
            const data=await u.post("/operator/analytics/identity",{id,enabled:!enabled});
            trafficSeq++;
            signature="";
            renderSwitches(data);
            void traffic();
          }catch(e){message.textContent=e.message||"Không cập nhật được trạng thái."}
          finally{changing=false;switches.inert=false}
        }},h("span",{"aria-hidden":"true"}));
      return box("node",h("div",{},h("strong",{},id),h("small",{},unavailable?"Chưa xác định":!enabled?"Đã dừng":pending?"Chưa sẵn sàng":"Đang chạy")),toggle);
    }));
    if(focus)Array.from(switches.querySelectorAll("button")).find(b=>b.dataset.instance===focus)?.focus();
  }
  const el=box("live",
    box("header",h("h2",{},"Cân tải trực tiếp"),status),
    box("grid",
      box("card",heading("Round Robin","Yêu cầu tới Identity trong 60 giây, gồm cả kiểm tra trạng thái."),
        switches,note("Công tắc dừng hoặc khởi động container Docker thật. Phải duy trì ít nhất một Identity hoạt động."),
        message,rr),
      box("card",heading("Phân bổ công suất","Công suất cấp theo kế hoạch cho từng trụ A/B."),
        select,power)));
  const legend=(ids,labels,detail)=>box("legend",ids.map((id,i)=>
    box("item",h("i",{style:"--series:"+color(i)}),h("span",{},labels[id]||id),h("strong",{},detail(id)))));
  function plot(samples,ids,labels,max,format){
    const top=Math.max(1,max);
    const bars=samples.map(({at,values})=>{
      const lines=values ? ids.map(id=>(labels[id]||id)+" · "+format(values[id]||0)) : ["Thiếu dữ liệu"];
      const title=stamp(at)+"\n"+lines.join("\n");
      return h("div",{class:"lb-bar"+(values?"":" lb-gap"),title,"aria-label":title,role:"img"},
        values && ids.map((id,i)=>h("span",{style:"--series:"+color(i)+";height:"+((values[id]||0)*100/top)+"%"})));
    });
    const ticks=["−60 s","−45 s","−30 s","−15 s","Hiện tại"];
    return box("plot",box("axis",h("span",{},format(top)),h("span",{},format(0))),
      box("area",box("bars",bars),box("ticks",ticks.map(t=>h("span",{},t)))));
  }
  async function traffic(){
    const seq=++trafficSeq;
    try {
      const data=await api("/operator/analytics/traffic");
      const {samples,active}=data;
      if(seq!==trafficSeq||!el.isConnected)return;
      if(!changing)renderSwitches(data);
      const ids=[...new Set([...instanceIds,...samples.flatMap(s=>Object.keys(s.values))])].sort();
      const totals=Object.fromEntries(ids.map(id=>[id,samples.reduce((n,s)=>n+(s.values[id]||0),0)]));
      const total=sum(totals);
      rr.replaceChildren(box("metric",h("strong",{},total),"lượt chuyển tiếp"),
        plot(samples,ids,{},Math.max(2,...samples.map(s=>sum(s.values))),fmt),
        legend(ids,{},id=>totals[id]+" lượt · "+(total?Math.round(totals[id]*100/total):0)+"%"+(active.includes(id)?"":" · ngắt")),
        note("Mỗi cột là 3 giây. Rê chuột lên cột để xem chi tiết."));
    } catch {if(seq===trafficSeq)rr.replaceChildren(note("Mất kết nối Gateway. Đang thử lại…"))}
  }
  function drawPower(){
    if(!latest?.samples.at(-1)?.values){
      power.replaceChildren(note("Đang chờ dữ liệu công suất từ trạm…"));
      return;
    }
    const {budget,reserved}=latest;
    const {samples,labels}=latest;
    const ids=Object.keys(labels);
    const values=samples.at(-1).values;
    const peak=Math.max(budget,...samples.map(s=>sum(s.values)));
    power.replaceChildren(box("metric",h("strong",{},kw(sum(values))),"/ "+kw(budget)),
      plot(samples,ids,labels,peak,kw),legend(ids,labels,id=>kw(values[id]||0)),
      note((ids.length?(sum(values)?"Đang chia tải giữa các cổng sạc.":"Chưa có công suất cấp cho A/B."):"Trạm chưa có cổng A/B.")+
        (reserved?" Dành riêng "+kw(reserved)+" cho ESP.":"")));
  }
  async function readPower(){
    if(!select.value)return;
    const version=stationVersion;
    try {
      const data=await api("/operator/analytics/power?stationId="+encodeURIComponent(select.value));
      if(version!==stationVersion||!el.isConnected)return;
      latest=data;
      drawPower();
    }catch{
      if(version===stationVersion){
        latest=null;drawPower();
        power.replaceChildren(note("Không tải được công suất. Đang thử lại…"));
      }
    }
  }
  function change(){
    stationVersion++;latest=null;drawPower();
    if(select.value)void readPower();
    else power.replaceChildren(note("Không có trạm trong phạm vi quản lý."));
  }
  select.onchange=change;
  async function poll(){
    if(!el.isConnected){stopped=true;clearTimeout(timer);return}
    if(!document.hidden){
      const start=Date.now();
      await Promise.all([traffic(),readPower()]);
      status.textContent="Mỗi 3 giây · "+stamp(Date.now());
      timer=setTimeout(poll,Math.max(250,3000-(Date.now()-start)));
    }else timer=setTimeout(poll,3000);
  }
  function stations(list){
    const previous=select.value;
    select.replaceChildren(...list.map(st=>h("option",{value:st.stationId},st.name)));
    if(list.some(st=>st.stationId===previous))select.value=previous;
    if(!previous||select.value!==previous)change();
  }
  return {el,stations,start:()=>{if(!stopped)void poll()}};
}
