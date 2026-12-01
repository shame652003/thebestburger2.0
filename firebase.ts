import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getAuth, GoogleAuthProvider, setPersistence, browserLocalPersistence } from "firebase/auth";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

// Inicializar Firebase
const app = initializeApp(firebaseConfig);

// Configurar Analytics asegurando que corra solo en cliente
const analytics = typeof window !== "undefined" ? getAnalytics(app) : null;

// Inicializar Firestore con caché persistente en IndexedDB (reduce drásticamente lecturas repetidas y tráfico Base64)
let db: Firestore;
try {
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
} catch {
  // Fallback seguro para navegadores privados/ITP o HMR donde ya exista instancia
  db = getFirestore(app);
}

// Inicializar Storage (Imágenes)
const storage = getStorage(app);

// Inicializar Authentication (Google / Gmail)
const auth = getAuth(app);

// Persistencia local explícita: garantiza que la sesión sobreviva recargas y
// cierres de app en móviles cuando el navegador permite storage (si está
// bloqueado por ITP/in-app browser, Firebase degrada a session/memory solos).
setPersistence(auth, browserLocalPersistence).catch((e) =>
  console.warn("Persistencia de sesión limitada por el navegador:", e?.code || e)
);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account'
});

export { app, analytics, db, storage, auth, googleProvider };
