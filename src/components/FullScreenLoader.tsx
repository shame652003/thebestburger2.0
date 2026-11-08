import { useEffect, useRef } from 'react';
import gsap from 'gsap';
import logoBlancoUrl from '../img/logo blanco.svg';

interface FullScreenLoaderProps {
  label?: string;
}

export const FullScreenLoader: React.FC<FullScreenLoaderProps> = ({ label }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const logoRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const context = gsap.context(() => {
      if (logoRef.current) {
        gsap.from(logoRef.current, {
          opacity: 0,
          scale: 0.85,
          duration: 0.7,
          ease: 'power3.out',
        });
        gsap.to(logoRef.current, {
          scale: 1.06,
          duration: 1.1,
          ease: 'sine.inOut',
          yoyo: true,
          repeat: -1,
          transformOrigin: 'center center',
          filter: 'drop-shadow(0 0 18px rgba(214,164,75,0.55))',
        });
      }

      gsap.to('[data-loader-label]', {
        opacity: 0.35,
        duration: 0.9,
        ease: 'sine.inOut',
        yoyo: true,
        repeat: -1,
        stagger: 0.15,
      });

      gsap.utils.toArray<HTMLElement>('[data-loader-dot]').forEach((dot, i) => {
        gsap.to(dot, {
          y: -6,
          opacity: 1,
          duration: 0.45,
          ease: 'sine.inOut',
          yoyo: true,
          repeat: -1,
          delay: i * 0.12,
        });
      });
    }, containerRef);

    return () => context.revert();
  }, []);

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-[110] flex flex-col items-center justify-center bg-black/92 backdrop-blur-sm p-6 text-center"
    >
      <img
        ref={logoRef}
        src={logoBlancoUrl}
        alt="Food Fest 2026"
        className="w-48 sm:w-56 h-auto will-change-transform"
        draggable={false}
      />
      <div
        data-loader-label
        className="mt-8 text-xs font-bold uppercase tracking-[0.3em] text-[#D6A44B]"
      >
        {label || 'Cargando...'}
      </div>
      <div className="flex items-center gap-1.5 mt-4 h-2">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            data-loader-dot
            className={`w-1.5 h-1.5 rounded-full opacity-40 ${
              i === 0 ? 'bg-[#A40B03]' : i === 1 ? 'bg-[#BF0E05]' : 'bg-[#D6A44B]'
            }`}
          />
        ))}
      </div>
    </div>
  );
};
