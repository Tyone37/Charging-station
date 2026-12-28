import http from "node:http";
import { chmodSync, rmSync } from "node:fs";

const project = process.env.PROJECT;
if (!/^[a-z0-9][a-z0-9_-]*$/.test(project || "")) throw Error("Invalid Compose project");
const services = ["identity", "identity-replica"];
const socket = "/control/identity.sock";
const docker = "/var/run/docker.sock";

function engine(path, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = http.request({socketPath:docker, path:"/v1.44"+path, method,
      signal:AbortSignal.timeout(8000)}, res => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { raw += chunk; });
      res.on("error", reject);
      res.on("end", () => {
        if (![200,204,304].includes(res.statusCode)) return reject(Error("Docker "+res.statusCode));
        try { resolve(raw ? JSON.parse(raw) : null); } catch (e) { reject(e); }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

async function inspect(service, index) {
  const name = project+"-"+service+"-1";
  const info = await engine("/containers/"+name+"/json");
  const labels = info.Config.Labels;
  if (!/^[0-9a-f]{64}$/.test(info.Id) || labels["com.docker.compose.project"]!==project ||
      labels["com.docker.compose.service"]!==service || labels["com.docker.compose.container-number"]!=="1")
    throw Error("Unexpected container");
  const state=info.State;
  return {container:info.Id,id:"identity-"+(index+1),enabled:state.Running,
    available:state.Status==="running" && state.Health?.Status==="healthy",status:state.Status};
}
const inspectAll=()=>Promise.all(services.map(inspect));
let busy=false;
const server=http.createServer(async (req,res)=>{
  const send=(status,body)=>res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(body));
  const match=/^\/identity-([12])\/(start|stop)$/.exec(req.url);
  const write=req.method==="POST" && match;
  if(!write && !(req.method==="GET" && req.url==="/status")) return send(404,{});
  if(write && busy) return send(409,{code:"BUSY"});
  if(write) busy=true;
  try {
    let nodes=await inspectAll();
    if(write){
      const index=Number(match[1])-1;
      const action=match[2];
      if(action==="stop" && !nodes[1-index].available) return send(409,{code:"LAST_INSTANCE"});
      if(nodes[index].enabled!==(action==="start")) {
        await engine("/containers/"+nodes[index].container+"/"+action+(action==="stop"?"?t=5":""),"POST");
        nodes=await inspectAll();
      }
      console.info(new Date().toISOString(),nodes[index].id,action,nodes[index].status);
    }
    send(200,{instances:nodes.map(({container,...node})=>node)});
  } catch(e) {
    console.error("Identity control:",e.message);
    send(503,{code:"CONTROL_UNAVAILABLE"});
  } finally { if(write) busy=false; }
});
rmSync(socket,{force:true});
// The gateway is the only other container with this private volume, mounted read-only.
server.listen(socket,()=>chmodSync(socket,0o666));
