import { useState } from 'react';
import { ExternalLink, Copy, CheckCircle2 } from 'lucide-react';
import { esNavegadorInApp, abrirEnNavegadorSistema } from '../services/firebaseService';

export const InAppBrowserNotice: React.FC = () => {
  const [copiado, setCopiado] = useState(false);
  if (!esNavegadorInApp()) return null;

  const intentoAbrir = () => {
    const abierto = abrirEnNavegadorSistema();
    if (!abierto) {
      navigator.clipboard?.writeText(window.location.href).catch(() => {});
      setCopiado(true);
      setTimeout(() => setCopiado(false), 3000);
    }
  };

  return (
    <div className="p-4 rounded-2xl bg-amber-950/40 border border-amber-500/50 space-y-3 shadow-lg">
      <p className="text-xs sm:text-sm text-amber-200 font-semibold leading-relaxed flex items-start gap-2">
        <ExternalLink className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <span>
          Estás viendo el Food Fest dentro de un navegador integrado (WhatsApp, Instagram u otra
          app), que <strong>bloquea el inicio de sesión</strong>. Abre este enlace en{' '}
          <strong>Chrome o Safari</strong> para poder identificarte y votar.
        </span>
      </p>
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <button
          type="button"
          onClick={intentoAbrir}
          className="flex-1 py-2.5 px-4 rounded-xl bg-amber-500 text-black text-xs font-extrabold hover:bg-amber-400 transition-all cursor-pointer active:scale-95 touch-manipulation"
        >
          Abrir en mi navegador
        </button>
        <button
          type="button"
          onClick={intentoAbrir}
          className="flex-1 py-2.5 px-4 rounded-xl bg-black border border-amber-500/40 text-amber-300 text-xs font-bold hover:bg-amber-950/40 transition-all cursor-pointer active:scale-95 touch-manipulation flex items-center justify-center gap-1.5"
        >
          {copiado ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>¡Enlace copiado!</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copiar enlace</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
