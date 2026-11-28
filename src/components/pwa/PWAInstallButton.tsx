import React, { useState } from 'react';
import { Download, Smartphone, Share, PlusSquare, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'compact' | 'banner' | 'full';
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'compact',
  className = '',
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    if (variant === 'banner') {
      return (
        <div
          className={`bg-slate-900 text-white rounded-2xl p-4 shadow-sm border border-slate-800 flex items-center justify-between gap-3 ${className}`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-11 w-11 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center shrink-0">
              <Smartphone className="h-5 w-5 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold leading-tight text-white">Installer l'application</p>
              <p className="text-xs text-slate-300 mt-0.5 leading-snug">
                Accès rapide sur l'écran d'accueil · Notifications RDV
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={install}
            className="min-h-[44px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold shrink-0 flex items-center gap-1.5 transition-colors active:scale-[0.98] cursor-pointer"
          >
            <Download className="h-4 w-4" />
            Installer
          </button>
        </div>
      );
    }

    if (variant === 'full') {
      return (
        <button
          type="button"
          onClick={install}
          className={`w-full min-h-[48px] flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-3 text-sm font-bold text-white shadow-sm transition-colors active:scale-[0.99] cursor-pointer ${className}`}
        >
          <Download className="h-4 w-4" />
          Installer l'application mobile
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={install}
        title="Installer l'application sur cet appareil"
        className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3 text-xs font-bold text-white shadow-xs transition-colors active:scale-[0.98] cursor-pointer ${className}`}
      >
        <Download className="h-4 w-4" />
        <span className="hidden xs:inline sm:inline">Installer</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        {variant === 'banner' ? (
          <div
            className={`bg-slate-900 text-white rounded-2xl p-4 shadow-sm border border-slate-800 flex items-center justify-between gap-3 ${className}`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-11 w-11 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center shrink-0">
                <Smartphone className="h-5 w-5 text-emerald-400" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold leading-tight text-white">Installer sur iPhone</p>
                <p className="text-xs text-slate-300 mt-0.5 leading-snug">
                  Ajoutez ReForme à votre écran d'accueil
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowIOSGuide(true)}
              className="min-h-[44px] px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold shrink-0 transition-colors active:scale-[0.98] cursor-pointer"
            >
              Guide iOS
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowIOSGuide(true)}
            title="Installer sur iPhone / iPad"
            className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 px-3 text-xs font-bold text-emerald-800 transition-colors active:scale-[0.98] cursor-pointer ${className}`}
          >
            <Smartphone className="h-4 w-4" />
            <span className="hidden xs:inline sm:inline">Installer</span>
          </button>
        )}

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 backdrop-blur-xs sm:p-4"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-white px-6 pt-3 pb-6 pb-safe shadow-2xl border border-slate-100 space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto sm:hidden" />
              <div className="flex items-center justify-between pt-1">
                <div className="flex items-center gap-2.5">
                  <div className="h-10 w-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                    <Smartphone className="h-5 w-5" />
                  </div>
                  <h3 className="text-base font-bold text-slate-900">
                    Installer sur iPhone / iPad
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-xl"
                  aria-label="Fermer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-3 text-sm text-slate-700 leading-relaxed">
                <div className="flex items-start gap-3 p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <Share className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
                  <p className="text-xs leading-relaxed">
                    1. Appuyez sur le bouton <strong>Partager</strong> dans Safari (icône carrée avec flèche vers le haut).
                  </p>
                </div>
                <div className="flex items-start gap-3 p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <PlusSquare className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                  <p className="text-xs leading-relaxed">
                    2. Sélectionnez <strong>« Sur l'écran d'accueil »</strong>, puis confirmez <strong>Ajouter</strong>.
                  </p>
                </div>
                <p className="text-xs text-slate-500">
                  Ouvrez ensuite l'application depuis votre écran d'accueil pour activer les notifications push.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full min-h-[48px] rounded-xl bg-slate-900 hover:bg-slate-800 text-sm font-bold text-white transition-colors active:scale-[0.99]"
              >
                J'ai compris
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
