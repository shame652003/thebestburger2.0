import React, { useLayoutEffect, useRef } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Restaurante } from '../types';
import { Star, MapPin, QrCode, ArrowUpRight, Flame, Instagram, Sparkles, ShieldAlert } from 'lucide-react';

gsap.registerPlugin(ScrollTrigger);

interface BurgersGalleryProps {
  restaurantes: Restaurante[];
  onSelectRestaurant: (restauranteId: string) => void;
}

export const BurgersGallery: React.FC<BurgersGalleryProps> = React.memo(({
  restaurantes,
  onSelectRestaurant,
}) => {
  const sectionRef = useRef<HTMLElement>(null);
  const restaurantesIdsKey = restaurantes.map((r) => r.id).join('|');

  useLayoutEffect(() => {
    if (!restaurantesIdsKey || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const context = gsap.context(() => {
      gsap.utils.toArray<HTMLElement>('[data-burger-card]').forEach((card, index) => {
        gsap.from(card, {
          opacity: 0,
          y: 42,
          scale: 0.97,
          duration: 0.8,
          delay: (index % 2) * 0.08,
          ease: 'power3.out',
          scrollTrigger: { trigger: card, start: 'top 90%', once: true },
        });
      });
    }, sectionRef);
    return () => context.revert();
  }, [restaurantesIdsKey]);

  return (
    <section ref={sectionRef} id="hamburguesas" className="relative py-12 sm:py-16 bg-black/60 backdrop-blur-[2px] border-t border-stone-900/80 scroll-mt-20 overflow-hidden">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Section Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 sm:mb-12 gap-5">
          <div>
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#A40B03]/15 border border-[#A40B03]/40 text-[#FFF9ED] text-xs font-bold uppercase tracking-wider mb-3">
              <Flame className="w-3.5 h-3.5 text-[#A40B03]" />
              <span>Galería Oficial • Food Fest 2026</span>
            </div>
            <h2 className="font-display text-4xl sm:text-5xl font-normal text-[#FFF9ED] tracking-wide leading-none [text-shadow:0_4px_24px_rgba(0,0,0,0.85)]">
              Creaciones Participantes
            </h2>
            <p className="text-stone-400 text-sm sm:text-base mt-2 max-w-2xl">
              Cada propuesta fue elaborada especialmente para el festival. Conoce los ingredientes, 
              ubica el restaurante en El Tocuyo y vota con tu código intransferible.
            </p>
          </div>

          <div className="text-xs text-stone-300 bg-[#121212] px-4 py-2.5 rounded-xl border border-[#A40B03]/30 self-start md:self-auto">
            <span className="font-semibold text-[#FFF9ED]">Tip de Votación:</span> Pide tu código único en caja o mesa para registrar tu voto.
          </div>
        </div>

        {/* Gallery Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8 [perspective:1200px]">
          {restaurantes.map((rest) => (
            <article
              key={rest.id}
              data-burger-card
              className="group relative rounded-[1.75rem] bg-gradient-to-b from-[#1A1210] via-[#0F0F0F] to-[#090909] border border-[#D6A44B]/20 hover:border-[#D6A44B]/45 transition-[border-color,box-shadow,transform] duration-500 overflow-hidden flex flex-col justify-between shadow-[0_20px_45px_rgba(0,0,0,0.6)] hover:shadow-[0_26px_65px_rgba(0,0,0,0.8),0_0_35px_rgba(164,11,3,0.16)] hover:-translate-y-1 will-change-transform"
            >
              
              {/* Image & Badges */}
              <div className="relative aspect-[4/3] sm:aspect-[16/10] overflow-hidden bg-black">
                <img
                  src={rest.fotoUrl}
                  alt={rest.nombreHamburguesa}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700 ease-out"
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#0F0F0F] via-black/30 to-transparent" />

                {/* Price Tag */}
                <div className="absolute top-4 right-4 px-3.5 py-1.5 rounded-xl bg-[#A40B03] text-[#FFF9ED] font-black text-sm shadow-lg shadow-black/60 border border-[#FFF9ED]/20">
                  {rest.precio}
                </div>

                {/* Disqualified Official Banner Ribbon */}
                {rest.descalificado && (
                  <div className="absolute inset-0 bg-black/80 backdrop-blur-[3px] z-20 flex flex-col items-center justify-center p-4 text-center">
                    <div className="px-4 py-2 rounded-xl bg-red-600 text-white font-black text-xs sm:text-sm uppercase tracking-widest border-2 border-white shadow-2xl flex items-center gap-2 animate-pulse">
                      <ShieldAlert className="w-5 h-5 text-white" />
                      <span>DESCALIFICADO</span>
                    </div>
                    <p className="text-[11px] text-red-200 mt-2 font-semibold max-w-xs leading-tight">
                      {rest.motivoDescalificacion || 'Participante descalificado por auditoría oficial del festival.'}
                    </p>
                  </div>
                )}

                {/* Restaurant Signature Banner on Bottom of Photo */}
                <div className="absolute bottom-4 left-4 right-4 flex items-center justify-between text-xs z-10">
                  <div className="flex items-center gap-2 bg-black/90 backdrop-blur-md px-3 py-1.5 rounded-xl border border-stone-800">
                    <img
                      src={rest.logoUrl}
                      alt={rest.nombre}
                      loading="lazy"
                      decoding="async"
                      className="w-5 h-5 rounded-full object-cover border border-[#A40B03]/60"
                      referrerPolicy="no-referrer"
                    />
                    <span className="font-bold text-[#FFF9ED]">{rest.nombre}</span>
                  </div>

                  <div className={`flex items-center gap-1.5 bg-black/90 backdrop-blur-md px-3 py-1.5 rounded-xl text-xs font-bold border ${
                    rest.descalificado ? 'text-red-400 border-red-500/50' : 'text-[#FFF9ED] border-[#A40B03]/40'
                  }`}>
                    {rest.descalificado ? (
                      <>
                        <ShieldAlert className="w-3.5 h-3.5 text-red-400" />
                        <span>Descalificado</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5 text-[#A40B03]" />
                        <span>En Competencia</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Content Details */}
              <div className="p-5 sm:p-7 min-w-0 flex-1 flex flex-col justify-between space-y-5">
                <div className="min-w-0">
                  <h3 className="font-display text-2xl sm:text-3xl font-normal leading-[1.05] tracking-wide break-words text-[#FFF9ED] group-hover:text-[#F0C778] transition-colors [text-shadow:0_3px_18px_rgba(0,0,0,0.8)]">
                    {rest.nombreHamburguesa}
                  </h3>
                  <p className="text-[#A40B03] text-xs font-bold mt-1 tracking-wide">
                    "{rest.slogan}"
                  </p>
                  <p className="text-stone-300 text-xs sm:text-sm mt-3 leading-relaxed">
                    {rest.descripcion}
                  </p>

                  {/* Ingredients Tags */}
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {rest.ingredientes.map((ing, i) => (
                      <span
                        key={i}
                        className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-black border border-stone-800 text-stone-300"
                      >
                        {ing}
                      </span>
                    ))}
                  </div>

                  {/* Address & Social */}
                  <div className="mt-4 pt-3 border-t border-stone-800/80 flex flex-col sm:flex-row sm:items-center justify-between text-xs text-stone-400 gap-2">
                    <div className="flex items-center gap-1.5 truncate">
                      <MapPin className="w-3.5 h-3.5 text-[#A40B03] shrink-0" />
                      <span className="truncate">{rest.direccion}</span>
                    </div>
                    <div className="flex items-center gap-1 text-stone-400 hover:text-[#A40B03] transition-colors shrink-0">
                      <Instagram className="w-3.5 h-3.5 text-[#A40B03]" />
                      <span>{rest.instagram}</span>
                    </div>
                  </div>
                </div>

                {/* Card Action Button: Single Full-Width Votar por Esta / Ficha */}
                <div className="pt-2">
                  {rest.descalificado ? (
                    <button
                      onClick={() => onSelectRestaurant(rest.id)}
                      className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs sm:text-sm font-bold text-red-300 bg-red-950/40 border border-red-800/80 hover:bg-red-950/70 transition-all cursor-pointer"
                    >
                      <ShieldAlert className="w-4 h-4 text-red-400" />
                      <span>Ver Ficha (Descalificado)</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => onSelectRestaurant(rest.id)}
                      className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs sm:text-sm font-extrabold text-[#FFF9ED] bg-gradient-to-r from-[#A40B03] via-[#BF0E05] to-[#7A0802] border border-[#A40B03]/50 shadow-md shadow-[#A40B03]/25 hover:shadow-lg hover:shadow-[#A40B03]/40 hover:scale-[1.01] active:scale-[0.98] transition-all cursor-pointer"
                    >
                      <span>Votar por Esta</span>
                      <ArrowUpRight className="w-4 h-4 text-[#FFF9ED]" />
                    </button>
                  )}
                </div>

              </div>

            </article>
          ))}
        </div>

      </div>
    </section>
  );
});
