// Validated against browser import fixtures and Node's built-in test runner.
/* Orbis Wrapped data engine — browser-safe, dependency-free. */
export const VERSION = 1;
const clean = value => String(value ?? "").replace(/[\u0000-\u001f]/g, " ").trim();
const numeric = value => {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : 0;
  const s = String(value ?? "").trim();
  if (!s) return 0;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Math.max(0, Number(s));
  const m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
  if (m) return m[3] === undefined ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return 0;
};
export function parseLedger(text) {
  const games = new Map(), errors = [];
  String(text ?? "").split(/\r?\n/).forEach((line, i) => {
    const raw = line.trim();
    if (!raw || raw.startsWith("#")) return;
    const match = raw.match(/^([A-Z0-9]{9,12})\s+(.+?)\s+(\d+(?:\.\d+)?)\s*$/i);
    if (!match) { errors.push({line:i+1,reason:"Unrecognized ledger row"}); return; }
    const [, id, name, secondsText] = match;
    const seconds = Number(secondsText);
    if (!Number.isFinite(seconds) || seconds < 0) { errors.push({line:i+1,reason:"Invalid seconds"}); return; }
    const key = id.toUpperCase();
    const item = games.get(key) || {id:key,name:clean(name),seconds:0,sessions:0,source:"orbisRPC"};
    item.seconds += seconds; item.sessions += 1;
    if (!item.name || item.name === key) item.name = clean(name);
    games.set(key,item);
  });
  return {games:[...games.values()],errors,rows:String(text ?? "").split(/\r?\n/).length-errors.length};
}
function parseIni(text) {
  const sections=[]; let current=null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line=raw.trim(); if (!line || /^[;#]/.test(line)) continue;
    const section=line.match(/^\[([^\]]+)\]$/);
    if (section) { current={id:section[1].trim().toUpperCase(),values:{}}; sections.push(current); continue; }
    const kv=line.match(/^([^=:#]+)\s*[=:]\s*(.*?)\s*$/);
    if (kv && current) current.values[kv[1].trim().toLowerCase()]=kv[2].trim().replace(/^["']|["']$/g,"");
  }
  return sections;
}
function normalizeGoldhenItem(id, obj) {
  const values=Object.fromEntries(Object.entries(obj || {}).map(([k,v])=>[String(k).toLowerCase().replace(/[^a-z0-9]/g,""),v]));
  const seconds=numeric(values.timeplayed ?? values.playtime ?? values.secondsplayed ?? values.totaltime ?? values.time);
  const sessions=numeric(values.gamestarts ?? values.launches ?? values.sessions ?? values.playcount);
  const name=clean(values.title ?? values.name ?? values.gamename ?? id);
  return {id:clean(id).toUpperCase(),name,seconds,sessions,source:"GoldHEN"};
}
export function parseGoldHEN(input) {
  let records=[];
  if (typeof input === "string") {
    const trimmed=input.trim();
    if (!trimmed) return {games:[],errors:[]};
    if (trimmed.startsWith("{") || /^\[\s*[\[{]/.test(trimmed)) {
      let parsed; try { parsed=JSON.parse(trimmed); } catch { return {games:[],errors:[{line:0,reason:"Invalid JSON"}]}; }
      const root=Array.isArray(parsed)?parsed:(parsed.games ?? parsed.titles ?? parsed.stats ?? parsed);
      if (Array.isArray(root)) records=root.map((x)=>[x.title_id ?? x.id ?? x.TitleID ?? x.titleId,x]);
      else if (root && typeof root==="object") records=Object.entries(root).map(([id,obj])=>[obj?.title_id ?? obj?.id ?? id,obj]);
    } else records=parseIni(trimmed).map(s=>[s.id,s.values]);
  } else if (input && typeof input==="object") {
    const root=Array.isArray(input)?input:(input.games ?? input.titles ?? input.stats ?? input);
    records=Array.isArray(root)?root.map(x=>[x.title_id ?? x.id,x]):Object.entries(root || {}).map(([id,obj])=>[obj?.title_id ?? obj?.id ?? id,obj]);
  }
  const games=[],errors=[];
  for (const [id,obj] of records) {
    if (!id || !obj || typeof obj!=="object") { errors.push({line:0,reason:"Skipped record without a title ID"}); continue; }
    const item=normalizeGoldhenItem(id,obj);
    if (!/^[A-Z0-9]{9,12}$/i.test(item.id)) { errors.push({line:0,reason:"Invalid title ID"}); continue; }
    games.push(item);
  }
  return {games,errors};
}
export function mergeSources(ledger=[], goldhen=[]) {
  const map=new Map();
  for (const game of goldhen) map.set(game.id,{...game});
  for (const game of ledger) {
    const old=map.get(game.id);
    map.set(game.id,{...old,...game,name:game.name && game.name!==game.id ? game.name : old?.name || game.id,
      seconds:game.seconds,sessions:game.sessions,source:old?"orbisRPC + GoldHEN":"orbisRPC"});
  }
  return [...map.values()].filter(g=>g.seconds>0 || g.sessions>0).sort((a,b)=>b.seconds-a.seconds);
}
export function buildWrapped(games) {
  const sorted=[...games].sort((a,b)=>b.seconds-a.seconds);
  const totalSeconds=sorted.reduce((n,g)=>n+g.seconds,0);
  const totalSessions=sorted.reduce((n,g)=>n+(g.sessions||0),0);
  const totalGames=sorted.length;
  const top=sorted[0] || null;
  const hours=totalSeconds/3600;
  const longest=sorted.reduce((a,g)=>!a||g.seconds>a.seconds?g:a,null);
  const minutes=totalSeconds/60;
  const distribution=sorted.slice(0,6).map(g=>({id:g.id,name:g.name,seconds:g.seconds,share:totalSeconds?g.seconds/totalSeconds:0}));
  const rank=hours>=1000?"THE LIFER":hours>=500?"THE REGULAR":hours>=100?"THE COMMITTED":hours>=25?"THE EXPLORER":"THE STARTER";
  return {games:sorted,totalSeconds,totalSessions,totalGames,top,longest,hours,minutes,averageSeconds:totalGames?totalSeconds/totalGames:0,distribution,rank};
}
export function formatDuration(seconds) {
  const s=Math.max(0,Math.floor(seconds||0)), h=Math.floor(s/3600), m=Math.floor(s%3600/60);
  if (h>=100) return h.toLocaleString("en-US")+"h";
  if (h) return h+"h "+m+"m";
  return m+"m";
}
export function makeBackup(data) {
  return {format:"orbis-wrapped",version:VERSION,exportedAt:new Date().toISOString(),data};
}
export function validateBackup(value) {
  if (!value || value.format!=="orbis-wrapped" || !value.data || !Array.isArray(value.data.games)) throw new Error("This is not a valid Orbis Wrapped backup.");
  const games=value.data.games.filter(g=>g && /^[A-Z0-9]{9,12}$/i.test(g.id) && Number.isFinite(Number(g.seconds)) && Number(g.seconds)>=0)
    .map(g=>({id:String(g.id).toUpperCase(),name:clean(g.name || g.id),seconds:Number(g.seconds),sessions:Math.max(0,Number(g.sessions)||0),source:clean(g.source||"backup")}));
  if (!games.length) throw new Error("The backup contains no valid game records.");
  return games;
}
export function mapTitleNames(games, names) {
  return games.map(g=>({...g,name:names.get(g.id)||g.name||g.id}));
}
