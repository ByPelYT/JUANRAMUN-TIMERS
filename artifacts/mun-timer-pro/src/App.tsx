import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Bell, Check, Clock3, Expand, Globe2, Pause, Play, RotateCcw, Settings2, Volume2, VolumeX, X } from 'lucide-react';

type Lang = 'en' | 'es' | 'fr' | 'ar';
type Status = 'idle' | 'running' | 'paused' | 'finished';
type Committee = { id: string; abbr: string; names: Record<Lang, string>; desc: Record<Lang, string>; accent: string; image: string };
type Timer = { duration: number; remaining: number; status: Status; deadline: number | null; fired: number[] };
type Prefs = { lang: Lang; brightness: number; sound: boolean; fontSize: number };
const STORAGE = 'mun-timer-pro-v1';
const L: Record<Lang, Record<string, string>> = {
  en: {
    live:'LIVE SESSION', chair:'PRESIDING CHAIR', timer:'COMMITTEE TIMER', choose:'SELECT COMMITTEE', chooseHint:'Choose a committee to enter its live session.', settings:'SETTINGS', edit:'EDIT TIME', language:'Language', brightness:'Background brightness', sound:'Sound alert', font:'Timer size', fullscreen:'Enter full screen', leaveFullscreen:'Exit full screen', resetCurrent:'Reset this committee', resetAll:'Reset all timers', cancel:'Cancel', confirm:'Confirm', close:'Close', start:'Start', pause:'Pause', resume:'Resume', reset:'Reset', editTime:'Edit time', hours:'Hours', minutes:'Minutes', seconds:'Seconds', save:'Save time', statusIdle:'READY', statusRunning:'IN SESSION', statusPaused:'PAUSED', statusFinished:'TIME EXPIRED', remaining:'REMAINING', committee:'COMMITTEE', control:'CONTROL DESK', help:'Ctrl + Shift + M · committee selector', soundOn:'Enabled', soundOff:'Muted', fullscreenHint:'Press Esc to exit full screen', resetAsk:'Reset the current committee timer?', resetAllAsk:'Reset all 10 committee timers?', yes:'Yes, reset', error:'Could not activate full screen. Use your browser controls.', oneMinute:'One minute remaining.', tenSeconds:'Ten seconds remaining.', expired:'Speaking time has ended.', saved:'Timer updated.', resetDone:'Timer reset.', resetAllDone:'All committee timers reset.', selectLang:'Choose language', duration:'SESSION LENGTH', soundLabel:'End and time notices', brightnessLow:'Dim', brightnessHigh:'Bright', fontSmall:'Compact', fontLarge:'Large', shortNotice:'Notice', committeeCount:'10 COMMITTEES', keyboard:'KEYBOARD', noNegative:'Time must be zero or greater.'
  },
  es: {
    live:'SESIÓN EN VIVO', chair:'MESA PRESIDENCIAL', timer:'TEMPORIZADOR DEL COMITÉ', choose:'SELECCIONAR COMITÉ', chooseHint:'Elija un comité para entrar en su sesión en vivo.', settings:'AJUSTES', edit:'EDITAR TIEMPO', language:'Idioma', brightness:'Brillo del fondo', sound:'Aviso sonoro', font:'Tamaño del reloj', fullscreen:'Entrar en pantalla completa', leaveFullscreen:'Salir de pantalla completa', resetCurrent:'Reiniciar este comité', resetAll:'Reiniciar todos los temporizadores', cancel:'Cancelar', confirm:'Confirmar', close:'Cerrar', start:'Iniciar', pause:'Pausar', resume:'Reanudar', reset:'Reiniciar', editTime:'Editar tiempo', hours:'Horas', minutes:'Minutos', seconds:'Segundos', save:'Guardar tiempo', statusIdle:'LISTO', statusRunning:'EN SESIÓN', statusPaused:'EN PAUSA', statusFinished:'TIEMPO AGOTADO', remaining:'RESTANTE', committee:'COMITÉ', control:'PANEL DE CONTROL', help:'Ctrl + Shift + M · selector de comités', soundOn:'Activado', soundOff:'Silenciado', fullscreenHint:'Pulse Esc para salir de pantalla completa', resetAsk:'¿Reiniciar el temporizador de este comité?', resetAllAsk:'¿Reiniciar los 10 temporizadores?', yes:'Sí, reiniciar', error:'No se pudo activar la pantalla completa. Use los controles del navegador.', oneMinute:'Queda un minuto.', tenSeconds:'Quedan diez segundos.', expired:'El tiempo de intervención ha terminado.', saved:'Temporizador actualizado.', resetDone:'Temporizador reiniciado.', resetAllDone:'Se reiniciaron todos los temporizadores.', selectLang:'Elegir idioma', duration:'DURACIÓN DE SESIÓN', soundLabel:'Avisos de tiempo y final', brightnessLow:'Tenue', brightnessHigh:'Brillante', fontSmall:'Compacto', fontLarge:'Grande', shortNotice:'Aviso', committeeCount:'10 COMITÉS', keyboard:'TECLADO', noNegative:'El tiempo debe ser cero o mayor.'
  },
  fr: {
    live:'SÉANCE EN DIRECT', chair:'PRÉSIDENCE', timer:'CHRONOMÈTRE DU COMITÉ', choose:'CHOISIR UN COMITÉ', chooseHint:'Choisissez un comité pour rejoindre sa séance.', settings:'PARAMÈTRES', edit:'MODIFIER LE TEMPS', language:'Langue', brightness:'Luminosité du fond', sound:'Signal sonore', font:'Taille du chronomètre', fullscreen:'Passer en plein écran', leaveFullscreen:'Quitter le plein écran', resetCurrent:'Réinitialiser ce comité', resetAll:'Réinitialiser tous les chronomètres', cancel:'Annuler', confirm:'Confirmer', close:'Fermer', start:'Démarrer', pause:'Pause', resume:'Reprendre', reset:'Réinitialiser', editTime:'Modifier le temps', hours:'Heures', minutes:'Minutes', seconds:'Secondes', save:'Enregistrer', statusIdle:'PRÊT', statusRunning:'EN SÉANCE', statusPaused:'EN PAUSE', statusFinished:'TEMPS ÉCOULÉ', remaining:'RESTANT', committee:'COMITÉ', control:'POSTE DE CONTRÔLE', help:'Ctrl + Shift + M · sélecteur de comité', soundOn:'Activé', soundOff:'Muet', fullscreenHint:'Appuyez sur Échap pour quitter le plein écran', resetAsk:'Réinitialiser le chronomètre de ce comité ?', resetAllAsk:'Réinitialiser les 10 chronomètres ?', yes:'Oui, réinitialiser', error:'Impossible d’activer le plein écran. Utilisez les commandes du navigateur.', oneMinute:'Il reste une minute.', tenSeconds:'Il reste dix secondes.', expired:'Le temps de parole est écoulé.', saved:'Chronomètre mis à jour.', resetDone:'Chronomètre réinitialisé.', resetAllDone:'Tous les chronomètres ont été réinitialisés.', selectLang:'Choisir la langue', duration:'DURÉE DE SÉANCE', soundLabel:'Signaux de temps et de fin', brightnessLow:'Faible', brightnessHigh:'Élevée', fontSmall:'Compact', fontLarge:'Grand', shortNotice:'Signal', committeeCount:'10 COMITÉS', keyboard:'CLAVIER', noNegative:'Le temps doit être égal ou supérieur à zéro.'
  },
  ar: {
    live:'الجلسة مباشرة', chair:'رئاسة الجلسة', timer:'مؤقّت اللجنة', choose:'اختيار اللجنة', chooseHint:'اختر لجنة للدخول إلى جلستها المباشرة.', settings:'الإعدادات', edit:'تعديل الوقت', language:'اللغة', brightness:'سطوع الخلفية', sound:'تنبيه صوتي', font:'حجم المؤقّت', fullscreen:'دخول وضع ملء الشاشة', leaveFullscreen:'إنهاء وضع ملء الشاشة', resetCurrent:'إعادة ضبط هذه اللجنة', resetAll:'إعادة ضبط جميع المؤقّتات', cancel:'إلغاء', confirm:'تأكيد', close:'إغلاق', start:'بدء', pause:'إيقاف مؤقت', resume:'استئناف', reset:'إعادة ضبط', editTime:'تعديل الوقت', hours:'الساعات', minutes:'الدقائق', seconds:'الثواني', save:'حفظ الوقت', statusIdle:'جاهز', statusRunning:'الجلسة منعقدة', statusPaused:'متوقف مؤقتاً', statusFinished:'انتهى الوقت', remaining:'الوقت المتبقي', committee:'اللجنة', control:'مركز التحكم', help:'Ctrl + Shift + M · اختيار اللجنة', soundOn:'مفعّل', soundOff:'صامت', fullscreenHint:'اضغط Esc للخروج من ملء الشاشة', resetAsk:'إعادة ضبط مؤقّت هذه اللجنة؟', resetAllAsk:'إعادة ضبط مؤقّتات اللجان العشر؟', yes:'نعم، أعد الضبط', error:'تعذّر تفعيل ملء الشاشة. استخدم عناصر تحكم المتصفح.', oneMinute:'تبقّت دقيقة واحدة.', tenSeconds:'تبقّت عشر ثوانٍ.', expired:'انتهى وقت الكلمة.', saved:'تم تحديث المؤقّت.', resetDone:'تمت إعادة ضبط المؤقّت.', resetAllDone:'تمت إعادة ضبط جميع المؤقّتات.', selectLang:'اختيار اللغة', duration:'مدة الجلسة', soundLabel:'تنبيهات الوقت والنهاية', brightnessLow:'خافت', brightnessHigh:'ساطع', fontSmall:'صغير', fontLarge:'كبير', shortNotice:'تنبيه', committeeCount:'١٠ لجان', keyboard:'لوحة المفاتيح', noNegative:'يجب أن يكون الوقت صفراً أو أكثر.'
  }
};

const committees: Committee[] = [
  {id:'oms',abbr:'OMS',names:{en:'World Health Organization',es:'Organización Mundial de la Salud',fr:'Organisation mondiale de la santé',ar:'منظمة الصحة العالمية'},desc:{en:'Global health, science & preparedness',es:'Salud mundial, ciencia y preparación',fr:'Santé mondiale, science et préparation',ar:'الصحة العالمية والعلوم والتأهب'},accent:'#77c6b9',image:'oms'},
  {id:'cdh',abbr:'CDH',names:{en:'Human Rights Council',es:'Consejo de Derechos Humanos',fr:'Conseil des droits de l’homme',ar:'مجلس حقوق الإنسان'},desc:{en:'Rights, equality & international justice',es:'Derechos, igualdad y justicia internacional',fr:'Droits, égalité et justice internationale',ar:'الحقوق والمساواة والعدالة الدولية'},accent:'#d5b67b',image:'cdh'},
  {id:'ag',abbr:'AG',names:{en:'General Assembly',es:'Asamblea General',fr:'Assemblée générale',ar:'الجمعية العامة'},desc:{en:'The principal forum for global dialogue',es:'El principal foro para el diálogo mundial',fr:'Le principal forum du dialogue mondial',ar:'المنتدى الرئيسي للحوار العالمي'},accent:'#d6a966',image:'ag'},
  {id:'copuos',abbr:'COPUOS',names:{en:'Committee on the Peaceful Uses of Outer Space',es:'Comité de las Naciones Unidas sobre la Utilización del Espacio Ultraterrestre con Fines Pacíficos',fr:'Comité des Nations Unies pour l’utilisation pacifique de l’espace extra-atmosphérique',ar:'لجنة الأمم المتحدة لاستخدام الفضاء الخارجي في الأغراض السلمية'},desc:{en:'Peaceful cooperation beyond Earth',es:'Cooperación pacífica más allá de la Tierra',fr:'Coopération pacifique au-delà de la Terre',ar:'التعاون السلمي خارج كوكب الأرض'},accent:'#9ac9dc',image:'copuos'},
  {id:'pnue',abbr:'PNUE',names:{en:'United Nations Environment Programme',es:'Programa de las Naciones Unidas para el Medio Ambiente',fr:'Programme des Nations Unies pour l’environnement',ar:'برنامج الأمم المتحدة للبيئة'},desc:{en:'Climate, nature & a sustainable future',es:'Clima, naturaleza y futuro sostenible',fr:'Climat, nature et avenir durable',ar:'المناخ والطبيعة ومستقبل مستدام'},accent:'#9ec590',image:'pnue'},
  {id:'csnu',abbr:'CSNU',names:{en:'United Nations Security Council',es:'Consejo de Seguridad de las Naciones Unidas',fr:'Conseil de sécurité des Nations Unies',ar:'مجلس الأمن التابع للأمم المتحدة'},desc:{en:'Peace, security & collective action',es:'Paz, seguridad y acción colectiva',fr:'Paix, sécurité et action collective',ar:'السلام والأمن والعمل الجماعي'},accent:'#8eb3d1',image:'csnu'},
  {id:'unwomen',abbr:'UN WOMEN',names:{en:'United Nations Entity for Gender Equality and the Empowerment of Women',es:'Entidad de las Naciones Unidas para la Igualdad de Género y el Empoderamiento de las Mujeres',fr:'Entité des Nations Unies pour l’égalité des sexes et l’autonomisation des femmes',ar:'هيئة الأمم المتحدة للمساواة بين الجنسين وتمكين المرأة'},desc:{en:'Gender equality & women’s leadership',es:'Igualdad de género y liderazgo de las mujeres',fr:'Égalité des genres et leadership des femmes',ar:'المساواة بين الجنسين وقيادة المرأة'},accent:'#d99aab',image:'unwomen'},
  {id:'unicef',abbr:'UNICEF',names:{en:'United Nations Children’s Fund',es:'Fondo de las Naciones Unidas para la Infancia',fr:'Fonds des Nations Unies pour l’enfance',ar:'منظمة الأمم المتحدة للطفولة'},desc:{en:'Child welfare, protection & education',es:'Bienestar, protección y educación infantil',fr:'Bien-être, protection et éducation des enfants',ar:'رفاه الأطفال وحمايتهم وتعليمهم'},accent:'#e4a38e',image:'unicef'},
  {id:'unodc',abbr:'UNUDC',names:{en:'United Nations Office on Drugs and Crime',es:'Oficina de las Naciones Unidas contra la Droga y el Delito',fr:'Office des Nations Unies contre la drogue et le crime',ar:'مكتب الأمم المتحدة المعني بالمخدرات والجريمة'},desc:{en:'International law & crime prevention',es:'Derecho internacional y prevención del delito',fr:'Droit international et prévention du crime',ar:'القانون الدولي ومنع الجريمة'},accent:'#c5b18d',image:'unodc'},
  {id:'unesco',abbr:'UNESCO',names:{en:'United Nations Educational, Scientific and Cultural Organization',es:'Organización de las Naciones Unidas para la Educación, la Ciencia y la Cultura',fr:'Organisation des Nations Unies pour l’éducation, la science et la culture',ar:'منظمة الأمم المتحدة للتربية والعلم والثقافة'},desc:{en:'Education, culture, science & heritage',es:'Educación, cultura, ciencia y patrimonio',fr:'Éducation, culture, science et patrimoine',ar:'التعليم والثقافة والعلوم والتراث'},accent:'#cfb67f',image:'unesco'}
];

const defaultTimer = (): Timer => ({duration:300,remaining:300,status:'idle',deadline:null,fired:[]});
function readSaved(): {timers:Record<string,Timer>;prefs:Prefs;active:string} {
  const defaults: Prefs = {lang:'en',brightness:64,sound:false,fontSize:16};
  try {
    const raw=localStorage.getItem(STORAGE);
    if(raw){const parsed=JSON.parse(raw);return {timers:parsed.timers||{},prefs:{...defaults,...parsed.prefs},active:parsed.active||'ag'};}
  } catch { /* recover with clean defaults */ }
  return {timers:{},prefs:defaults,active:'ag'};
}
function clamp(v:number,min:number,max:number){return Math.min(max,Math.max(min,v));}
function readSeconds(timer:Timer){return timer.status==='running'&&timer.deadline?Math.max(0,Math.ceil((timer.deadline-Date.now())/1000)):Math.max(0,timer.remaining);}
function formatTime(total:number){const t=Math.max(0,total),h=Math.floor(t/3600),m=Math.floor((t%3600)/60),s=t%60;return h>0?[h,m,s].map(x=>String(x).padStart(2,'0')).join(':'):[m,s].map(x=>String(x).padStart(2,'0')).join(':');}

function App() {
  const saved=useMemo(readSaved,[]);
  const [timers,setTimers]=useState<Record<string,Timer>>(()=>Object.fromEntries(committees.map(c=>{const old=saved.timers[c.id];if(old?.status==='running'&&old.deadline){const left=readSeconds(old);return[c.id,left===0?{...old,remaining:0,status:'finished',deadline:null}:{...old,remaining:left}];}return[c.id,old||defaultTimer()]})));
  const [prefs,setPrefs]=useState<Prefs>(saved.prefs);
  const [active,setActive]=useState(committees.some(c=>c.id===saved.active)?saved.active:'ag');
  const [panel,setPanel]=useState<''|'picker'|'settings'|'edit'>('');
  const [confirm,setConfirm]=useState<''|'current'|'all'>('');
  const [notice,setNotice]=useState('');
  const [tick,setTick]=useState(Date.now());
  const [error,setError]=useState('');
  const activeRef=useRef(active); activeRef.current=active;
  const tRef=useRef(timers); tRef.current=timers;
  const pRef=useRef(prefs); pRef.current=prefs;
  const c=committees.find(x=>x.id===active)!;
  const timer=timers[active]||defaultTimer();
  const remaining=timer.status==='running'&&timer.deadline?Math.max(0,Math.ceil((timer.deadline-tick)/1000)):timer.remaining;
  const tr=(key:string)=>L[prefs.lang][key]||key;

  useEffect(()=>{const id=window.setInterval(()=>setTick(Date.now()),200);return()=>clearInterval(id)},[]);
  useEffect(()=>{const payload={timers,prefs,active};try{localStorage.setItem(STORAGE,JSON.stringify(payload))}catch{/* storage unavailable */}},[timers,prefs,active]);
  useEffect(()=>{document.documentElement.lang=prefs.lang;document.documentElement.dir=prefs.lang==='ar'?'rtl':'ltr';},[prefs.lang]);
  const showNotice=useCallback((text:string)=>{setNotice(text);window.setTimeout(()=>setNotice(''),3200)},[]);
  const beep=useCallback(()=>{if(!pRef.current.sound)return;try{const ctx=new AudioContext(),osc=ctx.createOscillator(),gain=ctx.createGain();osc.frequency.value=660;gain.gain.setValueAtTime(.08,ctx.currentTime);gain.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+.42);osc.connect(gain);gain.connect(ctx.destination);osc.start();osc.stop(ctx.currentTime+.43)}catch{/* audio is optional */}},[]);
  const patchTimer=(id:string,fn:(t:Timer)=>Timer)=>setTimers(prev=>({...prev,[id]:fn(prev[id]||defaultTimer())}));
  const expiredRef=useRef<Record<string,boolean>>({});
  useEffect(()=>{
    Object.entries(timers).forEach(([id,t])=>{
      if(t.status!=='running'||!t.deadline)return;
      const left=Math.max(0,Math.ceil((t.deadline-Date.now())/1000));
      if(left===0&&!expiredRef.current[id]){
        expiredRef.current[id]=true;
        setTimers(prev=>({...prev,[id]:{...prev[id],remaining:0,status:'finished',deadline:null}}));
        if(activeRef.current===id){showNotice(L[pRef.current.lang].expired);beep();}
        return;
      }
      if(left>0){
        const mark=left<=10?10:left<=60?60:0;
        if(mark&&!t.fired.includes(mark)){
          patchTimer(id,old=>({...old,remaining:left,fired:[...old.fired,mark]}));
          if(activeRef.current===id){showNotice(L[pRef.current.lang][mark===10?'tenSeconds':'oneMinute']);if(mark===10)beep();}
        }
      }
    });
  },[tick]); // deadline checks are intentionally timestamp-based
  useEffect(()=>{expiredRef.current[active]=false},[active]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(e.ctrlKey&&e.shiftKey&&e.key.toLowerCase()==='m'){e.preventDefault();setPanel(v=>v==='picker'?'':'picker');setConfirm('');}
      if(e.key==='Escape'){setPanel('');setConfirm('');}
    };window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);
  },[]);
  const start=()=>{patchTimer(active,t=>{if(t.status==='running')return t;const base=t.status==='idle'||t.status==='finished'?t.duration:t.remaining;expiredRef.current[active]=false;return {...t,remaining:base,status:'running',deadline:Date.now()+base*1000,fired:[]}})};
  const pause=()=>patchTimer(active,t=>t.status==='running'?{...t,remaining:readSeconds(t),status:'paused',deadline:null}:t);
  const resetOne=(id=active)=>{expiredRef.current[id]=false;patchTimer(id,t=>({...t,remaining:t.duration,status:'idle',deadline:null,fired:[]}));};
  const resetAll=()=>{setTimers(Object.fromEntries(committees.map(x=>[x.id,defaultTimer()])));expiredRef.current={};setConfirm('');showNotice(tr('resetAllDone'));};
  const doReset=()=>{if(confirm==='all')resetAll();else{resetOne();setConfirm('');showNotice(tr('resetDone'));}};
  const updatePrefs=(key:keyof Prefs,value:Prefs[keyof Prefs])=>setPrefs(p=>({...p,[key]:value} as Prefs));
  const enterFullscreen=async()=>{try{if(!document.fullscreenElement)await document.documentElement.requestFullscreen();else await document.exitFullscreen();setError('')}catch{setError(tr('error'))}};
  const [full,setFull]=useState(!!document.fullscreenElement);
  useEffect(()=>{const f=()=>setFull(!!document.fullscreenElement);document.addEventListener('fullscreenchange',f);return()=>document.removeEventListener('fullscreenchange',f)},[]);
  const bg=`url("/backgrounds/${c.image}.jpg")`;
  const [editValues,setEditValues]=useState({h:0,m:5,s:0});
  const openEdit=()=>{setEditValues({h:Math.floor(timer.duration/3600),m:Math.floor(timer.duration%3600/60),s:timer.duration%60});setPanel('edit')};
  const saveEdit=()=>{const total=Number(editValues.h)*3600+Number(editValues.m)*60+Number(editValues.s);if(total<0){showNotice(tr('noNegative'));return;}expiredRef.current[active]=false;setTimers(prev=>({...prev,[active]:{duration:total,remaining:total,status:'idle',deadline:null,fired:[]}}));setPanel('');showNotice(tr('saved'));};
  const changeCommittee=(id:string)=>{setActive(id);setPanel('');setError('');};
  const statusText=tr(timer.status==='idle'?'statusIdle':timer.status==='running'?'statusRunning':timer.status==='paused'?'statusPaused':'statusFinished');
  const statusColor=timer.status==='running'?'#91d3c5':timer.status==='finished'?'#e49a8f':'#d7c58f';

  return <main className={`timer-app ${full?'fullscreen-mode':''}`} style={{'--committee-bg':bg,'--accent-color':c.accent,'--brightness':prefs.brightness/100} as CSSProperties}>
    <div className="grain"/>
    <header className="utility-controls" style={{position:'absolute',top:0,left:0,right:0,zIndex:3,display:'flex',alignItems:'center',justifyContent:'space-between',padding:'clamp(16px,3vw,34px) clamp(18px,4vw,54px)',gap:16}}>
      <div style={{display:'flex',alignItems:'center',gap:12}}>
        <div style={{width:34,height:34,border:`1px solid ${c.accent}88`,borderRadius:11,display:'grid',placeItems:'center',color:c.accent,fontFamily:'DM Mono',fontSize:12,background:'rgba(8,14,19,.4)'}}>J</div>
        <div><div style={{fontSize:10,letterSpacing:'.12em',fontWeight:700}}>JUANRAMUN <span style={{color:c.accent}}>III</span></div><div style={{fontSize:9,letterSpacing:'.16em',opacity:.64,marginTop:3}}>PROTOCOL · 01</div></div>
      </div>
      <div style={{display:'flex',gap:10,alignItems:'center'}}>
        <button aria-label={tr('choose')} title={tr('choose')} data-testid="button-open-committees" onClick={()=>setPanel('picker')} className="glass utility-button" style={iconButton}><Globe2 size={17}/><span className="desktop-label">{tr('choose')}</span></button>
        <button aria-label={tr('settings')} title={tr('settings')} data-testid="button-open-settings" onClick={()=>setPanel('settings')} className="glass utility-button" style={iconButton}><Settings2 size={17}/></button>
        <button aria-label={full?tr('leaveFullscreen'):tr('fullscreen')} title={full?tr('leaveFullscreen'):tr('fullscreen')} data-testid="button-fullscreen" onClick={enterFullscreen} className="glass utility-button" style={iconButton}><Expand size={17}/></button>
      </div>
    </header>
    <button aria-label={tr('choose')} data-testid="button-hotspot-committees" onClick={()=>setPanel('picker')} style={{position:'absolute',bottom:0,left:0,width:38,height:38,opacity:.01,zIndex:4,border:0,background:'transparent'}}/>
    <section style={{minHeight:'100dvh',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:'110px 20px 106px',textAlign:'center',position:'relative'}}>
      <div className="animate-in" style={{maxWidth:980,width:'100%'}}>
        <div style={{display:'inline-flex',alignItems:'center',gap:10,fontSize:11,letterSpacing:'.2em',fontWeight:600,color:'#f3eee2',opacity:.87,marginBottom:25}}>
          <span style={{width:7,height:7,borderRadius:50,background:statusColor,boxShadow:`0 0 14px ${statusColor}88`}}/>
          {tr('live')} <span style={{opacity:.4}}> / </span> {tr('chair')}
        </div>
        <div style={{height:1,width:50,margin:'0 auto 24px',background:c.accent,opacity:.75}}/>
        <div data-testid="text-committee-abbreviation" style={{fontFamily:'DM Mono',fontSize:12,letterSpacing:'.28em',color:c.accent,fontWeight:500}}>{c.abbr}</div>
        <h1 data-testid="text-committee-name" style={{fontSize:'clamp(17px,2.1vw,25px)',fontWeight:500,letterSpacing:'.005em',lineHeight:1.36,maxWidth:760,margin:'11px auto 0',textShadow:'0 2px 18px #0008'}}>{c.names[prefs.lang]}</h1>
        <p style={{fontSize:12,letterSpacing:'.04em',opacity:.73,margin:'8px auto 0'}}>{c.desc[prefs.lang]}</p>
        <div className={`countdown ${timer.status==='finished'?'finished-pulse':''}`} data-testid="text-countdown" aria-live="off" dir="ltr" style={{fontSize:`clamp(56px, min(${prefs.fontSize*1.85}vw, ${90/(formatTime(remaining).length*.62)}vw), 228px)`,lineHeight:.98,fontWeight:400,color:timer.status==='finished'?'#f1a298':'#fffdf7',textShadow:'0 5px 38px rgba(0,0,0,.42)',margin:'clamp(28px,5.5vh,62px) 0 clamp(22px,4vh,38px)',whiteSpace:'nowrap',transition:'color .4s'}}>{formatTime(remaining)}</div>
        <div style={{fontFamily:'DM Mono',fontSize:10,letterSpacing:'.24em',color:statusColor,display:'inline-flex',alignItems:'center',gap:9}}><span style={{height:1,width:19,background:statusColor}}/>{statusText}<span style={{height:1,width:19,background:statusColor}}/></div>
        <div className="glass" style={{margin:'clamp(27px,5vh,42px) auto 0',borderRadius:18,padding:8,display:'flex',alignItems:'center',justifyContent:'center',gap:7,width:'fit-content',maxWidth:'100%'}}>
          {timer.status==='running'?<button data-testid="button-pause" onClick={pause} className="action-button primary-action"><Pause size={15}/>{tr('pause')}</button>:<button data-testid="button-start" onClick={start} className="action-button primary-action"><Play size={15} fill="currentColor"/>{timer.status==='paused'?tr('resume'):tr('start')}</button>}
          <button data-testid="button-edit-time" onClick={openEdit} className="action-button"><Clock3 size={15}/><span>{tr('editTime')}</span></button>
          <button data-testid="button-reset" onClick={()=>{resetOne();showNotice(tr('resetDone'))}} className="action-button" aria-label={tr('reset')} title={tr('reset')}><RotateCcw size={15}/><span>{tr('reset')}</span></button>
        </div>
      </div>
    </section>
    <footer className="utility-controls" style={{position:'absolute',bottom:0,left:0,right:0,display:'flex',justifyContent:'space-between',alignItems:'end',padding:'20px clamp(18px,4vw,54px)',fontSize:9,letterSpacing:'.18em',opacity:.72}}>
      <div><div style={{fontWeight:600}}>{tr('control')}</div><div style={{marginTop:6,opacity:.74}}>{tr('duration')} · {formatTime(timer.duration)}</div></div>
      <div style={{textAlign:'end'}}><div style={{fontFamily:'DM Mono'}}>{tr('help')}</div><div style={{marginTop:6,opacity:.74}}>{tr('committeeCount')}</div></div>
    </footer>
    {notice&&<div role="status" aria-live="polite" className="glass animate-in" data-testid="status-notification" style={{position:'fixed',zIndex:12,bottom:72,left:'50%',transform:'translateX(-50%)',padding:'13px 20px',borderRadius:12,fontSize:13,display:'flex',alignItems:'center',gap:10,borderColor:`${c.accent}75`,maxWidth:'calc(100vw - 32px)',textAlign:'center'}}><Bell size={15} color={c.accent}/>{notice}</div>}
    {error&&<div role="alert" className="glass" style={{position:'fixed',zIndex:15,top:78,left:'50%',transform:'translateX(-50%)',padding:14,borderRadius:12,fontSize:13}}>{error}</div>}
    {full&&<div className="utility-controls" style={{position:'fixed',bottom:18,left:'50%',transform:'translateX(-50%)',fontSize:11,opacity:.62}}>{tr('fullscreenHint')}</div>}
    {panel&&<div role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget){setPanel('');setConfirm('')}}} style={{position:'fixed',inset:0,zIndex:20,background:'rgba(3,7,10,.62)',backdropFilter:'blur(8px)',display:'flex',alignItems:'center',justifyContent:'center',padding:16}}>
      <section role="dialog" aria-modal="true" aria-label={tr(panel==='picker'?'choose':panel==='settings'?'settings':'edit')} className="glass modal-scroll animate-in" style={{width:'min(620px,100%)',borderRadius:24,padding:'clamp(20px,4vw,34px)',background:'rgba(14,21,27,.88)',borderColor:'rgba(255,255,255,.2)'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'start',gap:16,marginBottom:25}}>
          <div><div style={{fontFamily:'DM Mono',fontSize:10,letterSpacing:'.22em',color:c.accent,marginBottom:9}}>JUANRAMUN III</div><h2 style={{fontSize:21,fontWeight:600,margin:0}}>{tr(panel==='picker'?'choose':panel==='settings'?'settings':'edit')}</h2>{panel==='picker'&&<p style={{fontSize:13,opacity:.64,margin:'7px 0 0'}}>{tr('chooseHint')}</p>}</div>
          <button aria-label={tr('close')} onClick={()=>{setPanel('');setConfirm('')}} style={closeButton}><X size={18}/></button>
        </div>
        {panel==='picker'&&<div style={{display:'grid',gap:8}}>
          {committees.map((x,i)=><button key={x.id} data-testid={`button-committee-${x.id}`} onClick={()=>changeCommittee(x.id)} className="committee-option" style={{display:'grid',gridTemplateColumns:'42px 1fr auto',alignItems:'center',gap:13,textAlign:'start',padding:'12px 14px',borderRadius:13,border:`1px solid ${active===x.id?x.accent+'88':'rgba(255,255,255,.09)'}`,background:active===x.id?'rgba(255,255,255,.09)':'rgba(255,255,255,.025)',color:'inherit',width:'100%'}}>
            <span style={{width:38,height:38,borderRadius:11,display:'grid',placeItems:'center',fontFamily:'DM Mono',fontSize:10,color:x.accent,background:`${x.accent}18`,border:`1px solid ${x.accent}40`}}>{String(i+1).padStart(2,'0')}</span>
            <span style={{minWidth:0}}><span style={{display:'flex',gap:9,alignItems:'center'}}><b style={{fontFamily:'DM Mono',fontSize:11,color:x.accent}}>{x.abbr}</b><span style={{fontSize:13,fontWeight:500}}>{x.names[prefs.lang]}</span></span><span style={{display:'block',fontSize:11,opacity:.55,marginTop:4}}>{x.desc[prefs.lang]}</span></span>
            <span style={{fontFamily:'DM Mono',fontSize:10,opacity:.58}}>{formatTime(readSeconds(timers[x.id]||defaultTimer()))}</span>
          </button>)}
        </div>}
        {panel==='edit'&&<div>
          <div style={{fontSize:10,letterSpacing:'.18em',opacity:.57,marginBottom:16}}>{tr('duration')}</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:10}}>
            {(['h','m','s'] as const).map((k,i)=><label key={k} style={{display:'grid',gap:8,fontSize:12,opacity:.8}}>{tr(i===0?'hours':i===1?'minutes':'seconds')}<input data-testid={`input-time-${k}`} type="number" min={0} max={i===0?99:59} inputMode="numeric" value={editValues[k]} onChange={e=>setEditValues(v=>({...v,[k]:clamp(Number(e.target.value)||0,0,i===0?99:59)}))} style={numberInput}/></label>)}
          </div>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginTop:25}}><span style={{fontFamily:'DM Mono',fontSize:14,opacity:.72}}>{formatTime(editValues.h*3600+editValues.m*60+editValues.s)}</span><button data-testid="button-save-time" className="action-button primary-action" onClick={saveEdit}><Check size={15}/>{tr('save')}</button></div>
        </div>}
        {panel==='settings'&&<div style={{display:'grid',gap:22}}>
          <label style={settingRow}><span><span className="setting-title"><Globe2 size={16}/>{tr('language')}</span><small>{tr('selectLang')}</small></span><select data-testid="select-language" value={prefs.lang} onChange={e=>updatePrefs('lang',e.target.value as Lang)} style={selectStyle}>{[['en','English'],['es','Español'],['fr','Français'],['ar','العربية']].map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
          <label style={settingRow}><span><span className="setting-title"><Expand size={16}/>{tr('brightness')}</span><small>{prefs.brightness}%</small></span><span style={{display:'flex',alignItems:'center',gap:12,minWidth:160}}><span style={{fontSize:10,opacity:.55}}>{tr('brightnessLow')}</span><input data-testid="input-brightness" type="range" min="30" max="100" value={prefs.brightness} onChange={e=>updatePrefs('brightness',Number(e.target.value))} style={{width:100,accentColor:c.accent}}/><span style={{fontSize:10,opacity:.55}}>{tr('brightnessHigh')}</span></span></label>
          <label style={settingRow}><span><span className="setting-title">{prefs.sound ? <Volume2 size={16} /> : <VolumeX size={16} />}{tr('sound')}</span><small>{tr('soundLabel')}</small></span><button data-testid="button-toggle-sound" onClick={()=>updatePrefs('sound',!prefs.sound)} className={`switch ${prefs.sound?'on':''}`} aria-label={tr('sound')} aria-pressed={prefs.sound}><span/></button></label>
          <label style={settingRow}><span><span className="setting-title"><span style={{fontFamily:'DM Mono'}}>00:00</span>{tr('font')}</span><small>{prefs.fontSize} / 25</small></span><span style={{display:'flex',alignItems:'center',gap:12,minWidth:160}}><span style={{fontSize:10,opacity:.55}}>{tr('fontSmall')}</span><input data-testid="input-font-size" type="range" min="11" max="25" value={prefs.fontSize} onChange={e=>updatePrefs('fontSize',Number(e.target.value))} style={{width:100,accentColor:c.accent}}/><span style={{fontSize:10,opacity:.55}}>{tr('fontLarge')}</span></span></label>
          <button data-testid="button-settings-fullscreen" onClick={enterFullscreen} className="settings-button"><Expand size={15}/>{full?tr('leaveFullscreen'):tr('fullscreen')}</button>
          <div style={{height:1,background:'rgba(255,255,255,.1)'}}/>
          {!confirm?<div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10}}><button data-testid="button-reset-current" onClick={()=>setConfirm('current')} className="danger-button"><RotateCcw size={14}/>{tr('resetCurrent')}</button><button data-testid="button-reset-all" onClick={()=>setConfirm('all')} className="danger-button"><RotateCcw size={14}/>{tr('resetAll')}</button></div>:<div className="animate-in" role="alertdialog" style={{padding:14,borderRadius:14,border:'1px solid rgba(222,154,143,.38)',background:'rgba(170,71,62,.12)'}}><div style={{fontSize:13,marginBottom:13}}>{tr(confirm==='all'?'resetAllAsk':'resetAsk')}</div><div style={{display:'flex',justifyContent:'end',gap:8}}><button className="settings-button" onClick={()=>setConfirm('')}>{tr('cancel')}</button><button className="danger-button" onClick={doReset}>{tr('yes')}</button></div></div>}
        </div>}
        <div style={{display:'flex',justifyContent:'end',marginTop:22}}>{panel!=='settings'&&<button data-testid="button-close-panel" onClick={()=>setPanel('')} className="settings-button">{tr('close')}</button>}</div>
      </section>
    </div>}
  </main>;
}

const iconButton:CSSProperties={borderRadius:12,height:42,minWidth:42,padding:'0 13px',display:'inline-flex',alignItems:'center',justifyContent:'center',gap:9,color:'inherit'};
const closeButton:CSSProperties={width:38,height:38,borderRadius:12,display:'grid',placeItems:'center',background:'rgba(255,255,255,.06)',border:'1px solid rgba(255,255,255,.1)',color:'inherit'};
const numberInput:CSSProperties={width:'100%',background:'rgba(255,255,255,.06)',border:'1px solid rgba(255,255,255,.15)',borderRadius:12,padding:'14px 12px',fontFamily:'DM Mono',fontSize:20,color:'white'};
const selectStyle:CSSProperties={background:'#182128',border:'1px solid rgba(255,255,255,.16)',borderRadius:10,padding:'10px 12px',color:'white'};
const settingRow:CSSProperties={display:'flex',justifyContent:'space-between',alignItems:'center',gap:16};

export default App;
