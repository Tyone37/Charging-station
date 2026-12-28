import {vnDate} from "./common.js";

const levels = [
  ["😡","Rất tệ"], ["🙁","Tệ"], ["😕","Chưa tốt"],
  ["🙂","Khá"], ["😊","Tốt"], ["🤩","Tuyệt vời"],
];
const day = 86400000;
const face = (h,i) => h("span",{class:"rv-face","aria-hidden":"true"},levels[i][0]);

export function ratingSummary(h,score,compact=false) {
  const label=levels[score-1][1];
  if(compact) return h("span",{class:"rv-chip",title:label+" · "+score+"/6"},
    face(h,score-1),"Đã đánh giá",h("strong",{},score+"/6"));
  return h("div",{class:"rv-receipt"},
    face(h,score-1),
    h("div",{},h("span",{},"Đã đánh giá"),h("strong",{},label)),
    h("b",{},score,h("small",{}," / 6")));
}

export function ratingForm({h,api,dialog,invoiceId,errorMessage,onSaved,dismiss,countdown}) {
  const invoices = Array.isArray(invoiceId) ? invoiceId : [{id:invoiceId}];
  const picker = h("select",{"aria-label":"Hóa đơn cần đánh giá"},
    invoices.map(inv=>h("option",{value:inv.id},inv.label||inv.id)));
  const feedback = h("textarea",{rows:3,maxlength:1000,placeholder:"Điều gì ở trạm sạc cần cải thiện?"});
  const error = h("div",{role:"alert",class:"rv-error"});
  const send = h("button",{class:"button primary",type:"submit",disabled:true},"Gửi đánh giá");
  const skip = h("button",{class:"button secondary",type:"button",onclick:dismiss},"Bỏ qua");
  const options = h("fieldset",{},
    h("legend",{},"Bạn thấy dịch vụ sạc thế nào?"),
    h("div",{class:"rv-options"},levels.map(([,label],i)=>h("label",{},
      h("input",{type:"radio",name:"score",required:true,value:i+1,
        "aria-label":(i+1)+"/6 · "+label,onchange:()=>send.disabled=false}),
      face(h,i),label))));
  const form = h("form",{class:"rv-form"},
    invoices.length>1 && h("label",{},"Hóa đơn cần đánh giá",picker),options,
    h("label",{},"Góp ý ",h("span",{class:"muted"},"(không bắt buộc)"),feedback),
    error,h("div",{class:"rv-actions"},skip,send));
  form.onsubmit = async event => {
    event.preventDefault();
    if(send.disabled) return;
    const score = Number(form.elements.score.value);
    const id = picker.value;
    picker.disabled = true;
    send.disabled = skip.disabled = options.disabled = feedback.disabled = true;
    error.textContent = "";
    try {
      await api("/invoices/"+encodeURIComponent(id)+"/rating",
        {method:"POST",body:{score, feedback:feedback.value.trim()}});
      onSaved(score,id);
      const remaining = invoices.filter(inv=>inv.id!==id);
      dialog.querySelector("h2").textContent = "Cảm ơn bạn đã đánh giá!";
      dialog.querySelector("p").textContent = levels[score-1].join(" ")+" · "+score+"/6";
      const done = h("button",{type:"button",class:"button primary",onclick:dismiss},"Đóng");
      const actions = h("div",{class:"rv-actions"},done);
      if(remaining.length) actions.append(h("button",{type:"button",class:"button secondary",onclick:()=>{
        dialog.querySelector("h2").textContent="Đánh giá dịch vụ";
        dialog.querySelector("p").textContent=remaining.length===1 ? remaining[0].label : "Còn "+remaining.length+" hóa đơn";
        actions.replaceWith(ratingForm({h,api,dialog,invoiceId:remaining,errorMessage,onSaved,dismiss,countdown}));
      }},"Đánh giá hóa đơn khác"));
      form.replaceWith(actions);
      if (!remaining.length) countdown();
      done.focus();
    } catch(e) {
      error.textContent = errorMessage(e);
    } finally {
      picker.disabled = false;
      send.disabled = skip.disabled = options.disabled = feedback.disabled = false;
    }
  };
  return form;
}

export function summarize(items,days,station,now=Date.now()) {
  const start = Date.parse(vnDate(new Date(now))+"T00:00:00+07:00")-(days-1)*day;
  const rows = items.filter(x=>x.submittedAt>=start && x.submittedAt<=now && (!station || x.stationId===station));
  const counts = levels.map(()=>0);
  const width = days===7 ? 1 : days===30 ? 3 : 9;
  const periods = Array.from({length:days/width},(_,i)=>({
    start:start+i*width*day, end:start+((i+1)*width-1)*day, total:0, count:0,
  }));
  let total=0;
  for(const row of rows) {
    counts[row.score-1]++;
    total+=row.score;
    const p=periods[Math.floor((row.submittedAt-start)/(width*day))];
    p.count++;
    p.total+=row.score;
  }
  return {rows,counts,periods,mean:rows.length ? total/rows.length : null};
}

const decimal = n => n.toLocaleString("vi-VN",{maximumFractionDigits:1,minimumFractionDigits:1});
const shortDate = ms => vnDate(new Date(ms)).slice(5).split("-").reverse().join("/");

export async function ratings({target,h,api,button,time}) {
  const station = h("select",{"aria-label":"Trạm sạc"});
  const windowSize = h("select",{"aria-label":"Khoảng thời gian"},
    [7,30,90].map(n=>h("option",{value:n},n+" ngày qua")));
  windowSize.value="30";
  const output=h("div",{class:"rv-results"});
  const names = new Map();
  let items=[];
  const name=id=>names.get(id)||id;
  async function load() {
    const [data,info] = await Promise.all([api("/operator/ratings"),
      api("/operator/analytics/utilization?window=2h").catch(()=>null)]);
    items=data.items;
    names.clear();
    for(const st of info?.stations||[]) names.set(st.stationId,st.name);
    const ids = [...new Set([...names.keys(),...items.map(r=>r.stationId)])];
    const current=station.value;
    station.replaceChildren(h("option",{value:""},"Tất cả trạm"),
      ids.map(id=>h("option",{value:id},name(id))));
    if(ids.includes(current)) station.value=current;
    render();
  }
  function render(){
    const {rows,counts,periods,mean}=summarize(items,Number(windowSize.value),station.value);
    const comments=rows.filter(r=>r.feedback);
    const metric=(label,value)=>h("div",{},h("span",{class:"muted"},label),h("strong",{},value));
    const stats=h("div",{class:"rv-stats"},
      metric("Điểm trung bình",mean===null?"—":decimal(mean)+" / 6"),
      metric("Lượt đánh giá",rows.length),metric("Lượt góp ý",comments.length));
    output.replaceChildren(stats);
    if(!rows.length) {
      output.append(h("div",{class:"rv-panel"},h("h3",{},"Chưa có đánh giá"),
        h("p",{class:"muted"},"Chưa có khách gửi đánh giá cho trạm và thời gian đã chọn.")));
      return;
    }
    const distribution=h("section",{class:"rv-panel"},h("h3",{},"Phân bố đánh giá"),
      counts.map((n,i)=>h("div",{class:"rv-row"},
        face(h,i),levels[i][1],h("meter",{min:0,max:rows.length,value:n,"aria-label":levels[i][1]}),
        h("b",{},n),h("span",{class:"muted"},Math.round(n*100/rows.length)+"%"))).reverse());
    const trend=h("section",{class:"rv-panel"},h("h3",{},"Điểm trung bình theo thời gian"),
      h("p",{class:"muted"},"Thang 6 điểm · "+(periods.length===7?"Từng ngày":"Mỗi cột "+windowSize.value/periods.length+" ngày, ghi ngày đầu kỳ")),
      h("div",{class:"rv-trend"},periods.map(p=>{
        const avg=p.count ? decimal(p.total/p.count) : "—";
        const label=shortDate(p.start)+" – "+shortDate(p.end)+" · "+p.count+" lượt · "+avg;
        return h("div",{title:label,"aria-label":label},
          h("b",{},avg),h("div",{class:"rv-track"},h("div",{style:"height:"+(p.count?p.total/p.count/6*100:0)+"%"})),
          h("span",{},shortDate(p.start)));
      })));
    output.append(h("div",{class:"rv-charts"},distribution,trend));
    const list=h("section",{class:"rv-panel"},h("h3",{},"Góp ý của khách hàng"));
    output.append(list);
    if(!comments.length) list.append(h("p",{class:"muted"},"Các lượt đánh giá này không kèm góp ý."));
    let shown=0;
    function more(){
      for(const r of comments.slice(shown,shown+10)) {
        list.append(h("article",{class:"rv-comment"},
          h("header",{},face(h,r.score-1),h("strong",{},levels[r.score-1][1]+" · "+r.score+"/6"),
            h("span",{class:"muted"},name(r.stationId)+" · "+time(new Date(r.submittedAt).toISOString()))),
          h("p",{},r.feedback)));
      }
      shown+=10;
      if(shown<comments.length){
        const next=button("Xem thêm góp ý",()=>{next.remove();more();});
        list.append(next);
      }
    }
    more();
  }
  windowSize.onchange=station.onchange=render;
  target.replaceChildren(h("div",{class:"rv-filters"},station,windowSize,button("Làm mới",load)),output);
  await load();
}

