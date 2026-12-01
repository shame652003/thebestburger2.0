import React, { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Navbar } from './components/Navbar';
import { Hero3D } from './components/Hero3D';
import { BurgersGallery } from './components/BurgersGallery';
import { LeaderboardAnonimo } from './components/LeaderboardAnonimo';
import { SponsorsSection } from './components/SponsorsSection';
import { RestaurantDetailView } from './components/RestaurantDetailView';
import { Footer } from './components/Footer';
import { LavaLampBackground } from './components/LavaLampBackground';
import { FullScreenLoader } from './components/FullScreenLoader';
import { Restaurante, Patrocinador, UsuarioAuth } from './types';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import { 
  getRestaurantesFirebase, 
  getPatrocinadoresFirebase,
  invalidatePublicCatalogCache,
  loginWithGoogle,
  logoutFirebase,
  onAuthChange,
  subscribePublicStateFirebase,
  PublicEventState
} from './services/firebaseService';

const AdminPortalView = lazy(() =>
  import('./components/AdminPortalView').then((m) => ({ default: m.AdminPortalView }))
);
const SponsorCheckinView = lazy(() =>
  import('./components/SponsorCheckinView').then((m) => ({ default: m.SponsorCheckinView }))
);

export type AppView = 'home' | 'restaurant' | 'admin' | 'sponsor_checkin';

export default function App() {
  const [restaurantes, setRestaurantes] = useState<Restaurante[]>([]);
  const [patrocinadores, setPatrocinadores] = useState<Patrocinador[]>([]);
  const [publicState, setPublicState] = useState<PublicEventState>(() => {
    let resultadosRevelados = false;
    let leaderboardOculto = false;
    try {
      resultadosRevelados = localStorage.getItem('foodfest_resultados_revelados') === 'true';
      leaderboardOculto = localStorage.getItem('foodfest_leaderboard_oculto') === 'true';
    } catch {}
    return {
      resultadosRevelados,
      leaderboardOculto,
      catalogoVersion: 0,
      patrocinadoresVersion: 0,
    };
  });
  const prevPublicStateRef = useRef<PublicEventState | null>(null);

  // Current logged in Google user
  const [currentUser, setCurrentUser] = useState<UsuarioAuth | null>(null);

  // Views & Routing state
  const [currentView, setCurrentView] = useState<AppView>('home');
  const [selectedRestaurantId, setSelectedRestaurantId] = useState<string | null>(null);
  const [selectedSponsorId, setSelectedSponsorId] = useState<string | null>(null);

  // Active section tracker for public view
  const [activeSection, setActiveSection] = useState('hero');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isLoadingData, setIsLoadingData] = useState(true);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const refreshData = useCallback(async (forceRefresh = false) => {
    // Obtener catálogo en paralelo desde Firebase (o caché persistente dentro de TTL)
    const [dataRestaurantes, dataPatrocinadores] = await Promise.all([
      getRestaurantesFirebase(forceRefresh),
      getPatrocinadoresFirebase(forceRefresh),
    ]);

    setRestaurantes(dataRestaurantes);
    setPatrocinadores(dataPatrocinadores);
    setIsLoadingData(false);
  }, []);

  // Sync state from URL query parameters (e.g. ?restaurante=id, ?patrocinador=id o ruta secreta ?comite)
  const syncFromUrl = useCallback(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const restParam = params.get('restaurante');
      const viewParam = params.get('view');
      const isComiteRoute = params.has('comite') || viewParam === 'comite';
      const sponsorParam = params.get('patrocinador') || (viewParam === 'patrocinador' ? params.get('id') : null);

      if (sponsorParam) {
        setSelectedSponsorId(sponsorParam);
        setCurrentView('sponsor_checkin');
        setSelectedRestaurantId(null);
      } else if (restParam) {
        setSelectedRestaurantId(restParam);
        setCurrentView('restaurant');
        setSelectedSponsorId(null);
      } else if (isComiteRoute) {
        setCurrentView('admin');
        setSelectedRestaurantId(null);
        setSelectedSponsorId(null);
      } else {
        // Si alguien escribe ?view=admin u otra ruta no autorizada, limpiar URL y llevar al inicio público
        if (viewParam === 'admin') {
          window.history.replaceState({}, '', window.location.pathname);
        }
        setCurrentView('home');
        setSelectedRestaurantId(null);
        setSelectedSponsorId(null);
      }
    }
  }, []);

  useEffect(() => {
    void refreshData(false);
    syncFromUrl();

    // Listen to Google Authentication status (incluye validación de admins/{uid} una sola vez cuando Auth está listo)
    const unsubscribeAuth = onAuthChange((user) => {
      setCurrentUser(user);
    });

    // Errores silenciosos del login con Google por redirect (móviles/Safari):
    // getRedirectResult no puede mostrar UI, así que notificamos con un toast
    const handleAuthRedirectError = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail) showToast(detail);
    };
    window.addEventListener('foodfest:auth-redirect-error', handleAuthRedirectError);

    // Escucha en tiempo real SOLO del documento ligero de estado público (revelación, modo misterio y versiones de catálogo)
    const unsubscribePublicState = subscribePublicStateFirebase((newState) => {
      const prev = prevPublicStateRef.current;
      prevPublicStateRef.current = newState;
      setPublicState(newState);

      if (prev) {
        const shouldRefreshRestaurantes =
          newState.catalogoVersion !== prev.catalogoVersion ||
          (!prev.resultadosRevelados && newState.resultadosRevelados);
        const shouldRefreshPatrocinadores =
          newState.patrocinadoresVersion !== prev.patrocinadoresVersion;

        if (shouldRefreshRestaurantes) {
          invalidatePublicCatalogCache('restaurantes');
          void getRestaurantesFirebase(true).then(setRestaurantes);
        }
        if (shouldRefreshPatrocinadores) {
          invalidatePublicCatalogCache('patrocinadores');
          void getPatrocinadoresFirebase(true).then(setPatrocinadores);
        }
      }
    });

    // Handle browser Back / Forward buttons
    const handlePopState = () => {
      syncFromUrl();
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('foodfest:auth-redirect-error', handleAuthRedirectError);
      unsubscribeAuth();
      unsubscribePublicState();
    };
  }, [refreshData, syncFromUrl, showToast]);

  const navigateToHome = useCallback((targetSectionId?: string) => {
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', window.location.pathname);
    }
    setCurrentView('home');
    setSelectedRestaurantId(null);
    setSelectedSponsorId(null);

    if (targetSectionId) {
      setTimeout(() => {
        setActiveSection(targetSectionId);
        if (targetSectionId === 'hero') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          const el = document.getElementById(targetSectionId);
          if (el) {
            el.scrollIntoView({ behavior: 'smooth' });
          }
        }
      }, 100);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const navigateToRestaurant = useCallback((restaurantId: string) => {
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', `${window.location.pathname}?restaurante=${restaurantId}`);
    }
    setSelectedRestaurantId(restaurantId);
    setCurrentView('restaurant');
  }, []);

  const navigateToAdmin = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', `${window.location.pathname}?comite`);
    }
    setSelectedRestaurantId(null);
    setCurrentView('admin');
  }, []);

  const handleNavigateSection = useCallback((sectionId: string) => {
    if (currentView !== 'home') {
      navigateToHome(sectionId);
      return;
    }

    setActiveSection(sectionId);
    if (sectionId === 'hero') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      const el = document.getElementById(sectionId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth' });
      }
    }
  }, [currentView, navigateToHome]);

  const handleVoteSuccess = useCallback((
    restauranteId?: string,
    nuevoVotosCount?: number,
    nuevoPromedio?: number
  ) => {
    if (restauranteId && typeof nuevoVotosCount === 'number' && typeof nuevoPromedio === 'number') {
      // Actualización optimista inmediata del restaurante votado sin re-descargar todo el catálogo Base64
      setRestaurantes((prev) =>
        prev.map((r) =>
          r.id === restauranteId
            ? { ...r, votosCount: nuevoVotosCount, promedioRating: nuevoPromedio }
            : r
        )
      );
    } else {
      void getRestaurantesFirebase(true).then(setRestaurantes);
    }
    showToast('¡Voto verificado con éxito! Actualizado en el ranking atómico.');
  }, [showToast]);

  const handleBackToGallery = useCallback(() => navigateToHome('hamburguesas'), [navigateToHome]);
  const handleBackToHero = useCallback(() => navigateToHome('hero'), [navigateToHome]);
  const handleExploreBurgers = useCallback(() => handleNavigateSection('hamburguesas'), [handleNavigateSection]);

  const currentRestaurant = restaurantes.find((r) => r.id === selectedRestaurantId);

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-black text-[#FFF9ED] flex flex-col selection:bg-[#A40B03] selection:text-white relative">
      
      {/* Ambient 60fps Lava Lamp Background (Negro, Rojo & toques de Ámbar) */}
      <LavaLampBackground />
      <AnimatePresence>
        {toastMessage && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-md p-4"
          >
            <motion.div 
              initial={{ scale: 0.5, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.8, opacity: 0 }}
              transition={{ type: 'spring', damping: 20, stiffness: 300 }}
              className="w-full max-w-sm rounded-3xl bg-[#0F0F0F] border border-[#A40B03]/50 shadow-[0_0_50px_rgba(164,11,3,0.3)] p-6 sm:p-8 flex flex-col items-center text-center relative overflow-hidden"
            >
              {/* Glowing Background Effect */}
              <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-32 h-32 bg-[#A40B03]/20 rounded-full blur-[40px]" />
              
              <div className="w-16 h-16 rounded-full bg-[#A40B03]/20 text-[#FFF9ED] border border-[#A40B03]/40 flex items-center justify-center mb-4 relative z-10 shadow-[0_0_20px_rgba(164,11,3,0.4)] animate-pulse">
                <CheckCircle2 className="w-8 h-8 text-[#A40B03]" />
              </div>
              
              <h3 className="text-xl font-black text-[#FFF9ED] font-['Cabinet_Grotesk',sans-serif] mb-2 relative z-10">
                ¡Éxito!
              </h3>
              
              <p className="text-stone-300 text-sm font-semibold relative z-10">
                {toastMessage}
              </p>

              <button 
                onClick={() => setToastMessage(null)}
                className="mt-6 px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#A40B03] to-[#7A0802] text-[#FFF9ED] font-bold text-sm w-full hover:shadow-lg hover:shadow-[#A40B03]/30 transition-all relative z-10 border border-[#A40B03]/50"
              >
                Continuar
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Global Public Navbar (shown on all public views, completely free of admin clutter) */}
      {currentView !== 'admin' && (
        <Navbar
          activeSection={activeSection}
          onNavigate={handleNavigateSection}
          currentUser={currentUser}
          onLogin={async () => {
            const res = await loginWithGoogle();
            if (res.success && res.user) {
              showToast(`¡Bienvenido, ${res.user.displayName}! Has iniciado sesión.`);
            } else if (res.error) {
              showToast(res.error);
            }
          }}
          onLogout={async () => {
            await logoutFirebase();
            showToast('Has cerrado sesión correctamente.');
          }}
        />
      )}

      {/* VIEW 1: DEDICATED RESTAURANT DETAIL & DIRECT VOTING VIEW */}
      {currentView === 'restaurant' && currentRestaurant && (
        <div className="relative z-10">
          <RestaurantDetailView
            restaurante={currentRestaurant}
            onBack={handleBackToGallery}
            onGoHome={handleBackToHero}
            onVoteCompleted={handleVoteSuccess}
            currentUser={currentUser}
            onLogin={loginWithGoogle}
            onLogout={logoutFirebase}
          />
        </div>
      )}

      {/* Loading screen while data fetches (prevents false "not found" flash) */}
      {currentView === 'restaurant' && !currentRestaurant && isLoadingData && (
        <FullScreenLoader label="Preparando el Festival..." />
      )}

      {/* Fallback if restaurant ID was invalid (only shown once data finished loading) */}
      {currentView === 'restaurant' && !currentRestaurant && !isLoadingData && (
        <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center space-y-4 relative z-10">
          <AlertCircle className="w-12 h-12 text-[#A40B03]" />
          <h2 className="text-xl font-bold text-[#FFF9ED]">Participante no encontrado</h2>
          <p className="text-xs text-stone-400 max-w-md">
            El enlace escaneado no corresponde a un restaurante inscrito en el Food Fest 2026.
          </p>
          <button
            onClick={() => navigateToHome('hamburguesas')}
            className="px-6 py-2.5 rounded-xl bg-[#A40B03] text-[#FFF9ED] text-xs font-bold hover:bg-[#BF0E05] transition-all border border-[#A40B03]/40 shadow-md"
          >
            Ver Todos los Participantes
          </button>
        </div>
      )}

      {/* VIEW 2: DEDICATED PROTECTED ADMIN PORTAL (Requires Credentials) */}
      {currentView === 'admin' && (
        <div className="relative z-10">
          <Suspense fallback={<FullScreenLoader label="Cargando Portal del Comité..." />}>
            <AdminPortalView
              restaurantes={restaurantes}
              patrocinadores={patrocinadores}
              onRestaurantesUpdated={() => void refreshData(true)}
              onExitToPublic={handleBackToHero}
            />
          </Suspense>
        </div>
      )}

      {/* VIEW 3: SPONSOR STORE CHECK-IN & INVOICE AUDIT (Store QR Scan) */}
      {currentView === 'sponsor_checkin' && (
        <div className="relative z-10 flex-1">
          {selectedSponsorId ? (
            <Suspense fallback={<FullScreenLoader label="Cargando Registro de Tienda..." />}>
              <SponsorCheckinView
                patrocinadorId={selectedSponsorId}
                patrocinadores={patrocinadores}
                restaurantes={restaurantes}
                onBackToHome={handleBackToHero}
              />
            </Suspense>
          ) : (
            <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center space-y-4">
              <AlertCircle className="w-12 h-12 text-[#A40B03]" />
              <h2 className="text-xl font-bold text-[#FFF9ED]">Código QR de Tienda Requerido</h2>
              <p className="text-xs text-stone-400 max-w-md">
                Debes escanear el código QR ubicado en la tienda del patrocinador oficial para registrar tus compras.
              </p>
              <button
                onClick={() => navigateToHome('patrocinadores')}
                className="px-6 py-2.5 rounded-xl bg-[#A40B03] text-[#FFF9ED] text-xs font-bold hover:bg-[#BF0E05] transition-all border border-[#A40B03]/40 shadow-md cursor-pointer"
              >
                Ver Patrocinadores Oficiales
              </button>
            </div>
          )}
        </div>
      )}

      {/* VIEW 4: MAIN PUBLIC FESTIVAL LANDING (Clients Only: Hero, Burgers, Leaderboard, Sponsors) */}
      {currentView === 'home' && (
        <main className="flex-1 relative z-10">
          {/* 1. Hero Presentation Section */}
          <div id="hero">
            <Hero3D
              onExploreBurgers={handleExploreBurgers}
            />
          </div>

          {/* 2. Participating Burgers Gallery */}
          <BurgersGallery
            restaurantes={restaurantes}
            onSelectRestaurant={navigateToRestaurant}
          />

          {/* 3. Real-Time Leaderboard (Anonymous during contest; Revealed when admin finishes gala) */}
          <LeaderboardAnonimo
            restaurantes={restaurantes}
            resultadosRevelados={publicState.resultadosRevelados}
            leaderboardOculto={publicState.leaderboardOculto}
          />

          {/* 4. Official Sponsors */}
          <SponsorsSection patrocinadores={patrocinadores} />
        </main>
      )}

      {/* Global Consistent Footer (only on public customer views) */}
      {currentView !== 'admin' && (
        <div className="relative z-10">
          <Footer onOpenAdmin={navigateToAdmin} />
        </div>
      )}

    </div>
  );
}
