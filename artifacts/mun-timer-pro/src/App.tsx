import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, Bell, Check, Clock3, Expand, Globe2, LockKeyhole, Pause, Play, RotateCcw, Settings2, Shield, Volume2, VolumeX, X } from 'lucide-react';

type Lang = 'en' | 'es' | 'fr' | 'ar';
type Status = 'idle' | 'running' | 'paused' | 'finished';
type Committee = { id: string; abbr: string; names: Record<Lang, string>; desc: Record<Lang, string>; accent: string; image: string };
type Timer = { duration: number; remaining: number; status: Status; deadline: number | null; fired: number[] };
type Prefs = { lang: Lang; brightness: number; sound: boolean; fontSize: number };
type Delegation = { id: number; country: string; notes: string };
type ServerTimer = { committeeId: string; durationSeconds: number; remainingSeconds: number; status: Status; deadlineAt: string | null; speakerDelegationId: number | null; updatedAt: string };
type PersistedSession = { accessToken: string; expiresAt: number };
type CommitteeSession = { committeeId: string; accessToken: string; delegations: Delegation[]; timer: ServerTimer; expiresAt: number };
type AdminCommittee = { id: string; abbreviation: string; name: string; active: boolean; sessionId: string | null; sessionStartedAt: string | null; lastSeenAt: string | null; timer: ServerTimer & { speakerCountry: string | null } };
type Intervention = { id: number; country: string; status: string; startedAt: string; endedAt: string | null; durationSeconds: number };
type ApiSession = { accessToken: string; expiresIn: number };
const STORAGE = 'mun-timer-pro-v1';
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ?? '';

class ApiRequestError extends Error {
  constructor(message:string,readonly status:number){
    super(message);
    this.name='ApiRequestError';
  }
}

async function requestApi(
  path: string,
  options: { method?: string; accessToken?: string; body?: unknown } = {},
): Promise<unknown> {
  const headers = new Headers();
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.accessToken) headers.set('Authorization', `Bearer ${options.accessToken}`);

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      throw new Error(`The committee service returned an invalid response (HTTP ${response.status}).`);
    }
  }
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : `Committee service request failed (HTTP ${response.status}).`;
    throw new ApiRequestError(message,response.status);
  }
  return payload;
}

function readApiSession(value: unknown): ApiSession | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('accessToken' in value) ||
    typeof value.accessToken !== 'string' ||
    !('expiresIn' in value) ||
    typeof value.expiresIn !== 'number'
  ) {
    return null;
  }
  return { accessToken: value.accessToken, expiresIn: value.expiresIn };
}

function readDelegations(value: unknown, committeeId: string): Delegation[] | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('committeeId' in value) ||
    value.committeeId !== committeeId ||
    !('delegations' in value) ||
    !Array.isArray(value.delegations)
  ) return null;
  const delegations: Delegation[] = [];
  for (const item of value.delegations) {
    if (
      !item ||
      typeof item !== 'object' ||
      !('id' in item) ||
      typeof item.id !== 'number' ||
      !('country' in item) ||
      typeof item.country !== 'string' ||
      !('notes' in item) ||
      typeof item.notes !== 'string'
    ) return null;
    delegations.push({id:item.id,country:item.country,notes:item.notes});
  }
  return delegations;
}

function readServerTimer(value: unknown, committeeId: string): ServerTimer | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('committeeId' in value) ||
    value.committeeId !== committeeId ||
    !('durationSeconds' in value) ||
    typeof value.durationSeconds !== 'number' ||
    !('remainingSeconds' in value) ||
    typeof value.remainingSeconds !== 'number' ||
    !('status' in value) ||
    !(['idle','running','paused','finished'] as unknown[]).includes(value.status) ||
    !('deadlineAt' in value) ||
    (value.deadlineAt !== null && typeof value.deadlineAt !== 'string') ||
    !('speakerDelegationId' in value) ||
    (value.speakerDelegationId !== null && typeof value.speakerDelegationId !== 'number') ||
    !('updatedAt' in value) ||
    typeof value.updatedAt !== 'string'
  ) return null;
  return {
    committeeId,
    durationSeconds:value.durationSeconds,
    remainingSeconds:value.remainingSeconds,
    status:value.status as Status,
    deadlineAt:value.deadlineAt,
    speakerDelegationId:value.speakerDelegationId,
    updatedAt:value.updatedAt
  };
}

function toLocalTimer(timer: ServerTimer, previous?: Timer): Timer {
  return {
    duration:timer.durationSeconds,
    remaining:timer.remainingSeconds,
    status:timer.status,
    deadline:timer.deadlineAt ? Date.parse(timer.deadlineAt) : null,
    fired:previous?.fired ?? []
  };
}

function readAdminDashboard(value: unknown): AdminCommittee[] | null {
  if (!value || typeof value !== 'object' || !('committees' in value) || !Array.isArray(value.committees)) return null;
  const result: AdminCommittee[] = [];
  for (const item of value.committees) {
    if (
      !item || typeof item !== 'object' ||
      !('id' in item) || typeof item.id !== 'string' ||
      !('abbreviation' in item) || typeof item.abbreviation !== 'string' ||
      !('name' in item) || typeof item.name !== 'string' ||
      !('active' in item) || typeof item.active !== 'boolean' ||
      !('sessionId' in item) || (item.sessionId !== null && typeof item.sessionId !== 'string') ||
      !('sessionStartedAt' in item) || (item.sessionStartedAt !== null && typeof item.sessionStartedAt !== 'string') ||
      !('lastSeenAt' in item) || (item.lastSeenAt !== null && typeof item.lastSeenAt !== 'string') ||
      !('timer' in item) || !item.timer || typeof item.timer !== 'object' ||
      !('speakerCountry' in item.timer) || (item.timer.speakerCountry !== null && typeof item.timer.speakerCountry !== 'string')
    ) return null;
    const timer=readServerTimer(item.timer,item.id);
    if(!timer)return null;
    result.push({
      id:item.id,
      abbreviation:item.abbreviation,
      name:item.name,
      active:item.active,
      sessionId:item.sessionId,
      sessionStartedAt:item.sessionStartedAt,
      lastSeenAt:item.lastSeenAt,
      timer:{...timer,speakerCountry:item.timer.speakerCountry}
    });
  }
  return result;
}

function readInterventions(value: unknown, committeeId: string): {items:Intervention[];nextOffset:number|null}|null {
  if (
    !value || typeof value !== 'object' ||
    !('committeeId' in value) || value.committeeId!==committeeId ||
    !('items' in value) || !Array.isArray(value.items) ||
    !('nextOffset' in value) || (value.nextOffset!==null && typeof value.nextOffset!=='number')
  ) return null;
  const items:Intervention[]=[];
  for(const item of value.items){
    if(
      !item || typeof item!=='object' ||
      !('id' in item) || typeof item.id!=='number' ||
      !('country' in item) || typeof item.country!=='string' ||
      !('status' in item) || typeof item.status!=='string' ||
      !('startedAt' in item) || typeof item.startedAt!=='string' ||
      !('endedAt' in item) || (item.endedAt!==null && typeof item.endedAt!=='string') ||
      !('durationSeconds' in item) || typeof item.durationSeconds!=='number'
    ) return null;
    items.push({id:item.id,country:item.country,status:item.status,startedAt:item.startedAt,endedAt:item.endedAt,durationSeconds:item.durationSeconds});
  }
  return {items,nextOffset:value.nextOffset};
}

const L: Record<Lang, Record<string, string>> = {
  en: {
    homeWordmark:'JUANRAMUN III', landingCommittee:'COMMITTEE', openTimers:'TIMERS',
    committeeAccess:'Committee access', accessCode:'Committee access code', accessHint:'Enter the code provided by your committee chair.', enterCommittee:'Enter committee', countries:'Countries', noCountries:'No country assignments have been added yet.', administrator:'Administrator', adminPassword:'Administrator password', adminSignIn:'Sign in as administrator', manageCodes:'Committee administration', targetCommittee:'Committee', newCommitteeCode:'New access code', saveCode:'Save code', codeSaved:'Committee code updated.', signOut:'Sign out of committee', speaker:'Speaking country', selectSpeaker:'Select a country to speak', activeSession:'ACTIVE', inactiveSession:'AVAILABLE', releaseSession:'Release session', lastActivity:'Last activity', speakingHistory:'Speaking history', loadOlder:'Load older entries', revealCode:'Show access code', hideCode:'Hide access code', countryNote:'Country notes', saveNote:'Save note', noPassword:'No access code configured', sessionStarted:'Session started', timerState:'Timer', adminCountries:'Delegations and notes', statusLabel:'Status',
    live:'LIVE SESSION', chair:'PRESIDING CHAIR', timer:'COMMITTEE TIMER', choose:'SELECT COMMITTEE', chooseHint:'Choose a committee to enter its live session.', settings:'SETTINGS', edit:'EDIT TIME', language:'Language', brightness:'Background brightness', sound:'Sound alert', font:'Timer size', fullscreen:'Enter full screen', leaveFullscreen:'Exit full screen', resetCurrent:'Reset this committee', resetAll:'❗DONT TOUCH❗', cancel:'Cancel', confirm:'Confirm', close:'Close', start:'Start', pause:'Pause', resume:'Resume', reset:'Reset', editTime:'Edit time', hours:'Hours', minutes:'Minutes', seconds:'Seconds', save:'Save time', statusIdle:'READY', statusRunning:'IN SESSION', statusPaused:'PAUSED', statusFinished:'TIME EXPIRED', remaining:'REMAINING', committee:'COMMITTEE', control:'CONTROL DESK', help:'Ctrl + Shift + M · committee selector', soundOn:'Enabled', soundOff:'Muted', fullscreenHint:'Press Esc to exit full screen', resetAsk:'Reset the current committee timer?', resetAllAsk:'Reset all 10 committee timers?', yes:'Yes, reset', error:'Could not activate full screen. Use your browser controls.', oneMinute:'One minute remaining.', tenSeconds:'Ten seconds remaining.', expired:'Speaking time has ended.', saved:'Timer updated.', resetDone:'Timer reset.', resetAllDone:'All committee timers reset.', selectLang:'Choose language', duration:'SESSION LENGTH', soundLabel:'End and time notices', brightnessLow:'Dim', brightnessHigh:'Bright', fontSmall:'Compact', fontLarge:'Large', shortNotice:'Notice', committeeCount:'10 COMMITTEES', keyboard:'KEYBOARD', noNegative:'Time must be zero or greater.'
  },
  es: {
    homeWordmark:'JUANRAMUN III', landingCommittee:'COMITÉ', openTimers:'TEMPORIZADORES',
    committeeAccess:'Acceso al comité', accessCode:'Código de acceso del comité', accessHint:'Introduce el código proporcionado por la mesa presidencial.', enterCommittee:'Entrar al comité', countries:'Países', noCountries:'Todavía no se han añadido países a este comité.', administrator:'Administración', adminPassword:'Contraseña de administración', adminSignIn:'Entrar como administrador', manageCodes:'Administración de comités', targetCommittee:'Comité', newCommitteeCode:'Nuevo código de acceso', saveCode:'Guardar código', codeSaved:'Código del comité actualizado.', signOut:'Cerrar sesión del comité', speaker:'País que interviene', selectSpeaker:'Selecciona el país que va a intervenir', activeSession:'ACTIVO', inactiveSession:'DISPONIBLE', releaseSession:'Liberar sesión', lastActivity:'Última actividad', speakingHistory:'Historial de intervenciones', loadOlder:'Cargar anteriores', revealCode:'Mostrar código', hideCode:'Ocultar código', countryNote:'Notas del país', saveNote:'Guardar nota', noPassword:'No hay código configurado', sessionStarted:'Sesión iniciada', timerState:'Temporizador', adminCountries:'Delegaciones y notas', statusLabel:'Estado',
    live:'SESIÓN EN VIVO', chair:'MESA PRESIDENCIAL', timer:'TEMPORIZADOR DEL COMITÉ', choose:'SELECCIONAR COMITÉ', chooseHint:'Elija un comité para entrar en su sesión en vivo.', settings:'AJUSTES', edit:'EDITAR TIEMPO', language:'Idioma', brightness:'Brillo del fondo', sound:'Aviso sonoro', font:'Tamaño del reloj', fullscreen:'Entrar en pantalla completa', leaveFullscreen:'Salir de pantalla completa', resetCurrent:'Reiniciar este comité', resetAll:'❗NO TOCAR❗', cancel:'Cancelar', confirm:'Confirmar', close:'Cerrar', start:'Iniciar', pause:'Pausar', resume:'Reanudar', reset:'Reiniciar', editTime:'Editar tiempo', hours:'Horas', minutes:'Minutos', seconds:'Segundos', save:'Guardar tiempo', statusIdle:'LISTO', statusRunning:'EN SESIÓN', statusPaused:'EN PAUSA', statusFinished:'TIEMPO AGOTADO', remaining:'RESTANTE', committee:'COMITÉ', control:'PANEL DE CONTROL', help:'Ctrl + Shift + M · selector de comités', soundOn:'Activado', soundOff:'Silenciado', fullscreenHint:'Pulse Esc para salir de pantalla completa', resetAsk:'¿Reiniciar el temporizador de este comité?', resetAllAsk:'¿Reiniciar los 10 temporizadores?', yes:'Sí, reiniciar', error:'No se pudo activar la pantalla completa. Use los controles del navegador.', oneMinute:'Queda un minuto.', tenSeconds:'Quedan diez segundos.', expired:'El tiempo de intervención ha terminado.', saved:'Temporizador actualizado.', resetDone:'Temporizador reiniciado.', resetAllDone:'Se reiniciaron todos los temporizadores.', selectLang:'Elegir idioma', duration:'DURACIÓN DE SESIÓN', soundLabel:'Avisos de tiempo y final', brightnessLow:'Tenue', brightnessHigh:'Brillante', fontSmall:'Compacto', fontLarge:'Grande', shortNotice:'Aviso', committeeCount:'', keyboard:'TECLADO', noNegative:'El tiempo debe ser cero o mayor.'
  },
  fr: {
    homeWordmark:'JUANRAMUN III', landingCommittee:'COMITÉ', openTimers:'CHRONOMÈTRES',
    committeeAccess:'Accès au comité', accessCode:'Code d’accès du comité', accessHint:'Saisissez le code fourni par la présidence du comité.', enterCommittee:'Entrer dans le comité', countries:'Pays', noCountries:'Aucune affectation de pays n’a encore été ajoutée.', administrator:'Administration', adminPassword:'Mot de passe administrateur', adminSignIn:'Connexion administrateur', manageCodes:'Administration des comités', targetCommittee:'Comité', newCommitteeCode:'Nouveau code d’accès', saveCode:'Enregistrer le code', codeSaved:'Code du comité mis à jour.', signOut:'Quitter le comité', speaker:'Pays intervenant', selectSpeaker:'Choisissez le pays qui va intervenir', activeSession:'ACTIF', inactiveSession:'DISPONIBLE', releaseSession:'Libérer la session', lastActivity:'Dernière activité', speakingHistory:'Historique des interventions', loadOlder:'Charger les précédentes', revealCode:'Afficher le code', hideCode:'Masquer le code', countryNote:'Notes du pays', saveNote:'Enregistrer la note', noPassword:'Aucun code configuré', sessionStarted:'Session commencée', timerState:'Chronomètre', adminCountries:'Délégations et notes', statusLabel:'Statut',
    live:'SÉANCE EN DIRECT', chair:'PRÉSIDENCE', timer:'CHRONOMÈTRE DU COMITÉ', choose:'CHOISIR UN COMITÉ', chooseHint:'Choisissez un comité pour rejoindre sa séance.', settings:'PARAMÈTRES', edit:'MODIFIER LE TEMPS', language:'Langue', brightness:'Luminosité du fond', sound:'Signal sonore', font:'Taille du chronomètre', fullscreen:'Passer en plein écran', leaveFullscreen:'Quitter le plein écran', resetCurrent:'Réinitialiser ce comité', resetAll:'❗PAS TOUCHER❗', cancel:'Annuler', confirm:'Confirmer', close:'Fermer', start:'Démarrer', pause:'Pause', resume:'Reprendre', reset:'Réinitialiser', editTime:'Modifier le temps', hours:'Heures', minutes:'Minutes', seconds:'Secondes', save:'Enregistrer', statusIdle:'PRÊT', statusRunning:'EN SÉANCE', statusPaused:'EN PAUSE', statusFinished:'TEMPS ÉCOULÉ', remaining:'RESTANT', committee:'COMITÉ', control:'POSTE DE CONTRÔLE', help:'Ctrl + Shift + M · sélecteur de comité', soundOn:'Activé', soundOff:'Muet', fullscreenHint:'Appuyez sur Échap pour quitter le plein écran', resetAsk:'Réinitialiser le chronomètre de ce comité ?', resetAllAsk:'Réinitialiser les 10 chronomètres ?', yes:'Oui, réinitialiser', error:'Impossible d’activer le plein écran. Utilisez les commandes du navigateur.', oneMinute:'Il reste une minute.', tenSeconds:'Il reste dix secondes.', expired:'Le temps de parole est écoulé.', saved:'Chronomètre mis à jour.', resetDone:'Chronomètre réinitialisé.', resetAllDone:'Tous les chronomètres ont été réinitialisés.', selectLang:'Choisir la langue', duration:'DURÉE DE SÉANCE', soundLabel:'Signaux de temps et de fin', brightnessLow:'Faible', brightnessHigh:'Élevée', fontSmall:'Compact', fontLarge:'Grand', shortNotice:'Signal', committeeCount:'', keyboard:'CLAVIER', noNegative:'Le temps doit être égal ou supérieur à zéro.'
  },
  ar: {
    homeWordmark:'JUANRAMUN III', landingCommittee:'اللجنة', openTimers:'المؤقّتات',
    committeeAccess:'الدخول إلى اللجنة', accessCode:'رمز دخول اللجنة', accessHint:'أدخل الرمز الذي قدمته رئاسة اللجنة.', enterCommittee:'دخول اللجنة', countries:'الدول', noCountries:'لم تتم إضافة دول لهذه اللجنة بعد.', administrator:'الإدارة', adminPassword:'كلمة مرور الإدارة', adminSignIn:'تسجيل دخول المسؤول', manageCodes:'إدارة اللجان', targetCommittee:'اللجنة', newCommitteeCode:'رمز دخول جديد', saveCode:'حفظ الرمز', codeSaved:'تم تحديث رمز اللجنة.', signOut:'تسجيل الخروج من اللجنة', speaker:'الدولة المتحدثة', selectSpeaker:'اختر الدولة التي ستتحدث', activeSession:'نشط', inactiveSession:'متاح', releaseSession:'تحرير الجلسة', lastActivity:'آخر نشاط', speakingHistory:'سجل المداخلات', loadOlder:'تحميل الأقدم', revealCode:'إظهار الرمز', hideCode:'إخفاء الرمز', countryNote:'ملاحظات الدولة', saveNote:'حفظ الملاحظة', noPassword:'لم يتم إعداد رمز دخول', sessionStarted:'بدأت الجلسة', timerState:'المؤقّت', adminCountries:'الوفود والملاحظات', statusLabel:'الحالة',
    live:'الجلسة مباشرة', chair:'رئاسة الجلسة', timer:'مؤقّت اللجنة', choose:'اختيار اللجنة', chooseHint:'اختر لجنة للدخول إلى جلستها المباشرة.', settings:'الإعدادات', edit:'تعديل الوقت', language:'اللغة', brightness:'سطوع الخلفية', sound:'تنبيه صوتي', font:'حجم المؤقّت', fullscreen:'دخول وضع ملء الشاشة', leaveFullscreen:'إنهاء وضع ملء الشاشة', resetCurrent:'إعادة ضبط هذه اللجنة', resetAll:'❗NO❗', cancel:'إلغاء', confirm:'تأكيد', close:'إغلاق', start:'بدء', pause:'إيقاف مؤقت', resume:'استئناف', reset:'إعادة ضبط', editTime:'تعديل الوقت', hours:'الساعات', minutes:'الدقائق', seconds:'الثواني', save:'حفظ الوقت', statusIdle:'جاهز', statusRunning:'الجلسة منعقدة', statusPaused:'متوقف مؤقتاً', statusFinished:'انتهى الوقت', remaining:'الوقت المتبقي', committee:'اللجنة', control:'مركز التحكم', help:'Ctrl + Shift + M · اختيار اللجنة', soundOn:'مفعّل', soundOff:'صامت', fullscreenHint:'اضغط Esc للخروج من ملء الشاشة', resetAsk:'إعادة ضبط مؤقّت هذه اللجنة؟', resetAllAsk:'إعادة ضبط مؤقّتات اللجان العشر؟', yes:'نعم، أعد الضبط', error:'تعذّر تفعيل ملء الشاشة. استخدم عناصر تحكم المتصفح.', oneMinute:'تبقّت دقيقة واحدة.', tenSeconds:'تبقّت عشر ثوانٍ.', expired:'انتهى وقت الكلمة.', saved:'تم تحديث المؤقّت.', resetDone:'تمت إعادة ضبط المؤقّت.', resetAllDone:'تمت إعادة ضبط جميع المؤقّتات.', selectLang:'اختيار اللغة', duration:'مدة الجلسة', soundLabel:'تنبيهات الوقت والنهاية', brightnessLow:'خافت', brightnessHigh:'ساطع', fontSmall:'صغير', fontLarge:'كبير', shortNotice:'تنبيه', committeeCount:'١٠ لجان', keyboard:'لوحة المفاتيح', noNegative:'يجب أن يكون الوقت صفراً أو أكثر.'
  }
};

const threeSecondNotice: Record<Lang, string> = {
  en: 'Three seconds remaining.',
  es: 'Quedan tres segundos.',
  fr: 'Il reste trois secondes.',
  ar: 'تبقّت ثلاث ثوانٍ.'
};

const committees: Committee[] = [
  {id:'oms',abbr:'OMS',names:{en:'World Health Organization',es:'Organización Mundial de la Salud',fr:'Organisation mondiale de la santé',ar:'منظمة الصحة العالمية'},desc:{en:'Global health, science & preparedness',es:'Salud mundial, ciencia y preparación',fr:'Santé mondiale, science et préparation',ar:'الصحة العالمية والعلوم والتأهب'},accent:'#77c6b9',image:'oms'},
  {id:'cdh',abbr:'CDH',names:{en:'Human Rights Council',es:'Consejo de Derechos Humanos',fr:'Conseil des droits de l’homme',ar:'مجلس حقوق الإنسان'},desc:{en:'Rights, equality & international justice',es:'Derechos, igualdad y justicia internacional',fr:'Droits, égalité et justice internationale',ar:'الحقوق والمساواة والعدالة الدولية'},accent:'#d5b67b',image:'cdh'},
  {id:'ag',abbr:'AG',names:{en:'General Assembly',es:'Asamblea General',fr:'Assemblée générale',ar:'الجمعية العامة'},desc:{en:'The principal forum for global dialogue',es:'El principal foro para el diálogo mundial',fr:'Le principal forum du dialogue mondial',ar:'المنتدى الرئيسي للحوار العالمي'},accent:'#d6a966',image:'ag'},
  {id:'copuos',abbr:'COPUOS',names:{en:'Committee on the Peaceful Uses of Outer Space',es:'Comité de las Naciones Unidas sobre la Utilización del Espacio Ultraterrestre con Fines Pacíficos',fr:'Comité des Nations Unies pour l’utilisation pacifique de l’espace extra-atmosphérique',ar:'لجنة الأمم المتحدة لاستخدام الفضاء الخارجي في الأغراض السلمية'},desc:{en:'Peaceful cooperation beyond Earth',es:'Cooperación pacífica más allá de la Tierra',fr:'Coopération pacifique au-delà de la Terre',ar:'التعاون السلمي خارج كوكب الأرض'},accent:'#9ac9dc',image:'copuos'},
  {id:'pnue',abbr:'PNUE',names:{en:'United Nations Environment Programme',es:'Programa de las Naciones Unidas para el Medio Ambiente',fr:'Programme des Nations Unies pour l’environnement',ar:'برنامج الأمم المتحدة للبيئة'},desc:{en:'Climate, nature & a sustainable future',es:'Clima, naturaleza y futuro sostenible',fr:'Climat, nature et avenir durable',ar:'المناخ والطبيعة ومستقبل مستدام'},accent:'#9ec590',image:'pnue'},
  {id:'csnu',abbr:'CSNU',names:{en:'United Nations Security Council',es:'Consejo de Seguridad de las Naciones Unidas',fr:'Conseil de sécurité des Nations Unies',ar:'مجلس الأمن التابع للأمم المتحدة'},desc:{en:'Peace, security & collective action',es:'Paz, seguridad y acción colectiva',fr:'Paix, sécurité et action collective',ar:'السلام والأمن والعمل الجماعي'},accent:'#8eb3d1',image:'csnu'},
  {id:'unwomen',abbr:'UN WOMEN',names:{en:'United Nations Entity for Gender Equality and the Empowerment of Women',es:'Entidad de las Naciones Unidas para la Igualdad de Género y el Empoderamiento de las Mujeres',fr:'Entité des Nations Unies pour l’égalité des sexes et l’autonomisation des femmes',ar:'هيئة الأمم المتحدة للمساواة بين الجنسين وتمكين المرأة'},desc:{en:'Gender equality & women’s leadership',es:'Igualdad de género y liderazgo de las mujeres',fr:'Égalité des genres et leadership des femmes',ar:'المساواة بين الجنسين وقيادة المرأة'},accent:'#d99aab',image:'onu-mujeres'},
  {id:'unicef',abbr:'UNICEF',names:{en:'United Nations Children’s Fund',es:'Fondo de las Naciones Unidas para la Infancia',fr:'Fonds des Nations Unies pour l’enfance',ar:'منظمة الأمم المتحدة للطفولة'},desc:{en:'Child welfare, protection & education',es:'Bienestar, protección y educación infantil',fr:'Bien-être, protection et éducation des enfants',ar:'رفاه الأطفال وحمايتهم وتعليمهم'},accent:'#e4a38e',image:'unicef'},
  {id:'onudc',abbr:'ONUDC',names:{en:'United Nations Office on Drugs and Crime',es:'Oficina de las Naciones Unidas contra la Droga y el Delito',fr:'Office des Nations Unies contre la drogue et le crime',ar:'مكتب الأمم المتحدة المعني بالمخدرات والجريمة'},desc:{en:'International law & crime prevention',es:'Derecho internacional y prevención del delito',fr:'Droit international et prévention du crime',ar:'القانون الدولي ومنع الجريمة'},accent:'#c5b18d',image:'onudc'},
  {id:'unesco',abbr:'UNESCO',names:{en:'United Nations Educational, Scientific and Cultural Organization',es:'Organización de las Naciones Unidas para la Educación, la Ciencia y la Cultura',fr:'Organisation des Nations Unies pour l’éducation, la science et la culture',ar:'منظمة الأمم المتحدة للتربية والعلم والثقافة'},desc:{en:'Education, culture, science & heritage',es:'Educación, cultura, ciencia y patrimonio',fr:'Éducation, culture, science et patrimoine',ar:'التعليم والثقافة والعلوم والتراث'},accent:'#cfb67f',image:'unesco'}
];

const committeeOfficers: Record<string, {chair:string;coChair:string}> = {
  oms:{chair:'Lila Messal',coChair:'Ali Bennani'},
  cdh:{chair:'Malak Zehraoui',coChair:'Hamza Majait'},
  ag:{chair:'Lyna Bencherki',coChair:'Malik Lahlou'},
  copuos:{chair:'Mehdi Bentayeb',coChair:'Mya Raiss'},
  pnue:{chair:'Ines Rafi',coChair:'Yasmine Abourizk'},
  csnu:{chair:'Yasmin Ait',coChair:'Ghali Chahir'},
  unwomen:{chair:'Shadine Alkass',coChair:'Lina Maaroufi'},
  unicef:{chair:'Lyn Aaminou',coChair:'Ismail Mazouz'},
  onudc:{chair:'Saad Aouf',coChair:'Tassnim Aboussaouab'},
  unesco:{chair:'Rania Zaki',coChair:'Sabrine Bennouna'}
};

const defaultTimer = (): Timer => ({duration:300,remaining:300,status:'idle',deadline:null,fired:[]});
function readSaved(): {prefs:Prefs;active:string;sessions:Record<string,PersistedSession>} {
  const defaults: Prefs = {lang:'en',brightness:64,sound:false,fontSize:16};
  try {
    const raw=localStorage.getItem(STORAGE);
    if(raw){
      const parsed=JSON.parse(raw);
      const sessions:Record<string,PersistedSession>={};
      if(parsed.sessions&&typeof parsed.sessions==='object'&&!Array.isArray(parsed.sessions)){
        for(const [committeeId,session] of Object.entries(parsed.sessions)){
          if(
            committees.some(committee=>committee.id===committeeId)&&
            session&&typeof session==='object'&&
            'accessToken'in session&&typeof session.accessToken==='string'&&
            'expiresAt'in session&&typeof session.expiresAt==='number'&&Number.isFinite(session.expiresAt)
          )sessions[committeeId]={accessToken:session.accessToken,expiresAt:session.expiresAt};
        }
      }
      return {prefs:{...defaults,...parsed.prefs},active:parsed.active||'ag',sessions};
    }
  } catch { /* recover with clean defaults */ }
  return {prefs:defaults,active:'ag',sessions:{}};
}
function clamp(v:number,min:number,max:number){return Math.min(max,Math.max(min,v));}
function formatTime(total:number){const t=Math.max(0,total),h=Math.floor(t/3600),m=Math.floor((t%3600)/60),s=t%60;return h>0?[h,m,s].map(x=>String(x).padStart(2,'0')).join(':'):[m,s].map(x=>String(x).padStart(2,'0')).join(':');}

function App() {
  const saved=useMemo(readSaved,[]);
  const [timers,setTimers]=useState<Record<string,Timer>>(()=>Object.fromEntries(committees.map(c=>[c.id,defaultTimer()])));
  const [prefs,setPrefs]=useState<Prefs>(saved.prefs);
  const [active,setActive]=useState(committees.some(c=>c.id===saved.active)?saved.active:'ag');
  const [view,setView]=useState<'home'|'timer'>('home');
  const [panel,setPanel]=useState<''|'picker'|'settings'|'edit'|'chair-login'|'roster'|'admin-login'|'admin-dashboard'>('');
  const [confirm,setConfirm]=useState<''|'current'>('');
  const [notice,setNotice]=useState('');
  const [tick,setTick]=useState(Date.now());
  const [error,setError]=useState('');
  const [apiMessage,setApiMessage]=useState('');
  const [authBusy,setAuthBusy]=useState(false);
  const [committeeSession,setCommitteeSession]=useState<CommitteeSession|null>(null);
  const [persistedSessions,setPersistedSessions]=useState<Record<string,PersistedSession>>(saved.sessions);
  const [selectedDelegationId,setSelectedDelegationId]=useState<number|null>(null);
  const [committeeAccessCode,setCommitteeAccessCode]=useState('');
  const [adminAccessCode,setAdminAccessCode]=useState('');
  const [adminToken,setAdminToken]=useState('');
  const [adminCommittee,setAdminCommittee]=useState('ag');
  const [adminNewCode,setAdminNewCode]=useState('');
  const [adminDashboard,setAdminDashboard]=useState<AdminCommittee[]>([]);
  const [adminDelegations,setAdminDelegations]=useState<Delegation[]>([]);
  const [adminInterventions,setAdminInterventions]=useState<Intervention[]>([]);
  const [adminNextOffset,setAdminNextOffset]=useState<number|null>(null);
  const [revealedPassword,setRevealedPassword]=useState<string|null|undefined>(undefined);
  const [noteDrafts,setNoteDrafts]=useState<Record<number,string>>({});
  const activeRef=useRef(active); activeRef.current=active;
  const pRef=useRef(prefs); pRef.current=prefs;
  const committeeSessionRef=useRef(committeeSession); committeeSessionRef.current=committeeSession;
  const c=committees.find(x=>x.id===active)!;
  const timer=timers[active]||defaultTimer();
  const remaining=timer.status==='running'&&timer.deadline?Math.max(0,Math.ceil((timer.deadline-tick)/1000)):timer.remaining;
  const tr=(key:string)=>L[prefs.lang][key]||key;

  const loadCommitteeData=useCallback(async(committeeId:string,accessToken:string)=>{
    const [rosterResponse,timerResponse]=await Promise.all([
      requestApi(`/api/committees/${encodeURIComponent(committeeId)}/delegations`,{accessToken}),
      requestApi(`/api/committees/${encodeURIComponent(committeeId)}/timer`,{accessToken})
    ]);
    const delegations=readDelegations(rosterResponse,committeeId);
    const serverTimer=readServerTimer(timerResponse,committeeId);
    if(!delegations||!serverTimer)throw new Error('The committee service returned invalid session data.');
    return {delegations,timer:serverTimer};
  },[]);

  useEffect(()=>{const id=window.setInterval(()=>setTick(Date.now()),200);return()=>clearInterval(id)},[]);
  useEffect(()=>{
    let activeEffect=true;
    const savedSession=persistedSessions[active];
    if(!savedSession||committeeSessionRef.current?.committeeId===active)return;
    if(savedSession.expiresAt<=Date.now()){
      setPersistedSessions(previous=>{const next={...previous};delete next[active];return next;});
      setApiMessage(prefs.lang==='es'?'La sesión ha caducado; el administrador debe liberar el comité.':'The session expired; an administrator must release this committee.');
      return;
    }
    void loadCommitteeData(active,savedSession.accessToken).then(data=>{
      if(!activeEffect)return;
      setCommitteeSession({committeeId:active,accessToken:savedSession.accessToken,...data,expiresAt:savedSession.expiresAt});
      setTimers(previous=>({...previous,[active]:toLocalTimer(data.timer,previous[active])}));
      setSelectedDelegationId(data.timer.speakerDelegationId);
      setView('timer');
      setApiMessage('');
    }).catch(cause=>{
      if(!activeEffect)return;
      setPersistedSessions(previous=>{const next={...previous};delete next[active];return next;});
      setApiMessage(cause instanceof Error?cause.message:'Could not restore the committee session.');
    });
    return()=>{activeEffect=false;};
  },[active,persistedSessions,loadCommitteeData]);
  useEffect(()=>{
    const session=committeeSession;
    if(!session)return;
    let activeEffect=true;
    let requestPending=false;
    const poll=async()=>{
      if(requestPending)return;
      requestPending=true;
      try{
        const response=await requestApi(`/api/committees/${encodeURIComponent(session.committeeId)}/timer`,{accessToken:session.accessToken});
        const serverTimer=readServerTimer(response,session.committeeId);
        if(!serverTimer)throw new Error('The committee service returned an invalid timer.');
        if(activeEffect){
          setCommitteeSession(current=>current?.accessToken===session.accessToken?{...current,timer:serverTimer}:current);
          setTimers(previous=>({...previous,[session.committeeId]:toLocalTimer(serverTimer,previous[session.committeeId])}));
          setApiMessage('');
        }
      }catch(cause){
        if(activeEffect&&cause instanceof ApiRequestError&&cause.status===401){
          setPersistedSessions(previous=>{const next={...previous};delete next[session.committeeId];return next;});
          setCommitteeSession(current=>current?.accessToken===session.accessToken?null:current);
          setView('home');
          setPanel('');
          setApiMessage(cause.message);
        }else if(activeEffect)setApiMessage(cause instanceof Error?cause.message:'Could not synchronize the committee timer.');
      }finally{requestPending=false;}
    };
    void poll();
    const interval=window.setInterval(()=>void poll(),2000);
    return()=>{activeEffect=false;clearInterval(interval);};
  },[committeeSession?.committeeId,committeeSession?.accessToken]);
  useEffect(()=>{const payload={prefs,active,sessions:persistedSessions};try{localStorage.setItem(STORAGE,JSON.stringify(payload))}catch{/* storage unavailable */}},[prefs,active,persistedSessions]);
  useEffect(()=>{document.documentElement.lang=prefs.lang;document.documentElement.dir=prefs.lang==='ar'?'rtl':'ltr';},[prefs.lang]);
  const showNotice=useCallback((text:string)=>{setNotice(text);window.setTimeout(()=>setNotice(''),3200)},[]);
  const audioContextRef=useRef<AudioContext|null>(null);
  const unlockAudio=useCallback(()=>{
    if(!pRef.current.sound)return;
    try{
      const AudioWindow=window as typeof window & {webkitAudioContext?:typeof AudioContext};
      const AudioCtor=window.AudioContext||AudioWindow.webkitAudioContext;
      if(!AudioCtor)return;
      if(!audioContextRef.current)audioContextRef.current=new AudioCtor();
      if(audioContextRef.current.state==='suspended')void audioContextRef.current.resume();
    }catch{/* audio is optional */}
  },[]);
  const beep=useCallback((kind:'ten'|'three'|'end')=>{
    if(!pRef.current.sound)return;
    unlockAudio();
    try{
      const ctx=audioContextRef.current;
      if(!ctx)return;
      const notes=kind==='ten'?[660,660]:kind==='three'?[880]:[880,660,440];
      notes.forEach((frequency,index)=>{
        const startAt=ctx.currentTime+(kind==='ten'?index*.13:index*.09);
        const osc=ctx.createOscillator();
        const gain=ctx.createGain();
        osc.type=kind==='end'?'triangle':'sine';
        osc.frequency.setValueAtTime(frequency,startAt);
        gain.gain.setValueAtTime(.001,startAt);
        gain.gain.exponentialRampToValueAtTime(kind==='end'?.07:.09,startAt+.012);
        gain.gain.exponentialRampToValueAtTime(.001,startAt+(kind==='ten'?.11:.16));
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(startAt);
        osc.stop(startAt+(kind==='ten'?.12:.17));
      });
    }catch{/* audio is optional */}
  },[unlockAudio]);
  const patchTimer=(id:string,fn:(t:Timer)=>Timer)=>setTimers(prev=>({...prev,[id]:fn(prev[id]||defaultTimer())}));
  const expiredRef=useRef<Record<string,boolean>>({});
  useEffect(()=>{
    Object.entries(timers).forEach(([id,t])=>{
      if(t.status!=='running'||!t.deadline)return;
      const left=Math.max(0,Math.ceil((t.deadline-Date.now())/1000));
      if(left===0&&!expiredRef.current[id]){
        expiredRef.current[id]=true;
        setTimers(prev=>({...prev,[id]:{...prev[id],remaining:0,status:'finished',deadline:null,fired:[...prev[id].fired.filter(mark=>mark!==0),0]}}));
        if(activeRef.current===id){showNotice(L[pRef.current.lang].expired);beep('end');}
        return;
      }
      if(left>0){
        const reached:number[]=[];
        if(left<=60&&!t.fired.includes(60))reached.push(60);
        if(left<=10&&!t.fired.includes(10))reached.push(10);
        if(left<=3&&!t.fired.includes(3))reached.push(3);
        if(reached.length){
          patchTimer(id,old=>({...old,remaining:left,fired:[...old.fired,...reached.filter(mark=>!old.fired.includes(mark))]}));
          if(activeRef.current===id){
            if(reached.includes(3)){showNotice(threeSecondNotice[pRef.current.lang]);beep('three');}
            else if(reached.includes(10)){showNotice(L[pRef.current.lang].tenSeconds);beep('ten');}
            else if(reached.includes(60)){showNotice(L[pRef.current.lang].oneMinute);}
          }
        }
      }
    });
  },[tick]); // deadline checks are intentionally timestamp-based
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(e.ctrlKey&&e.shiftKey&&e.key.toLowerCase()==='m'){e.preventDefault();setPanel(v=>v==='picker'?'':'picker');setConfirm('');}
      if(e.key==='Escape'){setPanel('');setConfirm('');}
    };window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);
  },[]);
  const [timerBusy,setTimerBusy]=useState(false);
  const performTimerAction=async(action:'start'|'pause'|'reset'|'set-duration',values:{delegationId?:number;durationSeconds?:number}={})=>{
    if(!committeeSession||committeeSession.committeeId!==active)return;
    setTimerBusy(true);
    setApiMessage('');
    try{
      const response=await requestApi(`/api/committees/${encodeURIComponent(active)}/timer`,{
        method:'PUT',
        accessToken:committeeSession.accessToken,
        body:{action,...values}
      });
      const serverTimer=readServerTimer(response,active);
      if(!serverTimer)throw new Error('The committee service returned an invalid timer.');
      setCommitteeSession(current=>current?.accessToken===committeeSession.accessToken?{...current,timer:serverTimer}:current);
      setTimers(previous=>({...previous,[active]:toLocalTimer(serverTimer,previous[active])}));
      setSelectedDelegationId(serverTimer.speakerDelegationId);
      expiredRef.current[active]=false;
      if(action==='reset')showNotice(tr('resetDone'));
      if(action==='set-duration')showNotice(tr('saved'));
      setPanel(action==='set-duration'?'':'');
      setConfirm('');
    }catch(cause){
      setApiMessage(cause instanceof Error?cause.message:'Could not update the committee timer.');
    }finally{setTimerBusy(false);}
  };
  const start=()=>{
    unlockAudio();
    if((timer.status==='idle'||timer.status==='finished')&&!selectedDelegationId){
      setApiMessage(prefs.lang==='es'?'Selecciona el país que va a intervenir.':'Select the country that will speak.');
      setPanel('roster');
      return;
    }
    void performTimerAction('start',selectedDelegationId?{delegationId:selectedDelegationId}:{});
  };
  const pause=()=>void performTimerAction('pause');
  const resetOne=()=>void performTimerAction('reset');
  const doReset=()=>{resetOne();setConfirm('');};
  const updatePrefs=(key:keyof Prefs,value:Prefs[keyof Prefs])=>{
    pRef.current={...pRef.current,[key]:value} as Prefs;
    setPrefs(p=>({...p,[key]:value} as Prefs));
    if(key==='sound'&&value===true)unlockAudio();
  };
  const enterFullscreen=async()=>{try{if(!document.fullscreenElement)await document.documentElement.requestFullscreen();else await document.exitFullscreen();setError('')}catch{setError(tr('error'))}};
  const [full,setFull]=useState(!!document.fullscreenElement);
  useEffect(()=>{const f=()=>setFull(!!document.fullscreenElement);document.addEventListener('fullscreenchange',f);return()=>document.removeEventListener('fullscreenchange',f)},[]);
  const bg=timer.status==='paused'&&view==='timer'?'url("/backgrounds/test.jpg")':`url("/backgrounds/${c.image}.jpg")`;
  const [editValues,setEditValues]=useState({h:0,m:5,s:0});
  const openEdit=()=>{setEditValues({h:Math.floor(timer.duration/3600),m:Math.floor(timer.duration%3600/60),s:timer.duration%60});setPanel('edit')};
  const saveEdit=()=>{const total=Number(editValues.h)*3600+Number(editValues.m)*60+Number(editValues.s);if(total<0){showNotice(tr('noNegative'));return;}void performTimerAction('set-duration',{durationSeconds:total});};
  const loadAdminDashboard=useCallback(async(token:string)=>{
    const dashboard=readAdminDashboard(await requestApi('/api/admin/dashboard',{accessToken:token}));
    if(!dashboard)throw new Error('The administration service returned invalid committee data.');
    setAdminDashboard(dashboard);
  },[]);
  const loadAdminDetails=useCallback(async(committeeId:string,token:string,offset=0,append=false)=>{
    const [delegationsResponse,interventionsResponse]=await Promise.all([
      requestApi(`/api/admin/committees/${encodeURIComponent(committeeId)}/delegations`,{accessToken:token}),
      requestApi(`/api/admin/committees/${encodeURIComponent(committeeId)}/interventions?offset=${offset}&limit=100`,{accessToken:token})
    ]);
    const delegations=readDelegations(delegationsResponse,committeeId);
    const interventions=readInterventions(interventionsResponse,committeeId);
    if(!delegations||!interventions)throw new Error('The administration service returned invalid committee details.');
    setAdminDelegations(delegations);
    setNoteDrafts(Object.fromEntries(delegations.map(delegation=>[delegation.id,delegation.notes])));
    setAdminInterventions(current=>append?[...current,...interventions.items]:interventions.items);
    setAdminNextOffset(interventions.nextOffset);
  },[]);
  useEffect(()=>{
    if(panel!=='admin-dashboard'||!adminToken)return;
    let activeEffect=true;
    const refresh=async()=>{
      try{await loadAdminDashboard(adminToken);}
      catch(cause){if(activeEffect)setApiMessage(cause instanceof Error?cause.message:'Could not refresh the administration dashboard.');}
    };
    void refresh();
    const interval=window.setInterval(()=>void refresh(),5000);
    return()=>{activeEffect=false;clearInterval(interval);};
  },[panel,adminToken,loadAdminDashboard]);
  const submitCommitteeLogin=async()=>{
    setApiMessage('');
    setAuthBusy(true);
    let acquiredToken:string|undefined;
    try{
      const session=readApiSession(await requestApi(`/api/committees/${encodeURIComponent(active)}/login`,{method:'POST',body:{password:committeeAccessCode}}));
      if(!session)throw new Error('The committee service returned an invalid session.');
      acquiredToken=session.accessToken;
      const data=await loadCommitteeData(active,session.accessToken);
      const expiresAt=Date.now()+session.expiresIn*1000;
      setCommitteeSession({committeeId:active,accessToken:session.accessToken,...data,expiresAt});
      setPersistedSessions(previous=>({...previous,[active]:{accessToken:session.accessToken,expiresAt}}));
      setTimers(previous=>({...previous,[active]:toLocalTimer(data.timer,previous[active])}));
      setSelectedDelegationId(data.timer.speakerDelegationId);
      setCommitteeAccessCode('');
      setView('timer');
      setPanel('');
    }catch(cause){
      const message=cause instanceof Error?cause.message:'Could not connect to the committee service.';
      if(acquiredToken){
        try{await requestApi(`/api/committees/${encodeURIComponent(active)}/logout`,{method:'POST',accessToken:acquiredToken});}
        catch{setApiMessage(`${message} The session could not be released; ask the administrator to release it.`);return;}
      }
      setApiMessage(message);
    }
    finally{setAuthBusy(false);}
  };
  const submitAdminLogin=async()=>{
    setApiMessage('');
    setAuthBusy(true);
    try{
      const session=readApiSession(await requestApi('/api/admin/login',{method:'POST',body:{password:adminAccessCode}}));
      if(!session)throw new Error('The committee service returned an invalid administrator session.');
      setAdminToken(session.accessToken);
      await Promise.all([loadAdminDashboard(session.accessToken),loadAdminDetails(adminCommittee,session.accessToken)]);
      setAdminAccessCode('');
      setPanel('admin-dashboard');
    }catch(cause){setApiMessage(cause instanceof Error?cause.message:'Could not connect to the committee service.');}
    finally{setAuthBusy(false);}
  };
  const saveCommitteeCode=async()=>{
    setApiMessage('');
    setAuthBusy(true);
    try{
      await requestApi(`/api/admin/committees/${encodeURIComponent(adminCommittee)}/password`,{method:'PUT',accessToken:adminToken,body:{password:adminNewCode}});
      setRevealedPassword(adminNewCode);
      setAdminNewCode('');
      setApiMessage(tr('codeSaved'));
      await loadAdminDashboard(adminToken);
    }catch(cause){setApiMessage(cause instanceof Error?cause.message:'Could not connect to the committee service.');}
    finally{setAuthBusy(false);}
  };
  const saveDelegationNote=async(delegation:Delegation)=>{
    setApiMessage('');
    try{
      const updated=await requestApi(`/api/admin/committees/${encodeURIComponent(adminCommittee)}/delegations/${delegation.id}/note`,{
        method:'PUT',accessToken:adminToken,body:{note:noteDrafts[delegation.id]??''}
      });
      const savedNote=updated&&typeof updated==='object'&&'notes'in updated&&typeof updated.notes==='string'?updated.notes:null;
      if(savedNote===null)throw new Error('The administration service returned an invalid note.');
      setAdminDelegations(previous=>previous.map(item=>item.id===delegation.id?{...item,notes:savedNote}:item));
      setApiMessage(prefs.lang==='es'?'Nota guardada.':'Note saved.');
    }catch(cause){setApiMessage(cause instanceof Error?cause.message:'Could not save this delegation note.');}
  };
  const releaseCommittee=async(committee:AdminCommittee)=>{
    if(!committee.sessionId)return;
    setApiMessage('');
    try{
      await requestApi(`/api/admin/committees/${encodeURIComponent(committee.id)}/session`,{
        method:'DELETE',accessToken:adminToken,body:{sessionId:committee.sessionId}
      });
      await loadAdminDashboard(adminToken);
      setApiMessage(prefs.lang==='es'?'Sesión del comité liberada.':'Committee session released.');
    }catch(cause){setApiMessage(cause instanceof Error?cause.message:'Could not release the committee session.');}
  };
  const revealCommitteePassword=async()=>{
    setApiMessage('');
    try{
      const response=await requestApi(`/api/admin/committees/${encodeURIComponent(adminCommittee)}/password`,{accessToken:adminToken});
      if(!response||typeof response!=='object'||!('configured'in response)||typeof response.configured!=='boolean'||!('password'in response)||(response.password!==null&&typeof response.password!=='string'))throw new Error('The administration service returned an invalid password response.');
      setRevealedPassword(response.password);
      if(!response.configured)setApiMessage(prefs.lang==='es'?'Este comité aún no tiene código.':'This committee does not have a code yet.');
    }catch(cause){setApiMessage(cause instanceof Error?cause.message:'Could not retrieve the committee code.');}
  };
  const selectAdminCommittee=async(id:string)=>{
    setAdminCommittee(id);
    setAdminInterventions([]);
    setAdminNextOffset(null);
    setRevealedPassword(undefined);
    setApiMessage('');
    try{await loadAdminDetails(id,adminToken);}
    catch(cause){setApiMessage(cause instanceof Error?cause.message:'Could not load committee details.');}
  };
  const leaveCommittee=async()=>{
    const restored=persistedSessions[active];
    const current=committeeSessionRef.current;
    const session=current?.committeeId===active?current:restored?{committeeId:active,accessToken:restored.accessToken,expiresAt:restored.expiresAt}:null;
    if(!session){setView('home');setPanel('');return true;}
    setAuthBusy(true);
    setApiMessage('');
    try{
      await requestApi(`/api/committees/${encodeURIComponent(session.committeeId)}/logout`,{method:'POST',accessToken:session.accessToken});
      setPersistedSessions(previous=>{const next={...previous};delete next[session.committeeId];return next;});
      setCommitteeSession(null);
      setSelectedDelegationId(null);
      setView('home');
      setPanel('');
      return true;
    }catch(cause){setApiMessage(cause instanceof Error?cause.message:'Could not sign out of this committee.');}
    finally{setAuthBusy(false);}
    return false;
  };
  const requestTimerAccess=()=>{
    if(committeeSession?.committeeId===active&&committeeSession.expiresAt>Date.now()){setView('timer');return;}
    if(persistedSessions[active]?.expiresAt>Date.now()){
      setApiMessage(prefs.lang==='es'?'Restaurando la sesión del comité…':'Restoring committee session…');
      return;
    }
    setCommitteeAccessCode('');
    setApiMessage('');
    setPanel('chair-login');
  };
  const changeCommittee=async(id:string)=>{
    if(id!==active&&committeeSessionRef.current){
      if(!await leaveCommittee())return;
    }
    setActive(id);
    setPanel('');
    setApiMessage('');
    setError('');
  };
  const statusText=tr(timer.status==='idle'?'statusIdle':timer.status==='running'?'statusRunning':timer.status==='paused'?'statusPaused':'statusFinished');
  const statusColor=timer.status==='running'?'#91d3c5':timer.status==='finished'?'#e49a8f':'#d7c58f';
  const panelTitle=panel==='picker'?'choose':panel==='settings'?'settings':panel==='chair-login'?'committeeAccess':panel==='roster'?'countries':panel==='admin-login'?'administrator':panel==='admin-dashboard'?'manageCodes':'edit';

  return <main className={`timer-app ${full?'fullscreen-mode':''}`} style={{'--committee-bg':bg,'--accent-color':c.accent,'--brightness':prefs.brightness/100} as CSSProperties}>
    <div className="grain"/>
    {view==='timer'&&<><header className="utility-controls" style={{position:'absolute',top:0,left:0,right:0,zIndex:3,display:'flex',alignItems:'center',justifyContent:'space-between',padding:'clamp(16px,3vw,34px) clamp(18px,4vw,54px)',gap:16}}>
      <div style={{display:'flex',alignItems:'center',gap:12}}>
        <button aria-label={tr('signOut')} title={tr('signOut')} data-testid="button-return-home" onClick={()=>void leaveCommittee()} disabled={authBusy} className="glass utility-button" style={{...iconButton,padding:'0 11px'}}><ArrowLeft size={17}/></button>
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
    </>}
    {view==='home'&&<section className="landing-page" aria-label="JUANRAMUN III committee selection" style={{minHeight:'100dvh',position:'relative',display:'grid',gridTemplateRows:'1fr auto',alignItems:'center',padding:'clamp(28px,5vw,72px) clamp(24px,7vw,112px)',textAlign:'start'}}>
      <button data-testid="button-admin" onClick={()=>{setApiMessage('');setPanel('admin-login')}} className="glass utility-button" style={{...iconButton,position:'absolute',top:20,right:20,color:'inherit'}}><Shield size={15}/><span className="desktop-label">{tr('administrator')}</span></button>
      <div className="animate-in" style={{width:'min(860px,78vw)',marginTop:'clamp(20px,8vh,90px)'}}>
        <div style={{fontFamily:'DM Mono',fontSize:'clamp(11px,.9vw,13px)',letterSpacing:'.34em',color:c.accent,marginBottom:'clamp(18px,3vh,34px)',textTransform:'uppercase'}}>JUANRAMUN · 2026</div>
        <h1 data-testid="text-landing-wordmark" style={{fontSize:'clamp(52px,9vw,128px)',lineHeight:.82,letterSpacing:'-.065em',margin:0,fontWeight:700,textShadow:'0 10px 44px rgba(0,0,0,.38)'}}>JUANRAMUN<br/><span style={{color:c.accent}}>III</span></h1>
      </div>
      <div className="animate-in landing-controls" style={{width:'min(760px,100%)',display:'grid',gridTemplateColumns:'minmax(0,1fr) auto',gap:14,alignItems:'end',paddingBottom:'clamp(8px,3vh,28px)',animationDelay:'120ms'}}>
        <div>
          <label htmlFor="landing-committee" style={{display:'block',fontFamily:'DM Mono',fontSize:10,letterSpacing:'-.02em',color:c.accent,marginBottom:9}}>COMITÉ</label>
          <select id="landing-committee" data-testid="select-landing-committee" aria-label={tr('choose')} value={active} onChange={e=>void changeCommittee(e.target.value)} className="landing-select" style={{width:'100%',height:58,border:`1px solid ${c.accent}70`,borderRadius:14,background:'rgba(8,14,19,.58)',color:'#fffdf7',padding:'0 16px',backdropFilter:'blur(14px)',WebkitBackdropFilter:'blur(14px)',fontSize:'clamp(14px,1.2vw,18px)',fontWeight:600}}>
            {committees.map(x=><option key={x.id} value={x.id}>{x.names.es}</option>)}
          </select>
        </div>
        <button data-testid="button-open-timers" onClick={requestTimerAccess} className="landing-action" style={{height:58,minWidth:'clamp(170px,18vw,230px)',border:'0',borderRadius:14,background:c.accent,color:'#111820',fontFamily:'DM Mono',fontSize:12,letterSpacing:'-.02em',fontWeight:600,display:'inline-flex',alignItems:'center',justifyContent:'center',gap:10}}>
          TEMPORIZADORES <span aria-hidden="true" style={{fontSize:18}}>→</span>
        </button>
        {apiMessage&&<div role="alert" style={{gridColumn:'1/-1',fontSize:12,color:'#f0a79d',padding:'8px 2px'}}>{apiMessage}</div>}
      </div>
    </section>}
    {view==='timer'&&<><section style={{minHeight:'100dvh',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:'110px 20px 106px',textAlign:'center',position:'relative'}}>
      <div className="animate-in" style={{maxWidth:980,width:'100%'}}>
        <div style={{display:'inline-flex',alignItems:'center',gap:10,fontSize:11,letterSpacing:'.2em',fontWeight:600,color:'#f3eee2',opacity:.87,marginBottom:25}}>
          <span style={{width:7,height:7,borderRadius:50,background:statusColor,boxShadow:`0 0 14px ${statusColor}88`}}/>
          {tr('live')} <span style={{opacity:.4}}> / </span> {tr('chair')}
        </div>
        <div style={{height:1,width:50,margin:'0 auto 24px',background:c.accent,opacity:.75}}/>
        <div data-testid="text-committee-abbreviation" style={{fontFamily:'DM Mono',fontSize:12,letterSpacing:'.28em',color:c.accent,fontWeight:500}}>{c.abbr}</div>
        <h1 data-testid="text-committee-name" style={{fontSize:'clamp(17px,2.1vw,25px)',fontWeight:500,letterSpacing:'.005em',lineHeight:1.36,maxWidth:760,margin:'11px auto 0',textShadow:'0 2px 18px #0008'}}>{c.names[prefs.lang]}</h1>
        <p style={{fontSize:12,letterSpacing:'.04em',opacity:.73,margin:'8px auto 0'}}>{c.desc[prefs.lang]}</p>
        <div className="officer-block" data-testid="text-committee-officers" aria-label="Committee officers" style={{margin:'16px auto 0',width:'fit-content',maxWidth:'100%',display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',borderTop:`1px solid ${c.accent}55`,borderBottom:`1px solid ${c.accent}55`,background:'rgba(8,14,19,.18)',backdropFilter:'blur(8px)',WebkitBackdropFilter:'blur(8px)',borderRadius:10}}>
          <div style={{padding:'8px 14px',borderRight:`1px solid ${c.accent}38`,minWidth:150}}>
            <div style={{fontFamily:'DM Mono',fontSize:8,letterSpacing:'-.02em',color:c.accent,marginBottom:3}}>CHAIR</div>
            <div style={{fontSize:12,fontWeight:600,whiteSpace:'nowrap'}}>{committeeOfficers[c.id].chair}</div>
          </div>
          <div style={{padding:'8px 14px',minWidth:150}}>
            <div style={{fontFamily:'DM Mono',fontSize:8,letterSpacing:'-.02em',color:c.accent,marginBottom:3}}>CO-CHAIR</div>
            <div style={{fontSize:12,fontWeight:600,whiteSpace:'nowrap'}}>{committeeOfficers[c.id].coChair}</div>
          </div>
        </div>
        {committeeSession?.committeeId===active&&<div style={{margin:'15px auto 0',display:'flex',flexWrap:'wrap',justifyContent:'center',alignItems:'center',gap:10}}>
          <span style={{fontSize:12,opacity:.8}}>{tr('speaker')}: <b>{committeeSession.delegations.find(item=>item.id===(timer.status==='running'||timer.status==='paused'?committeeSession.timer.speakerDelegationId:selectedDelegationId))?.country??tr('selectSpeaker')}</b></span>
          <button data-testid="button-open-roster" onClick={()=>setPanel('roster')} className="settings-button"><Globe2 size={15}/>{tr('countries')} ({committeeSession.delegations.length})</button>
        </div>}
        <div className={`countdown ${timer.status==='finished'?'finished-pulse':''}`} data-testid="text-countdown" aria-live="off" dir="ltr" style={{fontSize:`clamp(56px, min(${prefs.fontSize*1.85}vw, ${90/(formatTime(remaining).length*.62)}vw), 228px)`,lineHeight:.98,fontWeight:400,color:timer.status==='finished'?'#f1a298':'#fffdf7',textShadow:'0 5px 38px rgba(0,0,0,.42)',margin:'clamp(28px,5.5vh,62px) 0 clamp(22px,4vh,38px)',whiteSpace:'nowrap',transition:'color .4s'}}>{formatTime(remaining)}</div>
        {apiMessage&&<div role="alert" style={{maxWidth:540,margin:'-8px auto 18px',fontSize:12,color:'#f0a79d'}}>{apiMessage}</div>}
        <div style={{fontFamily:'DM Mono',fontSize:10,letterSpacing:'.24em',color:statusColor,display:'inline-flex',alignItems:'center',gap:9}}><span style={{height:1,width:19,background:statusColor}}/>{statusText}<span style={{height:1,width:19,background:statusColor}}/></div>
        <div className="glass" style={{margin:'clamp(27px,5vh,42px) auto 0',borderRadius:18,padding:8,display:'flex',alignItems:'center',justifyContent:'center',gap:7,width:'fit-content',maxWidth:'100%'}}>
          {timer.status==='running'?<button data-testid="button-pause" onClick={pause} disabled={timerBusy} className="action-button primary-action"><Pause size={15}/>{tr('pause')}</button>:<button data-testid="button-start" onClick={start} disabled={timerBusy} className="action-button primary-action"><Play size={15} fill="currentColor"/>{timer.status==='paused'?tr('resume'):tr('start')}</button>}
          <button data-testid="button-edit-time" onClick={openEdit} disabled={timerBusy} className="action-button"><Clock3 size={15}/><span>{tr('editTime')}</span></button>
          <button data-testid="button-reset" onClick={()=>{resetOne()}} disabled={timerBusy} className="action-button" aria-label={tr('reset')} title={tr('reset')}><RotateCcw size={15}/><span>{tr('reset')}</span></button>
        </div>
      </div>
    </section>
    <footer className="utility-controls" style={{position:'absolute',bottom:0,left:0,right:0,display:'flex',justifyContent:'space-between',alignItems:'end',padding:'20px clamp(18px,4vw,54px)',fontSize:9,letterSpacing:'.18em',opacity:.72}}>
      <div><div style={{fontWeight:600}}>{tr('control')}</div><div style={{marginTop:6,opacity:.74}}>{tr('duration')} · {formatTime(timer.duration)}</div></div>
      <div style={{textAlign:'end'}}><div style={{fontFamily:'DM Mono'}}>{tr('help')}</div><div style={{marginTop:6,opacity:.74}}>{tr('committeeCount')}</div></div>
    </footer></>}
    {notice&&<div role="status" aria-live="polite" className="glass animate-in" data-testid="status-notification" style={{position:'fixed',zIndex:12,bottom:72,left:'50%',transform:'translateX(-50%)',padding:'13px 20px',borderRadius:12,fontSize:13,display:'flex',alignItems:'center',gap:10,borderColor:`${c.accent}75`,maxWidth:'calc(100vw - 32px)',textAlign:'center'}}><Bell size={15} color={c.accent}/>{notice}</div>}
    {error&&<div role="alert" className="glass" style={{position:'fixed',zIndex:15,top:78,left:'50%',transform:'translateX(-50%)',padding:14,borderRadius:12,fontSize:13}}>{error}</div>}
    {full&&<div className="utility-controls" style={{position:'fixed',bottom:18,left:'50%',transform:'translateX(-50%)',fontSize:11,opacity:.62}}>{tr('fullscreenHint')}</div>}
    {panel&&<div role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget){setPanel('');setConfirm('')}}} style={{position:'fixed',inset:0,zIndex:20,background:'rgba(3,7,10,.62)',backdropFilter:'blur(8px)',display:'flex',alignItems:'center',justifyContent:'center',padding:16}}>
      <section role="dialog" aria-modal="true" aria-label={tr(panelTitle)} className="glass modal-scroll animate-in" style={{width:'min(620px,100%)',borderRadius:24,padding:'clamp(20px,4vw,34px)',background:'rgba(14,21,27,.88)',borderColor:'rgba(255,255,255,.2)'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'start',gap:16,marginBottom:25}}>
          <div><div style={{fontFamily:'DM Mono',fontSize:10,letterSpacing:'.22em',color:c.accent,marginBottom:9}}>JUANRAMUN III</div><h2 style={{fontSize:21,fontWeight:600,margin:0}}>{tr(panelTitle)}</h2>{panel==='picker'&&<p style={{fontSize:13,opacity:.64,margin:'7px 0 0'}}>{tr('chooseHint')}</p>}</div>
          <button aria-label={tr('close')} onClick={()=>{setPanel('');setConfirm('')}} style={closeButton}><X size={18}/></button>
        </div>
        {panel==='picker'&&<div style={{display:'grid',gap:8}}>
          {committees.map((x,i)=><button key={x.id} data-testid={`button-committee-${x.id}`} onClick={()=>void changeCommittee(x.id)} className="committee-option" style={{display:'grid',gridTemplateColumns:'42px 1fr',alignItems:'center',gap:13,textAlign:'start',padding:'12px 14px',borderRadius:13,border:`1px solid ${active===x.id?x.accent+'88':'rgba(255,255,255,.09)'}`,background:active===x.id?'rgba(255,255,255,.09)':'rgba(255,255,255,.025)',color:'inherit',width:'100%'}}>
            <span style={{width:38,height:38,borderRadius:11,display:'grid',placeItems:'center',fontFamily:'DM Mono',fontSize:10,color:x.accent,background:`${x.accent}18`,border:`1px solid ${x.accent}40`}}>{String(i+1).padStart(2,'0')}</span>
            <span style={{minWidth:0}}><span style={{display:'flex',gap:9,alignItems:'center'}}><b style={{fontFamily:'DM Mono',fontSize:11,color:x.accent}}>{x.abbr}</b><span style={{fontSize:13,fontWeight:500}}>{x.names[prefs.lang]}</span></span><span style={{display:'block',fontSize:11,opacity:.55,marginTop:4}}>{x.desc[prefs.lang]}</span></span>
          </button>)}
        </div>}
        {panel==='chair-login'&&<form onSubmit={event=>{event.preventDefault();void submitCommitteeLogin()}} style={{display:'grid',gap:16}}>
          <p style={{fontSize:13,opacity:.72,margin:0}}>{tr('accessHint')}</p>
          <label style={{display:'grid',gap:8,fontSize:12}}>{tr('accessCode')}<input data-testid="input-committee-access-code" type="password" autoComplete="current-password" minLength={8} maxLength={128} required value={committeeAccessCode} onChange={event=>setCommitteeAccessCode(event.target.value)} style={numberInput}/></label>
          {apiMessage&&<div role="alert" style={{fontSize:12,color:'#f0a79d'}}>{apiMessage}</div>}
          <button data-testid="button-submit-committee-access" type="submit" className="action-button primary-action" disabled={authBusy}><LockKeyhole size={15}/>{authBusy?'…':tr('enterCommittee')}</button>
        </form>}
        {panel==='roster'&&<div>
          {!committeeSession?.delegations.length?<p data-testid="text-empty-roster" style={{fontSize:13,opacity:.7}}>{tr('noCountries')}</p>:<div data-testid="list-committee-countries" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(190px,1fr))',gap:8}}>
            {committeeSession.delegations.map(delegation=><button type="button" key={delegation.id} onClick={()=>{setSelectedDelegationId(delegation.id);setPanel('');setApiMessage('');}} disabled={timer.status==='running'||timer.status==='paused'} aria-pressed={selectedDelegationId===delegation.id} style={{textAlign:'start',padding:'11px 12px',border:`1px solid ${selectedDelegationId===delegation.id?c.accent+'88':'rgba(255,255,255,.1)'}`,borderRadius:10,background:selectedDelegationId===delegation.id?`${c.accent}18`:'rgba(255,255,255,.035)',color:'inherit',fontSize:13,opacity:timer.status==='running'||timer.status==='paused'?.55:1}}>
              <span style={{fontWeight:600}}>{delegation.country}</span>{delegation.notes&&<span style={{display:'block',fontSize:11,opacity:.65,marginTop:5,whiteSpace:'pre-wrap'}}>{delegation.notes}</span>}
            </button>)}
          </div>}
          {timer.status==='running'||timer.status==='paused'?<p style={{fontSize:12,opacity:.65,marginBottom:0}}>Pause or reset the current intervention before selecting another country.</p>:<p style={{fontSize:12,opacity:.65,marginBottom:0}}>{tr('selectSpeaker')}</p>}
          {apiMessage&&<div role="alert" style={{fontSize:12,color:'#f0a79d',marginTop:12}}>{apiMessage}</div>}
        </div>}
        {panel==='admin-login'&&<form onSubmit={event=>{event.preventDefault();void submitAdminLogin()}} style={{display:'grid',gap:16}}>
          <label style={{display:'grid',gap:8,fontSize:12}}>{tr('adminPassword')}<input data-testid="input-admin-password" type="password" autoComplete="current-password" minLength={16} maxLength={128} required value={adminAccessCode} onChange={event=>setAdminAccessCode(event.target.value)} style={numberInput}/></label>
          {apiMessage&&<div role="alert" style={{fontSize:12,color:'#f0a79d'}}>{apiMessage}</div>}
          <button data-testid="button-submit-admin-login" type="submit" className="action-button primary-action" disabled={authBusy}><Shield size={15}/>{authBusy?'…':tr('adminSignIn')}</button>
        </form>}
        {panel==='admin-dashboard'&&<div style={{display:'grid',gap:18}}>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(135px,1fr))',gap:7}}>
            {adminDashboard.map(item=><button type="button" key={item.id} onClick={()=>void selectAdminCommittee(item.id)} className="committee-option" style={{textAlign:'start',padding:'10px 11px',borderRadius:11,border:`1px solid ${adminCommittee===item.id?c.accent+'88':'rgba(255,255,255,.1)'}`,background:adminCommittee===item.id?'rgba(255,255,255,.08)':'rgba(255,255,255,.025)',color:'inherit'}}>
              <span style={{display:'flex',justifyContent:'space-between',gap:5,alignItems:'center'}}><b style={{fontFamily:'DM Mono',fontSize:11}}>{item.abbreviation}</b><span style={{fontSize:8,color:item.active?'#9bd4c8':'#c3c0b7'}}>{item.active?tr('activeSession'):tr('inactiveSession')}</span></span>
              <span style={{display:'block',fontSize:10,opacity:.67,marginTop:4,overflowWrap:'anywhere'}}>{item.timer.speakerCountry??item.name}</span>
            </button>)}
          </div>
          <div style={{height:1,background:'rgba(255,255,255,.12)'}}/>
          {(()=>{
            const selected=adminDashboard.find(item=>item.id===adminCommittee);
            return <div style={{display:'grid',gap:16}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'start',gap:12}}>
                <div><h3 style={{fontSize:16,margin:'0 0 5px'}}>{selected?.abbreviation} — {selected?.name}</h3>
                  <div style={{fontSize:11,opacity:.7}}>{tr('statusLabel')}: {selected?.active?tr('activeSession'):tr('inactiveSession')} · {tr('timerState')}: {selected?.timer.status} · {formatTime(selected?.timer.remainingSeconds??0)}</div>
                  {selected?.lastSeenAt&&<div style={{fontSize:10,opacity:.55,marginTop:4}}>{tr('lastActivity')}: {new Date(selected.lastSeenAt).toLocaleString()}</div>}
                </div>
                {selected?.active&&<button type="button" onClick={()=>void releaseCommittee(selected)} className="danger-button"><LockKeyhole size={13}/>{tr('releaseSession')}</button>}
              </div>
              <div style={{display:'grid',gridTemplateColumns:'1fr auto',gap:8,alignItems:'end'}}>
                <div>
                  <div style={{fontSize:11,opacity:.7,marginBottom:7}}>{tr('accessCode')}</div>
                  <div style={{fontFamily:'DM Mono',fontSize:13,overflowWrap:'anywhere',minHeight:20}}>{revealedPassword===undefined?'••••••••':revealedPassword??tr('noPassword')}</div>
                </div>
                <button type="button" onClick={()=>void revealCommitteePassword()} className="settings-button"><Shield size={13}/>{tr('revealCode')}</button>
              </div>
              <form onSubmit={event=>{event.preventDefault();void saveCommitteeCode()}} style={{display:'grid',gridTemplateColumns:'1fr auto',gap:8,alignItems:'end'}}>
                <label style={{display:'grid',gap:7,fontSize:11}}>{tr('newCommitteeCode')}<input data-testid="input-new-committee-code" type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={adminNewCode} onChange={event=>setAdminNewCode(event.target.value)} style={{...numberInput,fontSize:15,padding:11}}/></label>
                <button data-testid="button-save-committee-code" type="submit" className="action-button primary-action" disabled={authBusy}><Check size={14}/>{tr('saveCode')}</button>
              </form>
              <div>
                <h3 style={{fontSize:14,margin:'0 0 10px'}}>{tr('adminCountries')} ({adminDelegations.length})</h3>
                <div style={{display:'grid',gap:9}}>
                  {adminDelegations.map(delegation=><div key={delegation.id} style={{padding:11,border:'1px solid rgba(255,255,255,.1)',borderRadius:12,background:'rgba(255,255,255,.025)'}}>
                    <div style={{fontSize:12,fontWeight:600,marginBottom:7}}>{delegation.country}</div>
                    <textarea aria-label={`${tr('countryNote')}: ${delegation.country}`} maxLength={3000} rows={2} value={noteDrafts[delegation.id]??''} onChange={event=>setNoteDrafts(previous=>({...previous,[delegation.id]:event.target.value}))} style={{...numberInput,fontFamily:'inherit',fontSize:12,minHeight:65,resize:'vertical'}}/>
                    <button type="button" onClick={()=>void saveDelegationNote(delegation)} className="settings-button" style={{marginTop:7}}><Check size={13}/>{tr('saveNote')}</button>
                  </div>)}
                  {!adminDelegations.length&&<p style={{fontSize:12,opacity:.65}}>{tr('noCountries')}</p>}
                </div>
              </div>
              <div>
                <h3 style={{fontSize:14,margin:'0 0 9px'}}>{tr('speakingHistory')}</h3>
                <div style={{display:'grid',gap:6}}>
                  {adminInterventions.map(item=><div key={item.id} style={{display:'grid',gridTemplateColumns:'1fr auto',gap:8,padding:'8px 10px',borderRadius:9,background:'rgba(255,255,255,.035)',fontSize:11}}>
                    <span><b>{item.country}</b><span style={{display:'block',opacity:.55,marginTop:3}}>{new Date(item.startedAt).toLocaleString()} · {item.status}</span></span>
                    <span style={{fontFamily:'DM Mono',alignSelf:'center'}}>{formatTime(item.durationSeconds)}</span>
                  </div>)}
                  {!adminInterventions.length&&<p style={{fontSize:12,opacity:.65}}>No interventions recorded yet.</p>}
                </div>
                {adminNextOffset!==null&&<button type="button" className="settings-button" style={{marginTop:8}} onClick={()=>void loadAdminDetails(adminCommittee,adminToken,adminNextOffset,true)}>{tr('loadOlder')}</button>}
              </div>
              {apiMessage&&<div role="status" style={{fontSize:12,color:apiMessage.includes('saved')||apiMessage.includes('guardada')||apiMessage.includes('released')||apiMessage.includes('liberada')?'#9bd4c8':'#f0a79d'}}>{apiMessage}</div>}
            </div>;
          })()}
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
          {!confirm?<div style={{display:'grid',gridTemplateColumns:'1fr',gap:10}}><button data-testid="button-reset-current" onClick={()=>setConfirm('current')} className="danger-button"><RotateCcw size={14}/>{tr('resetCurrent')}</button></div>:<div className="animate-in" role="alertdialog" style={{padding:14,borderRadius:14,border:'1px solid rgba(222,154,143,.38)',background:'rgba(170,71,62,.12)'}}><div style={{fontSize:13,marginBottom:13}}>{tr('resetAsk')}</div><div style={{display:'flex',justifyContent:'end',gap:8}}><button className="settings-button" onClick={()=>setConfirm('')}>{tr('cancel')}</button><button className="danger-button" onClick={doReset}>{tr('yes')}</button></div></div>}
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
