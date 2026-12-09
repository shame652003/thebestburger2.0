import { 
  doc, 
  runTransaction, 
  serverTimestamp, 
  collection, 
  getDocs, 
  getDocsFromCache,
  addDoc, 
  getDoc,
  setDoc,
  writeBatch,
  query,
  orderBy,
  limit,
  where,
  getCountFromServer,
  increment,
  updateDoc,
  onSnapshot
} from "firebase/firestore";
import { db, storage, auth, googleProvider } from "../../firebase"; 
import { 
  signInWithPopup, 
  signInWithRedirect, 
  getRedirectResult, 
  signOut, 
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  sendEmailVerification,
  EmailAuthProvider,
  reauthenticateWithCredential
} from "firebase/auth";
import { Voto, CriteriosVoto, Restaurante, Patrocinador, EstadisticasEvento, CodigoVoto, UsuarioAuth, RegistroCompraPatrocinador } from "../types";
export const convertImageToBase64 = (file: File, maxWidth = 1000): Promise<string> => {
  // Firestore limita 1 documento a 1,048,576 bytes: se comprime iterativamente
  // hasta asegurar que el dataURL final quepa sin disparar ese error.
  const MAX_DATAURL_CHARS = 900000;
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target?.result as string;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const baseWidth = Math.min(img.width, maxWidth);
        const baseHeight = Math.round((img.height * baseWidth) / img.width);
        const ctx = canvas.getContext('2d');

        const comprimar = (width: number, height: number, quality: number): string => {
          canvas.width = width;
          canvas.height = height;
          const c = canvas.getContext('2d');
          c?.drawImage(img, 0, 0, width, height);
          return canvas.toDataURL('image/jpeg', quality);
        };

        // Escalas descendentes y calidades, de mayor a menor, hasta caber bajo el límite
        const escalas = [1, 0.85, 0.7, 0.6, 0.5];
        const calidades = [0.7, 0.6, 0.5, 0.4, 0.3];

        let resultado = '';
        outer:
        for (const escala of escalas) {
          const width = Math.max(320, Math.round(baseWidth * escala));
          const height = Math.max(320, Math.round(baseHeight * escala));
          for (const quality of calidades) {
            const dataUrl = ctx ? comprimar(width, height, quality) : '';
            if (dataUrl.length <= MAX_DATAURL_CHARS) {
              resultado = dataUrl;
              break outer;
            }
            resultado = dataUrl;
          }
        }

        if (!resultado) {
          reject(new Error('No se pudo comprimir la imagen de la factura.'));
          return;
        }
        resolve(resultado);
      };
      img.onerror = (error) => reject(error);
    };
    reader.onerror = (error) => reject(error);
  });
};

// Definimos FraudLog aquí para independizarnos de votingEngine
export interface FraudLogType {
  id: string;
  codigoIntentado: string;
  restauranteId: string;
  motivo: string;
  fecha: string;
  ipSimulada: string;
  creadoEn?: any;
}

const STATS_DOC_ID = "global_stats";
const PUBLIC_STATE_DOC_ID = "estado_publico";

export interface PublicEventState {
  resultadosRevelados: boolean;
  leaderboardOculto: boolean;
  catalogoVersion: number;
  patrocinadoresVersion: number;
}

const RESTAURANTES_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutos
const PATROCINADORES_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutos
const CATALOG_CACHE_META_PREFIX = "foodfest_catalog_meta_v1_";
const NEGATIVE_VOTE_CACHE_TTL_MS = 60 * 1000; // 60 segundos en memoria
const VOTED_LOCAL_PREFIX = "foodfest_voted_v1_";

interface CatalogCacheMeta {
  fetchedAt: number;
  count: number;
}

const readCatalogCacheMeta = (key: "restaurantes" | "patrocinadores"): CatalogCacheMeta | null => {
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(`${CATALOG_CACHE_META_PREFIX}${key}`);
    return raw ? (JSON.parse(raw) as CatalogCacheMeta) : null;
  } catch {
    return null;
  }
};

const writeCatalogCacheMeta = (key: "restaurantes" | "patrocinadores", count: number) => {
  try {
    if (typeof sessionStorage === "undefined") return;
    const meta: CatalogCacheMeta = { fetchedAt: Date.now(), count };
    sessionStorage.setItem(`${CATALOG_CACHE_META_PREFIX}${key}`, JSON.stringify(meta));
  } catch {}
};

export const invalidatePublicCatalogCache = (target: "restaurantes" | "patrocinadores" | "all" = "all"): void => {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (target === "restaurantes" || target === "all") {
      sessionStorage.removeItem(`${CATALOG_CACHE_META_PREFIX}restaurantes`);
    }
    if (target === "patrocinadores" || target === "all") {
      sessionStorage.removeItem(`${CATALOG_CACHE_META_PREFIX}patrocinadores`);
    }
  } catch {}
};

const bumpPublicStateFields = async (fields: Record<string, any>): Promise<void> => {
  try {
    await setDoc(doc(db, "estadisticas", PUBLIC_STATE_DOC_ID), fields, { merge: true });
  } catch {
    // No bloquear operaciones si no hay permisos en contexto público
  }
};

// ==========================================
// 0. AUTENTICACIÓN GOOGLE (GMAIL) MULTIDISPOSITIVO
// ==========================================

const LOCAL_STORAGE_USER_KEY = "foodfest_comensal_user";
const ADMIN_MODE_KEY = "foodfest_admin_mode";
const PUBLIC_SESSION_DURATION_MS = 24 * 60 * 60 * 1000; // Sesión pública fija: 24h desde el login

// Desacoplo de sesiones: sí; mientras el comité tenga sesión activa, su cuenta
// NUNCA se expone como comensal público (Navbar/votación) en este navegador.
let isAdminActive = (() => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(ADMIN_MODE_KEY) === 'true';
  } catch {
    return false;
  }
})();

export const setAdminModeActive = (active: boolean): void => {
  isAdminActive = active;
  try {
    if (typeof localStorage !== 'undefined') {
      if (active) {
        localStorage.setItem(ADMIN_MODE_KEY, 'true');
      } else {
        localStorage.removeItem(ADMIN_MODE_KEY);
      }
    }
  } catch {}
};

export const getAdminModeActive = (): boolean => isAdminActive;

const authSubscribers: Array<(user: UsuarioAuth | null) => void> = [];

const notifyAuthSubscribers = (user: UsuarioAuth | null) => {
  authSubscribers.forEach((cb) => {
    try { cb(user); } catch (e) { console.error(e); }
  });
};

const getRawStoredUser = (): UsuarioAuth | null => {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LOCAL_STORAGE_USER_KEY) : null;
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const getStoredComensalUser = (): UsuarioAuth | null => {
  const user = getRawStoredUser();
  if (!user) return null;
  // Expiración fija de 24h desde el login: al vencer, la sesión pública se limpia
  if (user.sesionExpiraEn && Date.now() > user.sesionExpiraEn) {
    setStoredComensalUser(null);
    return null;
  }
  return user;
};

export const setStoredComensalUser = (user: UsuarioAuth | null): void => {
  try {
    if (typeof localStorage !== 'undefined') {
      if (user) {
        const withExpiry: UsuarioAuth = user.sesionExpiraEn
          ? user
          : { ...user, sesionExpiraEn: Date.now() + PUBLIC_SESSION_DURATION_MS };
        localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(withExpiry));
      } else {
        localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
      }
    }
  } catch {}
};

const adminUidCache = new Map<string, boolean>();
const adminUidInFlight = new Map<string, Promise<boolean>>();

// Verifica si un uid pertenece a la lista blanca protegida del comité (admins/{uid})
export const isAdminUidFirebase = async (uid: string): Promise<boolean> => {
  if (!uid) return false;
  if (adminUidCache.has(uid)) {
    return adminUidCache.get(uid)!;
  }
  // Las reglas solo permiten leer admins/{uid} si request.auth.uid == uid
  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    return false;
  }
  const existing = adminUidInFlight.get(uid);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const adminSnap = await getDoc(doc(db, "admins", uid));
      const esAdmin = adminSnap.exists() && adminSnap.data()?.activo !== false;
      adminUidCache.set(uid, esAdmin);
      return esAdmin;
    } catch {
      return false;
    } finally {
      adminUidInFlight.delete(uid);
    }
  })();

  adminUidInFlight.set(uid, promise);
  return promise;
};

// Limpia residuos históricos: si hay un comensal guardado cuyo uid es del comité,
// se purga de localStorage (la sesión de Auth del portal no se toca).
export const purgeAdminLeftoverComensal = async (): Promise<void> => {
  const stored = getRawStoredUser();
  if (!stored?.uid || auth.currentUser?.uid !== stored.uid) return;
  const esAdmin = await isAdminUidFirebase(stored.uid);
  if (esAdmin) {
    setStoredComensalUser(null);
    notifyAuthSubscribers(null);
  }
};

export const loginWithGoogle = async (preferRedirect = false): Promise<{ success: boolean; user?: UsuarioAuth; error?: string; code?: string }> => {
  const isMobile = typeof window !== 'undefined' && /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|CriOS/i.test(navigator.userAgent);

  try {
    // Si es móvil o se solicita explícitamente, usar redirección completa para no depender de popups bloqueados
    if (preferRedirect || isMobile) {
      await signInWithRedirect(auth, googleProvider);
      return { success: true };
    }

    const result = await signInWithPopup(auth, googleProvider);
    const u = result.user;
    const usuarioAuth: UsuarioAuth = {
      uid: u.uid,
      email: u.email,
      displayName: u.displayName || u.email?.split('@')[0] || "Comensal Food Fest",
      photoURL: u.photoURL,
      emailVerified: u.emailVerified ?? true
    };
    setStoredComensalUser(usuarioAuth);
    notifyAuthSubscribers(usuarioAuth);
    return { success: true, user: usuarioAuth };
  } catch (error: any) {
    console.error("Error en loginWithGoogle:", error);
    const errorCode = error.code || '';
    let userFriendlyMessage = error.message || 'No se pudo iniciar sesión con Google.';

    if (errorCode === 'auth/operation-not-allowed') {
      userFriendlyMessage = 'El proveedor Google no está habilitado en Firebase. Ve a Firebase Console > Authentication > Sign-in method y activa "Google".';
    } else if (errorCode === 'auth/unauthorized-domain') {
      const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
      userFriendlyMessage = `El dominio "${currentHost}" no está autorizado en Firebase. Agrégalo en Firebase Console > Authentication > Settings > Dominios autorizados.`;
    } else if (errorCode === 'auth/popup-closed-by-user' || errorCode === 'auth/cancelled-popup-request') {
      userFriendlyMessage = 'La ventana de inicio de sesión se cerró. Esto ocurre en navegadores que bloquean ventanas emergentes o si Google no está activo en Firebase. Puedes acceder con redirección o registrar tu correo Gmail directamente abajo.';
    } else if (errorCode === 'auth/popup-blocked') {
      userFriendlyMessage = 'Tu navegador bloqueó la ventana emergente de Google. Usa la opción de acceso con redirección.';
    }

    return { success: false, error: userFriendlyMessage, code: errorCode };
  }
};

export const loginWithGoogleRedirect = async (): Promise<void> => {
  await signInWithRedirect(auth, googleProvider);
};

// Detecta navegadores integrados (WhatsApp / Instagram / Facebook / etc.):
// bloquean cookies de terceros y storage, impidiendo cualquier flujo OAuth.
export const esNavegadorInApp = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|MicroMessenger|Snapchat/i.test(navigator.userAgent);
};

// Abre la URL en el navegador real del sistema cuando el link se abrió
// dentro de un in-app browser (Android: intent explícito; fallback: copiar).
export const abrirEnNavegadorSistema = (): boolean => {
  if (typeof window === 'undefined') return false;
  const url = window.location.href;
  const isAndroid = /Android/i.test(navigator.userAgent);
  try {
    if (isAndroid) {
      const intentUrl = `intent://${url.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`;
      window.location.href = intentUrl;
      return true;
    }
  } catch {}
  return false;
};

export const loginWithEmailAndPasswordFirebase = async (
  email: string, 
  password: string
): Promise<{ success: boolean; user?: UsuarioAuth; error?: string; code?: string; needsEmailVerification?: boolean }> => {
  const cleanEmail = email.trim().toLowerCase();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!cleanEmail || !emailRegex.test(cleanEmail)) {
    return { success: false, error: "Por favor ingresa un correo electrónico válido." };
  }
  if (!password || password.length < 6) {
    return { success: false, error: "La contraseña debe tener al menos 6 caracteres." };
  }

  try {
    const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
    const u = cred.user;

    if (!u.emailVerified) {
      // Reenviar enlace automáticamente (best-effort) y notificar que falta verificación
      try {
        await sendEmailVerification(u);
      } catch (e) {
        console.warn("No se pudo reenviar la verificación:", e);
      }
      const usuarioAuth: UsuarioAuth = {
        uid: u.uid,
        email: u.email,
        displayName: u.displayName || u.email?.split('@')[0] || "Comensal Food Fest",
        photoURL: u.photoURL,
        emailVerified: false
      };
      setStoredComensalUser(usuarioAuth);
      notifyAuthSubscribers(usuarioAuth);
      return {
        success: false,
        user: usuarioAuth,
        needsEmailVerification: true,
        error: `Tu correo ${cleanEmail} aún no ha sido verificado. Enviamos un nuevo enlace de verificación: ábrelo en tu bandeja de entrada y luego inicia sesión nuevamente.`
      };
    }

    const usuarioAuth: UsuarioAuth = {
      uid: u.uid,
      email: u.email,
      displayName: u.displayName || u.email?.split('@')[0] || "Comensal Food Fest",
      photoURL: u.photoURL,
      emailVerified: true
    };
    setStoredComensalUser(usuarioAuth);
    notifyAuthSubscribers(usuarioAuth);
    return { success: true, user: usuarioAuth };
  } catch (error: any) {
    console.error("Error en loginWithEmailAndPasswordFirebase:", error);
    const code = error.code || '';
    let message = "Error al iniciar sesión con correo.";

    if (code === 'auth/user-not-found' || code === 'auth/invalid-credential') {
      message = "Correo o contraseña incorrectos, o la cuenta aún no existe.";
    } else if (code === 'auth/wrong-password') {
      message = "Contraseña incorrecta. Verifica e intenta nuevamente.";
    } else if (code === 'auth/invalid-email') {
      message = "El formato de correo no es válido.";
    } else if (code === 'auth/too-many-requests') {
      message = "Demasiados intentos fallidos. Por favor espera unos minutos.";
    } else if (code === 'auth/user-disabled') {
      message = "Esta cuenta ha sido deshabilitada.";
    }

    return { success: false, error: message, code };
  }
};

export const registerWithEmailAndPasswordFirebase = async (
  email: string, 
  password: string,
  displayName?: string
): Promise<{ success: boolean; user?: UsuarioAuth; error?: string; code?: string; requiresVerification?: boolean }> => {
  const cleanEmail = email.trim().toLowerCase();
  const emailRegex = /^[a-z0-9](?:[a-z0-9._%+-]*[a-z0-9])?@(?:gmail|hotmail)\.com$/;
  if (!cleanEmail || !emailRegex.test(cleanEmail)) {
    return { success: false, error: "Por seguridad solo se permiten correos reales que terminen en @gmail.com o @hotmail.com." };
  }
  if (!password || password.length < 8) {
    return { success: false, error: "La contraseña debe tener al menos 8 caracteres." };
  }

  try {
    const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
    const u = cred.user;
    const finalName = displayName?.trim() || cleanEmail.split('@')[0];
    
    try {
      await updateProfile(u, { displayName: finalName });
    } catch {}

    // SEGURIDAD: enviar enlace de verificación. El voto queda bloqueado hasta
    // que el usuario abra el enlace (demuestra que el buzón realmente existe).
    let verificationSent = true;
    try {
      await sendEmailVerification(u);
    } catch (e) {
      console.error("Error enviando correo de verificación:", e);
      verificationSent = false;
    }

    const usuarioAuth: UsuarioAuth = {
      uid: u.uid,
      email: u.email,
      displayName: finalName,
      photoURL: u.photoURL,
      emailVerified: u.emailVerified ?? false
    };
    setStoredComensalUser(usuarioAuth);
    notifyAuthSubscribers(usuarioAuth);

    return {
      success: true,
      user: usuarioAuth,
      requiresVerification: true,
      error: verificationSent
        ? undefined
        : "Cuenta creada, pero no pudimos enviar el correo de verificación. Usa 'Reenviar correo' para intentarlo de nuevo."
    };
  } catch (error: any) {
    console.error("Error en registerWithEmailAndPasswordFirebase:", error);
    const code = error.code || '';
    let message = "Error al registrar la cuenta.";

    if (code === 'auth/email-already-in-use') {
      message = "Este correo ya está registrado. Por favor selecciona 'Iniciar Sesión'.";
    } else if (code === 'auth/weak-password') {
      message = "La contraseña es muy débil. Debe tener al menos 6 caracteres.";
    } else if (code === 'auth/invalid-email') {
      message = "El formato del correo es inválido.";
    } else if (code === 'auth/operation-not-allowed') {
      message = "El proveedor de Correo/Contraseña no está habilitado en Firebase Console.";
    }

    return { success: false, error: message, code };
  }
};

// ==========================================
// 0.B VERIFICACIÓN DE CORREO (EMAIL/PASSWORD)
// ==========================================

export const resendVerificationEmailFirebase = async (
  email: string,
  password: string
): Promise<{ success: boolean; error?: string }> => {
  const u = auth.currentUser;
  if (!u || !u.email) {
    return { success: false, error: "No hay una sesión activa. Inicia sesión primero." };
  }
  if (u.emailVerified) {
    return { success: true };
  }

  try {
    // Re-autenticación obligatoria para reenviar verificación con session fresh
    const credential = EmailAuthProvider.credential(email.trim().toLowerCase(), password);
    await reauthenticateWithCredential(u, credential);
    await sendEmailVerification(u);
    return { success: true };
  } catch (error: any) {
    const code = error.code || '';
    if (code === 'auth/weak-login' || code === 'auth/requires-recent-login' || code === 'auth/firebase-auth-weak') {
      return { success: false, error: "Por seguridad, cierra sesión y vuelve a iniciar sesión con tu contraseña: el enlace de verificación se reenviará automáticamente." };
    }
    if (code === 'auth/too-many-requests') {
      return { success: false, error: "Demasiados envíos seguidos. Espera unos minutos antes de reenviar." };
    }
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
      return { success: false, error: "La contraseña ingresada no es correcta. Vuelve a escribirla para reenviar la verificación." };
    }
    return { success: false, error: "No se pudo reenviar el correo de verificación. Intenta nuevamente." };
  }
};

// Recarga el usuario desde Firebase y devuelve true si ya verificó su correo
export const refreshEmailVerificationStatus = async (): Promise<boolean> => {
  try {
    const u = auth.currentUser;
    if (!u) return false;
    await u.reload();
    const verified = u.emailVerified;
    const usuarioAuth: UsuarioAuth = {
      uid: u.uid,
      email: u.email,
      displayName: u.displayName || u.email?.split('@')[0] || "Comensal Food Fest",
      photoURL: u.photoURL,
      emailVerified: verified
    };
    setStoredComensalUser(usuarioAuth);
    notifyAuthSubscribers(usuarioAuth);
    return verified;
  } catch (e) {
    console.error("Error al recargar estado de verificación:", e);
    return false;
  }
};

// ==========================================
// 0.C AUTENTICACIÓN EXCLUSIVA DEL COMITÉ SUPERADMINISTRADOR
// ==========================================

export const loginAdminFirebase = async (
  email: string,
  password: string
): Promise<{
  success: boolean;
  uid?: string;
  email?: string;
  rol?: string;
  unauthorized?: boolean;
  tooManyRequests?: boolean;
  error?: string;
}> => {
  const cleanEmail = email.trim().toLowerCase();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!cleanEmail || !emailRegex.test(cleanEmail)) {
    return { success: false, error: "Ingresa un correo institucional o autorizado válido." };
  }
  if (!password || password.length < 8) {
    return { success: false, error: "Credenciales no autorizadas." };
  }

  try {
    // Marcar modo comité ANTES del sign-in: evita que el listener de Auth exponga
    // esta cuenta del comité como comensal público en el Navbar/votación.
    setAdminModeActive(true);
    const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
    const u = cred.user;

    // El correo del comité puede ser real o inventado: el gate de acceso es la
    // existencia del documento 'admins/{uid}' (solo escribible desde la consola
    // de Firebase), no la verificación del correo.
    try {
      if (u.email && !u.emailVerified) {
        await sendEmailVerification(u);
      }
    } catch {}

    // Verificar pertenencia en la colección protegida 'admins/{uid}'
    const adminRef = doc(db, "admins", u.uid);
    const adminSnap = await getDoc(adminRef);

    if (!adminSnap.exists() || adminSnap.data()?.activo === false) {
      await logFraudAttempt("ACCESO_ADMIN_NO_AUTORIZADO", cleanEmail, "PORTAL_COMITE");
      await signOut(auth);
      setAdminModeActive(false);
      setStoredComensalUser(null);
      notifyAuthSubscribers(null);
      return {
        success: false,
        unauthorized: true,
        error: "Credenciales no autorizadas para el Comité Organizador."
      };
    }

    const data = adminSnap.data();
    // Sesión de comité activa: el público queda cerrado en este navegador
    setStoredComensalUser(null);
    notifyAuthSubscribers(null);
    return {
      success: true,
      uid: u.uid,
      email: u.email || cleanEmail,
      rol: data?.rol || "superadmin"
    };
  } catch (error: any) {
    // Solo desactivar el modo comité si realmente NO quedó sesión iniciada
    if (!auth.currentUser) {
      setAdminModeActive(false);
    }
    const code = error.code || "";
    if (code === "auth/too-many-requests") {
      return {
        success: false,
        tooManyRequests: true,
        error: "Demasiados intentos fallidos detectados. El acceso ha sido bloqueado temporalmente por seguridad."
      };
    }
    return {
      success: false,
      error: "Correo o clave maestra del comité incorrectos. Verifica tus credenciales."
    };
  }
};

export const verifyAdminSessionFirebase = async (expectedUid: string): Promise<boolean> => {
  try {
    const u = auth.currentUser;
    if (!u || u.uid !== expectedUid) {
      return false;
    }
    const adminSnap = await getDoc(doc(db, "admins", expectedUid));
    return adminSnap.exists() && adminSnap.data()?.activo !== false;
  } catch {
    return false;
  }
};

export const logoutAdminFirebase = async (): Promise<void> => {
  try {
    adminUidCache.clear();
    setAdminModeActive(false);
    setStoredComensalUser(null);
    await signOut(auth);
    notifyAuthSubscribers(null);
  } catch (e) {
    console.error("Error cerrando sesión de administrador:", e);
  }
};

export const resetPasswordFirebase = async (
  email: string
): Promise<{ success: boolean; error?: string }> => {
  const cleanEmail = email.trim().toLowerCase();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!cleanEmail || !emailRegex.test(cleanEmail)) {
    return { success: false, error: "Por favor ingresa un correo electrónico válido." };
  }

  try {
    await sendPasswordResetEmail(auth, cleanEmail);
    return { success: true };
  } catch (error: any) {
    console.error("Error en resetPasswordFirebase:", error);
    const code = error.code || '';
    let message = "No se pudo enviar el correo de recuperación.";
    if (code === 'auth/user-not-found') {
      message = "No existe ninguna cuenta registrada con este correo.";
    } else if (code === 'auth/invalid-email') {
      message = "El formato de correo no es válido.";
    } else if (code === 'auth/too-many-requests') {
      message = "Demasiados intentos. Espera unos minutos antes de volver a solicitar.";
    }
    return { success: false, error: message };
  }
};

export const logoutFirebase = async (): Promise<void> => {
  try {
    adminUidCache.clear();
    recentNotVotedCache.clear();
    setStoredComensalUser(null);
    notifyAuthSubscribers(null);
    await signOut(auth);
  } catch (error) {
    console.error("Error al cerrar sesión:", error);
  }
};

export const onAuthChange = (callback: (user: UsuarioAuth | null) => void) => {
  authSubscribers.push(callback);

  // 1. Notificar inmediatamente si ya hay un usuario guardado localmente
  //    (mientras el comité tenga sesión, el público se reporta como cerrado)
  //    La verificación definitiva de admins/{uid} se hace en onAuthStateChanged
  //    una vez que Firebase Auth tiene el token listo (evita lecturas duplicadas o rechazadas).
  if (!isAdminActive) {
    const stored = getStoredComensalUser();
    if (stored) {
      callback(stored);
    }
  }

  // 2. Comprobar resultado de redirección de Firebase (si regresó de Google en móvil)
  if (typeof window !== 'undefined') {
    getRedirectResult(auth).then((result) => {
      if (result?.user && !isAdminActive) {
        const u = result.user;
        const usuarioAuth: UsuarioAuth = {
          uid: u.uid,
          email: u.email,
          displayName: u.displayName || u.email?.split('@')[0] || "Comensal Food Fest",
          photoURL: u.photoURL,
          emailVerified: u.emailVerified ?? true
        };
        setStoredComensalUser(usuarioAuth);
        notifyAuthSubscribers(usuarioAuth);
      }
    }).catch((err) => {
      console.warn("getRedirectResult info/error:", err);
      // Surfacear el error real volviendo del redirect (visible en UI vía evento)
      const errorCode = err?.code || '';
      let msg = err?.message || 'Error al completar el inicio de sesión con Google.';
      if (errorCode === 'auth/unauthorized-domain') {
        const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
        msg = `El dominio "${currentHost}" no está autorizado en Firebase. Agrégalo en Authentication > Settings > Dominios autorizados.`;
      } else if (errorCode === 'auth/web-storage-unsupported' || errorCode === 'auth/operation-not-supported-in-this-environment') {
        msg = 'Este navegador (o navegador integrado de WhatsApp/Instagram) bloquea el almacenamiento necesario para iniciar sesión. Abre el enlace en Chrome o Safari.';
      } else if (errorCode === 'auth/network-request-failed') {
        msg = 'Fallo de red durante el inicio de sesión. Revisa tu conexión e intenta de nuevo.';
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('foodfest:auth-redirect-error', { detail: msg }));
      }
    });
  }

  // 3. Escuchar cambios de estado en Firebase Auth
  const unsubscribeFirebase = onAuthStateChanged(auth, (firebaseUser) => {
    if (firebaseUser && isAdminActive) {
      // Sesión del comité activa: esa cuenta no se expone como comensal público
      return;
    }

    if (firebaseUser) {
      // Gate definitivo por uid: aunque la flag no esté activa (p. ej. residuo
      // de una sesión anterior), una cuenta de la lista de comité NUNCA se
      // expone como comensal público. No se hace signOut para no romper la
      // restauración de sesión del portal del comité.
      isAdminUidFirebase(firebaseUser.uid).then((esAdmin) => {
        if (esAdmin) {
          if (getRawStoredUser()?.uid === firebaseUser.uid) {
            setStoredComensalUser(null);
            notifyAuthSubscribers(null);
          }
          return;
        }

        // Expiración fija de 24h: si la sesión pública previa venció, cerrar la
        // sesión persistente real de Firebase en lugar de renovar la expiración
        const previous = getRawStoredUser();
        if (previous?.sesionExpiraEn && Date.now() > previous.sesionExpiraEn) {
          setStoredComensalUser(null);
          notifyAuthSubscribers(null);
          signOut(auth).catch((e) => console.error("Cerrar sesión pública expirada:", e));
          return;
        }

        const usuarioAuth: UsuarioAuth = {
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          displayName: firebaseUser.displayName || firebaseUser.email?.split('@')[0] || "Comensal Food Fest",
          photoURL: firebaseUser.photoURL,
          emailVerified: firebaseUser.emailVerified ?? false
        };
        setStoredComensalUser(usuarioAuth);
        callback(usuarioAuth);
      }).catch((e) => console.error("Validando uid en Auth:", e));
    } else {
      const currentStored = getStoredComensalUser();
      if (!currentStored) {
        callback(null);
      }
    }
  });

  return () => {
    const idx = authSubscribers.indexOf(callback);
    if (idx > -1) authSubscribers.splice(idx, 1);
    unsubscribeFirebase();
  };
};

const recentNotVotedCache = new Map<string, number>();

const normalizeEmailKey = (email?: string | null): string =>
  (email || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "_");

const hasLocalVotedFlag = (uid: string, restauranteId: string, cleanEmail: string): boolean => {
  try {
    if (typeof localStorage === "undefined") return false;
    if (localStorage.getItem(`${VOTED_LOCAL_PREFIX}uid_${uid}_${restauranteId}`) === "1") return true;
    if (cleanEmail && localStorage.getItem(`${VOTED_LOCAL_PREFIX}email_${cleanEmail}_${restauranteId}`) === "1") return true;
  } catch {}
  return false;
};

const markLocalVotedFlag = (uid: string, restauranteId: string, cleanEmail: string): void => {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(`${VOTED_LOCAL_PREFIX}uid_${uid}_${restauranteId}`, "1");
    if (cleanEmail) {
      localStorage.setItem(`${VOTED_LOCAL_PREFIX}email_${cleanEmail}_${restauranteId}`, "1");
    }
  } catch {}
};

export const hasUserVotedForRestaurant = async (
  userId: string, 
  restauranteId: string, 
  userEmail?: string | null
): Promise<boolean> => {
  if (!userId || !restauranteId) return false;
  const cleanEmail = normalizeEmailKey(userEmail);

  // 0. Fast-path local: voto ya confirmado es inmutable (0 lecturas a Firestore)
  if (hasLocalVotedFlag(userId, restauranteId, cleanEmail)) {
    return true;
  }

  // 0b. Caché corta en memoria para respuestas negativas dentro de la misma sesión
  const negativeKey = `${userId}_${cleanEmail}_${restauranteId}`;
  const cachedNegAt = recentNotVotedCache.get(negativeKey);
  if (cachedNegAt && Date.now() - cachedNegAt < NEGATIVE_VOTE_CACHE_TTL_MS) {
    return false;
  }

  try {
    // 1. Verificar por UID de Firebase
    const docUidRef = doc(db, "votos_usuarios", `${userId}_${restauranteId}`);
    const snapUid = await getDoc(docUidRef);
    if (snapUid.exists()) {
      markLocalVotedFlag(userId, restauranteId, cleanEmail);
      return true;
    }

    // 2. Verificar por Correo Normalizado (evita duplicidad entre Google y Correo/Clave)
    if (cleanEmail) {
      const docEmailRef = doc(db, "votos_usuarios", `email_${cleanEmail}_${restauranteId}`);
      const snapEmail = await getDoc(docEmailRef);
      if (snapEmail.exists()) {
        markLocalVotedFlag(userId, restauranteId, cleanEmail);
        return true;
      }
    }

    recentNotVotedCache.set(negativeKey, Date.now());
    return false;
  } catch (error) {
    console.error("Error verificando voto previo del usuario:", error);
    return false;
  }
};

// ==========================================
// 1. VOTACIÓN Y TRANSACCIONES ANTIFRAUDE
// ==========================================

class VoteValidationError extends Error {
  fraudMotivo?: string;
  constructor(message: string, fraudMotivo?: string) {
    super(message);
    this.fraudMotivo = fraudMotivo;
  }
}

const validateCodeAndRestaurantForVote = (
  codigoDoc: any,
  restauranteDoc: any,
  restauranteId: string,
  ratingGeneral: number
) => {
  // 1. Validar Código
  if (!codigoDoc.exists()) {
    throw new VoteValidationError("El código ingresado no existe o no es válido.", "CÓDIGO_INEXISTENTE");
  }

  const codigoData = codigoDoc.data() as CodigoVoto;

  if (codigoData.usado) {
    throw new VoteValidationError("Este código ya ha sido utilizado para votar.", "CÓDIGO_YA_USADO");
  }

  if (codigoData.restauranteId && codigoData.restauranteId !== restauranteId) {
    const perteneceMsg = codigoData.restauranteNombre
      ? `Este código no pertenece al restaurante seleccionado (pertenece a ${codigoData.restauranteNombre}).`
      : "Este código no pertenece a este restaurante.";
    throw new VoteValidationError(perteneceMsg, "MISMATCH_RESTAURANTE");
  }

  // 2. Validar Restaurante
  if (!restauranteDoc.exists()) {
    throw new VoteValidationError("El restaurante especificado no existe.");
  }

  const restauranteData = restauranteDoc.data() as Restaurante;
  if (restauranteData.descalificado) {
    throw new VoteValidationError(
      "Este restaurante ha sido descalificado de la competición. No se permiten votos.",
      "VOTO_RESTAURANTE_DESCALIFICADO"
    );
  }

  const currentVotosCount = restauranteData.votosCount || 0;
  const currentPromedio = restauranteData.promedioRating || 0;
  const nuevoVotosCount = currentVotosCount + 1;
  const nuevoPromedio = Number((((currentPromedio * currentVotosCount) + ratingGeneral) / nuevoVotosCount).toFixed(2));

  return { codigoData, restauranteData, nuevoVotosCount, nuevoPromedio };
};

export const emitirVotoConTransaccion = async (
  codigoIngresado: string,
  restauranteId: string,
  ratingGeneral: number,
  criterios: CriteriosVoto,
  comentario: string = "",
  user: UsuarioAuth
): Promise<{ success: boolean; message: string; nuevoVotosCount?: number; nuevoPromedio?: number }> => {
  if (!user || !user.uid) {
    return { success: false, message: "Debes identificarte con tu cuenta antes de emitir tu voto." };
  }

  const normalizedEmail = normalizeEmailKey(user.email);
  const codigoTrimmed = codigoIngresado.trim().toUpperCase();
  const codigoRef = doc(db, "codigos", codigoTrimmed);
  const restauranteRef = doc(db, "restaurantes", restauranteId);
  const nuevoVotoRef = doc(db, "votos", crypto.randomUUID());
  const statsRef = doc(db, "estadisticas", STATS_DOC_ID);
  const votoUsuarioRef = doc(db, "votos_usuarios", `${user.uid}_${restauranteId}`);
  const votoEmailRef = normalizedEmail ? doc(db, "votos_usuarios", `email_${normalizedEmail}_${restauranteId}`) : null;

  try {
    const result = await runTransaction(db, async (transaction) => {
      // Ejecutar todas las lecturas necesarias en paralelo dentro de la transacción (reduce contención y latencia)
      const [votoUsuarioDoc, votoEmailDoc, codigoDoc, restauranteDoc] = await Promise.all([
        transaction.get(votoUsuarioRef),
        votoEmailRef ? transaction.get(votoEmailRef) : Promise.resolve(null),
        transaction.get(codigoRef),
        transaction.get(restauranteRef),
      ]);

      // 0. Validación de Unicidad: 1 voto por cuenta / correo por restaurante
      if (votoUsuarioDoc.exists()) {
        throw new VoteValidationError(
          "Ya has emitido tu voto para este restaurante con tu cuenta. Cada comensal puede votar una sola vez en cada restaurante.",
          "VOTO_DUPLICADO_USUARIO"
        );
      }

      if (votoEmailDoc && votoEmailDoc.exists()) {
        throw new VoteValidationError(
          `Ya se registró un voto para este restaurante con el correo (${user.email}). Cada persona puede votar una sola vez en cada restaurante.`,
          "VOTO_DUPLICADO_EMAIL"
        );
      }

      const { nuevoVotosCount, nuevoPromedio } = validateCodeAndRestaurantForVote(
        codigoDoc,
        restauranteDoc,
        restauranteId,
        ratingGeneral
      );

      // 3. Escribir Atómicamente (sin bloquear la transacción en global_stats)
      transaction.set(votoUsuarioRef, {
        userId: user.uid,
        userEmail: user.email || "",
        userName: user.displayName || "",
        restauranteId,
        codigo: codigoTrimmed,
        ratingGeneral,
        creadoEn: serverTimestamp()
      });

      if (votoEmailRef) {
        transaction.set(votoEmailRef, {
          userId: user.uid,
          userEmail: user.email || "",
          userName: user.displayName || "",
          restauranteId,
          codigo: codigoTrimmed,
          ratingGeneral,
          creadoEn: serverTimestamp()
        });
      }

      transaction.update(codigoRef, {
        usado: true,
        usadoPor: user.email || user.uid,
        usadoEn: serverTimestamp(),
      });

      transaction.update(restauranteRef, {
        votosCount: nuevoVotosCount,
        promedioRating: nuevoPromedio
      });

      transaction.set(nuevoVotoRef, {
        codigo: codigoTrimmed,
        restauranteId,
        ratingGeneral,
        criterios,
        comentario,
        userId: user.uid,
        userEmail: user.email || "",
        userName: user.displayName || "",
        creadoEn: serverTimestamp()
      });

      return { nuevoVotosCount, nuevoPromedio };
    });

    // Registrar localmente que el usuario ya votó en este restaurante y limpiar caché negativa
    markLocalVotedFlag(user.uid, restauranteId, normalizedEmail);
    recentNotVotedCache.delete(`${user.uid}_${normalizedEmail}_${restauranteId}`);

    // Actualizar contadores globales de forma atómica con increment() fuera de la transacción
    // (evita contención de escritura en global_stats cuando hay votos simultáneos en distintos locales)
    void setDoc(statsRef, {
      totalVotos: increment(1),
      totalCodigosUsados: increment(1),
    }, { merge: true }).catch((e) => console.warn("No se pudo incrementar global_stats:", e));

    return {
      success: true,
      message: "¡Voto registrado exitosamente!",
      nuevoVotosCount: result.nuevoVotosCount,
      nuevoPromedio: result.nuevoPromedio,
    };

  } catch (error: any) {
    if (error instanceof VoteValidationError && error.fraudMotivo) {
      void logFraudAttempt(error.fraudMotivo, codigoTrimmed, restauranteId);
      if (error.fraudMotivo === "VOTO_DUPLICADO_USUARIO" || error.fraudMotivo === "VOTO_DUPLICADO_EMAIL") {
        markLocalVotedFlag(user.uid, restauranteId, normalizedEmail);
      }
    }
    console.error("Error procesando el voto: ", error);
    return { success: false, message: error.message || "Ocurrió un error al procesar el voto." };
  }
};

export interface CommitteeCodeCheckResult {
  success: boolean;
  exists: boolean;
  usado?: boolean;
  restauranteId?: string;
  restauranteNombre?: string;
  usadoPor?: string;
  error?: string;
}

/**
 * Consulta puntual en Firestore del estado de un código desde el Portal del Comité.
 */
export const verificarEstadoCodigoComiteFirebase = async (
  codigoIngresado: string
): Promise<CommitteeCodeCheckResult> => {
  const currentAdmin = auth.currentUser;
  if (!currentAdmin || !(await isAdminUidFirebase(currentAdmin.uid))) {
    return { success: false, exists: false, error: "Sesión del comité no autorizada." };
  }

  const codigoTrimmed = codigoIngresado.trim().toUpperCase();
  if (!codigoTrimmed) {
    return { success: false, exists: false, error: "Ingresa un código para verificar." };
  }

  try {
    const snap = await getDoc(doc(db, "codigos", codigoTrimmed));
    if (!snap.exists()) {
      return { success: true, exists: false };
    }
    const data = snap.data() as CodigoVoto & { usadoPor?: string };
    return {
      success: true,
      exists: true,
      usado: Boolean(data.usado),
      restauranteId: data.restauranteId,
      restauranteNombre: data.restauranteNombre,
      usadoPor: data.usadoPor,
    };
  } catch (error: any) {
    console.error("Error verificando código desde el comité:", error);
    return { success: false, exists: false, error: error.message || "Error consultando el código." };
  }
};

export interface CanjeManualComiteParams {
  codigoIngresado: string;
  restauranteId: string;
  correoCliente: string;
  ratingGeneral: number;
  criterios: CriteriosVoto;
  comentario?: string;
}

/**
 * Canje manual de un código desde el Comité Organizador (voto asistido sin registro previo).
 * Respeta el mismo esquema, transacción atómica y regla de unicidad por correo+restaurante
 * que el flujo público de producción.
 */
export const canjearCodigoManualComiteFirebase = async (
  params: CanjeManualComiteParams
): Promise<{
  success: boolean;
  message: string;
  votoId?: string;
  codigo?: string;
  nuevoVotosCount?: number;
  nuevoPromedio?: number;
}> => {
  const currentAdmin = auth.currentUser;
  if (!currentAdmin || !(await isAdminUidFirebase(currentAdmin.uid))) {
    return {
      success: false,
      message: "Sesión del comité no autorizada. Vuelve a iniciar sesión en el portal administrativo.",
    };
  }

  const cleanEmail = params.correoCliente.trim().toLowerCase();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  if (!cleanEmail || !emailRegex.test(cleanEmail)) {
    return { success: false, message: "Ingresa un correo electrónico válido del comensal." };
  }

  const codigoTrimmed = params.codigoIngresado.trim().toUpperCase();
  if (!codigoTrimmed) {
    return { success: false, message: "Ingresa el código del comprobante." };
  }

  if (!params.restauranteId) {
    return { success: false, message: "Selecciona un restaurante participante." };
  }

  const { ratingGeneral, criterios } = params;
  if (!Number.isFinite(ratingGeneral) || ratingGeneral < 1 || ratingGeneral > 5) {
    return { success: false, message: "La calificación global debe ser entre 1 y 5 estrellas." };
  }

  const criteriosValores = Object.values(criterios);
  if (criteriosValores.length < 4 || criteriosValores.some((v) => !Number.isFinite(v) || v < 1 || v > 5)) {
    return { success: false, message: "Debes calificar los 4 criterios técnicos (de 1 a 5 cada uno)." };
  }

  const normalizedEmail = normalizeEmailKey(cleanEmail);
  if (!normalizedEmail) {
    return { success: false, message: "El correo ingresado no es válido." };
  }

  const codigoRef = doc(db, "codigos", codigoTrimmed);
  const restauranteRef = doc(db, "restaurantes", params.restauranteId);
  const nuevoVotoId = crypto.randomUUID();
  const nuevoVotoRef = doc(db, "votos", nuevoVotoId);
  const statsRef = doc(db, "estadisticas", STATS_DOC_ID);
  const votoEmailRef = doc(db, "votos_usuarios", `email_${normalizedEmail}_${params.restauranteId}`);
  const syntheticUserId = `manual_${normalizedEmail}`;
  const customerName = cleanEmail.split("@")[0] || "Comensal Food Fest";
  const comentarioTrimmed = (params.comentario || "").trim();

  try {
    const result = await runTransaction(db, async (transaction) => {
      const [votoEmailDoc, codigoDoc, restauranteDoc] = await Promise.all([
        transaction.get(votoEmailRef),
        transaction.get(codigoRef),
        transaction.get(restauranteRef),
      ]);

      if (votoEmailDoc.exists()) {
        throw new VoteValidationError(
          `El correo (${cleanEmail}) ya registró un voto para este restaurante. Cada persona puede votar una sola vez por restaurante.`
        );
      }

      const { nuevoVotosCount, nuevoPromedio } = validateCodeAndRestaurantForVote(
        codigoDoc,
        restauranteDoc,
        params.restauranteId,
        ratingGeneral
      );

      transaction.set(votoEmailRef, {
        userId: syntheticUserId,
        userEmail: cleanEmail,
        userName: customerName,
        restauranteId: params.restauranteId,
        codigo: codigoTrimmed,
        ratingGeneral,
        creadoEn: serverTimestamp(),
      });

      transaction.update(codigoRef, {
        usado: true,
        usadoPor: cleanEmail,
        usadoEn: serverTimestamp(),
      });

      transaction.update(restauranteRef, {
        votosCount: nuevoVotosCount,
        promedioRating: nuevoPromedio,
      });

      transaction.set(nuevoVotoRef, {
        codigo: codigoTrimmed,
        restauranteId: params.restauranteId,
        ratingGeneral,
        criterios,
        comentario: comentarioTrimmed,
        userId: syntheticUserId,
        userEmail: cleanEmail,
        userName: customerName,
        creadoEn: serverTimestamp(),
      });

      return { nuevoVotosCount, nuevoPromedio };
    });

    invalidatePublicCatalogCache("restaurantes");

    void setDoc(
      statsRef,
      {
        totalVotos: increment(1),
        totalCodigosUsados: increment(1),
      },
      { merge: true }
    ).catch((e) => console.warn("No se pudo incrementar global_stats en canje manual:", e));

    return {
      success: true,
      message: `Código ${codigoTrimmed} canjeado exitosamente para ${cleanEmail}.`,
      votoId: nuevoVotoId,
      codigo: codigoTrimmed,
      nuevoVotosCount: result.nuevoVotosCount,
      nuevoPromedio: result.nuevoPromedio,
    };
  } catch (error: any) {
    console.error("Error en canje manual del comité:", error);
    if (error?.code === "permission-denied") {
      return {
        success: false,
        message:
          `Permiso denegado por Firestore Rules: la cuenta del comité (${currentAdmin.email || currentAdmin.uid}) debe tener el correo verificado (email_verified) o habilitar isCommitteeAdmin() en create de /votos y /votos_usuarios.`,
      };
    }
    return {
      success: false,
      message: error?.message || "No se pudo completar el canje manual del código.",
    };
  }
};

const logFraudAttempt = async (motivo: string, codigo: string, restauranteId: string) => {
  try {
    await addDoc(collection(db, "fraud_logs"), {
      codigoIntentado: codigo,
      restauranteId,
      motivo,
      fecha: new Date().toISOString(),
      ipSimulada: "IP_REGISTRADA_POR_SEGURIDAD",
      creadoEn: serverTimestamp()
    });
    
    // Incrementar stats de fraude
    const statsRef = doc(db, "estadisticas", STATS_DOC_ID);
    await setDoc(statsRef, { intentosFraudeBloqueados: increment(1) }, { merge: true });
  } catch (e) {
    console.error("Error registrando log de fraude:", e);
  }
};

// ==========================================
// 2. GESTIÓN DE RESTAURANTES
// ==========================================

const fetchCollectionCacheFirst = async <T>(
  collectionName: "restaurantes" | "patrocinadores",
  ttlMs: number,
  forceRefresh: boolean
): Promise<T[]> => {
  const q = query(collection(db, collectionName));

  if (!forceRefresh) {
    const meta = readCatalogCacheMeta(collectionName);
    if (meta && Date.now() - meta.fetchedAt < ttlMs) {
      if (meta.count === 0) return [];
      try {
        const cachedSnap = await getDocsFromCache(q);
        if (!cachedSnap.empty) {
          const cachedItems: T[] = [];
          cachedSnap.forEach((d) => {
            cachedItems.push({ id: d.id, ...d.data() } as T);
          });
          return cachedItems;
        }
      } catch {
        // Si la caché local no está disponible, continuar con consulta al servidor
      }
    }
  }

  const serverSnap = await getDocs(q);
  const items: T[] = [];
  serverSnap.forEach((d) => {
    items.push({ id: d.id, ...d.data() } as T);
  });
  writeCatalogCacheMeta(collectionName, items.length);
  return items;
};

export const getRestaurantesFirebase = async (forceRefresh = false): Promise<Restaurante[]> => {
  try {
    return await fetchCollectionCacheFirst<Restaurante>("restaurantes", RESTAURANTES_CACHE_TTL_MS, forceRefresh);
  } catch (error) {
    console.error("Error obteniendo restaurantes: ", error);
    return [];
  }
};

export const addRestauranteFirebase = async (nuevoRestaurante: Omit<Restaurante, "id">): Promise<Restaurante | null> => {
  try {
    const docRef = await addDoc(collection(db, "restaurantes"), nuevoRestaurante);
    invalidatePublicCatalogCache("restaurantes");
    void bumpPublicStateFields({ catalogoVersion: increment(1) });
    return {
      id: docRef.id,
      ...nuevoRestaurante
    };
  } catch (error) {
    console.error("Error agregando restaurante: ", error);
    return null;
  }
};

export const updateRestauranteVideoFirebase = async (restauranteId: string, videoUrl: string): Promise<boolean> => {
  try {
    const docRef = doc(db, "restaurantes", restauranteId);
    await updateDoc(docRef, { videoUrl: videoUrl.trim() });
    invalidatePublicCatalogCache("restaurantes");
    void bumpPublicStateFields({ catalogoVersion: increment(1) });
    return true;
  } catch (error) {
    console.error("Error actualizando video del restaurante: ", error);
    return false;
  }
};

export const updateRestauranteFirebase = async (
  restauranteId: string, 
  datos: Partial<Restaurante>
): Promise<boolean> => {
  try {
    const docRef = doc(db, "restaurantes", restauranteId);
    
    // Saneamiento estricto: eliminar cualquier valor undefined para evitar que Firestore rechace la operación
    const cleanDatos: Record<string, any> = {};
    Object.entries(datos).forEach(([key, val]) => {
      if (val !== undefined) {
        cleanDatos[key] = val;
      }
    });

    await setDoc(docRef, cleanDatos, { merge: true });
    invalidatePublicCatalogCache("restaurantes");
    void bumpPublicStateFields({ catalogoVersion: increment(1) });
    return true;
  } catch (error) {
    console.error("Error actualizando información del restaurante en Firestore: ", error);
    return false;
  }
};

export const toggleDescalificarRestauranteFirebase = async (
  restauranteId: string, 
  descalificado: boolean, 
  motivo: string = ""
): Promise<boolean> => {
  try {
    const docRef = doc(db, "restaurantes", restauranteId);
    await setDoc(docRef, {
      descalificado,
      motivoDescalificacion: motivo.trim() || (descalificado ? "Incumplimiento de las reglas oficiales del evento." : "")
    }, { merge: true });
    invalidatePublicCatalogCache("restaurantes");
    void bumpPublicStateFields({ catalogoVersion: increment(1) });
    return true;
  } catch (error) {
    console.error("Error cambiando estado de descalificación en Firestore: ", error);
    return false;
  }
};

// ==========================================
// 3. ESTADÍSTICAS Y LOGS
// ==========================================

export const getStatsFirebase = async (): Promise<EstadisticasEvento> => {
  try {
    const statsRef = doc(db, "estadisticas", STATS_DOC_ID);
    const docSnap = await getDoc(statsRef);
    if (docSnap.exists()) {
      const data = docSnap.data() as EstadisticasEvento;
      if (typeof localStorage !== 'undefined' && data.resultadosRevelados !== undefined) {
        localStorage.setItem('foodfest_resultados_revelados', JSON.stringify(data.resultadosRevelados));
      }
      if (typeof localStorage !== 'undefined' && data.leaderboardOculto !== undefined) {
        localStorage.setItem('foodfest_leaderboard_oculto', JSON.stringify(data.leaderboardOculto));
      }
      return data;
    } else {
      return {
        totalVotos: 0,
        totalCodigosGenerados: 0,
        totalCodigosUsados: 0,
        promedioGlobal: 0,
        intentosFraudeBloqueados: 0,
        resultadosRevelados: false,
        leaderboardOculto: false
      };
    }
  } catch (error) {
    console.error("Error obteniendo stats: ", error);
    const cached = typeof localStorage !== 'undefined' 
      ? localStorage.getItem('foodfest_resultados_revelados') === 'true'
      : false;
    const cachedOculto = typeof localStorage !== 'undefined'
      ? localStorage.getItem('foodfest_leaderboard_oculto') === 'true'
      : false;
    return { 
      totalVotos: 0, 
      totalCodigosGenerados: 0, 
      totalCodigosUsados: 0, 
      promedioGlobal: 0, 
      intentosFraudeBloqueados: 0,
      resultadosRevelados: cached,
      leaderboardOculto: cachedOculto
    };
  }
};

/**
 * Escucha en tiempo real SOLO las banderas públicas del evento (estadisticas/estado_publico).
 * A diferencia de global_stats, este documento no cambia con cada voto o log antifraude:
 * solo cambia cuando el comité revela resultados, activa modo misterio o edita el catálogo.
 */
export const subscribePublicStateFirebase = (callback: (state: PublicEventState) => void) => {
  let fallbackLoaded = false;
  try {
    const publicRef = doc(db, "estadisticas", PUBLIC_STATE_DOC_ID);
    return onSnapshot(publicRef, async (docSnap) => {
      if (docSnap.exists()) {
        const raw = docSnap.data() as Partial<PublicEventState>;
        const state: PublicEventState = {
          resultadosRevelados: Boolean(raw.resultadosRevelados),
          leaderboardOculto: Boolean(raw.leaderboardOculto),
          catalogoVersion: Number(raw.catalogoVersion || 0),
          patrocinadoresVersion: Number(raw.patrocinadoresVersion || 0),
        };
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('foodfest_resultados_revelados', JSON.stringify(state.resultadosRevelados));
          localStorage.setItem('foodfest_leaderboard_oculto', JSON.stringify(state.leaderboardOculto));
        }
        callback(state);
      } else if (!fallbackLoaded) {
        fallbackLoaded = true;
        // Respaldo único si estado_publico aún no fue creado en Firestore
        const stats = await getStatsFirebase();
        callback({
          resultadosRevelados: Boolean(stats.resultadosRevelados),
          leaderboardOculto: Boolean(stats.leaderboardOculto),
          catalogoVersion: 0,
          patrocinadoresVersion: 0,
        });
      }
    }, (error) => {
      console.warn("Advertencia en escucha de estado público en tiempo real:", error);
    });
  } catch (e) {
    console.error("Error suscribiendo a estado público:", e);
    return () => {};
  }
};

/**
 * Escucha en tiempo real las estadísticas globales y el estado de revelación de la gala.
 * Mantenida por compatibilidad si se requiere desde vistas administrativas.
 */
export const subscribeStatsFirebase = (callback: (stats: EstadisticasEvento) => void) => {
  try {
    const statsRef = doc(db, "estadisticas", STATS_DOC_ID);
    return onSnapshot(statsRef, (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data() as EstadisticasEvento;
        if (typeof localStorage !== 'undefined' && data.resultadosRevelados !== undefined) {
          localStorage.setItem('foodfest_resultados_revelados', JSON.stringify(data.resultadosRevelados));
        }
        if (typeof localStorage !== 'undefined' && data.leaderboardOculto !== undefined) {
          localStorage.setItem('foodfest_leaderboard_oculto', JSON.stringify(data.leaderboardOculto));
        }
        callback(data);
      }
    }, (error) => {
      console.warn("Advertencia en escucha de estadísticas en tiempo real:", error);
    });
  } catch (e) {
    console.error("Error suscribiendo a estadísticas:", e);
    return () => {};
  }
};

/**
 * Control del Comité Organizador para revelar u ocultar los resultados oficiales al público.
 */
export const setResultadosReveladosFirebase = async (revelado: boolean): Promise<{ success: boolean; error?: string }> => {
  try {
    const statsRef = doc(db, "estadisticas", STATS_DOC_ID);
    const publicRef = doc(db, "estadisticas", PUBLIC_STATE_DOC_ID);
    await Promise.all([
      setDoc(statsRef, {
        resultadosRevelados: revelado,
        fechaRevelacion: new Date().toISOString()
      }, { merge: true }),
      setDoc(publicRef, {
        resultadosRevelados: revelado,
      }, { merge: true }),
    ]);
    
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('foodfest_resultados_revelados', JSON.stringify(revelado));
    }
    return { success: true };
  } catch (e: any) {
    console.error("Error actualizando estado de revelación en Firestore:", e);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('foodfest_resultados_revelados', JSON.stringify(revelado));
    }
    return { success: false, error: e.message || 'Error al persistir en Firestore' };
  }
};

/**
 * Control del Comité Organizador para ocultar/mostrar el Leaderboard con efecto misterio (borroso).
 */
export const setLeaderboardOcultoFirebase = async (oculto: boolean): Promise<{ success: boolean; error?: string }> => {
  try {
    const statsRef = doc(db, "estadisticas", STATS_DOC_ID);
    const publicRef = doc(db, "estadisticas", PUBLIC_STATE_DOC_ID);
    await Promise.all([
      setDoc(statsRef, {
        leaderboardOculto: oculto,
      }, { merge: true }),
      setDoc(publicRef, {
        leaderboardOculto: oculto,
      }, { merge: true }),
    ]);

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('foodfest_leaderboard_oculto', JSON.stringify(oculto));
    }
    return { success: true };
  } catch (e: any) {
    console.error("Error actualizando modo misterio en Firestore:", e);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('foodfest_leaderboard_oculto', JSON.stringify(oculto));
    }
    return { success: false, error: e.message || 'Error al persistir en Firestore' };
  }
};

export const getFraudLogsFirebase = async (): Promise<FraudLogType[]> => {
  try {
    const q = query(collection(db, "fraud_logs"), orderBy("creadoEn", "desc"), limit(50));
    const querySnapshot = await getDocs(q);
    const logs: FraudLogType[] = [];
    querySnapshot.forEach(doc => {
      logs.push({ id: doc.id, ...doc.data() } as FraudLogType);
    });
    return logs;
  } catch (e) {
    console.error("Error obteniendo logs de fraude:", e);
    return [];
  }
};

// ==========================================
// 4. GENERADOR DE CÓDIGOS (BATCH WRITES)
// ==========================================

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const randomFromAlphabet = (length: number): string => {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = "";
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
};

const generateUniqueCodeStrings = (
  prefijo: string,
  cantidad: number,
  options?: { part1Length?: number; part2Length?: number; existingCodes?: Set<string> }
): string[] => {
  const part1Length = options?.part1Length ?? 4;
  const part2Length = options?.part2Length ?? 3;
  const existingCodes = options?.existingCodes;
  const seen = new Set<string>();
  const codes: string[] = [];
  while (codes.length < cantidad) {
    const codeString = `${prefijo}-${randomFromAlphabet(part1Length)}-${randomFromAlphabet(part2Length)}`;
    if (!seen.has(codeString) && !existingCodes?.has(codeString)) {
      seen.add(codeString);
      codes.push(codeString);
    }
  }
  return codes;
};

export interface GenerateBatchResult {
  success: boolean;
  codigos: CodigoVoto[];
  error?: string;
}

export const generateBatchCodesFirebase = async (params: {
  restauranteId: string;
  restauranteNombre: string;
  cantidad: number;
  prefijoLote?: string;
  esEmergencia?: boolean;
  loteEmergenciaNumero?: number;
  motivoEmergencia?: string;
  existingCodes?: Set<string>;
}): Promise<GenerateBatchResult> => {
  const cantidad = Math.floor(Number(params.cantidad));
  if (!params.restauranteId || !Number.isFinite(cantidad) || cantidad <= 0) {
    return { success: false, codigos: [], error: "Parámetros inválidos para generar códigos." };
  }

  try {
    const nuevosCodigos: CodigoVoto[] = [];
    const prefijo = (params.prefijoLote || "TOCUYO").trim().toUpperCase() || "TOCUYO";
    const esEmergencia = Boolean(params.esEmergencia);
    const loteEmergenciaNumero =
      esEmergencia && typeof params.loteEmergenciaNumero === "number" && params.loteEmergenciaNumero > 0
        ? params.loteEmergenciaNumero
        : undefined;
    const motivoEmergencia = params.motivoEmergencia?.trim() || undefined;
    // Lotes de emergencia usan 4+4 caracteres (FOODFEST-XXXX-YYYY), estructuralmente distintos
    // al lote inicial 4+3 (FOODFEST-XXXX-YYY) y compatibles con la validación de votación.
    const uniqueCodes = generateUniqueCodeStrings(prefijo, cantidad, {
      part1Length: 4,
      part2Length: esEmergencia ? 4 : 3,
      existingCodes: params.existingCodes
    });
    const createdAtIso = new Date().toISOString();

    // Chunk en bloques de 450 para respetar el límite de 500 operaciones por writeBatch de Firestore
    // (dejando margen para las 2 actualizaciones de estadísticas y restaurante en el último batch)
    const CHUNK_SIZE = 450;
    const totalBatches = Math.ceil(cantidad / CHUNK_SIZE);

    for (let b = 0; b < totalBatches; b++) {
      const batch = writeBatch(db);
      const start = b * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, cantidad);

      for (let idx = start; idx < end; idx++) {
        const codeString = uniqueCodes[idx];
        const newCodeRef = doc(db, "codigos", codeString);

        const nuevoCodigo: CodigoVoto = {
          id: codeString,
          codigo: codeString,
          restauranteId: params.restauranteId,
          restauranteNombre: params.restauranteNombre,
          usado: false,
          creadoEn: createdAtIso,
          ...(esEmergencia ? { esEmergencia: true } : {}),
          ...(loteEmergenciaNumero ? { loteEmergenciaNumero } : {}),
          ...(esEmergencia && motivoEmergencia ? { motivoEmergencia } : {})
        };

        batch.set(newCodeRef, nuevoCodigo);
        nuevosCodigos.push(nuevoCodigo);
      }

      // En el último batch actualizamos estadísticas globales y contador propio del restaurante
      if (b === totalBatches - 1) {
        const statsRef = doc(db, "estadisticas", STATS_DOC_ID);
        batch.set(statsRef, { totalCodigosGenerados: increment(cantidad) }, { merge: true });

        const restauranteRef = doc(db, "restaurantes", params.restauranteId);
        batch.set(
          restauranteRef,
          {
            codigosGeneradosCount: increment(cantidad),
            ...(esEmergencia
              ? {
                  lotesEmergenciaCount: increment(1),
                  ultimoLoteEmergenciaEn: createdAtIso,
                  ...(motivoEmergencia ? { ultimoMotivoEmergencia: motivoEmergencia } : {})
                }
              : {})
          },
          { merge: true }
        );
      }

      await batch.commit();

      // Pausa breve solo si hay múltiples batches para evitar picos de escritura en Firestore
      if (totalBatches > 1 && b < totalBatches - 1) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }

    invalidatePublicCatalogCache("restaurantes");
    return { success: true, codigos: nuevosCodigos };
  } catch (error: any) {
    console.error("Error generando lote de códigos:", error);
    return {
      success: false,
      codigos: [],
      error: error?.message || "No se pudo guardar el lote de códigos en Firestore."
    };
  }
};

export const getCodigosCountsByRestauranteFirebase = async (
  restaurantes: Restaurante[]
): Promise<Record<string, number>> => {
  const counts: Record<string, number> = {};
  const pendingRestaurantes: Restaurante[] = [];

  for (const r of restaurantes) {
    if (typeof r.codigosGeneradosCount === "number") {
      counts[r.id] = r.codigosGeneradosCount;
    } else {
      pendingRestaurantes.push(r);
    }
  }

  if (pendingRestaurantes.length === 0) {
    return counts;
  }

  await Promise.all(
    pendingRestaurantes.map(async (r) => {
      try {
        const q = query(collection(db, "codigos"), where("restauranteId", "==", r.id));
        const snapshot = await getCountFromServer(q);
        counts[r.id] = snapshot.data().count;
      } catch (e) {
        console.error(`Error contando códigos para restaurante ${r.id}:`, e);
        counts[r.id] = 0;
      }
    })
  );

  return counts;
};

export interface LiveRestaurantCodeCounts {
  total: number;
  usados: number;
  disponibles: number;
  lotesEmergenciaCount: number;
}

/**
 * Obtiene el estado en vivo de códigos de un restaurante con el mínimo consumo de Firestore:
 * 1 lectura al documento del restaurante (y como máximo 1 lectura de agregación getCountFromServer
 * solo si es un restaurante legado sin codigosGeneradosCount).
 */
export const getRestaurantLiveCodeCountsFirebase = async (
  restauranteId: string
): Promise<LiveRestaurantCodeCounts | null> => {
  if (!restauranteId) return null;
  try {
    const restSnap = await getDoc(doc(db, "restaurantes", restauranteId));
    if (!restSnap.exists()) return null;
    const data = restSnap.data() as Partial<Restaurante>;

    let total: number;
    if (typeof data.codigosGeneradosCount === "number") {
      total = data.codigosGeneradosCount;
    } else {
      const countSnap = await getCountFromServer(
        query(collection(db, "codigos"), where("restauranteId", "==", restauranteId))
      );
      total = countSnap.data().count;
    }

    const usados = Math.min(total, Number(data.votosCount || 0));
    const disponibles = Math.max(0, total - usados);
    return {
      total,
      usados,
      disponibles,
      lotesEmergenciaCount: Number(data.lotesEmergenciaCount || 0)
    };
  } catch (e) {
    console.error(`Error verificando conteo en vivo de ${restauranteId}:`, e);
    return null;
  }
};

export const getCodigosByRestauranteFirebase = async (restauranteId: string): Promise<CodigoVoto[]> => {
  if (!restauranteId) return [];
  try {
    const q = query(collection(db, "codigos"), where("restauranteId", "==", restauranteId));
    const snapshot = await getDocs(q);
    const codigos: CodigoVoto[] = [];
    snapshot.forEach((docSnap) => {
      codigos.push({ id: docSnap.id, ...docSnap.data() } as CodigoVoto);
    });
    return codigos.sort((a, b) => a.codigo.localeCompare(b.codigo));
  } catch (e) {
    console.error(`Error obteniendo códigos del restaurante ${restauranteId}:`, e);
    return [];
  }
};

// ==========================================
// 5. PATROCINADORES
// ==========================================

export const getPatrocinadoresFirebase = async (forceRefresh = false): Promise<Patrocinador[]> => {
  try {
    return await fetchCollectionCacheFirst<Patrocinador>("patrocinadores", PATROCINADORES_CACHE_TTL_MS, forceRefresh);
  } catch (e) {
    console.error("Error obteniendo patrocinadores:", e);
    return [];
  }
};

export const addPatrocinadorFirebase = async (nuevoPatrocinador: Omit<Patrocinador, "id">): Promise<Patrocinador | null> => {
  try {
    const docRef = await addDoc(collection(db, "patrocinadores"), nuevoPatrocinador);
    invalidatePublicCatalogCache("patrocinadores");
    void bumpPublicStateFields({ patrocinadoresVersion: increment(1) });
    return {
      id: docRef.id,
      ...nuevoPatrocinador
    };
  } catch (error) {
    console.error("Error agregando patrocinador: ", error);
    return null;
  }
};

export const setPatrocinadorPrincipalFirebase = async (patrocinadorId: string): Promise<boolean> => {
  try {
    const q = query(collection(db, "patrocinadores"));
    const snapshot = await getDocs(q);
    const batch = writeBatch(db);
    
    const targetDoc = snapshot.docs.find(d => d.id === patrocinadorId);
    if (!targetDoc) return false;

    const targetData = targetDoc.data();
    const isTargetPrincipal = Boolean(
      targetData.esPrincipal || targetData.tipo === 'Patrocinador Oficial Principal' || targetData.tipo === 'Principal'
    );

    // Other current principals
    const otherPrincipals = snapshot.docs.filter(d => {
      if (d.id === patrocinadorId) return false;
      const data = d.data();
      return Boolean(data.esPrincipal || data.tipo === 'Patrocinador Oficial Principal' || data.tipo === 'Principal');
    });

    if (isTargetPrincipal) {
      // Toggle off: demote to 'Patrocinador Oficial'
      batch.update(targetDoc.ref, {
        esPrincipal: false,
        tipo: 'Patrocinador Oficial'
      });
    } else {
      // If there are already 2 other principals, demote the oldest/last one so we maintain at most 2 principals
      if (otherPrincipals.length >= 2) {
        const toDemote = otherPrincipals[otherPrincipals.length - 1];
        batch.update(toDemote.ref, {
          esPrincipal: false,
          tipo: 'Patrocinador Oficial'
        });
      }
      batch.update(targetDoc.ref, {
        esPrincipal: true,
        tipo: 'Patrocinador Oficial Principal'
      });
    }
    
    await batch.commit();
    invalidatePublicCatalogCache("patrocinadores");
    void bumpPublicStateFields({ patrocinadoresVersion: increment(1) });
    return true;
  } catch (error) {
    console.error("Error actualizando patrocinador principal en Firebase:", error);
    return false;
  }
};

// ==========================================
// 6. CONTROL Y AUDITORÍA DE COMPRAS EN PATROCINADORES
// ==========================================

export const loginRestauranteCredenciales = async (
  usuario: string,
  clave: string
): Promise<{ success: boolean; restaurante?: Restaurante; error?: string; lockedSeconds?: number }> => {
  const cleanUser = usuario.trim().toLowerCase();
  const cleanPass = clave.trim();

  if (!cleanUser || !cleanPass) {
    return { success: false, error: "Por favor ingresa usuario y clave de acceso." };
  }

  // Protección anti-fuerza-bruta (client-side, espejo del portal del comité):
  // contador por devolución + bloqueo temporal de 60s tras 5 intentos fallidos.
  const REST_LOCKOUT_KEY = "foodfest_rest_lockout";
  const REST_ATTEMPTS_KEY = "foodfest_rest_failed_attempts";
  const MAX_REST_LOGIN_ATTEMPTS = 5;
  const REST_LOCKOUT_MS = 60 * 1000;

  try {
    const lockRaw = sessionStorage.getItem(REST_LOCKOUT_KEY);
    if (lockRaw) {
      const until = Number(lockRaw);
      const remaining = Math.ceil((until - Date.now()) / 1000);
      if (remaining > 0) {
        return {
          success: false,
          lockedSeconds: remaining,
          error: `Demasiados intentos fallidos. Acceso bloqueado temporalmente por seguridad (${remaining}s).`
        };
      }
      sessionStorage.removeItem(REST_LOCKOUT_KEY);
      sessionStorage.removeItem(REST_ATTEMPTS_KEY);
    }

    const restaurantes = await getRestaurantesFirebase(true);

    // Validación estricta: solo se aceptan las credenciales EXPLÍCITAS
    // (usuarioAcceso / claveAcceso) asignadas por el comité al restaurante.
    // Sin fallbacks inseguros (nombre derivado / clave por defecto).
    const match = restaurantes.find(r => {
      if (!r.usuarioAcceso || !r.claveAcceso) return false;
      return (
        r.usuarioAcceso.trim().toLowerCase() === cleanUser &&
        r.claveAcceso.trim() === cleanPass
      );
    });

    if (!match) {
      await logFraudAttempt("LOGIN_RESTAURANTE_FALLIDO", cleanUser, "TIENDA_PATROCINADOR");

      const failed = Number(sessionStorage.getItem(REST_ATTEMPTS_KEY) || '0') + 1;
      try {
        sessionStorage.setItem(REST_ATTEMPTS_KEY, String(failed));
      } catch {}

      if (failed >= MAX_REST_LOGIN_ATTEMPTS) {
        const until = Date.now() + REST_LOCKOUT_MS;
        sessionStorage.setItem(REST_LOCKOUT_KEY, String(until));
        sessionStorage.removeItem(REST_ATTEMPTS_KEY);
        return {
          success: false,
          lockedSeconds: Math.ceil(REST_LOCKOUT_MS / 1000),
          error: "Demasiados intentos fallidos. Acceso bloqueado durante 60 segundos por seguridad."
        };
      }

      return { success: false, error: "Credenciales inválidas. Verifica tu usuario y clave asignados por el comité." };
    }

    // Login correcto: reiniciar contador de intentos fallidos
    try {
      sessionStorage.removeItem(REST_ATTEMPTS_KEY);
      sessionStorage.removeItem(REST_LOCKOUT_KEY);
    } catch {}

    if (match.descalificado) {
      return { success: false, error: "Tu restaurante se encuentra temporalmente descalificado de la competición." };
    }

    return { success: true, restaurante: match };
  } catch (error: any) {
    console.error("Error validando credenciales de restaurante:", error);
    return { success: false, error: "Error en el servidor de validación." };
  }
};

export const registrarCompraPatrocinadorFirebase = async (
  compra: Omit<RegistroCompraPatrocinador, 'id' | 'fecha'>
): Promise<{ success: boolean; compra?: RegistroCompraPatrocinador; error?: string }> => {
  try {
    const fechaActual = new Date().toISOString();
    const nuevaCompraData: any = {
      ...compra,
      fecha: fechaActual,
      creadoEn: serverTimestamp()
    };

    // Asegurar que no pasemos undefined a Firestore
    const cleanData: Record<string, any> = {};
    Object.entries(nuevaCompraData).forEach(([k, v]) => {
      if (v !== undefined) cleanData[k] = v;
    });

    const docRef = await addDoc(collection(db, "compras_patrocinadores"), cleanData);
    
    return {
      success: true,
      compra: {
        id: docRef.id,
        ...nuevaCompraData
      }
    };
  } catch (error: any) {
    console.error("Error registrando compra en patrocinador:", error);
    return { success: false, error: error.message || "Error al registrar la compra en la base de datos." };
  }
};

export const getComprasPatrocinadoresFirebase = async (): Promise<RegistroCompraPatrocinador[]> => {
  try {
    const q = query(collection(db, "compras_patrocinadores"));
    const snapshot = await getDocs(q);
    const compras: RegistroCompraPatrocinador[] = [];
    
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      compras.push({
        id: docSnap.id,
        patrocinadorId: data.patrocinadorId || '',
        patrocinadorNombre: data.patrocinadorNombre || '',
        restauranteId: data.restauranteId || '',
        restauranteNombre: data.restauranteNombre || '',
        restauranteNombreHamburguesa: data.restauranteNombreHamburguesa || '',
        descripcion: data.descripcion || '',
        monto: data.monto || '',
        numeroFactura: data.numeroFactura || '',
        facturaFotoUrl: data.facturaFotoUrl || '',
        fecha: data.fecha || new Date().toISOString()
      });
    });

    return compras.sort((a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime());
  } catch (e) {
    console.error("Error obteniendo compras de patrocinadores:", e);
    return [];
  }
};

