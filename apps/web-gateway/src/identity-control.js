import { request } from "node:http";

function controller(path) {
  return new Promise((resolve,reject)=>{
    const socketPath=process.env.IDENTITY_CONTROL_SOCKET;
    if (!socketPath) return reject(Error("Docker controller disabled"));
    const req=request({socketPath,path,method:path==="/status"?"GET":"POST",
      signal:AbortSignal.timeout(10000)},res=>{
      let raw="";
      res.setEncoding("utf8");
      res.on("data",chunk=>{raw+=chunk});
      res.on("error",reject);
      res.on("end",()=>{
        try { resolve({status:res.statusCode,...JSON.parse(raw)}); }
        catch(e){reject(e)}
      });
    });
    req.on("error",reject);
    req.end();
  });
}

export function identityControl(upstream,call=controller) {
  let busy=false;
  const canManage=user=>user.role==="ADMIN" ||
    (user.role==="MANAGER" && !!process.env.DEMO_MANAGER_ID && user.accountId===process.env.DEMO_MANAGER_ID);
  function snapshot(user,instances){
    const traffic=upstream.identityTraffic();
    const active=instances.filter(i=>i.available && traffic.active.includes(i.id)).map(i=>i.id);
    return {...traffic,active,instances,canManage:canManage(user),busy};
  }
  async function status(user) {
    try {
      const data=await call("/status");
      if(data.status===200) return snapshot(user,data.instances);
    }catch{}
    return {...upstream.identityTraffic(),canManage:false,unavailable:true};
  }
  async function change(user,{id,enabled}={}) {
    if(!canManage(user)) return {status:403,body:{message:"Tài khoản không có quyền điều khiển Docker."}};
    if(typeof id!=="string" || !/^identity-[12]$/.test(id) || typeof enabled!=="boolean")
      return {status:400,body:{message:"Thông tin instance không hợp lệ."}};
    const conflict={status:409,body:{message:"Chờ Identity còn lại sẵn sàng trước khi dừng container."}};
    if(busy) return conflict;
    busy=true;
    try {
      if(!enabled && !upstream.setIdentityEnabled(id,false)) return conflict;
      const result=await call("/"+id+(enabled?"/start":"/stop"));
      if(result.status===409) return conflict;
      if(result.status!==200) throw Error("Docker control unavailable");
      console.info("Identity Docker",user.accountId,id,enabled?"start":"stop");
      return {status:200,body:{...snapshot(user,result.instances),busy:false}};
    }catch{
      return {status:503,body:{message:"Chưa xác nhận được trạng thái Docker. Kiểm tra lại sau vài giây."}};
    }finally{
      upstream.resetIdentityRouting(id);
      busy=false;
    }
  }
  return {status,change};
}
