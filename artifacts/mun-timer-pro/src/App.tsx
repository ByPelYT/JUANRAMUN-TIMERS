import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, BarChart3, Bell, Check, ChevronDown, Clock3, Expand, Globe2, History, KeyRound, LayoutDashboard, LockKeyhole, Menu, MessageSquareText, Pause, Play, RefreshCw, RotateCcw, Search, Settings2, Shield, StickyNote, Users, Volume2, VolumeX, X } from 'lucide-react';
import { getCountryFlag } from './country-flags';
import { advanceSpeakingOrder as advanceQueue, moveSpeakingOrder } from './committee-speaking-order';

type Lang = 'en' | 'es' | 'fr' | 'ar';
type Status = 'idle' | 'running' | 'paused' | 'finished';
type Committee = { id: string; abbr: string; names: Record<Lang, string>; desc: Record<Lang, string>; accent: string; image: string };
type Timer = { duration: number; remaining: number; status: Status; deadline: number | null; fired: number[] };
type Prefs = { lang: Lang; brightness: number; sound: boolean; fontSize: number };
type Delegation = { id: number; country: string; notes: string };
type ServerTimer = { committeeId: string; durationSeconds: number; remainingSeconds: number; status: Status; deadlineAt: string | null; speakerDelegationId: number | null; updatedAt: string };
type PersistedSession = { accessToken: string; expiresAt: number };
type CommitteeSession = { committeeId: string; accessToken: string; delegations: Delegation[]; days: ConferenceDay[]; timer: ServerTimer; expiresAt: number };
type AdminCommittee = { id: string; abbreviation: string; name: string; active: boolean; sessionId: string | null; sessionStartedAt: string | null; lastSeenAt: string | null; timer: ServerTimer & { speakerCountry: string | null } };
type Intervention = { id: number; country: string; status: string; startedAt: string; endedAt: string | null; durationSeconds: number };
type ApiSession = { accessToken: string; expiresIn: number };
type ConferenceDay = { id: number; dayNumber: number; label: string };
type AttendanceStatus = 'present'|'absent'|'late'|'excused';
type AttendanceRow = { committeeId: string; delegationId: number; status: AttendanceStatus | null };
type DayIssue = { id:number; dayId:number; committeeId:string|null; title:string; description:string; severity:'low'|'medium'|'high'; resolved:boolean; createdAt:string; updatedAt:string };
type GlobalIntervention = { id:number; committeeId:string; country:string; status:string; startedAt:string; endedAt:string|null; durationSeconds:number };
type Alliance = { id:number; name:string; delegationIds:number[] };
const STORAGE = 'mun-timer-pro-v1';
const API_BASE_URL = import.meta.env.DEV
  ? ''
  : import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ?? '';

class ApiRequestError extends Error {
  constructor(message:string,readonly status:number,readonly code?:string){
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

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new Error('Unable to reach the committee API. Confirm the API server is running and that the frontend API URL or local /api proxy is configured.');
  }
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      if (response.status === 404) {
        throw new ApiRequestError('The API returned an HTML 404 instead of an API response. Restart the current API process with `pnpm --filter @workspace/api-server dev` so it rebuilds and loads the latest routes; verify the Vite /api proxy targets that API port.', response.status);
      }
      if (response.status >= 500) {
        throw new ApiRequestError('The API proxy could not reach its target. Confirm the API server is running on API_PORT (default 3001).', response.status);
      }
      throw new Error(`The committee service returned an invalid response (HTTP ${response.status}).`);
    }
  }
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : `Committee service request failed (HTTP ${response.status}).`;
    const code = payload && typeof payload === 'object' && 'code' in payload && typeof payload.code === 'string'
      ? payload.code
      : undefined;
    throw new ApiRequestError(message,response.status,code);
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

function readConferenceDays(value: unknown, committeeId: string): ConferenceDay[] | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('committeeId' in value) ||
    value.committeeId !== committeeId ||
    !('days' in value) ||
    !Array.isArray(value.days)
  ) return null;
  const days: ConferenceDay[] = [];
  for (const day of value.days) {
    if (
      !day ||
      typeof day !== 'object' ||
      !('id' in day) ||
      typeof day.id !== 'number' ||
      !('dayNumber' in day) ||
      typeof day.dayNumber !== 'number' ||
      ![1, 2, 3].includes(day.dayNumber) ||
      !('label' in day) ||
      typeof day.label !== 'string'
    ) return null;
    days.push({ id: day.id, dayNumber: day.dayNumber, label: day.label });
  }
  return days.length === 3 && [1, 2, 3].every(
    (dayNumber) => days.filter((day) => day.dayNumber === dayNumber).length === 1,
  )
    ? days.sort((left, right) => left.dayNumber - right.dayNumber)
    : null;
}

function readCommitteeAttendance(value: unknown, committeeId: string, dayId: number): AttendanceRow[] | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('committeeId' in value) ||
    value.committeeId !== committeeId ||
    !('dayId' in value) ||
    value.dayId !== dayId ||
    !('attendance' in value) ||
    !Array.isArray(value.attendance)
  ) return null;
  const attendance: AttendanceRow[] = [];
  for (const row of value.attendance) {
    if (
      !row ||
      typeof row !== 'object' ||
      !('delegationId' in row) ||
      typeof row.delegationId !== 'number' ||
      !('status' in row) ||
      !(['present', 'absent', 'late', 'excused'] as unknown[]).includes(row.status)
    ) return null;
    attendance.push({
      committeeId,
      delegationId: row.delegationId,
      status: row.status as AttendanceStatus,
    });
  }
  return attendance;
}

function readGlobalInterventions(value: unknown, dayId: number): {items:GlobalIntervention[];totalCount:number;nextOffset:number|null}|null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('dayId' in value) ||
    value.dayId !== dayId ||
    !('totalCount' in value) ||
    typeof value.totalCount !== 'number' ||
    !('nextOffset' in value) ||
    (value.nextOffset !== null && typeof value.nextOffset !== 'number') ||
    !('items' in value) ||
    !Array.isArray(value.items)
  ) return null;
  const items:GlobalIntervention[]=[];
  for(const item of value.items){
    if(
      !item ||
      typeof item !== 'object' ||
      !('id' in item) ||
      typeof item.id !== 'number' ||
      !('committeeId' in item) ||
      typeof item.committeeId !== 'string' ||
      !('country' in item) ||
      typeof item.country !== 'string' ||
      !('status' in item) ||
      typeof item.status !== 'string' ||
      !('startedAt' in item) ||
      typeof item.startedAt !== 'string' ||
      !('endedAt' in item) ||
      (item.endedAt !== null && typeof item.endedAt !== 'string') ||
      !('durationSeconds' in item) ||
      typeof item.durationSeconds !== 'number'
    ) return null;
    items.push({
      id:item.id,
      committeeId:item.committeeId,
      country:item.country,
      status:item.status,
      startedAt:item.startedAt,
      endedAt:item.endedAt,
      durationSeconds:item.durationSeconds,
    });
  }
  return {items,totalCount:value.totalCount,nextOffset:value.nextOffset};
}

const L: Record<Lang, Record<string, string>> = {
  en: {
    homeWordmark:'JUANRAMUN III', landingCommittee:'COMMITTEE', openTimers:'TIMERS',
    committeeAccess:'Committee access', accessCode:'Committee access code', accessHint:'Enter the code provided by your committee chair.', enterCommittee:'Enter committee', countries:'Countries', noCountries:'No country assignments have been added yet.', administrator:'Administrator', adminPassword:'Administrator password', adminSignIn:'Sign in as administrator', manageCodes:'Committee administration', targetCommittee:'Committee', newCommitteeCode:'New access code', saveCode:'Save code', codeSaved:'Committee code updated.', signOut:'Sign out of committee', speaker:'Speaking country', selectSpeaker:'Select a country to speak', activeSession:'ACTIVE', inactiveSession:'AVAILABLE', releaseSession:'Release session', lastActivity:'Last activity', speakingHistory:'Speaking history', attendance:'Roll call', loadOlder:'Load older entries', revealCode:'Show access code', hideCode:'Hide access code', countryNote:'Country notes', saveNote:'Save note', noPassword:'No access code configured', sessionStarted:'Session started', timerState:'Timer', adminCountries:'Delegations and notes', statusLabel:'Status',
    live:'LIVE SESSION', chair:'PRESIDING CHAIR', timer:'COMMITTEE TIMER', choose:'SELECT COMMITTEE', chooseHint:'Choose a committee to enter its live session.', settings:'SETTINGS', edit:'EDIT TIME', language:'Language', brightness:'Background brightness', sound:'Sound alert', font:'Timer size', fullscreen:'Enter full screen', leaveFullscreen:'Exit full screen', resetCurrent:'Reset this committee', resetAll:'❗DONT TOUCH❗', cancel:'Cancel', confirm:'Confirm', close:'Close', start:'Start', pause:'Pause', resume:'Resume', reset:'Reset', editTime:'Edit time', hours:'Hours', minutes:'Minutes', seconds:'Seconds', save:'Save time', statusIdle:'READY', statusRunning:'IN SESSION', statusPaused:'PAUSED', statusFinished:'TIME EXPIRED', remaining:'REMAINING', committee:'COMMITTEE', control:'CONTROL DESK', help:'Ctrl + Shift + M · committee selector', soundOn:'Enabled', soundOff:'Muted', fullscreenHint:'Press Esc to exit full screen', resetAsk:'Reset the current committee timer?', resetAllAsk:'Reset all 10 committee timers?', yes:'Yes, reset', error:'Could not activate full screen. Use your browser controls.', oneMinute:'One minute remaining.', tenSeconds:'Ten seconds remaining.', expired:'Speaking time has ended.', saved:'Timer updated.', resetDone:'Timer reset.', resetAllDone:'All committee timers reset.', selectLang:'Choose language', duration:'SESSION LENGTH', soundLabel:'End and time notices', brightnessLow:'Dim', brightnessHigh:'Bright', fontSmall:'Compact', fontLarge:'Large', shortNotice:'Notice', committeeCount:'10 COMMITTEES', keyboard:'KEYBOARD', noNegative:'Time must be zero or greater.'
  },
  es: {
    homeWordmark:'JUANRAMUN III', landingCommittee:'COMITÉ', openTimers:'TEMPORIZADORES',
    committeeAccess:'Acceso al comité', accessCode:'Código de acceso del comité', accessHint:'Introduce el código proporcionado por la mesa presidencial.', enterCommittee:'Entrar al comité', countries:'Países', noCountries:'Todavía no se han añadido países a este comité.', administrator:'Administración', adminPassword:'Contraseña de administración', adminSignIn:'Entrar como administrador', manageCodes:'Administración de comités', targetCommittee:'Comité', newCommitteeCode:'Nuevo código de acceso', saveCode:'Guardar código', codeSaved:'Código del comité actualizado.', signOut:'Cerrar sesión del comité', speaker:'País que interviene', selectSpeaker:'Selecciona el país que va a intervenir', activeSession:'ACTIVO', inactiveSession:'DISPONIBLE', releaseSession:'Liberar sesión', lastActivity:'Última actividad', speakingHistory:'Historial de intervenciones', attendance:'Pasar lista', loadOlder:'Cargar anteriores', revealCode:'Mostrar código', hideCode:'Ocultar código', countryNote:'Notas del país', saveNote:'Guardar nota', noPassword:'No hay código configurado', sessionStarted:'Sesión iniciada', timerState:'Temporizador', adminCountries:'Países y notas', statusLabel:'Estado',
    live:'SESIÓN EN VIVO', chair:'MESA PRESIDENCIAL', timer:'TEMPORIZADOR DEL COMITÉ', choose:'SELECCIONAR COMITÉ', chooseHint:'Elija un comité para entrar en su sesión en vivo.', settings:'AJUSTES', edit:'EDITAR TIEMPO', language:'Idioma', brightness:'Brillo del fondo', sound:'Aviso sonoro', font:'Tamaño del reloj', fullscreen:'Entrar en pantalla completa', leaveFullscreen:'Salir de pantalla completa', resetCurrent:'Reiniciar este comité', resetAll:'❗NO TOCAR❗', cancel:'Cancelar', confirm:'Confirmar', close:'Cerrar', start:'Iniciar', pause:'Pausar', resume:'Reanudar', reset:'Reiniciar', editTime:'Editar tiempo', hours:'Horas', minutes:'Minutos', seconds:'Segundos', save:'Guardar tiempo', statusIdle:'LISTO', statusRunning:'EN SESIÓN', statusPaused:'EN PAUSA', statusFinished:'TIEMPO AGOTADO', remaining:'RESTANTE', committee:'COMITÉ', control:'PANEL DE CONTROL', help:'Ctrl + Shift + M · selector de comités', soundOn:'Activado', soundOff:'Silenciado', fullscreenHint:'Pulse Esc para salir de pantalla completa', resetAsk:'¿Reiniciar el temporizador de este comité?', resetAllAsk:'¿Reiniciar los 10 temporizadores?', yes:'Sí, reiniciar', error:'No se pudo activar la pantalla completa. Use los controles del navegador.', oneMinute:'Queda un minuto.', tenSeconds:'Quedan diez segundos.', expired:'El tiempo de intervención ha terminado.', saved:'Temporizador actualizado.', resetDone:'Temporizador reiniciado.', resetAllDone:'Se reiniciaron todos los temporizadores.', selectLang:'Elegir idioma', duration:'DURACIÓN DE SESIÓN', soundLabel:'Avisos de tiempo y final', brightnessLow:'Tenue', brightnessHigh:'Brillante', fontSmall:'Compacto', fontLarge:'Grande', shortNotice:'Aviso', committeeCount:'', keyboard:'TECLADO', noNegative:'El tiempo debe ser cero o mayor.'
  },
  fr: {
    homeWordmark:'JUANRAMUN III', landingCommittee:'COMITÉ', openTimers:'CHRONOMÈTRES',
    committeeAccess:'Accès au comité', accessCode:'Code d’accès du comité', accessHint:'Saisissez le code fourni par la présidence du comité.', enterCommittee:'Entrer dans le comité', countries:'Pays', noCountries:'Aucune affectation de pays n’a encore été ajoutée.', administrator:'Administration', adminPassword:'Mot de passe administrateur', adminSignIn:'Connexion administrateur', manageCodes:'Administration des comités', targetCommittee:'Comité', newCommitteeCode:'Nouveau code d’accès', saveCode:'Enregistrer le code', codeSaved:'Code du comité mis à jour.', signOut:'Quitter le comité', speaker:'Pays intervenant', selectSpeaker:'Choisissez le pays qui va intervenir', activeSession:'ACTIF', inactiveSession:'DISPONIBLE', releaseSession:'Libérer la session', lastActivity:'Dernière activité', speakingHistory:'Historique des interventions', attendance:'Appel', loadOlder:'Charger les précédentes', revealCode:'Afficher le code', hideCode:'Masquer le code', countryNote:'Notes du pays', saveNote:'Enregistrer la note', noPassword:'Aucun code configuré', sessionStarted:'Session commencée', timerState:'Chronomètre', adminCountries:'Délégations et notes', statusLabel:'Statut',
    live:'SÉANCE EN DIRECT', chair:'PRÉSIDENCE', timer:'CHRONOMÈTRE DU COMITÉ', choose:'CHOISIR UN COMITÉ', chooseHint:'Choisissez un comité pour rejoindre sa séance.', settings:'PARAMÈTRES', edit:'MODIFIER LE TEMPS', language:'Langue', brightness:'Luminosité du fond', sound:'Signal sonore', font:'Taille du chronomètre', fullscreen:'Passer en plein écran', leaveFullscreen:'Quitter le plein écran', resetCurrent:'Réinitialiser ce comité', resetAll:'❗PAS TOUCHER❗', cancel:'Annuler', confirm:'Confirmer', close:'Fermer', start:'Démarrer', pause:'Pause', resume:'Reprendre', reset:'Réinitialiser', editTime:'Modifier le temps', hours:'Heures', minutes:'Minutes', seconds:'Secondes', save:'Enregistrer', statusIdle:'PRÊT', statusRunning:'EN SÉANCE', statusPaused:'EN PAUSE', statusFinished:'TEMPS ÉCOULÉ', remaining:'RESTANT', committee:'COMITÉ', control:'POSTE DE CONTRÔLE', help:'Ctrl + Shift + M · sélecteur de comité', soundOn:'Activé', soundOff:'Muet', fullscreenHint:'Appuyez sur Échap pour quitter le plein écran', resetAsk:'Réinitialiser le chronomètre de ce comité ?', resetAllAsk:'Réinitialiser les 10 chronomètres ?', yes:'Oui, réinitialiser', error:'Impossible d’activer le plein écran. Utilisez les commandes du navigateur.', oneMinute:'Il reste une minute.', tenSeconds:'Il reste dix secondes.', expired:'Le temps de parole est écoulé.', saved:'Chronomètre mis à jour.', resetDone:'Chronomètre réinitialisé.', resetAllDone:'Tous les chronomètres ont été réinitialisés.', selectLang:'Choisir la langue', duration:'DURÉE DE SÉANCE', soundLabel:'Signaux de temps et de fin', brightnessLow:'Faible', brightnessHigh:'Élevée', fontSmall:'Compact', fontLarge:'Grand', shortNotice:'Signal', committeeCount:'', keyboard:'CLAVIER', noNegative:'Le temps doit être égal ou supérieur à zéro.'
  },
  ar: {
    homeWordmark:'JUANRAMUN III', landingCommittee:'اللجنة', openTimers:'المؤقّتات',
    committeeAccess:'الدخول إلى اللجنة', accessCode:'رمز دخول اللجنة', accessHint:'أدخل الرمز الذي قدمته رئاسة اللجنة.', enterCommittee:'دخول اللجنة', countries:'الدول', noCountries:'لم تتم إضافة دول لهذه اللجنة بعد.', administrator:'الإدارة', adminPassword:'كلمة مرور الإدارة', adminSignIn:'تسجيل دخول المسؤول', manageCodes:'إدارة اللجان', targetCommittee:'اللجنة', newCommitteeCode:'رمز دخول جديد', saveCode:'حفظ الرمز', codeSaved:'تم تحديث رمز اللجنة.', signOut:'تسجيل الخروج من اللجنة', speaker:'الدولة المتحدثة', selectSpeaker:'اختر الدولة التي ستتحدث', activeSession:'نشط', inactiveSession:'متاح', releaseSession:'تحرير الجلسة', lastActivity:'آخر نشاط', speakingHistory:'سجل المداخلات', attendance:'تسجيل الحضور', loadOlder:'تحميل الأقدم', revealCode:'إظهار الرمز', hideCode:'إخفاء الرمز', countryNote:'ملاحظات الدولة', saveNote:'حفظ الملاحظة', noPassword:'لم يتم إعداد رمز دخول', sessionStarted:'بدأت الجلسة', timerState:'المؤقّت', adminCountries:'الوفود والملاحظات', statusLabel:'الحالة',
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

function AdminLoginPage({
  password,
  setPassword,
  busy,
  error,
  onSubmit,
  onExit,
}: {
  password: string;
  setPassword: (value: string) => void;
  busy: boolean;
  error: string;
  onSubmit: () => void;
  onExit: () => void;
}) {
  return (
    <main className="admin-auth">
      <section className="admin-auth-brand" aria-label="JUANRAMUN III">
        <button type="button" className="admin-auth-back" onClick={onExit}><ArrowLeft size={16}/> Volver al temporizador</button>
        <div>
          <div className="admin-kicker">CONFERENCE OPERATIONS</div>
          <div className="admin-wordmark">JUANRAMUN <span>III</span></div>
          <p>Centro administrativo de control y seguimiento</p>
        </div>
        <div className="admin-auth-edition"><b>2026</b><span>SECURE ADMINISTRATION</span></div>
      </section>
      <section className="admin-auth-panel">
        <form className="admin-auth-form" onSubmit={(event)=>{event.preventDefault();onSubmit();}}>
          <div className="admin-lock"><Shield size={22}/></div>
          <div className="admin-kicker">ACCESS RESTRICTED</div>
          <h1>Iniciar sesión</h1>
          <p>Introduce la contraseña administrativa autorizada.</p>
          <label htmlFor="admin-password">Contraseña</label>
          <input id="admin-password" data-testid="input-admin-password" type="password" autoComplete="current-password" minLength={16} maxLength={128} required value={password} onChange={(event)=>setPassword(event.target.value)} />
          {error&&<div className="admin-error" role="alert">{error}</div>}
          <button className="admin-primary" data-testid="button-submit-admin-login" type="submit" disabled={busy}>{busy?'Verificando…':'Entrar al control room'} <span aria-hidden="true">→</span></button>
        </form>
      </section>
    </main>
  );
}

function AdminControlRoom({
  token,
  dashboard,
  onRefreshDashboard,
  onSignOut,
}: {
  token: string;
  dashboard: AdminCommittee[];
  onRefreshDashboard: () => Promise<void>;
  onSignOut: () => void;
}) {
  type AdminView = 'Resumen'|'Comités'|'Presencias'|'Intervenciones'|'Notas'|'Incidencias del día'|'Estadísticas'|'Accesos y sesiones';
  const [view,setView] = useState<AdminView>('Resumen');
  const [drawer,setDrawer] = useState(false);
  const [committeeId,setCommitteeId] = useState(dashboard[0]?.id ?? 'ag');
  const [committeeDetailOpen,setCommitteeDetailOpen] = useState(false);
  const [days,setDays] = useState<ConferenceDay[]>([]);
  const [dayId,setDayId] = useState<number|null>(null);
  const [delegations,setDelegations] = useState<Record<string,Delegation[]>>({});
  const [archivedDelegations,setArchivedDelegations] = useState<Record<string,Delegation[]>>({});
  const [attendance,setAttendance] = useState<AttendanceRow[]>([]);
  const [issues,setIssues] = useState<DayIssue[]>([]);
  const [interventions,setInterventions] = useState<GlobalIntervention[]>([]);
  const [interventionNextOffset,setInterventionNextOffset] = useState<number|null>(null);
  const [interventionTotalCount,setInterventionTotalCount] = useState(0);
  const [loadingMoreInterventions,setLoadingMoreInterventions] = useState(false);
  const interventionPageRequestRef = useRef(0);
  const [noteDrafts,setNoteDrafts] = useState<Record<number,string>>({});
  const [search,setSearch] = useState('');
  const [loading,setLoading] = useState(true);
  const [message,setMessage] = useState('');
  const [error,setError] = useState('');
  const [issueTitle,setIssueTitle] = useState('');
  const [issueDescription,setIssueDescription] = useState('');
  const [issueSeverity,setIssueSeverity] = useState<'low'|'medium'|'high'>('medium');
  const [issueCommittee,setIssueCommittee] = useState<string>('');
  const [revealedCode,setRevealedCode] = useState<string|null|undefined>(undefined);
  const [newCode,setNewCode] = useState('');
  const [archiveCandidate,setArchiveCandidate] = useState<{committeeId:string;delegationId:number}|null>(null);
  const [archiveBusy,setArchiveBusy] = useState<string|null>(null);
  const [newCountry,setNewCountry] = useState('');
  const [addingCountry,setAddingCountry] = useState(false);
  const [committeeInterventions,setCommitteeInterventions] = useState<Intervention[]>([]);
  const [committeeInterventionNextOffset,setCommitteeInterventionNextOffset] = useState<number|null>(null);
  const [committeeHistoryLoading,setCommitteeHistoryLoading] = useState(false);
  const [committeeHistoryPageLoading,setCommitteeHistoryPageLoading] = useState(false);
  const committeeHistoryRequestRef = useRef(0);
  const dashboardRef = useRef(dashboard);
  dashboardRef.current = dashboard;
  const dayIdRef = useRef(dayId);
  dayIdRef.current = dayId;

  const readDays = (value:unknown) => {
    if (!value || typeof value !== 'object' || !('days' in value) || !Array.isArray(value.days)) return null;
    const parsed:ConferenceDay[] = [];
    for (const day of value.days) {
      if (day && typeof day==='object' && 'id' in day && typeof day.id==='number' && 'day_number' in day && typeof day.day_number==='number' && 'label' in day && typeof day.label==='string') parsed.push({id:day.id,dayNumber:day.day_number,label:day.label});
    }
    return parsed;
  };

  const loadAll = useCallback(async()=>{
    setLoading(true); setError('');
    try {
      const daysPayload=await requestApi('/api/admin/days',{accessToken:token});
      const parsedDays=readDays(daysPayload);
      if(!parsedDays) throw new Error('El servicio devolvió datos de días inválidos.');
      setDays(parsedDays);
      const selected=dayIdRef.current;
      const [delegationResponses,attendancePayload,issuesPayload,interventionsPayload]=await Promise.all([
        Promise.all(dashboardRef.current.map(async item=>{
          const [activePayload,archivedPayload]=await Promise.all([
            requestApi(`/api/admin/committees/${encodeURIComponent(item.id)}/delegations`,{accessToken:token}),
            requestApi(`/api/admin/committees/${encodeURIComponent(item.id)}/archived-delegations`,{accessToken:token}),
          ]);
          const active=readDelegations(activePayload,item.id);
          const archived=readDelegations(archivedPayload,item.id);
          if(!active||!archived)throw new Error('El servicio devolvió un listado de delegaciones inválido.');
          return [item.id,active,archived] as const;
        })),
        selected?requestApi(`/api/admin/attendance?dayId=${selected}`,{accessToken:token}):Promise.resolve(null),
        selected?requestApi(`/api/admin/issues?dayId=${selected}`,{accessToken:token}):Promise.resolve(null),
        selected?requestApi(`/api/admin/interventions?dayId=${selected}&limit=100`,{accessToken:token}):Promise.resolve(null),
      ]);
      setDelegations(Object.fromEntries(delegationResponses.map(([id,items])=>[id,items])));
      setArchivedDelegations(Object.fromEntries(delegationResponses.map(([id,,items])=>[id,items])));
      setNoteDrafts(Object.fromEntries(delegationResponses.flatMap(([,items])=>items.map(item=>[item.id,item.notes]))));
      if(attendancePayload && typeof attendancePayload==='object' && 'attendance' in attendancePayload && Array.isArray(attendancePayload.attendance)){
        setAttendance(attendancePayload.attendance.map((row:any)=>({committeeId:row.committee_id,delegationId:row.delegation_id,status:row.status})));
      } else setAttendance([]);
      if(issuesPayload && typeof issuesPayload==='object' && 'issues' in issuesPayload && Array.isArray(issuesPayload.issues)){
        setIssues(issuesPayload.issues.map((row:any)=>({id:row.id,dayId:row.day_id,committeeId:row.committee_id,title:row.title,description:row.description,severity:row.severity,resolved:row.resolved,createdAt:row.created_at,updatedAt:row.updated_at})) );
      } else setIssues([]);
      const parsedInterventions=selected?readGlobalInterventions(interventionsPayload,selected):null;
      if(selected&&!parsedInterventions)throw new Error('El servicio devolvió un historial de intervenciones inválido.');
      setInterventions(parsedInterventions?.items??[]);
      setInterventionTotalCount(parsedInterventions?.totalCount??0);
      setInterventionNextOffset(parsedInterventions?.nextOffset??null);
    } catch(cause){setError(cause instanceof Error?cause.message:'No se pudo cargar el control room.');}
    finally{setLoading(false);}
  },[token]);

  useEffect(()=>{void loadAll();},[loadAll]);
  useEffect(()=>{
    if(view!=='Comités'||!committeeDetailOpen)return;
    const requestId=++committeeHistoryRequestRef.current;
    if(dayId===null){
      setCommitteeInterventions([]);
      setCommitteeInterventionNextOffset(null);
      setCommitteeHistoryLoading(false);
      return;
    }
    setCommitteeHistoryLoading(true);
    setCommitteeInterventions([]);
    setCommitteeInterventionNextOffset(null);
    void requestApi(`/api/admin/committees/${encodeURIComponent(committeeId)}/interventions?dayId=${dayId}&limit=100`,{accessToken:token})
      .then(payload=>{
        const page=readInterventions(payload,committeeId);
        if(!page)throw new Error('El servicio devolvió un historial de intervenciones inválido.');
        if(requestId===committeeHistoryRequestRef.current){
          setCommitteeInterventions(page.items);
          setCommitteeInterventionNextOffset(page.nextOffset);
        }
      })
      .catch(cause=>{
        if(requestId===committeeHistoryRequestRef.current)setError(cause instanceof Error?cause.message:'No se pudo cargar el historial del comité.');
      })
      .finally(()=>{
        if(requestId===committeeHistoryRequestRef.current)setCommitteeHistoryLoading(false);
      });
    return ()=>{committeeHistoryRequestRef.current+=1;};
  },[view,committeeDetailOpen,committeeId,dayId,token]);

  const selectedDay=days.find(day=>day.id===dayId);
  const selectedCommittee=dashboard.find(item=>item.id===committeeId) ?? dashboard[0];
  const committeeDelegations=delegations[committeeId] ?? [];
  const activeDelegationIds=new Set(Object.values(delegations).flat().map(item=>item.id));
  const activeAttendance=attendance.filter(row=>activeDelegationIds.has(row.delegationId));
  const attendanceForCommittee=activeAttendance.filter(row=>row.committeeId===committeeId);
  const presentCount=activeAttendance.filter(row=>row.status==='present'||row.status==='late').length;
  const expectedCount=Object.values(delegations).reduce((sum,items)=>sum+items.length,0);
  const activeCount=dashboard.filter(item=>item.active).length;
  const unresolved=issues.filter(issue=>!issue.resolved).length;
  const interventionSeconds=interventions.reduce((sum,item)=>sum+item.durationSeconds,0);
  const attendanceRate=expectedCount?Math.round(presentCount/expectedCount*100):0;

  const archiveDelegation=async(committee:AdminCommittee,delegation:Delegation)=>{
    const key=`${committee.id}:${delegation.id}`;
    setArchiveBusy(key);setError('');setMessage('');
    try{
      await requestApi(`/api/admin/committees/${encodeURIComponent(committee.id)}/delegations/${delegation.id}`,{method:'DELETE',accessToken:token});
      setDelegations(previous=>({...previous,[committee.id]:(previous[committee.id]??[]).filter(item=>item.id!==delegation.id)}));
      setArchivedDelegations(previous=>({...previous,[committee.id]:[...(previous[committee.id]??[]),delegation]}));
      setArchiveCandidate(null);
      setMessage(`${delegation.country} archivado de ${committee.abbreviation}. Se conservaron sus registros históricos.`);
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo archivar la delegación.');}
    finally{setArchiveBusy(null);}
  };

  const addCountry=async()=>{
    const country=newCountry.trim();
    if(!country||country.length>100)return;
    setAddingCountry(true);setError('');setMessage('');
    try{
      const payload=await requestApi(`/api/admin/committees/${encodeURIComponent(committeeId)}/delegations`,{
        method:'POST',
        accessToken:token,
        body:{country},
      });
      if(
        !payload||typeof payload!=='object'||
        !('committeeId'in payload)||payload.committeeId!==committeeId||
        !('delegation'in payload)||!payload.delegation||typeof payload.delegation!=='object'||
        !('id'in payload.delegation)||typeof payload.delegation.id!=='number'||
        !('country'in payload.delegation)||typeof payload.delegation.country!=='string'||
        !('notes'in payload.delegation)||typeof payload.delegation.notes!=='string'||
        !('reactivated'in payload)||typeof payload.reactivated!=='boolean'
      )throw new Error('El servicio devolvió datos de país inválidos.');
      const delegation:Delegation={id:payload.delegation.id,country:payload.delegation.country,notes:payload.delegation.notes};
      setDelegations(previous=>({
        ...previous,
        [committeeId]:[...(previous[committeeId]??[]).filter(item=>item.id!==delegation.id&&item.country.toLocaleLowerCase()!==delegation.country.toLocaleLowerCase()),delegation].sort((a,b)=>a.country.localeCompare(b.country)),
      }));
      setArchivedDelegations(previous=>({...previous,[committeeId]:(previous[committeeId]??[]).filter(item=>item.id!==delegation.id)}));
      setNoteDrafts(previous=>({...previous,[delegation.id]:delegation.notes}));
      setNewCountry('');
      setMessage(payload.reactivated
        ?`${delegation.country} reactivado; sus registros históricos se conservan.`
        :`${delegation.country} añadido a ${selectedCommittee?.abbreviation??committeeId}.`);
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo añadir el país.');}
    finally{setAddingCountry(false);}
  };

  const loadMoreCommitteeInterventions=async()=>{
    if(dayId===null||committeeInterventionNextOffset===null)return;
    const requestId=committeeHistoryRequestRef.current;
    setCommitteeHistoryPageLoading(true);
    setError('');
    try{
      const payload=await requestApi(`/api/admin/committees/${encodeURIComponent(committeeId)}/interventions?dayId=${dayId}&offset=${committeeInterventionNextOffset}&limit=100`,{accessToken:token});
      const page=readInterventions(payload,committeeId);
      if(!page)throw new Error('El servicio devolvió un historial de intervenciones inválido.');
      if(requestId===committeeHistoryRequestRef.current){
        setCommitteeInterventions(current=>[...current,...page.items]);
        setCommitteeInterventionNextOffset(page.nextOffset);
      }
    }catch(cause){
      if(requestId===committeeHistoryRequestRef.current)setError(cause instanceof Error?cause.message:'No se pudo cargar el resto del historial del comité.');
    }finally{
      if(requestId===committeeHistoryRequestRef.current)setCommitteeHistoryPageLoading(false);
    }
  };

  const changeDay=async(id:number)=>{
    interventionPageRequestRef.current+=1;
    setDayId(id); setLoading(true); setError('');
    setInterventions([]); setInterventionTotalCount(0); setInterventionNextOffset(null);
    setLoadingMoreInterventions(false);
    try {
      const [attendancePayload,issuesPayload,interventionsPayload]=await Promise.all([
        requestApi(`/api/admin/attendance?dayId=${id}`,{accessToken:token}),
        requestApi(`/api/admin/issues?dayId=${id}`,{accessToken:token}),
        requestApi(`/api/admin/interventions?dayId=${id}&limit=100`,{accessToken:token}),
      ]);
      setAttendance(Array.isArray((attendancePayload as any)?.attendance)?(attendancePayload as any).attendance.map((row:any)=>({committeeId:row.committee_id,delegationId:row.delegation_id,status:row.status})) : []);
      setIssues(Array.isArray((issuesPayload as any)?.issues)?(issuesPayload as any).issues.map((row:any)=>({id:row.id,dayId:row.day_id,committeeId:row.committee_id,title:row.title,description:row.description,severity:row.severity,resolved:row.resolved,createdAt:row.created_at,updatedAt:row.updated_at})) : []);
      const parsedInterventions=readGlobalInterventions(interventionsPayload,id);
      if(!parsedInterventions)throw new Error('El servicio devolvió un historial de intervenciones inválido.');
      setInterventions(parsedInterventions.items);
      setInterventionTotalCount(parsedInterventions.totalCount);
      setInterventionNextOffset(parsedInterventions.nextOffset);
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo cambiar el día.');}
    finally{setLoading(false);}
  };

  const loadMoreInterventions=async()=>{
    if(dayId===null||interventionNextOffset===null)return;
    const requestId=interventionPageRequestRef.current;
    setLoadingMoreInterventions(true);setError('');
    try{
      const payload=await requestApi(`/api/admin/interventions?dayId=${dayId}&offset=${interventionNextOffset}&limit=100`,{accessToken:token});
      const page=readGlobalInterventions(payload,dayId);
      if(!page)throw new Error('El servicio devolvió un historial de intervenciones inválido.');
      if(requestId!==interventionPageRequestRef.current)return;
      setInterventions(previous=>[...previous,...page.items]);
      setInterventionNextOffset(page.nextOffset);
      setInterventionTotalCount(page.totalCount);
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo cargar el resto del historial.');}
    finally{if(requestId===interventionPageRequestRef.current)setLoadingMoreInterventions(false);}
  };

  const setAttendanceStatus=async(delegation:Delegation,status:AttendanceStatus)=>{
    if(!dayId)return;
    setError('');
    try{
      await requestApi('/api/admin/attendance',{method:'PUT',accessToken:token,body:{dayId,committeeId,delegationId:delegation.id,status}});
      setAttendance(previous=>[...previous.filter(row=>!(row.committeeId===committeeId&&row.delegationId===delegation.id)),{committeeId,delegationId:delegation.id,status}]);
      setMessage('Presencia actualizada.');
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo guardar la presencia.');}
  };

  const saveNote=async(delegation:Delegation)=>{
    setError('');
    try{
      await requestApi(`/api/admin/committees/${encodeURIComponent(committeeId)}/delegations/${delegation.id}/note`,{method:'PUT',accessToken:token,body:{note:noteDrafts[delegation.id]??''}});
      setDelegations(previous=>({...previous,[committeeId]:previous[committeeId].map(item=>item.id===delegation.id?{...item,notes:noteDrafts[delegation.id]??''}:item)}));
      setMessage('Nota guardada.');
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo guardar la nota.');}
  };

  const createIssue=async()=>{
    if(!dayId||!issueTitle.trim())return;
    setError('');
    try{
      const payload=await requestApi('/api/admin/issues',{method:'POST',accessToken:token,body:{dayId,title:issueTitle.trim(),description:issueDescription.trim(),severity:issueSeverity,committeeId:issueCommittee||null}});
      const row:any=payload;
      setIssues(previous=>[{id:row.id,dayId:row.day_id,committeeId:row.committee_id,title:row.title,description:row.description,severity:row.severity,resolved:row.resolved,createdAt:row.created_at,updatedAt:row.updated_at},...previous]);
      setIssueTitle(''); setIssueDescription(''); setIssueCommittee(''); setMessage('Incidencia registrada.');
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo registrar la incidencia.');}
  };

  const updateIssue=async(issue:DayIssue,patch:Partial<DayIssue>)=>{
    setError('');
    try{
      const body:any={};
      if(patch.resolved!==undefined)body.resolved=patch.resolved;
      if(patch.title!==undefined)body.title=patch.title;
      if(patch.description!==undefined)body.description=patch.description;
      if(patch.severity!==undefined)body.severity=patch.severity;
      if(patch.committeeId!==undefined)body.committeeId=patch.committeeId;
      const payload=await requestApi(`/api/admin/issues/${issue.id}`,{method:'PUT',accessToken:token,body});
      const row:any=payload;
      setIssues(previous=>previous.map(item=>item.id===issue.id?{id:row.id,dayId:row.day_id,committeeId:row.committee_id,title:row.title,description:row.description,severity:row.severity,resolved:row.resolved,createdAt:row.created_at,updatedAt:row.updated_at}:item));
      setMessage('Incidencia actualizada.');
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo actualizar la incidencia.');}
  };

  const revealCode=async()=>{
    setRevealedCode(undefined); setError('');
    try{
      const payload=await requestApi(`/api/admin/committees/${encodeURIComponent(committeeId)}/password`,{accessToken:token});
      const row:any=payload;
      setRevealedCode(row.password);
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo revelar el código.');}
  };
  const saveCode=async()=>{
    if(newCode.length<8)return;
    setError('');
    try{
      await requestApi(`/api/admin/committees/${encodeURIComponent(committeeId)}/password`,{method:'PUT',accessToken:token,body:{password:newCode}});
      setRevealedCode(newCode); setNewCode(''); setMessage('Código actualizado.');
      await onRefreshDashboard();
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo actualizar el código.');}
  };
  const releaseSession=async()=>{
    if(!selectedCommittee?.sessionId)return;
    setError('');
    try{
      await requestApi(`/api/admin/committees/${encodeURIComponent(committeeId)}/session`,{method:'DELETE',accessToken:token,body:{sessionId:selectedCommittee.sessionId}});
      await onRefreshDashboard(); setMessage('Sesión liberada.');
    }catch(cause){setError(cause instanceof Error?cause.message:'No se pudo liberar la sesión.');}
  };

  const navItems:{label:AdminView;icon:any}[]=[
    {label:'Resumen',icon:LayoutDashboard},{label:'Comités',icon:Globe2},{label:'Presencias',icon:Users},{label:'Intervenciones',icon:MessageSquareText},{label:'Notas',icon:StickyNote},{label:'Incidencias del día',icon:AlertTriangle},{label:'Estadísticas',icon:BarChart3},{label:'Accesos y sesiones',icon:KeyRound}
  ];
  const formatDuration=(seconds:number)=>seconds>=3600?`${Math.floor(seconds/3600)}h ${Math.floor(seconds%3600/60)}m`:`${Math.floor(seconds/60)}m`;

  return (
    <main className="admin-shell">
      <aside className={`admin-rail ${drawer?'open':''}`}>
        <div className="admin-rail-head">
          <div className="admin-rail-mark">JR</div>
          <div><b>JUANRAMUN III</b><span>CONTROL ROOM</span></div>
          <button type="button" className="admin-rail-close" aria-label="Cerrar navegación" onClick={()=>setDrawer(false)}><X size={18}/></button>
        </div>
        <nav className="admin-nav" aria-label="Administración">
          {navItems.map(item=>{
            const Icon=item.icon;
            return <button type="button" key={item.label} className={view===item.label?'active':''} onClick={()=>{setView(item.label);if(item.label==='Comités')setCommitteeDetailOpen(false);setDrawer(false);}}><Icon size={17}/><span>{item.label}</span></button>;
          })}
        </nav>
        <div className="admin-day-panel">
          <span>DÍA DE CONFERENCIA</span>
          <select aria-label="Seleccionar día" value={dayId??''} onChange={(event)=>{const value=event.target.value;if(value)void changeDay(Number(value));else{interventionPageRequestRef.current+=1;setDayId(null);setAttendance([]);setIssues([]);setInterventions([]);setInterventionTotalCount(0);setInterventionNextOffset(null);setLoadingMoreInterventions(false);}}}>
            <option value="">Selecciona el día actual</option>
            {days.map(day=><option key={day.id} value={day.id}>{day.label}</option>)}
          </select>
        </div>
      </aside>
      {drawer&&<button className="admin-backdrop" type="button" aria-label="Cerrar menú" onClick={()=>setDrawer(false)}/>}
      <section className="admin-workspace">
        <header className="admin-header">
          <div className="admin-header-title">
            <button type="button" className="admin-menu" aria-label="Abrir navegación" onClick={()=>setDrawer(true)}><Menu size={20}/></button>
            <div><span>JUANRAMUN III</span><b>{view}</b></div>
          </div>
          <div className="admin-header-tools">
            <label className="admin-search"><Search size={15}/><input aria-label="Buscar" value={search} onChange={(event)=>setSearch(event.target.value)} placeholder="Buscar comité o delegación"/></label>
            <button type="button" className="admin-icon-button" aria-label="Actualizar" onClick={()=>void loadAll()}><RefreshCw size={16}/></button>
            <button type="button" className="admin-signout" onClick={onSignOut}><ArrowLeft size={15}/> Salir</button>
          </div>
        </header>
        <div className="admin-content">
          <aside className="admin-committee-column" aria-label="Comités">
            <div className="admin-section-label"><span>COMITÉS</span><b>{dashboard.length}</b></div>
            {dashboard.map((item,index)=><button type="button" key={item.id} className={committeeId===item.id?'selected':''} onClick={()=>{setCommitteeId(item.id);setRevealedCode(undefined);if(view==='Comités')setCommitteeDetailOpen(true);}}>
              <span className="committee-index">{String(index+1).padStart(2,'0')}</span>
              <span className="committee-meta"><b>{item.abbreviation}</b><small>{item.active?'Sesión activa':'Disponible'}</small></span>
              <span className={`activity-dot ${item.active?'active':''}`}/>
            </button>)}
          </aside>
          <div className="admin-main">
            {message&&<div className="admin-success" role="status">{message}<button type="button" aria-label="Cerrar" onClick={()=>setMessage('')}><X size={14}/></button></div>}
            {error&&<div className="admin-error" role="alert">{error}<button type="button" aria-label="Cerrar" onClick={()=>setError('')}><X size={14}/></button></div>}
            {loading&&<div className="admin-loading" role="status">Cargando datos operativos…</div>}
            {!loading&&view==='Resumen'&&(
              <div className="admin-view">
                <div className="admin-view-heading"><div><span>{selectedDay?.label ?? 'Selecciona el día actual'}</span><h1>Resumen operativo</h1></div><div className="live-status"><i/>Actualización en vivo</div></div>
                <div className="admin-stats">
                  <article><span>Presencias</span><strong>{presentCount}<small> / {expectedCount}</small></strong><div className="stat-bar"><i style={{width:`${attendanceRate}%`}}/></div></article>
                  <article><span>Comités activos</span><strong>{activeCount}<small> / {dashboard.length}</small></strong><div className="stat-scope">Sesiones exclusivas</div></article>
                  <article><span>Intervenciones</span><strong>{interventionTotalCount}</strong><div className="stat-scope">{formatDuration(interventionSeconds)} en los registros cargados</div></article>
                  <article><span>Incidencias abiertas</span><strong>{unresolved}</strong><div className={`stat-scope ${unresolved?'warn':''}`}>{unresolved?'Requieren seguimiento':'Sin pendientes'}</div></article>
                </div>
                <div className="admin-overview-grid">
                  <section className="admin-panel"><div className="admin-panel-head"><h2>Actividad reciente</h2><button type="button" onClick={()=>setView('Intervenciones')}>Ver todo</button></div>
                    {interventions.slice(0,5).map(item=><div className="activity-row" key={item.id}><span className={`activity-type ${item.status}`}/><div><b>{item.country}</b><small>{dashboard.find(c=>c.id===item.committeeId)?.abbreviation ?? item.committeeId} · {new Date(item.startedAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</small></div><strong>{formatDuration(item.durationSeconds)}</strong></div>)}
                    {!interventions.length&&<div className="admin-empty">No hay intervenciones registradas para este día.</div>}
                  </section>
                  <section className="admin-panel"><div className="admin-panel-head"><h2>Incidencias del día</h2><button type="button" onClick={()=>setView('Incidencias del día')}>Gestionar</button></div>
                    {issues.filter(issue=>!issue.resolved).slice(0,5).map(issue=><div className="issue-row" key={issue.id}><span className={`severity ${issue.severity}`}/><div><b>{issue.title}</b><small>{issue.committeeId?dashboard.find(c=>c.id===issue.committeeId)?.abbreviation:'General'} · {issue.description||'Sin descripción'}</small></div></div>)}
                    {!issues.some(issue=>!issue.resolved)&&<div className="admin-empty">No hay incidencias abiertas.</div>}
                  </section>
                </div>
              </div>
            )}
            {!loading&&view==='Comités'&&(
              <div className="admin-view">
                {!committeeDetailOpen?<>
                  <div className="admin-view-heading"><div><span>JUANRAMUN III · COMITÉS</span><h1>Comités</h1></div><b>{dashboard.length} comités</b></div>
                  <div className="committee-directory-grid">
                    {dashboard.map((item,index)=><button type="button" key={item.id} onClick={()=>{setCommitteeId(item.id);setCommitteeDetailOpen(true);setArchiveCandidate(null);}}>
                      <span className="committee-directory-index">{String(index+1).padStart(2,'0')}</span>
                      <span className="committee-directory-copy"><b>{item.abbreviation}</b><strong>{item.name}</strong><small>{(delegations[item.id]??[]).length} países · {item.active?'Sesión activa':'Disponible'}</small></span>
                      <span className={`activity-dot ${item.active?'active':''}`}/>
                    </button>)}
                    {!dashboard.length&&<div className="admin-empty">No se encontraron comités.</div>}
                  </div>
                </>:<div className="admin-view">
                  <div className="admin-view-heading committee-detail-heading">
                    <div><span>{selectedCommittee?.abbreviation} · {selectedDay?.label??'DÍA NO SELECCIONADO'}</span><h1>{selectedCommittee?.name??'Comité'}</h1></div>
                    <button type="button" className="committee-back-button" onClick={()=>{setCommitteeDetailOpen(false);setArchiveCandidate(null);}}><ArrowLeft size={14}/> Volver a comités</button>
                  </div>
                  <div className="committee-detail-grid">
                    <section className="admin-panel committee-detail-countries">
                      <div className="admin-panel-head"><h2>Países activos</h2><span>{committeeDelegations.length} países</span></div>
                      <form className="committee-add-country" onSubmit={event=>{event.preventDefault();void addCountry();}}>
                        <label htmlFor="committee-add-country">Añadir país al comité</label>
                        <div><input id="committee-add-country" value={newCountry} maxLength={100} onChange={event=>setNewCountry(event.target.value)} placeholder="Nombre del país" required/><button type="submit" disabled={addingCountry||!newCountry.trim()}>{addingCountry?'Guardando…':'Añadir país'}</button></div>
                        <small>Si está archivado, se reactivará la asignación y conservará sus registros.</small>
                      </form>
                      <div className="roster-admin-list">
                        {committeeDelegations.filter(item=>!search||item.country.toLowerCase().includes(search.toLowerCase())||item.notes.toLowerCase().includes(search.toLowerCase())).map(delegation=>{
                          const key=`${committeeId}:${delegation.id}`;
                          const confirming=archiveCandidate?.committeeId===committeeId&&archiveCandidate.delegationId===delegation.id;
                          return <div className="roster-admin-entry" key={delegation.id}>
                            <div><span className="roster-country"><span aria-hidden="true">{getCountryFlag(delegation.country)}</span><b>{delegation.country}</b></span><small>{delegation.notes?'Tiene notas guardadas':'Sin notas'}</small></div>
                            {confirming?<div className="archive-confirm"><button type="button" disabled={archiveBusy===key} onClick={()=>void archiveDelegation(selectedCommittee!,delegation)}>{archiveBusy===key?'Archivando…':'Confirmar archivo'}</button><button type="button" onClick={()=>setArchiveCandidate(null)}>Cancelar</button></div>:<button type="button" className="archive-button" aria-label={`Archivar ${delegation.country} de ${selectedCommittee?.abbreviation}`} onClick={()=>setArchiveCandidate({committeeId,delegationId:delegation.id})}>Archivar</button>}
                          </div>;
                        })}
                        {!committeeDelegations.length&&<div className="admin-empty">No hay países activos asignados.</div>}
                      </div>
                      {!!(archivedDelegations[committeeId]??[]).length&&<div className="archived-roster-block">
                        <div className="archived-roster-heading"><b>Países archivados</b><span>{selectedDay?.label??'Sin día seleccionado'}</span></div>
                        {(archivedDelegations[committeeId]??[]).map(delegation=>{
                          const status=attendance.find(row=>row.committeeId===committeeId&&row.delegationId===delegation.id)?.status;
                          const label=status==='present'?'Presente':status==='absent'?'Ausente':status==='late'?'Tarde':status==='excused'?'Excusado':'Sin pasar lista';
                          return <div className="archived-roster-row" key={delegation.id}><b>{getCountryFlag(delegation.country)} {delegation.country}</b><span className={`attendance-current ${status??'pending'}`}>{dayId===null?'Selecciona un día':label}</span></div>;
                        })}
                        <small>Los registros guardados se conservan y se pueden consultar por día.</small>
                      </div>}
                      <p className="committee-archive-note">Archivar retira un país del comité y conserva su asistencia e intervenciones históricas.</p>
                    </section>
                    <section className="admin-panel committee-detail-attendance">
                      <div className="admin-panel-head"><h2>Pasar lista</h2><span>{selectedDay?.label??'Selecciona un día'}</span></div>
                      {dayId===null?<div className="admin-empty">Selecciona un día de conferencia para consultar la asistencia.</div>:committeeDelegations.map(delegation=>{
                        const status=attendanceForCommittee.find(row=>row.delegationId===delegation.id)?.status;
                        const label=status==='present'?'Presente':status==='absent'?'Ausente':status==='late'?'Tarde':status==='excused'?'Excusado':'Sin pasar lista';
                        return <div className="committee-detail-attendance-row" key={delegation.id}><b>{getCountryFlag(delegation.country)} {delegation.country}</b><span className={`attendance-current ${status??'pending'}`}>{label}</span></div>;
                      })}
                      {dayId!==null&&!committeeDelegations.length&&<div className="admin-empty">Este comité no tiene países activos.</div>}
                    </section>
                    <section className="admin-panel committee-detail-history">
                      <div className="admin-panel-head"><h2>Historial de intervenciones</h2><span>{selectedDay?.label??'Por día'}</span></div>
                      {dayId===null?<div className="admin-empty">Selecciona un día de conferencia para consultar el historial.</div>:<>
                        <div className="committee-detail-intervention-list">
                          {committeeInterventions.map(item=><div className="committee-detail-intervention-row" key={item.id}><div><b>{getCountryFlag(item.country)} {item.country}</b><small>{new Date(item.startedAt).toLocaleString([],{dateStyle:'short',timeStyle:'short'})}</small></div><span className={`status-chip ${item.status}`}>{item.status}</span><strong>{formatDuration(item.durationSeconds)}</strong></div>)}
                          {!committeeHistoryLoading&&!committeeInterventions.length&&<div className="admin-empty">No hay intervenciones guardadas para este día.</div>}
                        </div>
                        {committeeHistoryLoading&&<div className="committee-detail-loading" role="status">Cargando historial del comité…</div>}
                        {committeeInterventionNextOffset!==null&&<button type="button" className="committee-load-more" disabled={committeeHistoryPageLoading} onClick={()=>void loadMoreCommitteeInterventions()}>{committeeHistoryPageLoading?'Cargando…':'Cargar intervenciones anteriores'}</button>}
                      </>}
                    </section>
                  </div>
                </div>}
              </div>
            )}
            {!loading&&view==='Presencias'&&(
              <div className="admin-view"><div className="admin-view-heading"><div><span>{selectedDay?.label ?? 'DÍA NO SELECCIONADO'} · {selectedCommittee?.abbreviation}</span><h1>Países y asistencia · {selectedCommittee?.name}</h1></div></div>
                <section className="admin-table-panel">
                  <div className="admin-table-toolbar"><b>{committeeDelegations.length} países</b><span>{attendanceForCommittee.length} registrados</span></div>
                  <div className="attendance-table">
                    {selectedDay&&committeeDelegations.filter(item=>item.country.toLowerCase().includes(search.toLowerCase())).map(item=>{
                      const status=attendanceForCommittee.find(row=>row.delegationId===item.id)?.status;
                      return <div className="attendance-row" key={item.id}><b>{getCountryFlag(item.country)} {item.country}</b><div className="attendance-status-controls"><span className={`attendance-current ${status??'pending'}`}>{status==='present'?'Presente':status==='absent'?'Ausente':status==='late'?'Tarde':status==='excused'?'Excusado':'Sin pasar lista'}</span>{(['present','absent','late','excused'] as AttendanceStatus[]).map(option=><button type="button" key={option} className={`${option} ${status===option?'selected':''}`} onClick={()=>void setAttendanceStatus(item,option)}>{option==='present'?'Presente':option==='absent'?'Ausente':option==='late'?'Tarde':'Excusado'}</button>)}</div></div>;
                    })}
                    {!selectedDay&&<div className="admin-empty">Selecciona el día actual (1, 2 o 3) en el panel inferior.</div>}
                    {selectedDay&&!committeeDelegations.length&&<div className="admin-empty">Este comité no tiene países registrados.</div>}
                  </div>
                </section>
              </div>
            )}
            {!loading&&view==='Intervenciones'&&(
              <div className="admin-view"><div className="admin-view-heading"><div><span>{selectedDay?.label ?? 'DÍA NO SELECCIONADO'}</span><h1>Intervenciones</h1></div><b>{interventions.length} de {interventionTotalCount} registros</b></div>
                <section className="admin-table-panel"><div className="intervention-table">
                  {interventions.filter(item=>item.country.toLowerCase().includes(search.toLowerCase())||item.committeeId.includes(search.toLowerCase())).map(item=><div className="intervention-row" key={item.id}><span className={`activity-dot ${item.status==='running'?'active':''}`}/><b>{item.country}</b><span>{dashboard.find(c=>c.id===item.committeeId)?.abbreviation ?? item.committeeId}</span><span>{new Date(item.startedAt).toLocaleString([],{dateStyle:'short',timeStyle:'short'})}</span><span className={`status-chip ${item.status}`}>{item.status}</span><strong>{formatDuration(item.durationSeconds)}</strong></div>)}
                  {!interventions.length&&<div className="admin-empty">No hay intervenciones registradas para este día.</div>}
                </div>{interventionNextOffset!==null&&<div className="admin-table-toolbar"><button type="button" className="admin-signout" disabled={loadingMoreInterventions} onClick={()=>void loadMoreInterventions()}>{loadingMoreInterventions?'Cargando…':'Cargar intervenciones anteriores'}</button></div>}</section>
              </div>
            )}
            {!loading&&view==='Notas'&&(
              <div className="admin-view"><div className="admin-view-heading"><div><span>{selectedCommittee?.abbreviation}</span><h1>Notas de delegaciones</h1></div></div>
                <section className="admin-table-panel"><div className="notes-grid">{committeeDelegations.filter(item=>item.country.toLowerCase().includes(search.toLowerCase())||(item.notes||'').toLowerCase().includes(search.toLowerCase())).map(item=><article key={item.id}><header><b>{item.country}</b><span>{item.notes?'Con nota':'Sin nota'}</span></header><textarea value={noteDrafts[item.id]??''} maxLength={3000} onChange={(event)=>setNoteDrafts(previous=>({...previous,[item.id]:event.target.value}))}/><button type="button" onClick={()=>void saveNote(item)}>Guardar nota</button></article>)}</div></section>
              </div>
            )}
            {!loading&&view==='Incidencias del día'&&(
              <div className="admin-view"><div className="admin-view-heading"><div><span>{selectedDay?.label}</span><h1>Incidencias del día</h1></div></div>
                <section className="issue-create"><input aria-label="Título de incidencia" value={issueTitle} maxLength={160} onChange={(event)=>setIssueTitle(event.target.value)} placeholder="Título de la incidencia"/><textarea aria-label="Descripción" value={issueDescription} maxLength={3000} onChange={(event)=>setIssueDescription(event.target.value)} placeholder="Descripción, ubicación o seguimiento…"/><select aria-label="Severidad" value={issueSeverity} onChange={(event)=>setIssueSeverity(event.target.value as any)}><option value="low">Baja</option><option value="medium">Media</option><option value="high">Alta</option></select><select aria-label="Comité asociado" value={issueCommittee} onChange={(event)=>setIssueCommittee(event.target.value)}><option value="">Todas las áreas</option>{dashboard.map(item=><option key={item.id} value={item.id}>{item.abbreviation}</option>)}</select><button type="button" onClick={()=>void createIssue()} disabled={!issueTitle.trim()}>Registrar incidencia</button></section>
                <section className="issue-list">{issues.map(issue=><article key={issue.id} className={issue.resolved?'resolved':''}><span className={`severity ${issue.severity}`}/><div><header><b>{issue.title}</b><span className="severity-label">{issue.severity}</span></header><p>{issue.description||'Sin descripción adicional.'}</p><small>{issue.committeeId?dashboard.find(c=>c.id===issue.committeeId)?.abbreviation:'General'} · {new Date(issue.createdAt).toLocaleString([],{dateStyle:'short',timeStyle:'short'})}</small></div><button type="button" onClick={()=>void updateIssue(issue,{resolved:!issue.resolved})}>{issue.resolved?'Reabrir':'Resolver'}</button></article>)}{!issues.length&&<div className="admin-empty">No hay incidencias para este día.</div>}</section>
              </div>
            )}
            {!loading&&view==='Estadísticas'&&(
              <div className="admin-view"><div className="admin-view-heading"><div><span>MÉTRICAS DERIVADAS</span><h1>Estadísticas</h1></div></div>
                <div className="statistics-grid"><article><span>Tasa de asistencia</span><strong>{attendanceRate}%</strong><small>{presentCount} presentes o tarde de {expectedCount} esperados</small></article><article><span>Total hablado</span><strong>{formatDuration(interventionSeconds)}</strong><small>{interventions.length} intervenciones registradas</small></article><article><span>Promedio por intervención</span><strong>{interventions.length?formatDuration(Math.round(interventionSeconds/interventions.length)):'0m'}</strong><small>Duración acumulada / registros</small></article><article><span>Resolución de incidencias</span><strong>{issues.length?Math.round(issues.filter(i=>i.resolved).length/issues.length*100):0}%</strong><small>{issues.filter(i=>i.resolved).length} resueltas de {issues.length}</small></article></div>
                <section className="admin-panel committee-stat-list"><div className="admin-panel-head"><h2>Actividad por comité</h2></div>{dashboard.map(item=>{const count=interventions.filter(i=>i.committeeId===item.id).length;const attendanceCount=activeAttendance.filter(row=>row.committeeId===item.id&&row.status!==null&&['present','late'].includes(row.status)).length;const expected=delegations[item.id]?.length??0;return <div className="committee-stat" key={item.id}><b>{item.abbreviation}</b><span>Asistencia {expected?Math.round(attendanceCount/expected*100):0}%</span><div><i style={{width:`${expected?Math.round(attendanceCount/expected*100):0}%`}}/></div><strong>{count} interv.</strong></div>})}</section>
              </div>
            )}
            {!loading&&view==='Accesos y sesiones'&&(
              <div className="admin-view"><div className="admin-view-heading"><div><span>{selectedCommittee?.abbreviation}</span><h1>Accesos y sesiones</h1></div></div>
                <div className="access-grid"><section className="admin-panel"><div className="admin-panel-head"><h2>Código de acceso</h2><span className={selectedCommittee?.sessionId?'safe':''}>{selectedCommittee?.sessionId?'Sesión ocupada':'Sin sesión activa'}</span></div><div className="code-reveal"><span>{revealedCode===undefined?'••••••••':revealedCode??'Sin código configurado'}</span><button type="button" onClick={()=>void revealCode()}>Revelar</button></div><label>Actualizar código<input type="password" minLength={8} maxLength={128} value={newCode} onChange={(event)=>setNewCode(event.target.value)} placeholder="Mínimo 8 caracteres"/></label><button type="button" className="admin-primary compact" disabled={newCode.length<8} onClick={()=>void saveCode()}>Guardar código</button></section><section className="admin-panel"><div className="admin-panel-head"><h2>Sesión exclusiva</h2><span className={selectedCommittee?.active?'active-label':'safe'}>{selectedCommittee?.active?'Activa':'Disponible'}</span></div><div className="session-details"><div><span>Inicio</span><b>{selectedCommittee?.sessionStartedAt?new Date(selectedCommittee.sessionStartedAt).toLocaleString(): '—'}</b></div><div><span>Última actividad</span><b>{selectedCommittee?.lastSeenAt?new Date(selectedCommittee.lastSeenAt).toLocaleString(): '—'}</b></div></div><button type="button" className="release-button" disabled={!selectedCommittee?.sessionId} onClick={()=>void releaseSession()}><LockKeyhole size={15}/> Liberar sesión activa</button></section></div>
              </div>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}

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
  const [panel,setPanel]=useState<''|'picker'|'settings'|'edit'|'chair-login'|'roster'|'attendance'|'history'|'admin-login'|'admin-dashboard'>('');
  const [confirm,setConfirm]=useState<''|'current'>('');
  const [notice,setNotice]=useState('');
  const [tick,setTick]=useState(Date.now());
  const [error,setError]=useState('');
  const [apiMessage,setApiMessage]=useState('');
  const [authBusy,setAuthBusy]=useState(false);
  const [committeeSession,setCommitteeSession]=useState<CommitteeSession|null>(null);
  const [persistedSessions,setPersistedSessions]=useState<Record<string,PersistedSession>>(saved.sessions);
  const [committeeDays,setCommitteeDays]=useState<ConferenceDay[]>([]);
  const [selectedConferenceDayId,setSelectedConferenceDayId]=useState<number|null>(null);
  const [committeeAttendance,setCommitteeAttendance]=useState<AttendanceRow[]>([]);
  const [attendanceBusy,setAttendanceBusy]=useState(false);
  const [attendanceError,setAttendanceError]=useState('');
  const [committeeHistory,setCommitteeHistory]=useState<Intervention[]>([]);
  const [committeeHistoryNextOffset,setCommitteeHistoryNextOffset]=useState<number|null>(null);
  const [historyBusy,setHistoryBusy]=useState(false);
  const [historyError,setHistoryError]=useState('');
  const [selectedDelegationId,setSelectedDelegationId]=useState<number|null>(null);
  const [committeeAccessCode,setCommitteeAccessCode]=useState('');
  const [adminAccessCode,setAdminAccessCode]=useState('');
  const [adminToken,setAdminToken]=useState('');
  const [adminCommittee,setAdminCommittee]=useState('ag');
  const [adminNewCode,setAdminNewCode]=useState('');
  const [adminDashboard,setAdminDashboard]=useState<AdminCommittee[]>([]);
  const [adminDelegations,setAdminDelegations]=useState<Delegation[]>([]);
  const [adminInterventions,setAdminInterventions]=useState<Intervention[]>([]);
  const [speakingOrder,setSpeakingOrder]=useState<number[]>([]);
  const [alliances,setAlliances]=useState<Alliance[]>([]);
  const [orderBusy,setOrderBusy]=useState(false);
  const [allianceBusy,setAllianceBusy]=useState(false);
  const [allianceName,setAllianceName]=useState('');
  const [allianceMembers,setAllianceMembers]=useState<number[]>([]);
  const [editingAllianceId,setEditingAllianceId]=useState<number|null>(null);
  const [adminNextOffset,setAdminNextOffset]=useState<number|null>(null);
  const [revealedPassword,setRevealedPassword]=useState<string|null|undefined>(undefined);
  const [noteDrafts,setNoteDrafts]=useState<Record<number,string>>({});
  const activeRef=useRef(active); activeRef.current=active;
  const pRef=useRef(prefs); pRef.current=prefs;
  const committeeSessionRef=useRef(committeeSession); committeeSessionRef.current=committeeSession;
  const c=committees.find(x=>x.id===active)!;
  const timer=timers[active]||defaultTimer();
  const remaining=timer.status==='running'&&timer.deadline?Math.max(0,Math.ceil((timer.deadline-tick)/1000)):timer.remaining;
  const currentSpeakerId=timer.status==='running'||timer.status==='paused'
    ?committeeSession?.timer.speakerDelegationId
    :(speakingOrder[0]??null);
  const currentSpeaker=committeeSession?.committeeId===active?committeeSession.delegations.find(item=>item.id===currentSpeakerId):undefined;
  const tr=(key:string)=>L[prefs.lang][key]||key;

  const loadCommitteeData=useCallback(async(committeeId:string,accessToken:string)=>{
    const [rosterResponse,timerResponse,orderResponse,allianceResponse,daysResponse]=await Promise.all([
      requestApi(`/api/committees/${encodeURIComponent(committeeId)}/delegations`,{accessToken}),
      requestApi(`/api/committees/${encodeURIComponent(committeeId)}/timer`,{accessToken}),
      requestApi(`/api/committees/${encodeURIComponent(committeeId)}/speaking-order`,{accessToken}),
      requestApi(`/api/committees/${encodeURIComponent(committeeId)}/alliances`,{accessToken}),
      requestApi(`/api/committees/${encodeURIComponent(committeeId)}/days`,{accessToken})
    ]);
    const delegations=readDelegations(rosterResponse,committeeId);
    const serverTimer=readServerTimer(timerResponse,committeeId);
    const days=readConferenceDays(daysResponse,committeeId);
    const order=orderResponse&&typeof orderResponse==='object'&&'committeeId'in orderResponse&&orderResponse.committeeId===committeeId&&'delegationIds'in orderResponse&&Array.isArray(orderResponse.delegationIds)&&orderResponse.delegationIds.every((id:unknown)=>typeof id==='number')?orderResponse.delegationIds as number[]:null;
    const allianceData=allianceResponse&&typeof allianceResponse==='object'&&'committeeId'in allianceResponse&&allianceResponse.committeeId===committeeId&&'alliances'in allianceResponse&&Array.isArray(allianceResponse.alliances)?allianceResponse.alliances:null;
    if(!delegations||!serverTimer||!order||!allianceData||!days)throw new Error('The committee service returned invalid session data.');
    const parsedAlliances:Alliance[]=[];
    for(const alliance of allianceData){
      if(!alliance||typeof alliance!=='object'||!('id'in alliance)||typeof alliance.id!=='number'||!('name'in alliance)||typeof alliance.name!=='string'||!('delegationIds'in alliance)||!Array.isArray(alliance.delegationIds)||!alliance.delegationIds.every((id:unknown)=>typeof id==='number'))throw new Error('The committee service returned invalid alliance data.');
      parsedAlliances.push({id:alliance.id,name:alliance.name,delegationIds:alliance.delegationIds as number[]});
    }
    return {delegations,timer:serverTimer,speakingOrder:order,alliances:parsedAlliances,days};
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
      setCommitteeDays(data.days);
      setSelectedConferenceDayId(null);
      setCommitteeAttendance([]);
      setSpeakingOrder(data.speakingOrder);
      setAlliances(data.alliances);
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
  const loadCommitteeHistory=useCallback(async(offset=0,append=false)=>{
    const session=committeeSession;
    if(!session||session.committeeId!==active||selectedConferenceDayId===null)return;
    setHistoryBusy(true);
    setHistoryError('');
    try{
      const payload=await requestApi(
        `/api/committees/${encodeURIComponent(active)}/interventions?dayId=${selectedConferenceDayId}&offset=${offset}&limit=100`,
        {accessToken:session.accessToken},
      );
      const result=readInterventions(payload,active);
      if(!result)throw new Error('El servicio devolvió un historial de intervenciones inválido.');
      setCommitteeHistory(current=>append?[...current,...result.items]:result.items);
      setCommitteeHistoryNextOffset(result.nextOffset);
    }catch(cause){
      setHistoryError(cause instanceof Error?cause.message:'No se pudo cargar el historial del comité.');
    }finally{
      setHistoryBusy(false);
    }
  },[committeeSession?.committeeId,committeeSession?.accessToken,active,selectedConferenceDayId]);
  useEffect(()=>{
    if(panel!=='history')return;
    if(selectedConferenceDayId===null){
      setCommitteeHistory([]);
      setCommitteeHistoryNextOffset(null);
      setHistoryError('');
      return;
    }
    void loadCommitteeHistory();
  },[panel,selectedConferenceDayId,loadCommitteeHistory]);
  useEffect(()=>{
    const session=committeeSession;
    if(panel!=='attendance'||!session||session.committeeId!==active)return;
    if(selectedConferenceDayId===null){
      setCommitteeAttendance([]);
      setAttendanceError('');
      return;
    }
    let activeEffect=true;
    setAttendanceBusy(true);
    setAttendanceError('');
    void requestApi(
      `/api/committees/${encodeURIComponent(active)}/attendance?dayId=${selectedConferenceDayId}`,
      {accessToken:session.accessToken},
    ).then(payload=>{
      const rows=readCommitteeAttendance(payload,active,selectedConferenceDayId);
      if(!rows)throw new Error('El servicio devolvió datos de asistencia inválidos.');
      if(activeEffect)setCommitteeAttendance(rows);
    }).catch(cause=>{
      if(activeEffect)setAttendanceError(cause instanceof Error?cause.message:'No se pudo cargar el pase de lista.');
    }).finally(()=>{
      if(activeEffect)setAttendanceBusy(false);
    });
    return()=>{activeEffect=false;};
  },[panel,committeeSession?.committeeId,committeeSession?.accessToken,active,selectedConferenceDayId]);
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
  const setCommitteeAttendanceStatus=async(delegation:Delegation,status:AttendanceStatus)=>{
    const session=committeeSession;
    if(!session||session.committeeId!==active||selectedConferenceDayId===null)return;
    setAttendanceBusy(true);
    setAttendanceError('');
    try{
      await requestApi(`/api/committees/${encodeURIComponent(active)}/attendance`,{
        method:'PUT',
        accessToken:session.accessToken,
        body:{dayId:selectedConferenceDayId,delegationId:delegation.id,status},
      });
      setCommitteeAttendance(previous=>[
        ...previous.filter(row=>row.delegationId!==delegation.id),
        {committeeId:active,delegationId:delegation.id,status},
      ]);
    }catch(cause){
      setAttendanceError(cause instanceof Error?cause.message:'No se pudo guardar la asistencia.');
    }finally{
      setAttendanceBusy(false);
    }
  };
  const performTimerAction=async(action:'start'|'pause'|'reset'|'set-duration',values:{delegationId?:number;durationSeconds?:number;dayId?:number}={})=>{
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
    if(selectedConferenceDayId===null){
      setApiMessage(prefs.lang==='es'?'Selecciona el día actual (1, 2 o 3) en la parte inferior.':'Select the current conference day (1, 2, or 3) below.');
      return;
    }
    const speakerId=speakingOrder[0]??null;
    if((timer.status==='idle'||timer.status==='finished')&&!speakerId){
      setApiMessage(prefs.lang==='es'?'Selecciona el país que va a intervenir.':'Select the country that will speak.');
      setPanel('roster');
      return;
    }
    void performTimerAction('start',{dayId:selectedConferenceDayId,...(speakerId?{delegationId:speakerId}:{})});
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
  const bg=`url("/backgrounds/${c.image}.jpg")`;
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
      setSpeakingOrder(data.speakingOrder);
      setAlliances(data.alliances);
      setPersistedSessions(previous=>({...previous,[active]:{accessToken:session.accessToken,expiresAt}}));
      setTimers(previous=>({...previous,[active]:toLocalTimer(data.timer,previous[active])}));
      setCommitteeDays(data.days);
      setSelectedConferenceDayId(null);
      setCommitteeAttendance([]);
      setSelectedDelegationId(data.timer.speakerDelegationId);
      setCommitteeAccessCode('');
      setView('timer');
      setPanel('');
    }catch(cause){
      const message=cause instanceof ApiRequestError&&cause.code==='committee_session_occupied'&&prefs.lang==='es'
        ?'Este comité ya está activo en otro dispositivo. Un administrador debe liberar la sesión desde «Accesos y sesiones» de Administración antes de que puedas entrar.'
        :cause instanceof Error?cause.message:'Could not connect to the committee service.';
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
      setCommitteeDays([]);
      setSelectedConferenceDayId(null);
      setCommitteeAttendance([]);
      setCommitteeHistory([]);
      setSpeakingOrder([]);
      setAlliances([]);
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
    setCommitteeDays([]);
    setSelectedConferenceDayId(null);
    setCommitteeAttendance([]);
    setCommitteeHistory([]);
    setPanel('');
    setApiMessage('');
    setError('');
  };
  const activeCommitteeSession=committeeSession?.committeeId===active?committeeSession:null;
  const orderedDelegations=useMemo(()=>{
    if(!activeCommitteeSession)return [];
    const byId=new Map(activeCommitteeSession.delegations.map(delegation=>[delegation.id,delegation]));
    return speakingOrder.map(id=>byId.get(id)).filter((delegation):delegation is Delegation=>Boolean(delegation));
  },[activeCommitteeSession,speakingOrder]);
  const queuedDelegationIds=new Set(orderedDelegations.map(delegation=>delegation.id));
  const availableDelegations=activeCommitteeSession?.delegations.filter(delegation=>!queuedDelegationIds.has(delegation.id))??[];
  const saveSpeakingOrder=async(nextOrder:number[])=>{
    if(!activeCommitteeSession)return false;
    setOrderBusy(true);setApiMessage('');
    try{
      const payload=await requestApi(`/api/committees/${encodeURIComponent(active)}/speaking-order`,{method:'PUT',accessToken:activeCommitteeSession.accessToken,body:{delegationIds:nextOrder}});
      if(!payload||typeof payload!=='object'||!('delegationIds'in payload)||!Array.isArray(payload.delegationIds)||!payload.delegationIds.every(id=>typeof id==='number'))throw new Error('El servicio devolvió un orden inválido.');
      setSpeakingOrder(payload.delegationIds as number[]);
      return true;
    }catch(cause){setApiMessage(cause instanceof Error?cause.message:'No se pudo guardar el orden de intervención.');}
    finally{setOrderBusy(false);}
    return false;
  };
  const addDelegationToOrder=async(delegation:Delegation)=>{
    if(orderBusy||timer.status==='running'||timer.status==='paused'||queuedDelegationIds.has(delegation.id))return;
    const wasEmpty=orderedDelegations.length===0;
    if(await saveSpeakingOrder([...orderedDelegations.map(item=>item.id),delegation.id])){
      if(wasEmpty)setSelectedDelegationId(delegation.id);
    }
  };
  const advanceSpeakingOrder=async()=>{
    if(orderBusy||timer.status==='running'||timer.status==='paused'||!orderedDelegations.length)return;
    const nextOrder=advanceQueue(orderedDelegations.map(delegation=>delegation.id));
    if(await saveSpeakingOrder(nextOrder))setSelectedDelegationId(nextOrder[0]??null);
  };
  const moveDelegation=async(delegationId:number,direction:-1|1)=>{
    if(orderBusy)return;
    const next=moveSpeakingOrder(orderedDelegations.map(delegation=>delegation.id),delegationId,direction);
    if(!next)return;
    await saveSpeakingOrder(next);
  };
  const saveAlliance=async()=>{
    if(!activeCommitteeSession||!allianceName.trim())return;
    setAllianceBusy(true);setApiMessage('');
    try{
      const path=editingAllianceId===null
        ?`/api/committees/${encodeURIComponent(active)}/alliances`
        :`/api/committees/${encodeURIComponent(active)}/alliances/${editingAllianceId}`;
      const payload=await requestApi(path,{method:editingAllianceId===null?'POST':'PUT',accessToken:activeCommitteeSession.accessToken,body:{name:allianceName.trim(),delegationIds:allianceMembers}});
      const alliance=payload as Alliance;
      if(typeof alliance?.id!=='number'||typeof alliance.name!=='string'||!Array.isArray(alliance.delegationIds))throw new Error('El servicio devolvió una alianza inválida.');
      setAlliances(previous=>[...previous.filter(item=>item.id!==alliance.id),alliance].sort((a,b)=>a.name.localeCompare(b.name)));
      setAllianceName('');setAllianceMembers([]);setEditingAllianceId(null);
      setApiMessage('Alianza guardada.');
    }catch(cause){setApiMessage(cause instanceof Error?cause.message:'No se pudo guardar la alianza.');}
    finally{setAllianceBusy(false);}
  };
  const editAlliance=(alliance:Alliance)=>{
    setEditingAllianceId(alliance.id);setAllianceName(alliance.name);setAllianceMembers([...alliance.delegationIds]);
  };
  const deleteAlliance=async(alliance:Alliance)=>{
    if(!activeCommitteeSession)return;
    setAllianceBusy(true);setApiMessage('');
    try{
      await requestApi(`/api/committees/${encodeURIComponent(active)}/alliances/${alliance.id}`,{method:'DELETE',accessToken:activeCommitteeSession.accessToken});
      setAlliances(previous=>previous.filter(item=>item.id!==alliance.id));
      if(editingAllianceId===alliance.id){setEditingAllianceId(null);setAllianceName('');setAllianceMembers([]);}
      setApiMessage('Alianza eliminada.');
    }catch(cause){setApiMessage(cause instanceof Error?cause.message:'No se pudo eliminar la alianza.');}
    finally{setAllianceBusy(false);}
  };
  const statusText=tr(timer.status==='idle'?'statusIdle':timer.status==='running'?'statusRunning':timer.status==='paused'?'statusPaused':'statusFinished');
  const statusColor=timer.status==='running'?'#91d3c5':timer.status==='finished'?'#e49a8f':'#d7c58f';
  const panelTitle=panel==='picker'?'choose':panel==='settings'?'settings':panel==='chair-login'?'committeeAccess':panel==='roster'?'countries':panel==='attendance'?'attendance':panel==='history'?'speakingHistory':panel==='admin-login'?'administrator':panel==='admin-dashboard'?'manageCodes':'edit';

  if(panel==='admin-login'){
    return <AdminLoginPage password={adminAccessCode} setPassword={setAdminAccessCode} busy={authBusy} error={apiMessage} onSubmit={()=>void submitAdminLogin()} onExit={()=>{setApiMessage('');setPanel('')}} />;
  }
  if(panel==='admin-dashboard'&&adminToken){
    return <AdminControlRoom token={adminToken} dashboard={adminDashboard} onRefreshDashboard={async()=>{await loadAdminDashboard(adminToken);}} onSignOut={()=>{setAdminToken('');setAdminAccessCode('');setApiMessage('');setPanel('');}} />;
  }

  return <main className={`timer-app ${full?'fullscreen-mode':''}`} style={{'--committee-bg':bg,'--accent-color':c.accent,'--brightness':prefs.brightness/100} as CSSProperties}>
    <div className="grain"/>
    {view==='timer'&&<><header className="utility-controls" style={{position:'absolute',top:0,left:0,right:0,zIndex:3,display:'flex',alignItems:'center',justifyContent:'space-between',padding:'clamp(16px,3vw,34px) clamp(18px,4vw,54px)',gap:16}}>
      <div style={{display:'flex',alignItems:'center',gap:12}}>
        <button aria-label={tr('signOut')} title={tr('signOut')} data-testid="button-return-home" onClick={()=>void leaveCommittee()} disabled={authBusy} className="glass utility-button" style={{...iconButton,padding:'0 11px'}}><ArrowLeft size={17}/></button>
        <div style={{width:34,height:34,border:`1px solid ${c.accent}88`,borderRadius:11,display:'grid',placeItems:'center',color:c.accent,fontFamily:'DM Mono',fontSize:12,background:'rgba(8,14,19,.4)'}}>J</div>
        <div><div style={{fontSize:10,letterSpacing:'.12em',fontWeight:700}}>JUANRAMUN <span style={{color:c.accent}}>III</span></div><div style={{fontSize:9,letterSpacing:'.16em',opacity:.64,marginTop:3}}>PROTOCOL · 01</div></div>
      </div>
      <div style={{display:'flex',gap:10,alignItems:'center'}}>
        {activeCommitteeSession&&<button aria-label={tr('attendance')} data-testid="button-open-attendance" onClick={()=>{setAttendanceError('');setPanel('attendance');}} className="glass utility-button roll-call-utility" style={{...iconButton,borderColor:`${c.accent}66`,color:'#fff8e6'}}><Users size={16}/><span className="desktop-label">{prefs.lang==='es'?'Pasar lista':tr('attendance')}</span></button>}
        <button aria-label={tr('choose')} title={tr('choose')} data-testid="button-open-committees" onClick={()=>setPanel('picker')} className="glass utility-button" style={iconButton}><Globe2 size={17}/><span className="desktop-label">{tr('choose')}</span></button>
        <button aria-label={tr('settings')} title={tr('settings')} data-testid="button-open-settings" onClick={()=>setPanel('settings')} className="glass utility-button" style={iconButton}><Settings2 size={17}/></button>
        <button aria-label={full?tr('leaveFullscreen'):tr('fullscreen')} title={full?tr('leaveFullscreen'):tr('fullscreen')} data-testid="button-fullscreen" onClick={enterFullscreen} className="glass utility-button" style={iconButton}><Expand size={17}/></button>
      </div>
    </header>
    {activeCommitteeSession&&<details className="alliances-dropdown">
      <summary><span className="alliance-summary-label">ALIANZAS</span><span>{alliances.length} agrupaciones</span><ChevronDown size={16}/></summary>
      <div className="alliances-dropdown-content">
        <div className="alliance-list">
          {!alliances.length&&<p>No hay alianzas creadas en este comité.</p>}
          {alliances.map(alliance=><article key={alliance.id}>
            <div className="alliance-chip-title"><b>{alliance.name}</b><span>{alliance.delegationIds.length} países</span></div>
            <div className="alliance-country-list">
              {alliance.delegationIds.map(id=>activeCommitteeSession.delegations.find(delegation=>delegation.id===id)).filter((delegation):delegation is Delegation=>Boolean(delegation)).map(delegation=><span key={delegation.id}>{getCountryFlag(delegation.country)} {delegation.country}</span>)}
              {!alliance.delegationIds.length&&<small>Sin países asignados</small>}
            </div>
            <div className="alliance-row-actions"><button type="button" onClick={()=>editAlliance(alliance)}>Editar</button><button type="button" disabled={allianceBusy} onClick={()=>void deleteAlliance(alliance)}>Eliminar</button></div>
          </article>)}
        </div>
        <form className="alliance-editor" onSubmit={event=>{event.preventDefault();void saveAlliance();}}>
          <label> {editingAllianceId===null?'Nueva alianza':'Editar alianza'}
            <input data-testid="input-alliance-name" value={allianceName} maxLength={60} required onChange={event=>setAllianceName(event.target.value)} placeholder="Nombre de la alianza"/>
          </label>
          <fieldset>
            <legend>Países de esta alianza</legend>
            <div className="alliance-country-picker">
              {activeCommitteeSession.delegations.map(delegation=><label key={delegation.id}><input type="checkbox" checked={allianceMembers.includes(delegation.id)} onChange={event=>setAllianceMembers(previous=>event.target.checked?[...previous,delegation.id]:previous.filter(id=>id!==delegation.id))}/><span>{getCountryFlag(delegation.country)} {delegation.country}</span></label>)}
            </div>
          </fieldset>
          <div className="alliance-editor-actions"><button type="submit" disabled={allianceBusy||!allianceName.trim()}>{allianceBusy?'Guardando…':editingAllianceId===null?'Crear alianza':'Guardar cambios'}</button>{editingAllianceId!==null&&<button type="button" onClick={()=>{setEditingAllianceId(null);setAllianceName('');setAllianceMembers([]);}}>Cancelar</button>}</div>
          <p>Las alianzas solo organizan las delegaciones; cada país conserva su orden e intervención individual.</p>
        </form>
      </div>
    </details>}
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
    {view==='timer'&&<><section className={`committee-control-layout ${activeCommitteeSession?'authenticated':''}`}>
      {activeCommitteeSession&&<aside className="committee-side-panel speaking-order-panel" aria-label="Orden de intervención">
        <div className="committee-side-heading"><span>SECUENCIA</span><h2>Orden de intervención</h2><small>Los países solo entran en la cola cuando se añaden desde la lista de la derecha.</small></div>
        <ol className="speaking-order-list">
          {orderedDelegations.map((delegation,index)=><li key={delegation.id} className={index===0?'selected':''} aria-current={index===0?'step':undefined}>
            <span className="speaking-position">{String(index+1).padStart(2,'0')}</span>
            <span className="speaking-country"><span aria-hidden="true">{getCountryFlag(delegation.country)}</span><b>{delegation.country}</b></span>
            <div className="order-buttons">
              <button type="button" aria-label={`Subir ${delegation.country} en el orden`} title="Subir" disabled={index===0||orderBusy} onClick={()=>void moveDelegation(delegation.id,-1)}><ChevronDown size={14} className="move-up-icon"/></button>
              <button type="button" aria-label={`Bajar ${delegation.country} en el orden`} title="Bajar" disabled={index===orderedDelegations.length-1||orderBusy} onClick={()=>void moveDelegation(delegation.id,1)}><ChevronDown size={14}/></button>
            </div>
          </li>)}
          {!orderedDelegations.length&&<li className="committee-roster-empty">La cola está vacía. Añade un país desde la lista de la derecha.</li>}
        </ol>
        {orderBusy&&<span className="panel-saving" role="status">Guardando orden…</span>}
      </aside>}
      <div className="committee-timer-center">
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
          <div className="current-speaker" aria-live="polite"><span>{tr('speaker')}</span><strong>{currentSpeaker?`${getCountryFlag(currentSpeaker.country)} ${currentSpeaker.country}`:tr('selectSpeaker')}</strong></div>
          <button data-testid="button-open-roster" onClick={()=>setPanel('roster')} className="settings-button"><Globe2 size={15}/>{tr('countries')} ({committeeSession.delegations.length})</button>
          <button data-testid="button-open-history" onClick={()=>{setHistoryError('');setPanel('history');}} className="settings-button"><History size={15}/>{tr('speakingHistory')}</button>
        </div>}
        <div className={`countdown ${timer.status==='finished'?'finished-pulse':''}`} data-testid="text-countdown" aria-live="off" dir="ltr" style={{fontSize:`clamp(56px, min(${prefs.fontSize*1.85}vw, ${90/(formatTime(remaining).length*.62)}vw), 228px)`,lineHeight:.98,fontWeight:400,color:timer.status==='finished'?'#f1a298':'#fffdf7',textShadow:'0 5px 38px rgba(0,0,0,.42)',margin:'clamp(28px,5.5vh,62px) 0 clamp(22px,4vh,38px)',whiteSpace:'nowrap',transition:'color .4s'}}>{formatTime(remaining)}</div>
        {apiMessage&&<div role="alert" style={{maxWidth:540,margin:'-8px auto 18px',fontSize:12,color:'#f0a79d'}}>{apiMessage}</div>}
        <div style={{fontFamily:'DM Mono',fontSize:10,letterSpacing:'.24em',color:statusColor,display:'inline-flex',alignItems:'center',gap:9}}><span style={{height:1,width:19,background:statusColor}}/>{statusText}<span style={{height:1,width:19,background:statusColor}}/></div>
        <div className="glass" style={{margin:'clamp(27px,5vh,42px) auto 0',borderRadius:18,padding:8,display:'flex',alignItems:'center',justifyContent:'center',gap:7,width:'fit-content',maxWidth:'100%'}}>
          {timer.status==='running'?<button data-testid="button-pause" onClick={pause} disabled={timerBusy} className="action-button primary-action"><Pause size={15}/>{tr('pause')}</button>:<button data-testid="button-start" onClick={start} disabled={timerBusy} className="action-button primary-action"><Play size={15} fill="currentColor"/>{timer.status==='paused'?tr('resume'):tr('start')}</button>}
          {activeCommitteeSession&&<button type="button" data-testid="button-next-country" className="action-button next-country-action" disabled={!orderedDelegations.length||orderBusy||timer.status==='running'||timer.status==='paused'} onClick={()=>void advanceSpeakingOrder()}><ArrowRight size={15}/>{prefs.lang==='es'?'Siguiente país':'Next country'}</button>}
          <button data-testid="button-edit-time" onClick={openEdit} disabled={timerBusy} className="action-button"><Clock3 size={15}/><span>{tr('editTime')}</span></button>
          <button data-testid="button-reset" onClick={()=>{resetOne()}} disabled={timerBusy} className="action-button" aria-label={tr('reset')} title={tr('reset')}><RotateCcw size={15}/><span>{tr('reset')}</span></button>
        </div>
      </div>
      </div>
      {activeCommitteeSession&&<aside id="committee-roster" className="committee-side-panel delegation-roster-panel" aria-label="Países">
        <div className="committee-side-heading"><span>REPRESENTACIONES</span><h2>Países disponibles</h2><small>Añade un país a la cola al pulsar su nombre.</small></div>
        <div className="delegation-roster-list">
          {availableDelegations.map(delegation=><button type="button" key={delegation.id} className={selectedDelegationId===delegation.id?'selected':''} onClick={()=>{setApiMessage('');void addDelegationToOrder(delegation);}} disabled={timer.status==='running'||timer.status==='paused'||orderBusy} aria-pressed={selectedDelegationId===delegation.id}>
            <span className="roster-country-flag" aria-hidden="true">{getCountryFlag(delegation.country)}</span>
            <span><b>{delegation.country}</b>{delegation.notes&&<small>{delegation.notes}</small>}</span>
            <span className="roster-add-country" aria-hidden="true">+</span>
          </button>)}
          {!activeCommitteeSession.delegations.length&&<div className="committee-roster-empty">Este comité todavía no tiene países.</div>}
          {!!activeCommitteeSession.delegations.length&&!availableDelegations.length&&<div className="committee-roster-empty">Todos los países activos están en la cola.</div>}
        </div>
      </aside>}
    </section>
    <footer className="utility-controls committee-footer" style={{position:'absolute',bottom:0,left:0,right:0,display:'flex',justifyContent:'space-between',alignItems:'end',padding:'20px clamp(18px,4vw,54px)',fontSize:9,letterSpacing:'.18em',opacity:.72}}>
      <div><div style={{fontWeight:600}}>{tr('control')}</div><div style={{marginTop:6,opacity:.74}}>{tr('duration')} · {formatTime(timer.duration)}</div></div>
      {activeCommitteeSession&&<label className="committee-day-picker"><span>DÍA ACTUAL · OBLIGATORIO</span><select data-testid="select-current-conference-day" aria-label="Seleccionar día actual de conferencia" required value={selectedConferenceDayId??''} onChange={event=>setSelectedConferenceDayId(event.target.value?Number(event.target.value):null)}><option value="">Selecciona el día (1, 2 o 3)</option>{committeeDays.map(day=><option key={day.id} value={day.id}>{day.label}</option>)}</select></label>}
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
            {availableDelegations.map(delegation=><button type="button" key={delegation.id} onClick={()=>{setApiMessage('');void addDelegationToOrder(delegation);setPanel('');}} disabled={timer.status==='running'||timer.status==='paused'||orderBusy} style={{textAlign:'start',padding:'11px 12px',border:`1px solid rgba(255,255,255,.1)`,borderRadius:10,background:'rgba(255,255,255,.035)',color:'inherit',fontSize:13}}>
              <span style={{fontWeight:600}}>{getCountryFlag(delegation.country)} {delegation.country}</span>{delegation.notes&&<span style={{display:'block',fontSize:11,opacity:.65,marginTop:5,whiteSpace:'pre-wrap'}}>{delegation.notes}</span>}
              <small style={{display:'block',color:c.accent,marginTop:7}}>＋ Añadir a la cola</small>
            </button>)}
          </div>}
          {!!committeeSession?.delegations.length&&!availableDelegations.length&&<p className="committee-roster-empty">Todos los países activos ya están en la cola.</p>}
          {timer.status==='running'||timer.status==='paused'?<p style={{fontSize:12,opacity:.65,marginBottom:0}}>Pausa o finaliza la intervención actual antes de añadir otro país.</p>:<p style={{fontSize:12,opacity:.65,marginBottom:0}}>Solo se añadirá a la cola el país que pulses.</p>}
          {apiMessage&&<div role="alert" style={{fontSize:12,color:'#f0a79d',marginTop:12}}>{apiMessage}</div>}
        </div>}
        {panel==='attendance'&&<div className="committee-attendance-panel">
          <label className="committee-modal-day-picker"><span>Día actual de conferencia</span><select data-testid="select-attendance-day" required value={selectedConferenceDayId??''} onChange={event=>setSelectedConferenceDayId(event.target.value?Number(event.target.value):null)}><option value="">Selecciona el día 1, 2 o 3</option>{committeeDays.map(day=><option key={day.id} value={day.id}>{day.label}</option>)}</select></label>
          <p>Marca cada país como presente, ausente, tarde o excusado. El registro queda guardado para el comité y el día elegidos.</p>
          {attendanceBusy&&<div className="committee-panel-status" role="status">Cargando o guardando asistencia…</div>}
          {attendanceError&&<div className="admin-error" role="alert">{attendanceError}</div>}
          {selectedConferenceDayId===null?<div className="committee-roster-empty">Selecciona el día actual antes de pasar lista.</div>:<div className="committee-attendance-list">
            {committeeSession?.delegations.map(delegation=>{
              const status=committeeAttendance.find(row=>row.delegationId===delegation.id)?.status;
              return <article className="committee-attendance-row" key={delegation.id}>
                <b>{getCountryFlag(delegation.country)} {delegation.country}</b>
                <span className={`attendance-current ${status??'pending'}`}>{status==='present'?'Presente':status==='absent'?'Ausente':status==='late'?'Tarde':status==='excused'?'Excusado':'Sin pasar lista'}</span>
                <div>{(['present','absent','late','excused'] as AttendanceStatus[]).map(option=><button type="button" key={option} disabled={attendanceBusy} className={`${option} ${status===option?'selected':''}`} onClick={()=>void setCommitteeAttendanceStatus(delegation,option)}>{option==='present'?'Presente':option==='absent'?'Ausente':option==='late'?'Tarde':'Excusado'}</button>)}</div>
              </article>;
            })}
            {!committeeSession?.delegations.length&&<div className="committee-roster-empty">Este comité no tiene países activos.</div>}
          </div>}
        </div>}
        {panel==='history'&&<div className="committee-history-panel">
          <label className="committee-modal-day-picker"><span>Día de las intervenciones</span><select data-testid="select-history-day" required value={selectedConferenceDayId??''} onChange={event=>setSelectedConferenceDayId(event.target.value?Number(event.target.value):null)}><option value="">Selecciona el día 1, 2 o 3</option>{committeeDays.map(day=><option key={day.id} value={day.id}>{day.label}</option>)}</select></label>
          {historyError&&<div className="admin-error" role="alert">{historyError}</div>}
          {selectedConferenceDayId===null?<div className="committee-roster-empty">Selecciona el día actual para consultar el historial.</div>:<>
            <div className="committee-history-list">
              {committeeHistory.map(item=><article key={item.id}>
                <div><b>{getCountryFlag(item.country)} {item.country}</b><span className={`status-chip ${item.status}`}>{item.status}</span></div>
                <small>{new Date(item.startedAt).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})}{item.endedAt?` · ${new Date(item.endedAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}`:''}</small>
                <strong>{formatTime(item.durationSeconds)}</strong>
              </article>)}
              {!historyBusy&&!committeeHistory.length&&<div className="committee-roster-empty">No hay intervenciones guardadas para este día.</div>}
            </div>
            {historyBusy&&<div className="committee-panel-status" role="status">Cargando historial…</div>}
            {committeeHistoryNextOffset!==null&&<button type="button" className="settings-button committee-history-more" disabled={historyBusy} onClick={()=>void loadCommitteeHistory(committeeHistoryNextOffset,true)}>{tr('loadOlder')}</button>}
          </>}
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
