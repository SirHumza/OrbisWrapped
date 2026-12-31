import {parseLedger,parseGoldHEN,mergeSources,buildWrapped,formatDuration,makeBackup,validateBackup,mapTitleNames} from "./core.js";
const $=id=>document.getElementById(id);
const state={ledger:[],goldhen:[],games:[],titleNames:new Map(),slide:0,stats:null,errors:[],demo:false};
const slides=["intro","hours","top","library","sessions","outro"];
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove("show"),3200);}
function showImport(){ $("welcome").classList.add("hidden"); $("story").classList.add("hidden"); $("workspace").classList.remove("hidden");}
function refresh(){
 state.games=mapTitleNames(mergeSources(state.ledger,state.goldhen),state.titleNames);
 state.stats=buildWrapped(state.games);
 $("generateBtn").disabled=!state.games.length;
 const bits=[];
 if(state.ledger.length) bits.push(`orbisRPC: ${state.ledger.length} titles`);
 if(state.goldhen.length) bits.push(`GoldHEN: ${state.goldhen.length} titles`);
 if(state.titleNames.size) bits.push(`app.db: ${state.titleNames.size} names`);
 $("importStatus").textContent=bits.length?bits.join(" · ")+ (state.errors.length?` · ${state.errors.length} rows skipped`:""):"No files imported yet.";
}
async function readFiles(files,parser,target){
 for(const file of files){try{const content=await file.text();const result=parser(content);state[target].push(...result.games);state.errors.push(...result.errors); }catch(e){toast(file.name+": "+e.message);}}
 refresh();
}
$("startImport").addEventListener("click",showImport);
$("backHome").addEventListener("click",()=>{$("workspace").classList.add("hidden");$("welcome").classList.remove("hidden");});
$("ledgerFiles").addEventListener("change",e=>readFiles(e.target.files,parseLedger,"ledger"));
$("goldhenFiles").addEventListener("change",e=>readFiles(e.target.files,parseGoldHEN,"goldhen"));
$("dbFile").addEventListener("change",async e=>{const file=e.target.files[0];if(!file)return;try{await loadDatabase(file);}catch(err){toast("Database import failed: "+err.message);}});
$("backupFile").addEventListener("change",async e=>{const file=e.target.files[0];if(!file)return;try{const data=validateBackup(JSON.parse(await file.text()));state.ledger=data;state.goldhen=[];refresh();toast("Backup restored.");}catch(err){toast(err.message);}});
async function loadDatabase(file){
 toast("Opening app.db locally…");
 const load=()=>new Promise((resolve,reject)=>{const s=document.createElement("script");s.src="https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/sql-wasm.js";s.onload=resolve;s.onerror=()=>reject(new Error("Could not load SQLite runtime. Check your connection."));document.head.append(s);});
 if(!window.initSqlJs) await load();
 const SQL=await window.initSqlJs({locateFile:f=>"https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/"+f});
 const db=new SQL.Database(new Uint8Array(await file.arrayBuffer()));
 const tables=db.exec("SELECT name FROM sqlite_master WHERE type='table'");
 const tableNames=(tables[0]?.values||[]).flat().map(String);
 const candidate=tableNames.find(n=>/tbl_appbrowse|appinfo|applications|app_metadata/i.test(n))||tableNames.find(n=>/app/i.test(n));
 if(!candidate) throw new Error("No recognizable application table found.");
 const safe=candidate.replace(/"/g,'""');
 const info=db.exec(`PRAGMA table_info("${safe}")`);
 const cols=(info[0]?.values||[]).map(r=>String(r[1]));
 const idCol=cols.find(c=>/contentid|titleid|title_id|content_id/i.test(c));
 const nameCol=cols.find(c=>/title|name|app_name/i.test(c));
 if(!idCol) throw new Error("Could not identify a title ID column in "+candidate+".");
 const q=c=>'"'+c.replace(/"/g,'""')+'"';
 const rows=db.exec(`SELECT ${q(idCol)},${nameCol?q(nameCol):q(idCol)} FROM "${safe}"`);
 for(const [id,name] of (rows[0]?.values||[])){if(id&&name)state.titleNames.set(String(id).toUpperCase(),String(name));}
 db.close();refresh();toast("Resolved "+state.titleNames.size+" title names from app.db.");
}
$("generateBtn").addEventListener("click",()=>renderStory(0));
function renderStory(index){
 state.slide=Math.max(0,Math.min(slides.length-1,index));
 const s=state.stats,top=s.top;
 const content={
 intro:`<div class="slide slide-intro"><div class="slide-kicker">YOUR PLAYSTATION STORY</div><div class="slide-big-word">THE<br><i>REPLAY.</i></div><div class="slide-sub">A history written one session at a time.</div><div class="slide-stamp">ORBIS WRAPPED <b>·</b> ALL-TIME</div><div class="slide-graphic"><div class="graphic-disc"></div><div class="graphic-ring"></div></div></div>`,
 hours:`<div class="slide slide-hours"><div class="slide-kicker">TIME WELL SPENT</div><div class="metric-number">${s.hours.toFixed(s.hours<10?1:0)}<span>h</span></div><h2>That's a lot of<br><i>loading screens.</i></h2><p class="slide-note">Across ${s.totalGames.toLocaleString()} games in your library, you logged ${formatDuration(s.totalSeconds)} of playtime.</p><div class="metric-foot"><span>PLAYTIME TOTAL</span><b>${formatDuration(s.totalSeconds)}</b></div></div>`,
 top:`<div class="slide slide-top"><div class="slide-kicker">THE ONE YOU KEPT COMING BACK TO</div><div class="top-rank">#01 <span>YOUR MOST PLAYED</span></div><h2>${esc(top?.name||"No title data")}</h2><div class="top-time">${formatDuration(top?.seconds||0)}</div><p class="slide-note">${top&&s.totalSeconds?((top.seconds/s.totalSeconds)*100).toFixed(1):"0"}% of your recorded playtime. Some games just stick.</p><div class="top-bar"><span style="width:${top&&s.totalSeconds?top.seconds/s.totalSeconds*100:0}%"></span></div><div class="title-id">${esc(top?.id||"")}</div></div>`,
 library:`<div class="slide slide-library"><div class="slide-kicker">THE ROTATION</div><h2>Your most<br><i>played titles.</i></h2><div class="leaderboard">${s.games.slice(0,5).map((g,i)=>`<div class="leader-row"><span class="leader-index">0${i+1}</span><div class="leader-info"><b>${esc(g.name)}</b><small>${esc(g.id)}</small></div><div class="leader-time">${formatDuration(g.seconds)}</div><div class="leader-track"><i style="width:${s.games[0]?.seconds?g.seconds/s.games[0].seconds*100:0}%"></i></div></div>`).join("")}</div></div>`,
 sessions:`<div class="slide slide-sessions"><div class="slide-kicker">THE HOURS ADD UP</div><div class="metric-number">${s.totalSessions.toLocaleString()}<span></span></div><h2>Times you<br><i>hit continue.</i></h2><p class="slide-note">Recorded sessions across your library. Session counts come from the available source data; no dates or timelines are fabricated.</p><div class="session-stats"><div><b>${s.totalGames}</b><span>GAMES PLAYED</span></div><div><b>${formatDuration(s.averageSeconds)}</b><span>AVG. PER GAME</span></div></div></div>`,
 outro:`<div class="slide slide-outro"><div class="slide-kicker">THAT WAS YOUR STORY</div><div class="outro-title">STILL<br><i>PLAYING.</i></div><div class="outro-rank">${s.rank}</div><p class="slide-note">Every hour has a story. Keep making them.</p><div class="outro-credit">ORBIS WRAPPED <span>×</span> SIRHUMZA</div></div>`
 }[slides[state.slide]];
 $("slideStage").innerHTML=content;
 $("storyProgress").style.width=((state.slide+1)/slides.length*100)+"%";
 $("slideCount").textContent=String(state.slide+1).padStart(2,"0")+" / "+String(slides.length).padStart(2,"0");
 $("prevSlide").disabled=state.slide===0;$("nextSlide").disabled=state.slide===slides.length-1;
 $("workspace").classList.add("hidden");$("welcome").classList.add("hidden");$("story").classList.remove("hidden");
}
$("prevSlide").addEventListener("click",()=>renderStory(state.slide-1));
$("nextSlide").addEventListener("click",()=>renderStory(state.slide+1));
$("editData").addEventListener("click",showImport);
$("slideStage").addEventListener("keydown",e=>{if(e.key==="ArrowRight")renderStory(state.slide+1);if(e.key==="ArrowLeft")renderStory(state.slide-1);});
$("downloadBackup").addEventListener("click",()=>download("orbis-wrapped-data.json",JSON.stringify(makeBackup({games:state.games}),null,2),"application/json"));
function download(name,data,type){const url=URL.createObjectURL(new Blob([data],{type}));const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
$("downloadPoster").addEventListener("click",()=>{
 const s=state.stats,c=document.createElement("canvas");c.width=1080;c.height=1350;const x=c.getContext("2d");
 const grad=x.createLinearGradient(0,0,1080,1350);grad.addColorStop(0,"#101a37");grad.addColorStop(.58,"#11101d");grad.addColorStop(1,"#e84b37");x.fillStyle=grad;x.fillRect(0,0,1080,1350);
 x.strokeStyle="rgba(255,255,255,.13)";x.lineWidth=2;for(let i=0;i<8;i++){x.beginPath();x.arc(850,220,100+i*55,0,Math.PI*2);x.stroke();}
 x.fillStyle="#aab5d1";x.font="500 24px monospace";x.fillText("PLAYSTATION 4  /  ALL-TIME",82,110);
 x.fillStyle="#fff";x.font="800 100px Arial";x.fillText("YOUR",82,285);x.fillText("REPLAY.",82,390);
 x.fillStyle="#d8e0f7";x.font="500 30px Arial";x.fillText("ORBIS WRAPPED",84,455);
 x.fillStyle="#fff";x.font="800 150px Arial";x.fillText(Math.round(s.hours).toLocaleString(),82,700);
 x.font="700 52px Arial";x.fillText("HOURS PLAYED",86,770);
 x.fillStyle="#ff8068";x.font="800 54px Arial";x.fillText((s.top?.name||"NO DATA").slice(0,24),82,940);
 x.fillStyle="#d8e0f7";x.font="500 30px Arial";x.fillText("YOUR MOST PLAYED TITLE",84,990);
 x.fillStyle="#fff";x.font="500 26px Arial";x.fillText(s.totalGames+" GAMES  ·  "+s.totalSessions+" SESSIONS",84,1175);
 x.fillStyle="rgba(255,255,255,.65)";x.font="500 22px Arial";x.fillText("MADE WITH ORBIS WRAPPED  /  SIRHUMZA",84,1270);
 download("orbis-wrapped-poster.png",c.toDataURL("image/png").split(",")[1] ? Uint8Array.from(atob(c.toDataURL("image/png").split(",")[1]),ch=>ch.charCodeAt(0)) : c.toDataURL("image/png"),"image/png");
});
$("demoBtn").addEventListener("click",()=>{state.demo=true;state.ledger=[{id:"CUSA00001",name:"Ghost of Tsushima",seconds:1843200,sessions:214,source:"orbisRPC"},{id:"CUSA00002",name:"Marvel's Spider-Man",seconds:972000,sessions:122,source:"orbisRPC"},{id:"CUSA00003",name:"Red Dead Redemption 2",seconds:756000,sessions:88,source:"orbisRPC"},{id:"CUSA00004",name:"GTA V",seconds:540000,sessions:75,source:"orbisRPC"},{id:"CUSA00005",name:"Sleeping Dogs",seconds:172800,sessions:28,source:"orbisRPC"}];refresh();renderStory(0);toast("Sample story loaded. Import your files to replace it.");});
$("resetBtn").addEventListener("click",()=>{if(!confirm("Clear all imported data from this page?"))return;state.ledger=[];state.goldhen=[];state.games=[];state.titleNames.clear();state.errors=[];state.demo=false;["ledgerFiles","goldhenFiles","dbFile","backupFile"].forEach(id=>$(id).value="");$("story").classList.add("hidden");$("workspace").classList.add("hidden");$("welcome").classList.remove("hidden");refresh();});
refresh();
