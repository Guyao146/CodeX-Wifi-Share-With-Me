import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import host from './host.cjs';
const issuer='https://auth.openai.com';
const token=()=>randomBytes(32).toString('base64url');
const digest=s=>createHash('sha256').update(s).digest('base64url');
const fail=()=>host.problem('OIDC');
export function validClient(id){
  if(!/^oaiapp_[A-Za-z0-9_-]{5,160}$/.test(id))fail();
}
export async function validate(idToken,client,nonce,email,resolver){
  validClient(client);
  const {jwtVerify,createRemoteJWKSet}=await import('jose');
  const keys=resolver||createRemoteJWKSet(new URL(issuer+'/.well-known/jwks.json'),{timeoutDuration:9000});
  const {payload:p,protectedHeader:h}=await jwtVerify(idToken,keys,{
    algorithms:['RS256'],issuer,audience:client,requiredClaims:['exp','iat','nonce','sub','email','email_verified'],
    maxTokenAge:'10 minutes',clockTolerance:5
  });
  if(!h.kid||h.jku||h.jwk||h.x5u||p.aud!==client||(p.azp&&p.azp!==client)||
     p.nonce!==nonce||typeof p.sub!=='string'||!p.sub||!email||p.email_verified!==true||
     typeof p.email!=='string'||p.email.toLowerCase()!==email.toLowerCase()||p.exp*1000<=Date.now())fail();
  return {binding:digest(JSON.stringify([issuer,client,p.sub])),until:p.exp*1000};
}
// For approved public OIDC clients only. No client secret, inference scope,
// refresh token or ChatGPT session credential is needed by this code.
export async function signIn(client,email,launch,port=0){
  validClient(client);
  if(!email||!Number.isInteger(port)||port<0||port>65535)fail();
  try{await import('jose');}catch{host.problem('DEPS');}
  const state=token(),nonce=token(),verifier=token();
  let callback,finish,cancel,used=false,timeout;
  const waiting=new Promise((ok,no)=>{finish=ok;cancel=no;});
  const srv=createServer((req,res)=>{
    const reply=(code,text)=>{res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer'});res.end(text);};
    let url;
    try{url=new URL(req.url,'http://127.0.0.1');}catch{return reply(400,'无效回调。');}
    if(!callback||req.method!=='GET'||req.headers.host!==new URL(callback).host||url.pathname!=='/auth/callback'||used)return reply(404,'无效回调。');
    const p=url.searchParams;
    if(p.getAll('state').length!==1||p.get('state')!==state)return reply(400,'登录请求不匹配。');
    used=true;
    if(p.has('error')||p.getAll('code').length!==1||!p.get('code')||p.getAll('client_id').length>1||(p.has('client_id')&&p.get('client_id')!==client)){
      reply(400,'未获授权，已取消。');cancel();return;
    }
    reply(200,'已收到登录回调。请返回终端查看验证结果，可以关闭此页。');
    finish(p.get('code'));
  });
  try{
    await new Promise((ok,no)=>{srv.once('error',no);srv.listen(port,'127.0.0.1',ok);});
    callback='http://127.0.0.1:'+srv.address().port+'/auth/callback';
    const url=new URL(issuer+'/api/accounts/authorize');
    url.search=new URLSearchParams({client_id:client,redirect_uri:callback,response_type:'code',scope:'openid profile email',
      state,nonce,code_challenge_method:'S256',code_challenge:digest(verifier)}).toString();
    timeout=setTimeout(()=>cancel(),600000);
    launch(url.href,cancel);
    const code=await waiting;
    const res=await fetch(issuer+'/api/accounts/oauth/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      body:new URLSearchParams({client_id:client,grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:callback})});
    if(!res.ok)fail();
    return await validate((await res.json()).id_token,client,nonce,email);
  }catch{fail();}finally{clearTimeout(timeout);srv.close();srv.closeAllConnections();}
}
