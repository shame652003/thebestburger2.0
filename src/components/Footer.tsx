import React from 'react';
import { ShieldCheck, Heart, MapPin, Instagram } from 'lucide-react';
import logoBlanco from '../img/logo blanco.svg';

interface FooterProps {
  onOpenAdmin?: () => void;
}

export const Footer: React.FC<FooterProps> = () => {
  return (
    <footer className="bg-black border-t border-[#A40B03]/20 py-12 text-stone-400 text-xs">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
        
        <div className="flex flex-col md:flex-row items-center justify-between gap-6">
          
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center h-12 w-auto px-2 py-1 rounded-xl bg-black border border-[#A40B03]/40 shadow-md text-stone-950">
              <img src={logoBlanco} alt="Food Fest 2026" className="h-9 w-auto object-contain" />
            </div>
            <div>
              <div className="font-extrabold text-[#FFF9ED] text-base font-['Cabinet_Grotesk',sans-serif]">
                FOOD FEST <span className="text-[#A40B03]">EL TOCUYO</span>
              </div>
              <div className="text-[11px] text-stone-500">
                La Fiesta Gastronómica de la Ciudad Madre • Edición 2026
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-stone-400">
            <span className="flex items-center gap-1 text-stone-300">
              <MapPin className="w-3.5 h-3.5 text-[#A40B03]" />
              El Tocuyo, Municipio Morán, Estado Lara
            </span>
            <span>•</span>
            <span className="flex items-center gap-1 text-stone-300">
              <ShieldCheck className="w-3.5 h-3.5 text-[#A40B03]" />
              Votación Criptográfica & Antifraude 2026
            </span>
          </div>

        </div>

        <div className="pt-6 border-t border-stone-900 flex flex-col sm:flex-row items-center justify-between gap-3 text-stone-500 text-[11px]">
          <div>
            © {new Date().getFullYear()} Food Fest El Tocuyo 2026. Todos los derechos reservados. Ing. Samuel Pereira , Ing. Jugney Vargas y Lic. Simoney Lucena.
          </div>
          
          <div className="flex flex-col sm:flex-row items-center gap-3 sm:gap-4">
            <div className="flex items-center gap-1 text-stone-400">
              <span>Hecho con orgullo y tradición tocuyana</span>
              <Heart className="w-3.5 h-3.5 text-[#A40B03] fill-[#A40B03]" />
            </div>
            <span className="hidden sm:inline text-stone-700">•</span>
            <div className="text-stone-400">
              Página web hecha por nuestros amigos de{' '}
              <a
                href="https://www.instagram.com/fetchscode?lqvp=MWJqM3c2Zjl3NWI5YQ=="
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-bold text-[#FFF9ED] hover:text-[#A40B03] transition-colors underline decoration-[#A40B03]/60 underline-offset-4"
              >
                <Instagram className="w-3.5 h-3.5 text-[#A40B03]" />
                <span>Fetchs Code</span>
              </a>
            </div>
          </div>
        </div>

      </div>
    </footer>
  );
};
