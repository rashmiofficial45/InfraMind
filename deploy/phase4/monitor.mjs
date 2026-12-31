// Consume trusted, timestamped operator telemetry. Never fabricate an idle sample.
import fs from 'node:fs';
import readline from 'node:readline';
import {spawnSync} from 'node:child_process';
const file=process.env.RC_MONITOR_FILE;
if(!file||!process.env.RC_SSH_CONTROL)throw Error('Missing isolated monitor file or SSH control path');
const start=Date.now();
let previous,armed=false,last=0;
function status(safe){
  fs.writeFileSync(file+'.next',JSON.stringify({safe,at:Date.now(),productionActive:previous?.productionActive,queue:previous?.queue}),{mode:0o600});
  fs.renameSync(file+'.next',file);
}
function abort(){
  status(false);
  if(armed)spawnSync('ssh',['-S',process.env.RC_SSH_CONTROL,'-o','ProxyCommand=false','-o','BatchMode=yes','oracle-vps','cd /run/inframind-rc4 && sudo -n docker compose --env-file stage.env -p inframind-rc4 -f stage.yaml stop -t 10 rc4-app'],{timeout:15000,stdio:'ignore'});
  process.exit(1);
}
status(false);
for(const sig of ['SIGTERM','SIGINT','SIGHUP'])process.on(sig,abort);
setInterval(()=>{if(Date.now()-(last||start)>5000 || Date.now()-start>=1200000)abort()},500);
for await(const line of readline.createInterface({input:process.stdin})){
  let s;try{s=JSON.parse(line)}catch{abort()}
  const keys=['at','availableMiB','freeGiB','oom','oomKills','restarts','psiSome10','psiFull10','productionActive','queue','latencyRatio','appMiB','ollamaMiB','periods','throttled'];
  if(!s || keys.some(k=>!Number.isFinite(s[k])||s[k]<0)||s.healthy!==true||s.sameContainers!==true||
    s.resident!==true||s.at<=last||Date.now()-s.at>3000||s.at>Date.now()||
    s.availableMiB<2560||s.freeGiB<15||s.psiSome10>0.5||s.psiFull10>0||s.productionActive||s.queue||
    s.latencyRatio>1.2||s.appMiB>288||s.ollamaMiB>6348||
    (previous&&['oom','oomKills','restarts'].some(k=>previous[k]!==s[k])))abort();
  if(previous){
    const total=s.periods-previous.periods, throttled=s.throttled-previous.throttled;
    if(total<0||throttled<0||throttled>total)abort();
    console.log(JSON.stringify({at:s.at,throttledFraction:total?throttled/total:null}));
  }
  last=s.at;previous=s;
  armed=Date.now()-start>=300000;
  status(armed);
}
abort();
