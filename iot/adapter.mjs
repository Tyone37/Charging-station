import https from 'node:https';
import fs from 'node:fs';
import http from 'node:http';
https.createServer({key:fs.readFileSync('/tls/key.pem'),cert:fs.readFileSync('/tls/cert.pem')},(req,res)=>{
 if(req.method!=='POST'||!/^\/devices\/[\w-]+\/exchange$/.test(req.url))return res.writeHead(404).end();
 const proxy=http.request({hostname:'operations',port:3002,path:req.url,method:'POST',headers:{authorization:req.headers.authorization||'','content-type':'application/json'}},r=>{
   res.writeHead(r.statusCode,{'content-type':'application/json'});r.pipe(res);
 });
 proxy.on('error',()=>res.writeHead(502).end());
 req.pipe(proxy);
}).listen(8443);
