// Telegram + Web bot hosting panel (Node 24, no npm packages). Run as root on Linux.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ENV_FILE = path.join(__dirname, '.env');
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const TOKEN = process.env.BOT_TOKEN;
const OWNER = '7017159368';
const DEV = '—͞𝐑ꫝ֟፝ʜɪㅤᏴꫝ֟፝ʙ𝚈';
const OWNER_LINK = 'https://t.me/Rahi_106';
const PANEL_URL = process.env.PANEL_URL || '';
const PORT = Number(process.env.PANEL_PORT || 3000);
const DATA = process.env.DATA_DIR || '/root/panel-data';
const MAX_USERS = 8, MAX_RUNNING = 5, MAX_RAM_MB = 400, MAX_UPLOAD = 20 * 1024 * 1024;
const PLAN_DAYS = Number(process.env.PLAN_DAYS || 30), PLAN_GB = 2;
const VERSIONS = ['24', '23', '22', '20'];
const MAX_PANELS = 2; // panels per Telegram user
const CHANNEL = '-1004363368495', CHANNEL_LINK = 'https://t.me/Rahibotcummuntiy'; // new panels are announced here
// size in GB -> price in points
const PLANS = { 1: 100, 2: 200, 3: 400, 4: 600, 5: 800, 6: 1000, 7: 1200, 8: 1400, 9: 1600, 10: 1800 };
const gbOf = (name) => users[name]?.gb || PLAN_GB;

if (process.getuid() !== 0) { console.error('Run as root'); process.exit(1); }

// ---------- storage ----------
fs.mkdirSync(path.join(DATA, 'homes'), { recursive: true });
// users may pass through /root, but cannot read anything else in it
const top = path.dirname(DATA);
if (top === '/root') {
  for (const n of fs.readdirSync(top)) {
    const p = path.join(top, n);
    try { const s = fs.lstatSync(p); if (p !== DATA && !s.isSymbolicLink()) fs.chmodSync(p, s.mode & 0o700); } catch {}
  }
  fs.chmodSync(top, 0o711);
}
if (top !== '/root') { try { fs.chmodSync('/root', 0o700); } catch {} }
fs.chmodSync(DATA, 0o711);
fs.chmodSync(path.join(DATA, 'homes'), 0o711);

const DB = path.join(DATA, 'users.json');
let users = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB)) : {};
const save = () => fs.writeFileSync(DB, JSON.stringify(users, null, 2), { mode: 0o600 });
const home = (u) => path.join(DATA, 'homes', u);
for (const u of Object.values(users)) { u.exp ||= Date.now() + PLAN_DAYS * 864e5; u.node ||= '24'; }
save();
const expired = (n) => Date.now() > users[n].exp;
const day = (t) => new Date(t).toISOString().slice(0, 10);
function nodeBin(v) {
  if (process.versions.node.split('.')[0] === v) return path.dirname(process.execPath);
  const root = '/usr/local/n/versions/node';
  const found = fs.existsSync(root) && fs.readdirSync(root).find((d) => d.startsWith(v + '.'));
  if (!found) throw new Error(`Node ${v} is not installed, run bash setup.sh on the server`);
  return path.join(root, found, 'bin');
}

const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const verify = (pw, stored) =>
  crypto.timingSafeEqual(Buffer.from(hash(pw, stored.split(':')[0])), Buffer.from(stored));

function prepareHome(name) {
  const dir = home(name), { uid } = users[name];
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chownSync(dir, uid, uid);
  fs.chmodSync(dir, 0o700);
}

// ---------- everything touching user files runs AS that user ----------
const userEnv = (name) => ({ PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home(name), NODE_OPTIONS: '--max-old-space-size=160' });
function asUser(name, cmd, args, input) {
  return new Promise((resolve, reject) => {
    const { uid } = users[name];
    const c = spawn(cmd, args, { cwd: home(name), uid, gid: uid, env: userEnv(name), timeout: 60000 });
    const out = []; let size = 0, err = '';
    c.stdout.on('data', (d) => { size += d.length; if (size > MAX_UPLOAD) c.kill(); else out.push(d); });
    c.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    c.on('error', reject);
    c.stdin.on('error', () => {});
    c.on('close', (code) => code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(err || 'Failed')));
    c.stdin.end(input);
  });
}
const safePath = (f) => {
  const parts = String(f).split('/').filter((x) => x && x !== '.');
  if (!parts.length || String(f).length > 300 || parts.some((x) => x === '..' || /[\x00-\x1f]/.test(x))) throw new Error('Invalid file name');
  return './' + parts.join('/');
};
const usedMB = async (name) => parseInt(await asUser(name, 'du', ['-sm', '.']), 10);
const checkQuota = async (name) => { if (await usedMB(name) >= gbOf(name) * 1024) throw new Error(`${gbOf(name)}GB storage is full`); };
async function unzip(name, file) {
  await checkQuota(name);
  const dir = file.slice(0, file.lastIndexOf('/')) || '.';
  // a zip holding one top folder is unpacked without that folder
  await asUser(name, 'sh', ['-c', 't=$(mktemp -d ./.unzip.XXXXXX) && prlimit --fsize=104857600 -- unzip -qq -o "$1" -d "$t" || { rm -rf "$t"; exit 1; }; s="$t"; set -- "$t" "$2"; if [ "$(ls -A "$t" | wc -l)" = 1 ]; then one="$t/$(ls -A "$t")"; [ -d "$one" ] && s="$one"; fi; cp -a "$s/." "$2/"; rm -rf "$1"', 'sh', file, dir]);
}
function launch(name, main) {
  if (expired(name)) throw new Error('Expired');
  let pkg = false, entry = main;
  const dir = home(name);
  if (fs.existsSync(path.join(dir, 'package.json'))) {
    pkg = true;
    if (!entry) { try { entry = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'))).main; } catch {} }
  }
  const file = safePath(entry || 'index.js');
  const script = (pkg ? 'npm install --no-audit --no-fund || exit 1; ' : '') + 'exec node "$1"';
  start(name, 'sh', ['-c', script, 'sh', file]);
}

// ---------- processes ----------
const procs = {}; // name -> { child, log }
const logs = {};
const addLog = (name, d) => { logs[name] = ((logs[name] || '') + d).slice(-20000); };
const running = () => Object.keys(procs).length;

function procsOfUid(uid) {
  const list = [];
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const s = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      if (Number(s.match(/^Uid:\s+(\d+)/m)[1]) !== uid || /^State:\s+Z/m.test(s)) continue;
      const t = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ');
      list.push({ pid: Number(pid), ticks: Number(t[11]) + Number(t[12]), mb: Number((s.match(/^VmRSS:\s+(\d+)/m) || [0, 0])[1]) / 1024 });
    } catch {}
  }
  return list;
}
function stop(name) {
  if (!users[name]) return;
  for (const p of procsOfUid(users[name].uid)) { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
  delete procs[name];
}
function start(name, cmd, args) {
  if (procs[name]) throw new Error('Press Stop first');
  if (running() >= MAX_RUNNING) throw new Error('Server is full, try again later');
  const { uid } = users[name];
  const bin = nodeBin(users[name].node);
  logs[name] = `[Node ${users[name].node}]\n`;
  const env = userEnv(name);
  env.PATH = bin + ':' + env.PATH;
  const child = spawn('prlimit', ['--nproc=64', '--fsize=104857600', '--', cmd, ...args],
    { cwd: home(name), uid, gid: uid, env });
  procs[name] = { child, at: Date.now(), cpu: 0, mem: 0 };
  child.stdin.on('error', () => {});
  child.stdout.on('data', (d) => addLog(name, d));
  child.stderr.on('data', (d) => addLog(name, d));
  const done = (msg) => { addLog(name, msg); if (procs[name]?.child === child) stop(name); };
  child.on('error', (e) => done('\n' + e.message));
  child.on('exit', (code) => done(`\n[Stopped, code ${code}]\n`));
}
setInterval(() => {
  for (const name of Object.keys(procs)) {
    const list = procsOfUid(users[name].uid), r = procs[name];
    const mb = list.reduce((a, p) => a + p.mb, 0), ticks = list.reduce((a, p) => a + p.ticks, 0), now = Date.now();
    // Linux counts 100 ticks a second, so ticks per second is percent of one core
    if (r.last) r.cpu = Math.max(0, Math.round((ticks - r.ticks) * 1000 / (now - r.last)));
    Object.assign(r, { ticks, last: now, mem: Math.round(mb) });
    if (expired(name)) { stop(name); addLog(name, '\n[Expired]\n'); }
    else if (mb > MAX_RAM_MB) { stop(name); addLog(name, `\n[Stopped: RAM limit ${MAX_RAM_MB}MB exceeded]\n`); }
  }
}, 3000);

// ---------- web ----------
// whole-server traffic since boot, loopback excluded
function network() {
  let rx = 0, tx = 0;
  try {
    for (const line of fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
      const [dev, data] = line.split(':');
      if (!data || dev.trim() === 'lo') continue;
      const v = data.trim().split(/\s+/).map(Number);
      rx += v[0]; tx += v[8];
    }
  } catch {}
  return { rx, tx };
}
const sessions = new Map();
const fails = new Map();
const PAGE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>RAHI PANEL</title><link rel=icon href=/logo.jpg><style>
:root{color-scheme:dark;--bg:#050805;--c:#0b100b;--line:#2b4a2b;--a:#ffb000;--t:#c9f7c5;--m:#6f9a6f;--g:#3dfc8f;--red:#ff5f56}
*{box-sizing:border-box}[hidden]{display:none!important}
body{font-family:'DejaVu Sans Mono',ui-monospace,Menlo,Consolas,monospace;background:var(--bg);color:var(--t);margin:0 auto;padding:12px 12px 100px;max-width:640px}
input,button,select,textarea{font:inherit;color:var(--t);background:var(--c);border:1px solid var(--line);border-radius:4px;padding:11px}
button{cursor:pointer;font-weight:700}button:active{filter:brightness(1.4)}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--a);outline-offset:1px}
header{display:flex;align-items:center;gap:14px;flex-wrap:wrap}h2{margin:0;color:var(--a);font-size:19px}
#dot{border:1px solid var(--red);color:var(--red);border-radius:30px;padding:5px 12px;font-size:13px;font-weight:700}#dot.on{border-color:var(--g);color:var(--g)}
#who{color:var(--m);font-size:14px;margin:4px 0 14px}
.ctl{display:flex;margin-bottom:12px;border:1px solid var(--line);background:var(--c)}
.ctl button{flex:1;border:0;border-right:1px solid var(--line);border-radius:0;height:44px}.ctl button:last-child{border:0}
pre{background:#000;color:#7dff8a;border:1px solid var(--line);margin:0;height:46vh;overflow:auto;white-space:pre-wrap;word-break:break-all;padding:8px;font-size:13px}
#cmd{width:100%;border-top:0;margin-bottom:12px}
#stats{border:1px solid var(--line);background:var(--c)}
#stats div{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px;border-bottom:1px dashed var(--line);font-size:14px;color:var(--m)}
#stats div:last-child{border:0}#stats .k{color:var(--a);font-weight:700}#stats b{color:var(--t);margin-left:8px;text-align:right}
.wide{width:100%;border:0;margin-bottom:10px}.row{display:flex;gap:10px}
.main,#login button{flex:1;background:var(--a);border-color:var(--a);color:#000;padding:13px}
#files>div{display:flex;align-items:center;gap:12px;background:var(--c);border:1px solid var(--line);border-radius:4px;padding:13px;margin:6px 0;word-break:break-all}
input[type=checkbox]{width:20px;height:20px;margin:0;accent-color:var(--a);vertical-align:middle}
#files span{flex:1}#files button{border:0;background:none;padding:0 4px}
textarea{width:100%;height:55vh;margin-bottom:10px}select,#main{width:100%}
.card{background:var(--c);border:1px solid var(--line);padding:13px;margin-bottom:8px;color:var(--m);font-size:14px}.card b{display:block;color:var(--t);font-size:18px;word-break:break-all}
#sheet{position:fixed;left:12px;right:12px;bottom:90px;max-width:616px;margin:0 auto;z-index:3;background:var(--c);border:1px solid var(--a);border-radius:6px;padding:10px}
#sheet button{width:100%;margin:3px 0}#sheet p{text-align:center;color:var(--m);font-size:12px;margin:8px 0 0}
#bar{display:flex;gap:10px;position:sticky;bottom:88px;margin-top:10px}
nav{position:fixed;left:10px;right:10px;bottom:12px;max-width:620px;margin:0 auto;display:flex;background:var(--c);border:1px solid var(--line);border-radius:6px;z-index:2}
nav button{flex:1;border:0;background:none;color:var(--m);font-size:11px;padding:12px 0 10px}nav button.on{color:var(--a)}
nav svg{display:block;margin:0 auto 6px;width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.foot{color:#555;text-align:center;font-size:12px;margin-top:18px}
#login{max-width:400px;margin:0 auto;padding:16vh 20px 0;text-align:center}#login h1{font-size:30px;margin:0 0 36px}
#login label{display:block;text-align:left;color:#777;font-size:14px;margin-bottom:16px}#login input{display:block;width:100%;background:#000;margin-top:6px}
#login button{width:100%;margin-top:4px;padding:18px}#login a,#login p{display:block;color:#777;text-decoration:none;margin-top:26px;font-size:14px}
</style>
<div id=login><h1>Login to Continue</h1><label>USERNAME<input id=u autocapitalize=none autocomplete=username></label><label>PASSWORD<input id=p type=password autocomplete=current-password onkeydown="if(event.key=='Enter')login()"></label><button onclick=login()>Login</button><a href="${OWNER_LINK}" target=_blank rel=noopener>FORGOT PASSWORD?</a><p>RAHI Panel</p></div>
<div id=app hidden>
<header><h2>RAHI PANEL BOT</h2><span id=dot></span></header><div id=who></div><div id=sheet hidden></div>
<section id=Console><div class=ctl><button style="color:#4dfa6a" onclick=run()>▶ Start</button><button style="color:var(--a)" onclick=restart()>⟳ Restart</button><button style="color:var(--red)" onclick="act('/stop')">■ Stop</button></div>
<pre id=log></pre><input id=cmd placeholder="» Type a command..." onkeydown="if(event.key=='Enter')send()">
<div id=stats></div></section>
<section id=Files hidden><button class=wide onclick=mk()>Create Directory</button>
<div class=row><button class=main onclick="$('up').click()">Upload</button><button class=main onclick=newFile()>New File</button></div><input type=file id=up multiple hidden onchange=upload()>
<p><input type=checkbox onchange=selAll(this.checked) id=all> <span id=path></span></p><div id=files></div>
<div id=bar hidden><button class=main onclick="move([...sel])">Move</button><button class=main onclick="del([...sel])">Delete</button></div></section>
<section id=Edit hidden><p id=fn></p><textarea id=ed spellcheck=false></textarea><div class=row><button class=main onclick=saveF()>Save</button><button class=main onclick="go('Files')">Back</button></div></section>
<section id=Startup hidden><p>Node.js version</p><select id=ver onchange=setVer()><option>24<option>23<option>22<option>20</select><p>Main file</p><input id=main placeholder=index.js></section>
<section id=Account hidden><div id=acc></div></section>
<div class=foot>RAHI Panel © ${new Date().getFullYear()}<br>Developer: ${DEV}</div>
<nav></nav></div>
<script>
const $=id=>document.getElementById(id);const sel=new Set();let last='',cwd='',all=[];
async function api(p,opt={}){const r=await fetch(p,{...opt,headers:{'x-panel':'1'}});const t=await r.text();if(!r.ok){alert(t);throw new Error(t)}return t}
const e=encodeURIComponent;
const post=(p,d)=>api(p,{method:'POST',body:JSON.stringify(d||{})});
async function act(p,d){await post(p,d);show()}
async function login(){await post('/login',{u:$('u').value.trim(),p:$('p').value});show()}
function go(n){for(const x of document.querySelectorAll('section'))x.hidden=x.id!==n;$('sheet').hidden=true;
for(const b of document.querySelector('nav').children)b.className=b.dataset.n===(n==='Edit'?'Files':n)?'on':''}
function more(){const s=$('sheet');if(!s.hidden){s.hidden=true;return}
const out=document.createElement('button'),help=document.createElement('button'),close=document.createElement('button');
help.textContent='Contact owner';help.onclick=()=>window.open('${OWNER_LINK}','_blank','noopener');
out.textContent='Logout';out.onclick=()=>post('/logout').then(()=>location.reload());
close.textContent='Cancel';close.onclick=()=>s.hidden=true;s.replaceChildren(help,out,close);s.hidden=false}
for(const [n,i] of [['Console','<path d="M3 11l9-8 9 8M5 10v10h14V10"/>'],['Files','<path d="M3 6h6l2 2h10v11H3z"/>'],['Startup','<circle cx="12" cy="12" r="4"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>'],['Account','<circle cx="12" cy="8" r="4"/><path d="M4 21c1-5 4-7 8-7s7 2 8 7"/>'],['More','<path d="M4 6h16M4 12h16M4 18h16"/>']]){const b=document.createElement('button');b.dataset.n=n;b.innerHTML='<svg viewBox="0 0 24 24">'+i+'</svg>'+n;b.onclick=()=>n==='More'?more():go(n);document.querySelector('nav').append(b)}
go('Console');
function stats(list){$('stats').replaceChildren(...list.map(([k,note,v,hot])=>{const d=document.createElement('div'),a=document.createElement('span'),r=document.createElement('span'),b=document.createElement('b');if(hot)a.className='k';a.textContent=k;r.textContent=note;b.textContent=v;r.append(b);d.append(a,r);return d}))}
const mib=n=>(n/1048576).toFixed(2)+' MiB';
function cards(id,list){$(id).replaceChildren(...list.map(([k,v])=>{const d=document.createElement('div'),b=document.createElement('b');d.className='card';d.textContent=k;b.textContent=v;d.append(b);return d}))}
async function show(){const s=await (await fetch('/state')).json();if(!s)return;
$('login').hidden=true;$('app').hidden=false;$('dot').textContent=s.running?'● Online':'● Offline';$('dot').className=s.running?'on':'';
$('who').textContent=s.name+' • Node.js '+s.node;
const u=s.up,l=$('log'),end=l.scrollHeight-l.scrollTop-l.clientHeight<40;if(l.textContent!==s.log){l.textContent=s.log;if(end)l.scrollTop=l.scrollHeight}
stats([['CPU','of 100%',s.cpu+'%',1],['RAM',s.mem+' MB',Math.round(s.mem*100/s.ram)+'%',1],['Disk',s.used+' MB',Math.round(s.used*100/(s.gb*1024))+'%',1],['Uptime','',s.running?Math.floor(u/3600)+'h '+Math.floor(u/60)%60+'m '+u%60+'s':'Offline'],['Server Network In / Out','',mib(s.rx)+' / '+mib(s.tx)]]);
cards('acc',[['Username',s.name],['Valid till',s.till],['Storage',s.gb+' GB'],['Node.js',s.node],['Address',location.host]]);
if(document.activeElement!==$('ver'))$('ver').value=s.node;
const k=JSON.stringify(s.files);if(k===last)return;last=k;all=s.files;draw()}
const join=n=>cwd?cwd+'/'+n:n;
function draw(){for(const p of sel)if(!all.some(f=>f.p===p))sel.delete(p);
$('path').textContent='/ home / '+(cwd?cwd.split('/').join(' / ')+' /':'');
const list=all.filter(f=>f.p.slice(0,Math.max(0,f.p.lastIndexOf('/')))===cwd).sort((a,b)=>b.d-a.d||a.p.localeCompare(b.p));
const rows=list.map(f=>{const d=document.createElement('div'),c=document.createElement('input'),a=document.createElement('span'),m=document.createElement('button');
c.type='checkbox';c.value=f.p;c.checked=sel.has(f.p);c.onchange=()=>{c.checked?sel.add(f.p):sel.delete(f.p);$('bar').hidden=!sel.size};
a.textContent=(f.d?'📁 ':'📄 ')+f.p.split('/').pop();a.onclick=()=>f.d?open_(f.p):openF(f.p);
m.textContent='•••';m.onclick=()=>sheet(f);d.append(c,a,m);return d});
if(cwd){const d=document.createElement('div');d.textContent='📁 ..';d.onclick=()=>open_(cwd.split('/').slice(0,-1).join('/'));rows.unshift(d)}
$('files').replaceChildren(...rows);$('bar').hidden=!sel.size}
function open_(p){cwd=p;sel.clear();$('all').checked=false;draw()}
function sheet(f){const items=[['Rename',()=>rename(f.p)],['Move',()=>move([f.p])],['Delete',()=>del([f.p])]];
if(f.p.toLowerCase().endsWith('.zip'))items.unshift(['Unzip',()=>act('/unzip?f='+e(f.p))]);
if(!f.d)items.unshift(['Edit',()=>openF(f.p)]);items.push(['Cancel',()=>{}]);
$('sheet').replaceChildren(...items.map(([t,fn])=>{const b=document.createElement('button');b.textContent=t;b.onclick=()=>{$('sheet').hidden=true;fn()};return b}));$('sheet').hidden=false}
async function send(){await post('/input',{t:$('cmd').value});$('cmd').value='';show()}
async function restart(){await post('/stop');await run()}
function selAll(on){for(const c of $('files').querySelectorAll('input')){c.checked=on;c.onchange()}}
async function move(list){const to=prompt('Move to folder (. = main folder)','.');if(to!==null){await act('/move',{list,to});sel.clear();draw()}}
async function del(list){if(confirm('Delete '+list.length+' item(s)?')){await act('/delete',{list});sel.clear();draw()}}
async function rename(p){const n=prompt('New name',p.split('/').pop());if(n)await act('/rename',{from:p,name:n})}
async function mk(){const n=prompt('Folder name');if(n)await act('/mkdir?f='+e(join(n)))}
async function openF(p){$('ed').value=await api('/file?f='+e(p));$('fn').textContent=p;go('Edit')}
function newFile(){const n=prompt('File name');if(!n)return;if(all.some(f=>f.p===join(n)))return alert('Already exists');$('fn').textContent=join(n);$('ed').value='';go('Edit')}
async function saveF(){await api('/file?f='+e($('fn').textContent),{method:'PUT',body:$('ed').value});alert('Saved');show()}
async function upload(){for(const f of $('up').files){const p=join(f.name);await api('/file?f='+e(p),{method:'PUT',body:f});if(p.toLowerCase().endsWith('.zip')&&confirm('Unzip '+f.name+'?'))await post('/unzip?f='+e(p))}
$('up').value='';show()}
async function run(){await act('/run?f='+e($('main').value))}
async function setVer(){await act('/version',{v:$('ver').value})}
setInterval(()=>{if(!$('app').hidden)show()},3000);show();
</script>`;

const body = (req) => new Promise((res, rej) => {
  const parts = []; let n = 0;
  req.on('data', (d) => { n += d.length; if (n > MAX_UPLOAD) { rej(new Error('File is larger than 20MB')); req.destroy(); } else parts.push(d); });
  req.on('end', () => res(Buffer.concat(parts)));
  req.on('error', rej);
});

http.createServer(async (req, res) => {
  const send = (code, data, type = 'text/plain; charset=utf-8', extra = {}) => {
    res.writeHead(code, { 'content-type': type, 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', ...extra });
    res.end(data);
  };
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/logo.jpg') return send(200, fs.readFileSync(LOGO_FILE), 'image/jpeg');
    if (req.method === 'GET' && url.pathname === '/') return send(200, PAGE, 'text/html; charset=utf-8');
    if (req.method !== 'GET' && req.headers['x-panel'] !== '1') return send(403, 'no');
    if (url.pathname === '/login' && req.method === 'POST') {
      const { u, p } = JSON.parse(await body(req));
      const name = String(u).toLowerCase();
      const f = fails.get(name) || { n: 0, t: 0 };
      if (f.n >= 5 && Date.now() - f.t < 600000) return send(429, 'Try again after 10 minutes');
      const user = Object.hasOwn(users, name) ? users[name] : null;
      if (!user?.approved || expired(name) || !verify(String(p), user.pass)) {
        fails.set(name, { n: f.n + 1, t: Date.now() });
        return send(401, 'Wrong username/password, or not approved');
      }
      fails.delete(name);
      const sid = crypto.randomBytes(24).toString('hex');
      sessions.set(sid, name);
      return send(200, 'ok', undefined, { 'set-cookie': `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400` + (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '') });
    }
    const name = sessions.get((req.headers.cookie || '').match(/(?:^|; )sid=([a-f0-9]+)/)?.[1]);
    if (!name || !users[name] || expired(name)) return url.pathname === '/state' ? send(200, 'null') : send(401, 'Please log in');
    if (url.pathname === '/state') {
      const out = await asUser(name, 'find', ['.', '-mindepth', '1', '(', '(', '-name', 'node_modules', '-o', '-name', '.npm', ')', '-prune', '-printf', '%y %P\\0', ')', '-o', '-printf', '%y %P\\0']);
      const files = out.toString().split('\0').filter(Boolean).map((x) => ({ d: x[0] === 'd', p: x.slice(2) })).sort((a, b) => a.p.localeCompare(b.p));
      return send(200, JSON.stringify({ name, running: !!procs[name], up: procs[name] ? Math.floor((Date.now() - procs[name].at) / 1000) : 0, cpu: procs[name]?.cpu || 0, mem: procs[name]?.mem || 0, ram: MAX_RAM_MB, log: logs[name] || '', files, node: users[name].node, till: day(users[name].exp), used: await usedMB(name), gb: gbOf(name), ...network() }), 'application/json');
    }
    const f = url.searchParams.get('f') || '';
    if (req.method === 'POST') {
      if (url.pathname === '/stop') { stop(name); return send(200, 'ok'); }
      if (url.pathname === '/input') {
        const { t } = JSON.parse(await body(req));
        if (!procs[name]) throw new Error('Press Start first');
        procs[name].child.stdin.write(String(t).slice(0, 2000) + '\n'); addLog(name, '> ' + t + '\n');
        return send(200, 'ok');
      }
      if (url.pathname === '/logout') { for (const [k, n] of sessions) if (n === name) sessions.delete(k); return send(200, 'ok'); }
      if (url.pathname === '/run') { launch(name, f); return send(200, 'ok'); }
      if (url.pathname === '/version') {
        const { v } = JSON.parse(await body(req));
        if (!VERSIONS.includes(v)) throw new Error('Invalid version');
        nodeBin(v); users[name].node = v; save();
        return send(200, 'ok');
      }
      if (url.pathname === '/rename') {
        const { from, name: to } = JSON.parse(await body(req));
        if (String(to).includes('/')) throw new Error('Invalid file name');
        const a = safePath(from), b = safePath(path.posix.join(path.posix.dirname(a), String(to)));
        await asUser(name, 'sh', ['-c', '[ ! -e "$2" ] && mv -- "$1" "$2" || { echo "name already exists" >&2; exit 1; }', 'sh', a, b]);
        return send(200, 'ok');
      }
      if (url.pathname === '/mkdir') { await asUser(name, 'mkdir', ['-p', safePath(f)]); return send(200, 'ok'); }
      if (url.pathname === '/unzip') { await unzip(name, safePath(f)); return send(200, 'ok'); }
      if (url.pathname === '/delete' || url.pathname === '/move') {
        const { list, to } = JSON.parse(await body(req));
        // drop items already inside another selected folder
        const items = list.map(safePath).filter((p, _, all) => !all.some((q) => p.startsWith(q + '/')));
        if (url.pathname === '/delete') await asUser(name, 'rm', ['-rf', '--', ...items]);
        else {
          const dest = ['.', ''].includes(String(to).trim()) ? '.' : safePath(String(to).trim());
          await asUser(name, 'mkdir', ['-p', dest]);
          const moving = items.filter((p) => p !== dest && path.posix.dirname(p) !== path.posix.normalize(dest));
          if (moving.length) await asUser(name, 'mv', ['-f', '--', ...moving, dest + '/']);
        }
        return send(200, 'ok');
      }
    }
    if (url.pathname === '/file') {
      const file = safePath(f);
      if (req.method === 'GET') return send(200, await asUser(name, 'cat', [file]));
      if (req.method === 'PUT') { await checkQuota(name); await asUser(name, 'sh', ['-c', 'cat > "$1"', 'sh', file], await body(req)); return send(200, 'ok'); }
    }
    send(404, 'not found');
  } catch (e) { send(400, e.message.slice(0, 500)); }
}).listen(PORT, '0.0.0.0', () => console.log('Panel: port ' + PORT));

// ---------- Telegram ----------
const tg = async (method, data) => (await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(60000),
})).json();
const TRIAL_DAYS = 4, REF_PTS = 100, MAX_GIVE = 100_000_000;
const MDB = path.join(DATA, 'members.json');
const members = fs.existsSync(MDB) ? JSON.parse(fs.readFileSync(MDB)) : {};
const keep = () => fs.writeFileSync(MDB, JSON.stringify(members), { mode: 0o600 });
const steps = {};
let botName = '';
const btn = (text, callback_data, style) => ({ text, callback_data, ...(style && { style }) });
const back = [btn('⬅️ Back', 'menu')];

// one screen per chat: it is edited in place, every send and edit is a rich message
const screen = {};
const LOGO_FILE = path.join(__dirname, 'logo.jpg'), LOGO_ID = path.join(DATA, 'logo.id');
// the saved file_id is only reused while logo.jpg is unchanged, so replacing the picture uploads it again
const LOGO_HASH = fs.existsSync(LOGO_FILE) ? require('crypto').createHash('sha1').update(fs.readFileSync(LOGO_FILE)).digest('hex') : '';
const [savedHash, savedId] = fs.existsSync(LOGO_ID) ? fs.readFileSync(LOGO_ID, 'utf8').trim().split(' ') : [];
let LOGO = savedHash === LOGO_HASH ? savedId || '' : '';
// upload the logo to the owner once, then reuse Telegram's file_id (the owner must have pressed /start)
async function loadLogo() {
  if (LOGO || !fs.existsSync(LOGO_FILE)) return;
  const form = new FormData();
  form.set('chat_id', OWNER);
  form.set('caption', 'RAHI PANEL\nDeveloper: ' + DEV);
  form.set('photo', new Blob([fs.readFileSync(LOGO_FILE)]), 'logo.jpg');
  const r = await (await fetch(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, { method: 'POST', body: form })).json();
  if (!r.ok) return console.error('logo:', r.description);
  LOGO = r.result.photo.at(-1).file_id;
  fs.writeFileSync(LOGO_ID, LOGO_HASH + ' ' + LOGO);
}
const SMALL = 'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡxʏᴢ';
const fancy = (t) => String(t).replace(/[A-Za-z]+/g, (w) => String.fromCodePoint(0x1d400 + w[0].toUpperCase().charCodeAt(0) - 65) + [...w.slice(1).toLowerCase()].map((c) => SMALL[c.charCodeAt(0) - 97]).join(''));
async function ui(chat_id, title, { text = '', table = [], rows = [], fresh = false, photo = LOGO } = {}) {
  const blocks = [...(photo ? [{ type: 'photo', photo: { type: 'photo', media: photo } }] : []), { type: 'heading', size: 3, text: fancy(title) }];
  if (text) blocks.push({ type: 'paragraph', text });
  if (table.length) blocks.push({ type: 'table', is_bordered: true, is_striped: true,
    cells: table.map((r) => r.map((c) => ({ text: String(c), align: 'left', valign: 'middle' }))) });
  for (const buttons of rows) blocks.push({ type: 'buttons', align: 'center', buttons });
  blocks.push({ type: 'paragraph', text: 'Developer: ' + DEV });
  const rich_message = { blocks };
  const fail = (e) => ({ ok: false, description: e.message });
  if (!fresh && screen[chat_id]) {
    const r = await tg('editMessageText', { chat_id, message_id: screen[chat_id], rich_message }).catch(fail);
    if (r.ok || /not modified/.test(r.description)) return;
  }
  const r = await tg('sendRichMessage', { chat_id, rich_message }).catch(fail);
  if (!r.ok) {
    console.error('rich:', r.description);
    // the menu still has to arrive if Telegram cannot load the picture
    return photo ? ui(chat_id, title, { text, table, rows, fresh, photo: '' }) : false;
  }
  if (!fresh) screen[chat_id] = r.result.message_id;
  return true;
}
const say = (chat_id, text) => ui(chat_id, 'RAHI PANEL', { text, rows: [back] });

const member = (id) => members[id] ||= { refs: 0, used: 0, trial: false, history: [] };
const note = (id, t) => { const h = member(id).history; h.push(`${day(Date.now())} ${t}`); h.splice(0, h.length - 10); keep(); };
const panelsOf = (id) => Object.keys(users).filter((n) => users[n].tg === id);
const points = (id) => member(id).pts ??= Math.max(0, member(id).refs - member(id).used) * REF_PTS;
// mode 'free' is the one-time Free Time, 'paid' costs points; the owner never pays
const offer = (id, mode, gb) => id === OWNER ? PLAN_DAYS : mode === 'free' ? (member(id).trial ? 0 : TRIAL_DAYS) : points(id) >= PLANS[gb] ? PLAN_DAYS : 0;
const full = () => Object.keys(users).filter((n) => !expired(n)).length >= MAX_USERS;
function consume(id, mode, gb) {
  if (id === OWNER) return;
  if (mode === 'free') member(id).trial = true; else member(id).pts = points(id) - PLANS[gb];
  keep();
}
const inviteLink = (id) => `https://t.me/${botName}?start=ref${id}`;

const menu = (chat, id, first = '') => ui(chat, 'RAHI PANEL', {
  text: `Hi ${first} 👋\nPick an option below`,
  table: [['💰 Balance', id === OWNER ? 'Unlimited' : `${points(id)} pts`], ['🖥 Panels', `${panelsOf(id).length} / ${MAX_PANELS}`], ['👑 Plan', id === OWNER ? 'Owner (Free)' : panelsOf(id).map((n) => `${gbOf(n)} GB`).join(' + ') || '1-10 GB'], ['📡 Status', 'Online']],
  rows: [[btn('🖥 Create Panel', 'create', 'success'), btn('My Panels', 'my', 'primary')],
    [btn(`🎁 Free Trial (${TRIAL_DAYS} Days)`, 'free', 'success')],
    ...(id === OWNER ? [[btn('➕ Give Points', 'give', 'success')]] : []),
    [btn('Balance', 'balance', 'primary'), btn('👑 VIP', 'vip', 'primary')],
    [btn('Invite & Earn', 'invite', 'primary')],
    [btn('🖥 Buy VPS', 'vps', 'primary'), btn('Buy ADP', 'adp', 'primary')],
    [btn('History', 'history', 'primary'), btn('🆘 Support', 'support', 'primary')],
    [btn('More Features', 'more', 'primary')]],
});

const invite = (chat, id, text = '') => ui(chat, '🎁 Invite & Earn', {
  text: `${text}${REF_PTS} pts per referral. Servers from ${PLANS[1]} pts (${PLAN_DAYS} days).\n\n${inviteLink(id)}`,
  table: [['Total refer', member(id).refs], ['Balance', `${points(id)} pts`]],
  rows: [[{ text: 'Copy Link', copy_text: { text: inviteLink(id) } }, { text: 'Share', url: 'https://t.me/share/url?url=' + encodeURIComponent(inviteLink(id)) }], back],
});

function card(chat, name, pass) {
  const u = users[name];
  const versions = VERSIONS.filter((v) => { try { return !!nodeBin(v); } catch { return false; } });
  const copy = [{ text: '👤 Copy Username', copy_text: { text: name } }];
  if (pass) copy.unshift({ text: '🔑 Copy Password', copy_text: { text: pass.slice(0, 256) } });
  return ui(chat, '✅ PANEL CREATED', {
    table: [['URL', PANEL_URL || '-'], ['Username', name], ...(pass ? [['Password', pass]] : []), ['Valid till', day(u.exp)],
      ['Storage', `${gbOf(name)} GB`], ['RAM', `${MAX_RAM_MB} MB`], ['Node.js', versions.join(', ')]],
    text: '⚠️ Copy your password now and never share it.',
    rows: [copy, ...(PANEL_URL.startsWith('http') ? [[{ text: '🌐 Visit Panel', url: PANEL_URL }]] : []), back],
  });
}

const nav = [[btn('❌ Cancel', 'menu', 'danger')], back];
const chooseType = (chat, id) => {
  if (panelsOf(id).length >= MAX_PANELS) return myPanel(chat, id);
  return ui(chat, '🖥 CREATE YOUR PANEL', { text: 'Step 1: Choose your type', rows: [[btn('🟢 NodeJS Panel', 'node', 'primary')], ...nav] });
};
const chooseSize = (chat, id, target = '') => {
  const buttons = Object.entries(PLANS).map(([gb, pts]) => btn(`${gb} GB · ${pts} pts`, 'gb' + gb + (target && ':' + target), 'primary'));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  return ui(chat, '🟢 NODEJS PANEL', {
    text: `Step 2: Choose size\n${id === OWNER ? 'Free for owner' : `Your balance: ${points(id)} pts`}`,
    rows: [...rows, [btn('❌ Cancel', 'menu', 'danger'), btn('⬅️ Back', target ? 'my' : 'create')]],
  });
};
const refuse = (chat, id, mode, gb) => ui(chat, '❌ Cancelled', {
  text: mode === 'free' ? 'You have already used your Free Trial.' : `Not enough points.\n${gb} GB needs ${PLANS[gb]} pts, you have ${points(id)} pts.`,
  rows: [[btn('Invite & Earn', 'invite', 'primary')], [btn('❌ Cancel', 'menu', 'danger'), btn('⬅️ Back', 'node')]],
});

async function beginCreate(chat, id, mode = 'paid', gb = PLAN_GB, target = '') {
  const mine = panelsOf(id);
  // Free Trial with no free slot renews an expired panel instead
  if (!target && mode === 'free' && mine.length >= MAX_PANELS) target = mine.find(expired) || '';
  if (target && !(mine.includes(target) && expired(target))) return myPanel(chat, id);
  if (!target && mine.length >= MAX_PANELS) return myPanel(chat, id);
  const days = offer(id, mode, gb);
  if (!days) return refuse(chat, id, mode, gb);
  if (full()) return say(chat, 'The server is full now, try again later');
  if (target) {
    Object.assign(users[target], { exp: Date.now() + days * 864e5, paid: id === OWNER || mode === 'free' ? 0 : PLANS[gb], mode, gb });
    consume(id, mode, gb); save(); note(id, `renewed ${target} ${gb}GB, ${days} days`);
    return card(chat, target);
  }
  steps[id] = { step: 'user', mode, gb };
  return ui(chat, 'STEP 3: Username', { text: `${gb} GB · Validity: ${days} days\nSend a username (3-16 letters or numbers, starting with a letter)`, rows: nav });
}

// only the ends stay visible; the number of stars does not give away the length
const mask = (v, keep) => String(v).slice(0, keep) + '****' + String(v).slice(-keep);
async function announce(id, name, pass, gb, days) {
  const tgName = members[id]?.username;
  const ok = await ui(CHANNEL, '✅ PANEL CREATED SUCCESSFULLY', {
    fresh: true,
    table: [['👤 User', tgName ? '@' + mask(tgName, 2) : '-'], ['🆔 ID', mask(id, 2)], ['🔤 Username', mask(name, 1)], ['🔑 Password', mask(pass, 1)],
      ['📦 Plan', `${gb} GB · ${days} days`], ['🖥 Type', 'NODEJS'], ['🕒 Time', new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata' })]],
    rows: botName ? [[{ text: '🖥 Create Your Panel', url: `https://t.me/${botName}` }]] : [],
  });
  if (!ok) await ui(OWNER, '⚠️ Channel post failed', { fresh: true, text: `Make the bot a channel admin (Post Messages).\n${CHANNEL_LINK}` });
}

async function finishCreate(chat, id, name, pass, mode = 'paid', gb = PLAN_GB) {
  const days = offer(id, mode, gb);
  if (panelsOf(id).length >= MAX_PANELS || !days || full()) return beginCreate(chat, id, mode, gb);
  if (Object.hasOwn(users, name)) return say(chat, 'This username is taken, press Create Panel again');
  const uid = Math.max(20000, ...Object.values(users).map((u) => u.uid)) + 1;
  users[name] = { tg: id, uid, pass: hash(pass), approved: true, exp: Date.now() + days * 864e5, node: '24', paid: id === OWNER || mode === 'free' ? 0 : PLANS[gb], mode, gb };
  prepareHome(name); save(); consume(id, mode, gb); note(id, `created ${name} (${gb}GB, ${days} days)`);
  await card(chat, name, pass);
  await announce(id, name, pass, gb, days).catch((e) => console.error('channel:', e.message));
  if (id !== OWNER) await ui(OWNER, 'New panel', { fresh: true, text: `${name} (ID ${id})\nTo delete: /remove ${name}` });
}

function myPanel(chat, id) {
  const mine = panelsOf(id);
  const create = [btn('🖥 Create Panel', 'create', 'success')];
  if (!mine.length) return ui(chat, 'My Panels', { text: 'You have no panels', rows: [create, back] });
  return ui(chat, `My Panels (${mine.length} / ${MAX_PANELS})`, {
    table: [['Username', 'GB', 'Status', 'Valid till'], ...mine.map((n) => [n, gbOf(n), expired(n) ? 'Expired' : procs[n] ? '🟢 Running' : '🔴 Stopped', day(users[n].exp)])],
    rows: [
      ...mine.map((n) => [{ text: `👤 ${n}`, copy_text: { text: n } }, ...(expired(n) ? [btn('♻️ Renew', 'renew:' + n, 'success')] : []), btn('🗑 Delete', 'del:' + n, 'danger')]),
      ...(mine.length < MAX_PANELS ? [create] : []),
      back,
    ],
  });
}
const askDelete = (chat, id, n) => panelsOf(id).includes(n)
  ? ui(chat, '🗑 Delete', { text: `${n} panel and all its files will be deleted. Are you sure?`, rows: [[btn('Yes, delete', 'delyes:' + n, 'danger'), btn('No', 'my')]] })
  : myPanel(chat, id);

const pages = {
  balance: (chat, id) => ui(chat, 'Balance', { table: [['Balance', `${points(id)} pts`], ['Total refer', member(id).refs], ['Per referral', `${REF_PTS} pts`], ['Server price', `${PLANS[1]}-${PLANS[10]} pts`], ['Free Time', member(id).trial ? 'Used' : 'Available']], rows: [[btn('Invite & Earn', 'invite', 'primary')], back] }),
  vip: (chat) => contact(chat, '👑 VIP', 'Contact the owner for VIP plans.'),
  vps: (chat) => contact(chat, '🖥 Buy VPS', 'Contact the owner to buy a VPS.'),
  adp: (chat) => contact(chat, 'Buy ADP', 'Contact the owner to buy ADP.'),
  support: (chat) => contact(chat, '🆘 Support', 'Message us about any problem.'),
  history: (chat, id) => ui(chat, 'History', { text: member(id).history.join('\n') || 'Nothing yet', rows: [back] }),
  more: (chat) => ui(chat, 'More Features', { rows: [[btn('🖥 My Panel', 'my', 'primary'), btn('❓ Help', 'help', 'primary')], back] }),
  help: (chat) => say(chat, `1. Create Panel → NodeJS → 1-10 GB (max ${MAX_PANELS} panels)\n2. Send a username and password\n3. Log in from Visit Panel\n\nFree Time: ${TRIAL_DAYS} days, once. After that ${PLANS[1]}-${PLANS[10]} pts = ${PLAN_DAYS} days.`),
  invite, my: myPanel, create: chooseType, node: chooseSize, free: (chat, id) => beginCreate(chat, id, 'free'),
  give: (chat, id) => { if (id !== OWNER) return; steps[id] = { step: 'give' }; return ui(chat, '➕ Give Points', { text: `Type: @username 200\nMaximum ${MAX_GIVE} pts at once`, rows: nav }); },
};
function contact(chat, title, text) {
  return ui(chat, title, { text, rows: [[{ text: '💬 Contact Owner', url: OWNER_LINK }], back] });
}

async function givePoints(chat, who, amount) {
  const key = String(who || '').replace(/^@/, '').toLowerCase(), n = Number(amount);
  const to = members[key] ? key : Object.keys(members).find((k) => members[k].username === key);
  const fail = (text) => ui(chat, '❌ Cancelled', { text, rows: [back] });
  if (!Number.isInteger(n) || n < 1 || n > MAX_GIVE) return fail(`Enter 1 to ${MAX_GIVE} pts`);
  if (!to) return fail('Username not found. They must send /start to the bot first.');
  member(to).pts = points(to) + n; note(to, `owner gave ${n} pts`);
  await ui(to, '🎁 You received points', { fresh: true, text: `+${n} pts\nBalance: ${points(to)} pts`, rows: [back] });
  return ui(chat, '✅ Sent', { text: `${who} +${n} pts\nTheir balance: ${points(to)} pts`, rows: [back] });
}
function status(chat) {
  const names = Object.keys(users);
  const table = [['Panel', 'Telegram', 'GB', 'PTS'], ...names.map((n) => {
    const u = users[n], tgName = members[u.tg]?.username;
    const cost = u.tg === OWNER ? 'Owner' : u.mode === 'free' ? 'Free' : u.paid ?? '-';
    return [`${procs[n] ? '🟢' : expired(n) ? '⌛' : '🔴'} ${n}`, tgName ? '@' + tgName : u.tg, gbOf(n), cost];
  })];
  return ui(chat, '📊 Status', { fresh: true, table: names.length ? table : [],
    text: `Total panels: ${names.length} | Total GB: ${names.reduce((a, n) => a + gbOf(n), 0)} | PTS spent: ${names.reduce((a, n) => a + (users[n].paid || 0), 0)} | Bot users: ${Object.keys(members).length}` });
}
async function ping(chat) {
  const t = Date.now();
  await tg('getMe', {});
  const s = Math.floor(process.uptime());
  const caption = `RAHI PANEL\n🏓 Pong!\nSpeed: ${Date.now() - t} ms\nUptime: ${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m ${s % 60}s\nDeveloper: ${DEV}`;
  const r = await tg('sendPhoto', { chat_id: chat, photo: LOGO, caption });
  if (!r.ok) await tg('sendMessage', { chat_id: chat, text: caption });
}

// /sms: reply to any message, put /sms in a photo/video caption, or write /sms <text>
let broadcasting = false;
async function broadcast(m) {
  const chat = m.chat.id, raw = m.text ?? m.caption ?? '';
  const skip = raw.match(/^\/sms(@\w+)?\s*/i)[0].length, rest = raw.slice(skip);
  const entities = (m.entities || m.caption_entities || []).filter((e) => e.offset >= skip).map((e) => ({ ...e, offset: e.offset - skip }));
  const reply = (text) => tg('sendMessage', { chat_id: chat, text });
  let method, data;
  if (m.reply_to_message) [method, data] = ['copyMessage', { from_chat_id: chat, message_id: m.reply_to_message.message_id }];
  else if (!m.text) [method, data] = ['copyMessage', { from_chat_id: chat, message_id: m.message_id, caption: rest, caption_entities: entities }];
  else if (rest) [method, data] = ['sendMessage', { text: rest, entities }];
  else return reply('Reply to the message you want to send with /sms, or type: /sms your text');
  return sendAll(chat, method, data);
}
async function sendAll(chat, method, data) {
  const reply = (text) => tg('sendMessage', { chat_id: chat, text });
  if (broadcasting) return reply('The previous broadcast is still running, try again when it finishes');
  const list = Object.keys(members).filter((k) => k !== OWNER);
  broadcasting = true;
  await reply(`📤 ${list.length} users, sending...`);
  // not awaited, so the bot keeps answering others while this runs
  (async () => {
    let sent = 0, failed = 0;
    for (const to of list) {
      let r;
      for (let i = 0; i < 3; i++) {
        r = await tg(method, { chat_id: to, ...data }).catch((e) => ({ ok: false, description: e.message }));
        if (r.ok || !r.parameters?.retry_after) break;
        await new Promise((s) => setTimeout(s, r.parameters.retry_after * 1000));
      }
      r.ok ? sent++ : failed++;
      await new Promise((s) => setTimeout(s, 50));
    }
    await reply(`✅ Broadcast finished\nDelivered: ${sent}\nFailed (bot blocked etc.): ${failed}`);
  })().catch((e) => console.error('send:', e.message)).finally(() => { broadcasting = false; });
}

// /pts <amount>: the same points for everyone who has started the bot
async function giveAll(chat, amount) {
  const n = Number(amount);
  const reply = (text) => tg('sendMessage', { chat_id: chat, text });
  if (!Number.isInteger(n) || n < 1 || n > MAX_GIVE) return reply(`Type: /pts 1000 (1 to ${MAX_GIVE})`);
  if (broadcasting) return reply('The previous broadcast is still running, try again when it finishes');
  for (const id of Object.keys(members)) {
    if (id === OWNER) continue;
    members[id].pts = points(id) + n;
    (members[id].history ||= []).push(`${day(Date.now())} gift +${n} pts`);
    members[id].history.splice(0, members[id].history.length - 10);
  }
  keep();
  return sendAll(chat, 'sendRichMessage', { rich_message: { blocks: [
    ...(LOGO ? [{ type: 'photo', photo: { type: 'photo', media: LOGO } }] : []),
    { type: 'heading', size: 3, text: fancy('🎁 You received points') },
    { type: 'paragraph', text: `+${n} pts added to your balance.\nSend /start to check.` },
    { type: 'paragraph', text: 'Developer: ' + DEV },
  ] } });
}

async function onMessage(m) {
  if (m.chat.type !== 'private') return;
  if (/^\/sms(@\w+)?(\s|$)/i.test(m.text ?? m.caption ?? '')) {
    if (String(m.from.id) === OWNER) return broadcast(m);
    return tg('sendMessage', { chat_id: m.chat.id, text: 'Only the owner can use this.' });
  }
  if (!m.text) return;
  const id = String(m.from.id), chat = m.chat.id, text = m.text.trim();
  const [cmd, a, b] = text.split(/\s+/);
  const isNew = !members[id] && !panelsOf(id).length;
  member(id).username = String(m.from.username || '').toLowerCase(); points(id); keep();
  if (/^\/ping(@\w+)?$/i.test(cmd)) return ping(chat);
  if (cmd === '/start') {
    delete steps[id];
    delete screen[chat];
    const ref = a?.match(/^ref(\d+)$/)?.[1];
    if (isNew && ref && ref !== id && members[ref]) {
      members[ref].pts = points(ref) + REF_PTS; members[ref].refs++; note(ref, `new refer +${REF_PTS} pts`);
      await ui(ref, '🎉 New referral', { fresh: true, text: `Your friend joined\n+${REF_PTS} pts\nBalance: ${points(ref)} pts`, rows: [back] });
    }
    return menu(chat, id, m.from.first_name);
  }
  if (cmd === '/create' && a) {
    await tg('deleteMessage', { chat_id: chat, message_id: m.message_id }).catch(() => {});
    const name = a.toLowerCase();
    if (!/^[a-z][a-z0-9]{2,15}$/.test(name) || !b || b.length < 8) return say(chat, 'Username 3-16 characters, password at least 8');
    return finishCreate(chat, id, name, b);
  }
  if (id === OWNER) {
    if (cmd === '/give') return givePoints(chat, a, b);
    if (cmd === '/pts') return giveAll(chat, a);
    if (cmd === '/approve' && Object.hasOwn(users, a)) { users[a].approved = true; save(); return say(chat, 'Done'); }
    if (cmd === '/remove' && Object.hasOwn(users, a)) return say(chat, remove(a));
    if (cmd === '/users') return say(chat, Object.entries(users).map(([n, u]) => `${n} ${day(u.exp)} ${procs[n] ? '🟢' : ''}`).join('\n') || 'No users');
  }
  const s = steps[id];
  const drop = () => tg('deleteMessage', { chat_id: chat, message_id: m.message_id }).catch(() => {});
  if (s && !text.startsWith('/')) {
    await drop();
    if (s.step === 'give') { delete steps[id]; return givePoints(chat, a ? cmd : '', a); }
    if (s.step === 'user') {
      const name = text.toLowerCase();
      if (!/^[a-z][a-z0-9]{2,15}$/.test(name) || Object.hasOwn(users, name)) return ui(chat, 'STEP 3: Username', { text: 'This username cannot be used, send another', rows: nav });
      steps[id] = { step: 'pass', name, mode: s.mode, gb: s.gb };
      return ui(chat, 'STEP 4: Password', { text: 'Send a password (at least 8 characters, no spaces)', rows: [[btn('🎲 Random', 'random', 'primary'), btn('❌ Cancel', 'menu', 'danger')], back] });
    }
    if (text.length < 8 || /\s/.test(text)) return ui(chat, 'STEP 4: Password', { text: 'At least 8 characters without spaces, send again', rows: nav });
    delete steps[id];
    return finishCreate(chat, id, s.name, text, s.mode, s.gb);
  }
  if (cmd?.toLowerCase() === '/status') return id === OWNER ? status(chat) : ui(chat, '❌ Cancelled', { fresh: true, text: 'Only the owner can use this.' });
  if (cmd === '/delete') return myPanel(chat, id);
  if (cmd === '/create') return chooseType(chat, id);
  return menu(chat, id, m.from.first_name);
}

async function onCallback(q) {
  await tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
  const id = String(q.from.id), chat = q.message?.chat.id ?? q.from.id;
  if (q.message && q.message.chat.type !== 'private') return;
  if (q.message) screen[chat] = q.message.message_id;
  if (q.data === 'random') {
    const s = steps[id];
    if (s?.step !== 'pass') return;
    delete steps[id];
    return finishCreate(chat, id, s.name, crypto.randomBytes(6).toString('hex'), s.mode, s.gb);
  }
  delete steps[id];
  // button data with a panel name: "renew:name", "del:name", "delyes:name", "gb5", "gb5:name"
  const [action, target = ''] = String(q.data).split(':');
  const size = action.match(/^gb(\d+)$/)?.[1];
  if (size && PLANS[size]) return beginCreate(chat, id, 'paid', Number(size), target);
  const owned = panelsOf(id).includes(target);
  if (action === 'renew' && owned) return chooseSize(chat, id, target);
  if (action === 'del') return askDelete(chat, id, target);
  if (action === 'delyes' && owned) { remove(target); note(id, `deleted ${target}`); return myPanel(chat, id); }
  if (Object.hasOwn(pages, q.data)) return pages[q.data](chat, id);
  return menu(chat, id, q.from.first_name);
}
function remove(name) {
  stop(name);
  fs.rmSync(home(name), { recursive: true, force: true });
  delete users[name]; delete logs[name]; save();
  for (const [sid, n] of sessions) if (n === name) sessions.delete(sid);
  return 'Deleted';
}

(async () => {
  if (!TOKEN) return console.log('BOT_TOKEN missing, only the web panel is running');
  let offset = 0;
  for (;;) {
    try {
      botName ||= (await tg('getMe', {})).result?.username || '';
      await loadLogo().catch((e) => console.error('logo:', e.message));
      const r = await tg('getUpdates', { offset, timeout: 30 });
      if (!r.ok) throw new Error(r.description);
      for (const up of r.result) {
        offset = up.update_id + 1;
        if (up.message) await onMessage(up.message).catch((e) => console.error(e.message));
        if (up.callback_query) await onCallback(up.callback_query).catch((e) => console.error(e.message));
      }
    } catch (e) { console.error('Telegram:', e.message); await new Promise((s) => setTimeout(s, 5000)); }
  }
})();
